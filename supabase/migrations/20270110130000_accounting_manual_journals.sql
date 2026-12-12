-- Accounting: manual journals a person can book, with a second person when
-- maker-checker is on, and a void.
--
-- The engine has always posted a MANUAL event as written (posting.ts,
-- postManual): its lines name accounts and signed amounts, a control account is
-- refused, and it must balance. Nothing let a person record one: events were
-- written only by the worker.
--
--   accounting_post_manual_journal  records a journal on a book as a MANUAL
--     event. Every basis of the book reads it at its next run, which is queued.
--     A day that is locked takes it as a prior-day adjustment, like any late
--     event. With maker-checker on for the client it is recorded PROPOSED and
--     posts nothing until a second person approves it.
--   accounting_decide_manual_journal  approves or rejects a proposed journal.
--     The person who entered it cannot approve it.
--   accounting_void_manual_journal  cancels a journal with a reason. The event
--     log keeps every version; the next run takes the journal out of open days
--     and reverses it in the first open day where its day is locked.
--   accounting_manual_journals  lists a book's journals with who entered,
--     approved and voided each.
--
-- Safe to run again.

-- The checks every manual journal passes before it is recorded. The engine
-- applies the same rules when it posts; refusing here tells the person at once.
CREATE OR REPLACE FUNCTION accounting.manual_journal_refusal(p_client_id UUID, p_lines JSONB)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_line JSONB;
    v_account accounting.accounts;
    v_total NUMERIC := 0;
    v_count INTEGER := 0;
BEGIN
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
        RETURN 'A journal needs at least two lines.';
    END IF;
    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_count := v_count + 1;
        IF COALESCE(v_line ->> 'account', '') = '' OR (v_line ->> 'amount') IS NULL OR (v_line ->> 'amount') !~ '^-?[0-9]+(\.[0-9]+)?$' THEN
            RETURN format('Line %s needs an account and an amount.', v_count);
        END IF;
        IF round((v_line ->> 'amount')::NUMERIC, 2) = 0 THEN
            RETURN format('Line %s has no amount.', v_count);
        END IF;
        SELECT * INTO v_account FROM accounting.accounts a
        WHERE a.code = v_line ->> 'account' AND (a.client_id = p_client_id OR a.client_id IS NULL)
        ORDER BY a.client_id NULLS LAST LIMIT 1;
        IF NOT FOUND OR NOT v_account.is_active THEN
            RETURN format('Line %s: account %s is not in the chart.', v_count, v_line ->> 'account');
        END IF;
        IF v_account.is_header THEN
            RETURN format('Line %s: %s %s is a heading and takes no postings.', v_count, v_account.code, v_account.name);
        END IF;
        IF v_account.is_control THEN
            RETURN format('Line %s: %s %s is a control account; only the subledger posts to it.', v_count, v_account.code, v_account.name);
        END IF;
        v_total := v_total + round((v_line ->> 'amount')::NUMERIC, 2);
    END LOOP;
    IF v_total <> 0 THEN
        RETURN format('The journal does not balance: debits less credits is %s.', v_total);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION accounting.manual_journal_refusal(UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_post_manual_journal(
    p_book_id UUID,
    p_date DATE,
    p_description TEXT,
    p_lines JSONB,
    p_position_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_description TEXT := NULLIF(btrim(COALESCE(p_description, '')), '');
    v_refusal TEXT;
    v_starts DATE;
    v_two BOOLEAN;
    v_status TEXT;
    v_detail JSONB;
    v_key TEXT := 'mj:' || gen_random_uuid()::TEXT;
    v_debits NUMERIC;
    v_name TEXT;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_description IS NULL THEN
        RAISE EXCEPTION 'Say what the journal is for.' USING ERRCODE = '22023';
    END IF;
    SELECT MIN(c.starts_on) INTO v_starts FROM (
        SELECT DISTINCT ON (basis_code) basis_code, starts_on FROM accounting.coverage
        WHERE book_id = p_book_id AND position_id IS NULL ORDER BY basis_code, set_at DESC
    ) c;
    IF v_starts IS NULL THEN
        RAISE EXCEPTION 'This book is not set up in Accounting.' USING ERRCODE = '22023';
    END IF;
    IF p_date IS NULL OR p_date > CURRENT_DATE OR p_date < v_starts THEN
        RAISE EXCEPTION 'The journal''s day must be from % (when the books start) to today.', v_starts USING ERRCODE = '22023';
    END IF;
    IF p_position_id IS NOT NULL AND accounting.client_of(p_position_id) IS DISTINCT FROM v_client THEN
        RAISE EXCEPTION 'That position is not this client''s.' USING ERRCODE = '22023';
    END IF;
    v_refusal := accounting.manual_journal_refusal(v_client, p_lines);
    IF v_refusal IS NOT NULL THEN
        RAISE EXCEPTION '%', v_refusal USING ERRCODE = '22023';
    END IF;

    v_two := accounting.approval_required(v_client);
    v_status := CASE WHEN v_two THEN 'PROPOSED' ELSE 'ACTIVE' END;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    -- The engine reads each line's account under "role" (posting.ts resolves a role or an account code).
    SELECT jsonb_agg(jsonb_build_object('role', l ->> 'account', 'amount', round((l ->> 'amount')::NUMERIC, 2)) ORDER BY n),
           SUM(GREATEST(round((l ->> 'amount')::NUMERIC, 2), 0))
    INTO v_detail, v_debits
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, n);
    v_detail := jsonb_build_object('lines', v_detail, 'enteredBy', auth.uid(), 'enteredByName', v_name, 'enteredAt', clock_timestamp());

    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    INSERT INTO accounting.events (
        client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
        currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
    ) VALUES (
        v_client, p_book_id, p_position_id, v_key, 1, 'MANUAL', p_date, p_date, v_debits, NULL,
        'USD', v_detail, 'MANUAL_JOURNAL', v_key, v_description, v_status, md5(v_detail::TEXT || v_status || p_date::TEXT || v_description), auth.uid()
    ) RETURNING id INTO v_id;

    IF v_status = 'ACTIVE' THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'status', v_status, 'debits', v_debits);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID) IS
    'Records a manual journal on a book: lines of { account, amount } in the book''s currency, debit positive, adding to zero. Posted by the next run on every basis the book keeps; held as PROPOSED for a second person when maker-checker is on. Needs accounting.manage.';

-- A new version of a journal with another status; the version before it is kept.
CREATE OR REPLACE FUNCTION accounting.restate_manual_journal(p_current accounting.events, p_status TEXT, p_detail JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = p_current.id;
    INSERT INTO accounting.events (
        client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
        currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
    ) VALUES (
        p_current.client_id, p_current.book_id, p_current.position_id, p_current.event_key, p_current.version + 1,
        p_current.type_code, p_current.effective_date, p_current.settle_date, p_current.amount, p_current.face,
        p_current.currency, p_detail, p_current.source_kind, p_current.source_id, p_current.source_label,
        p_status, md5(p_current.payload_hash || ':' || p_status || ':' || (p_current.version + 1)), auth.uid()
    ) RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION accounting.restate_manual_journal(accounting.events, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_decide_manual_journal(p_book_id UUID, p_key TEXT, p_approve BOOLEAN, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_current accounting.events;
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_name TEXT;
    v_status TEXT;
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events
    WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.status <> 'PROPOSED' THEN
        RAISE EXCEPTION 'Only a journal waiting for approval can be approved or rejected.' USING ERRCODE = '22023';
    END IF;
    IF p_approve AND (v_current.detail ->> 'enteredBy')::UUID IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'You entered this journal. A second person approves it.' USING ERRCODE = '42501';
    END IF;
    IF NOT p_approve AND v_note IS NULL THEN
        RAISE EXCEPTION 'Say why the journal is rejected.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    v_status := CASE WHEN p_approve THEN 'ACTIVE' ELSE 'CANCELLED' END;
    PERFORM accounting.restate_manual_journal(v_current, v_status, v_current.detail || CASE WHEN p_approve
        THEN jsonb_build_object('approvedBy', auth.uid(), 'approvedByName', v_name, 'approvedAt', clock_timestamp(), 'approvalNote', v_note)
        ELSE jsonb_build_object('rejectedBy', auth.uid(), 'rejectedByName', v_name, 'rejectedAt', clock_timestamp(), 'rejectionNote', v_note) END);
    IF p_approve THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', v_status);
END;
$$;
COMMENT ON FUNCTION public.accounting_decide_manual_journal(UUID, TEXT, BOOLEAN, TEXT) IS
    'Approves or rejects a manual journal waiting for approval. The person who entered it cannot approve it; a rejection needs a reason. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_void_manual_journal(p_book_id UUID, p_key TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_current accounting.events;
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_name TEXT;
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the journal is voided.' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events
    WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.status = 'CANCELLED' THEN
        RAISE EXCEPTION 'This journal is already voided or rejected.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    PERFORM accounting.restate_manual_journal(v_current, 'CANCELLED',
        v_current.detail || jsonb_build_object('voidedBy', auth.uid(), 'voidedByName', v_name, 'voidedAt', clock_timestamp(), 'voidReason', v_reason));
    IF v_current.status = 'ACTIVE' THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', 'CANCELLED');
END;
$$;
COMMENT ON FUNCTION public.accounting_void_manual_journal(UUID, TEXT, TEXT) IS
    'Voids a manual journal with a reason. Every version is kept; the next run takes it out of open days and reverses it in the first open day where its day is locked. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_manual_journals(p_book_id UUID, p_limit INTEGER DEFAULT 200)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'approvalRequired', accounting.approval_required(v_client),
        'canManage', accounting.can_manage(p_book_id),
        'me', auth.uid(),
        'count', (SELECT COUNT(*) FROM accounting.events e WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.source_kind = 'MANUAL_JOURNAL'),
        'journals', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'key', j.event_key, 'date', j.effective_date, 'description', j.source_label, 'status', j.status, 'version', j.version,
                'debits', j.amount, 'positionId', j.position_id,
                'lines', (
                    SELECT jsonb_agg(jsonb_build_object('account', l ->> 'role', 'amount', (l ->> 'amount')::NUMERIC, 'name', (
                        SELECT a.name FROM accounting.accounts a WHERE a.code = l ->> 'role' AND (a.client_id = v_client OR a.client_id IS NULL)
                        ORDER BY a.client_id NULLS LAST LIMIT 1)) ORDER BY n)
                    FROM jsonb_array_elements(j.detail -> 'lines') WITH ORDINALITY x(l, n)
                ),
                'enteredBy', j.detail ->> 'enteredBy', 'enteredByName', j.detail ->> 'enteredByName', 'enteredAt', j.detail ->> 'enteredAt',
                'approvedByName', j.detail ->> 'approvedByName', 'approvedAt', j.detail ->> 'approvedAt',
                'rejectedByName', j.detail ->> 'rejectedByName', 'rejectionNote', j.detail ->> 'rejectionNote',
                'voidedByName', j.detail ->> 'voidedByName', 'voidedAt', j.detail ->> 'voidedAt', 'voidReason', j.detail ->> 'voidReason'
            ) ORDER BY j.effective_date DESC, j.recorded_at DESC)
            FROM (
                SELECT * FROM accounting.events e
                WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.source_kind = 'MANUAL_JOURNAL'
                ORDER BY e.effective_date DESC, e.recorded_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000)
            ) j
        ), '[]'::jsonb)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_manual_journals(UUID, INTEGER) IS
    'A book''s manual journals, newest first: each with its lines, its status (PROPOSED, ACTIVE, CANCELLED) and who entered, approved, rejected or voided it.';

REVOKE ALL ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_decide_manual_journal(UUID, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_void_manual_journal(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_manual_journals(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_decide_manual_journal(UUID, TEXT, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_void_manual_journal(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_manual_journals(UUID, INTEGER) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
