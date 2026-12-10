-- Accounting: the month-end close of a book, with a preparer, a reviewer, a
-- certification and a reopen (docs/INVESTMENT_ACCOUNTING.md, "Month-end close";
-- docs/FUND_ACCOUNTING.md section 10).
--
-- Before this a book had only the day lock: one person with accounting.manage
-- froze the days through any date. Nothing said a month was signed off, by
-- whom, or at what knowledge instant, and nothing could be reopened.
--
--   1. accounting.lock_refusal: why a book's days cannot be locked now. The day
--      lock and the close both read it, so they refuse for the same reasons.
--   2. A certification process for each basis (ACCOUNTING_CLOSE_<BASIS>), so a
--      book's GAAP and Cash closes of the same month are certified apart. A
--      trigger registers one for a new basis.
--   3. accounting.period_closes: the append-only history of each month's close
--      (SUBMITTED, RETURNED, CLOSED, REOPENED). The latest row is its status.
--   4. accounting_close_period: submit, return, close and reopen.
--        - A month closes in order: the month before it must be closed first,
--          unless it is the first month the book is kept for.
--        - Closing locks the month's days if they are not locked yet, then
--          certifies the book for the month end. The certification's knowledge
--          instant pins every later read of the month as closed.
--        - With maker-checker on for the client (accounting.workflow_settings,
--          the switch the workflows use), a month must be submitted first and
--          the person who submitted it cannot close it.
--        - Reopening needs a reason and revokes the certification, which is
--          kept. Posted entries never change: a correction to a reopened month
--          is booked as a prior-day adjustment counted on the day it corrects,
--          and closing again certifies the month at the new knowledge instant.
--          A later closed month is reopened first.
--   5. accounting_periods: each month of a book and basis with its status,
--      history and certification, for the Close tab.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- 1. Why a lock is refused
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.lock_refusal(p_book_id UUID, p_basis_code TEXT)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_run accounting.runs;
    v_blocking INTEGER;
BEGIN
    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RETURN 'Run the books before locking a day.';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RETURN 'Events have changed since the last run. Run the books, then lock.';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE', 'CARRY_MISSING', 'CARRY_OVER_SHARED');
    IF v_blocking > 0 THEN
        RETURN format('The last run left %s event(s) unposted (no account, no rule, no exchange rate, not in balance, or a carry in with nothing to take). Fix them before locking.', v_blocking);
    END IF;
    RETURN NULL;
END;
$$;
COMMENT ON FUNCTION accounting.lock_refusal(UUID, TEXT) IS
    'Why a book''s days cannot be locked now on a basis, or NULL when they can. Read by accounting_lock_day and accounting_close_period.';
REVOKE ALL ON FUNCTION accounting.lock_refusal(UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_lock_day(
    p_book_id UUID,
    p_basis_code TEXT,
    p_through DATE,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
    v_run UUID;
    v_refusal TEXT;
    v_posted INTEGER;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_through IS NULL OR p_through > CURRENT_DATE THEN
        RAISE EXCEPTION 'A day can be locked once it has started, not before.' USING ERRCODE = '22023';
    END IF;

    -- One lock at a time per book and basis.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_locked IS NOT NULL AND p_through <= v_locked THEN
        RAISE EXCEPTION 'Already locked through %.', v_locked USING ERRCODE = '22023';
    END IF;

    v_refusal := accounting.lock_refusal(p_book_id, p_basis_code);
    IF v_refusal IS NOT NULL THEN
        RAISE EXCEPTION '%', v_refusal USING ERRCODE = '22023';
    END IF;
    SELECT id INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;

    UPDATE accounting.journal_entries
    SET status = 'POSTED', posted_at = NOW(), posted_by = auth.uid()
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND as_known_run IS NULL AND accounting_date <= p_through;
    GET DIAGNOSTICS v_posted = ROW_COUNT;

    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through, run_id, posted_entries, note, locked_by)
    VALUES (v_client, p_book_id, p_basis_code, p_through, v_run, v_posted, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());

    RETURN jsonb_build_object('lockedThrough', p_through, 'postedEntries', v_posted, 'previous', v_locked);
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. A certification process for each basis
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.close_process(p_basis_code TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$ SELECT 'ACCOUNTING_CLOSE_' || p_basis_code $$;
COMMENT ON FUNCTION accounting.close_process(TEXT) IS
    'The certification process a basis''s month closes are certified under.';

CREATE OR REPLACE FUNCTION accounting.register_close_processes()
RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, golden_master, pg_temp
AS $$
    -- A process code holds 40 characters; a basis with a longer code is left out and its close says so.
    INSERT INTO golden_master.certification_processes (code, label, description, has_period)
    SELECT DISTINCT ON (b.code) accounting.close_process(b.code), left('Accounting close, ' || b.label, 120),
           'A book''s ' || b.label || ' ledger certified for a month end. The month''s days are locked first.', TRUE
    FROM accounting.bases b
    WHERE length(accounting.close_process(b.code)) <= 40
    ORDER BY b.code, b.client_id NULLS FIRST
    ON CONFLICT (code) DO UPDATE
        SET label = EXCLUDED.label, description = EXCLUDED.description, has_period = EXCLUDED.has_period;
$$;
REVOKE ALL ON FUNCTION accounting.register_close_processes() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.trg_register_close_process()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.register_close_processes();
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_accounting_bases_close_process ON accounting.bases;
CREATE TRIGGER trg_accounting_bases_close_process
    AFTER INSERT OR UPDATE OF code, label ON accounting.bases
    FOR EACH STATEMENT EXECUTE FUNCTION accounting.trg_register_close_process();

SELECT accounting.register_close_processes();

-- ---------------------------------------------------------------------------
-- 3. The history of each month's close
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.period_closes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    period_end DATE NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('SUBMITTED', 'RETURNED', 'CLOSED', 'REOPENED')),
    note TEXT,
    figures JSONB NOT NULL DEFAULT '{}'::jsonb,
    certification_id UUID REFERENCES golden_master.certifications(id) ON DELETE SET NULL,
    actor UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_name TEXT,
    at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_period_closes ON accounting.period_closes (book_id, basis_code, period_end, at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_period_closes_client ON accounting.period_closes (client_id);
COMMENT ON TABLE accounting.period_closes IS
    'Each step of a month''s close for a book and basis: SUBMITTED for review, RETURNED to the preparer, CLOSED (certified) or REOPENED. Append-only; the latest row for a month is its status, and a month with none is open.';

ALTER TABLE accounting.period_closes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.period_closes FROM PUBLIC, anon, authenticated;
GRANT ALL ON accounting.period_closes TO service_role;

-- Its own guard: accounting.guard_append_only reads a column only events have.
CREATE OR REPLACE FUNCTION accounting.guard_period_closes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'accounting.period_closes is append-only.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION accounting.guard_period_closes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_accounting_period_closes_append_only ON accounting.period_closes;
CREATE TRIGGER trg_accounting_period_closes_append_only
    BEFORE UPDATE OR DELETE ON accounting.period_closes
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_period_closes();

CREATE OR REPLACE FUNCTION accounting.period_status(p_book_id UUID, p_basis_code TEXT, p_period_end DATE)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE((
        SELECT CASE c.action WHEN 'CLOSED' THEN 'CLOSED' WHEN 'SUBMITTED' THEN 'IN_REVIEW' WHEN 'REOPENED' THEN 'REOPENED' ELSE 'OPEN' END
        FROM accounting.period_closes c
        WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end = p_period_end
        ORDER BY c.at DESC LIMIT 1
    ), 'OPEN');
$$;
COMMENT ON FUNCTION accounting.period_status(UUID, TEXT, DATE) IS
    'A month''s close status for a book and basis: OPEN, IN_REVIEW, CLOSED or REOPENED.';
REVOKE ALL ON FUNCTION accounting.period_status(UUID, TEXT, DATE) FROM PUBLIC, anon, authenticated;

-- The day a book's ledger starts on a basis: the whole-book coverage row in force.
CREATE OR REPLACE FUNCTION accounting.book_starts_on(p_book_id UUID, p_basis_code TEXT)
RETURNS DATE
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT c.starts_on FROM accounting.coverage c
    WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.position_id IS NULL
    ORDER BY c.set_at DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION accounting.book_starts_on(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Submit, return, close, reopen
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accounting_close_period(
    p_book_id UUID,
    p_basis_code TEXT,
    p_period_end DATE,
    p_action TEXT,
    p_note TEXT DEFAULT NULL,
    p_figures JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, golden_master, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_action TEXT := upper(btrim(COALESCE(p_action, '')));
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_starts DATE;
    v_status TEXT;
    v_last accounting.period_closes;
    v_prior DATE;
    v_locked DATE;
    v_refusal TEXT;
    v_two BOOLEAN;
    v_name TEXT;
    v_cert golden_master.certifications;
    v_cert_id UUID;
    v_lock JSONB;
    v_write TEXT;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_action NOT IN ('SUBMIT', 'RETURN', 'CLOSE', 'REOPEN') THEN
        RAISE EXCEPTION 'The action must be SUBMIT, RETURN, CLOSE or REOPEN.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end IS NULL OR p_period_end <> (date_trunc('month', p_period_end) + INTERVAL '1 month - 1 day')::DATE THEN
        RAISE EXCEPTION 'A period ends on the last day of a month.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end > CURRENT_DATE THEN
        RAISE EXCEPTION 'A month can be closed once it has ended, not before.' USING ERRCODE = '22023';
    END IF;
    v_starts := accounting.book_starts_on(p_book_id, p_basis_code);
    IF v_starts IS NULL THEN
        RAISE EXCEPTION 'This book is not kept on that basis.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end < v_starts THEN
        RAISE EXCEPTION 'The books start on %, after that month.', v_starts USING ERRCODE = '22023';
    END IF;

    -- One step at a time per book and basis: the same lock the day lock takes.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    SELECT * INTO v_last FROM accounting.period_closes c
    WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end = p_period_end
    ORDER BY c.at DESC LIMIT 1;
    v_status := accounting.period_status(p_book_id, p_basis_code, p_period_end);
    v_two := accounting.approval_required(v_client);
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();

    IF v_action IN ('SUBMIT', 'CLOSE') THEN
        IF v_status = 'CLOSED' THEN
            RAISE EXCEPTION '% is already closed. Reopen it to close it again.', to_char(p_period_end, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        -- Months close in order.
        v_prior := (date_trunc('month', p_period_end) - INTERVAL '1 day')::DATE;
        IF v_prior >= v_starts AND accounting.period_status(p_book_id, p_basis_code, v_prior) <> 'CLOSED' THEN
            RAISE EXCEPTION 'Close % first: months close in order.', to_char(v_prior, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        v_locked := accounting.locked_through(p_book_id, p_basis_code);
        IF v_locked IS NULL OR v_locked < p_period_end THEN
            v_refusal := accounting.lock_refusal(p_book_id, p_basis_code);
            IF v_refusal IS NOT NULL THEN
                RAISE EXCEPTION '%', v_refusal USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;

    IF v_action = 'SUBMIT' THEN
        IF v_status = 'IN_REVIEW' THEN
            RAISE EXCEPTION '% is already in review.', to_char(p_period_end, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        v_write := 'SUBMITTED';

    ELSIF v_action = 'RETURN' THEN
        IF v_status <> 'IN_REVIEW' THEN
            RAISE EXCEPTION 'Only a month in review can be sent back.' USING ERRCODE = '22023';
        END IF;
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the month is sent back.' USING ERRCODE = '22023';
        END IF;
        v_write := 'RETURNED';

    ELSIF v_action = 'CLOSE' THEN
        IF v_two THEN
            IF v_status <> 'IN_REVIEW' THEN
                RAISE EXCEPTION 'Maker-checker is on: submit the month for review, and a second person closes it.' USING ERRCODE = '22023';
            END IF;
            IF v_last.actor IS NOT DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'You submitted this month. A second person closes it.' USING ERRCODE = '42501';
            END IF;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM golden_master.certification_processes WHERE code = accounting.close_process(p_basis_code)) THEN
            RAISE EXCEPTION 'The % basis has no close certification (its code is too long to certify).', p_basis_code USING ERRCODE = '22023';
        END IF;
        IF v_locked IS NULL OR v_locked < p_period_end THEN
            v_lock := public.accounting_lock_day(p_book_id, p_basis_code, p_period_end, COALESCE(v_note, 'Month-end close'));
        END IF;
        v_cert := golden_master.certify(accounting.close_process(p_basis_code), p_book_id, p_period_end, p_period_end,
                                        COALESCE(p_figures, '{}'::jsonb), v_note, '{}'::UUID[]);
        v_cert_id := v_cert.id;
        v_write := 'CLOSED';

    ELSE -- REOPEN
        IF v_status <> 'CLOSED' THEN
            RAISE EXCEPTION 'Only a closed month can be reopened.' USING ERRCODE = '22023';
        END IF;
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the month is reopened.' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (
            SELECT 1 FROM (
                SELECT DISTINCT ON (c.period_end) c.period_end, c.action
                FROM accounting.period_closes c
                WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end > p_period_end
                ORDER BY c.period_end, c.at DESC
            ) later WHERE later.action = 'CLOSED'
        ) THEN
            RAISE EXCEPTION 'A later month is closed. Reopen the latest closed month first.' USING ERRCODE = '22023';
        END IF;
        IF v_last.certification_id IS NOT NULL THEN
            PERFORM golden_master.revoke_certification(v_last.certification_id, v_note);
        END IF;
        v_cert_id := v_last.certification_id;
        v_write := 'REOPENED';
    END IF;

    INSERT INTO accounting.period_closes (client_id, book_id, basis_code, period_end, action, note, figures, certification_id, actor, actor_name)
    VALUES (v_client, p_book_id, p_basis_code, p_period_end, v_write, v_note,
            CASE WHEN v_write IN ('SUBMITTED', 'CLOSED') THEN COALESCE(p_figures, '{}'::jsonb) ELSE '{}'::jsonb END,
            v_cert_id, auth.uid(), v_name);

    RETURN jsonb_build_object(
        'periodEnd', p_period_end,
        'status', accounting.period_status(p_book_id, p_basis_code, p_period_end),
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code),
        'postedEntries', COALESCE((v_lock ->> 'postedEntries')::INTEGER, 0),
        'certificationId', CASE WHEN v_write = 'CLOSED' THEN v_cert_id END,
        'knowledgeAt', CASE WHEN v_write = 'CLOSED' THEN v_cert.knowledge_at END
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_close_period(UUID, TEXT, DATE, TEXT, TEXT, JSONB) IS
    'One step of a book''s month-end close on a basis: SUBMIT for review, RETURN to the preparer, CLOSE (lock the month''s days and certify) or REOPEN (revoke the certification, with a reason).';
REVOKE ALL ON FUNCTION public.accounting_close_period(UUID, TEXT, DATE, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_close_period(UUID, TEXT, DATE, TEXT, TEXT, JSONB) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The months of a book, for the Close tab
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accounting_periods(p_book_id UUID, p_basis_code TEXT, p_months INTEGER DEFAULT 24)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, golden_master, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_starts DATE;
    v_locked DATE;
    v_last_end DATE := (date_trunc('month', CURRENT_DATE) - INTERVAL '1 day')::DATE;
    v_first_end DATE;
    v_months INTEGER := LEAST(GREATEST(COALESCE(p_months, 24), 1), 120);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    v_starts := accounting.book_starts_on(p_book_id, p_basis_code);
    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_starts IS NULL THEN
        RETURN jsonb_build_object('periods', '[]'::jsonb, 'approvalRequired', accounting.approval_required(v_client), 'startsOn', NULL, 'periodsLeftOut', 0);
    END IF;
    v_first_end := (date_trunc('month', v_starts) + INTERVAL '1 month - 1 day')::DATE;

    RETURN jsonb_build_object(
        'startsOn', v_starts,
        'approvalRequired', accounting.approval_required(v_client),
        'canManage', accounting.can_manage(p_book_id),
        'me', auth.uid(),
        'lockRefusal', accounting.lock_refusal(p_book_id, p_basis_code),
        'periodsLeftOut', GREATEST(0, (
            SELECT COUNT(*) FROM generate_series(v_first_end + 1, v_last_end + 1, INTERVAL '1 month')
        ) - v_months),
        'periods', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'periodEnd', m.period_end,
                'status', accounting.period_status(p_book_id, p_basis_code, m.period_end),
                'locked', v_locked IS NOT NULL AND v_locked >= m.period_end,
                'history', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('action', c.action, 'by', c.actor, 'byName', c.actor_name, 'at', c.at, 'note', c.note) ORDER BY c.at DESC)
                    FROM accounting.period_closes c
                    WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end = m.period_end
                ), '[]'::jsonb),
                'certification', (
                    SELECT jsonb_build_object('id', g.id, 'version', g.version, 'knowledgeAt', g.knowledge_at, 'certifiedAt', g.certified_at,
                                              'certifiedByName', g.certified_by_name, 'figures', g.figures)
                    FROM golden_master.certifications g
                    WHERE g.process_code = accounting.close_process(p_basis_code) AND g.subject_entity_id = p_book_id
                      AND g.period_end = m.period_end AND g.revoked_at IS NULL
                    ORDER BY g.version DESC LIMIT 1
                )
            ) ORDER BY m.period_end DESC)
            FROM (
                SELECT (d + INTERVAL '1 month - 1 day')::DATE AS period_end
                FROM generate_series(date_trunc('month', v_starts), date_trunc('month', v_last_end), INTERVAL '1 month') d
                ORDER BY d DESC LIMIT v_months
            ) m
        ), '[]'::jsonb)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_periods(UUID, TEXT, INTEGER) IS
    'Each ended month of a book on a basis, newest first: its close status, whether its days are locked, the history of its close and the certification in force.';
REVOKE ALL ON FUNCTION public.accounting_periods(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_periods(UUID, TEXT, INTEGER) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
