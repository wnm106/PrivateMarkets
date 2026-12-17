-- Accounting: the journal desk. Manual journals become a workflow of their own
-- (Accounting > Journals), and a journal can now say more about itself.
--
--   A journal's options (p_options on accounting_post_manual_journal):
--     currency     the currency its amounts are in; the book's, given by the server, when absent.
--     basis        the one basis it posts on; every basis the book keeps when absent. Each line
--                  carries it, so the engine (posting.ts, postManual) leaves the line out on any
--                  other basis and accounting_run_inputs needs no change.
--     reversesOn   a later day on which the journal reverses itself: an accrual booked at month end
--                  that comes off on the first of the next month. The reversal is a second event
--                  (key <journal>:rev) on that day, which may be after today: the run leaves an
--                  event dated after the run day until its day comes (run.ts, computeRun).
--     reversalOf   the journal this one reverses (accounting_reverse_manual_journal).
--     draftId      the draft it was booked from: the draft is marked booked and its documents
--                  move to the journal.
--     templateKey, batch   where it came from: a template, or a file of journals.
--     adjustment   a position adjustment: lines may post to a control account that is marked
--                  adjustable (an interest, fee or PIK receivable, the interest reserve), each such
--                  line naming the position whose balance it moves, so the subledger still ties.
--                  Several positions make a reclass between them. Every other line is on an
--                  account that takes postings.
--   Each line may carry a memo.
--
--   Approval: with maker-checker on, a journal waits for a second person unless the client has
--   set an amount at or below which journals book at once (journal_approval_over). Approving,
--   rejecting or voiding a journal does the same to its own reversal.
--
--   accounting.journal_drafts     a journal saved before it is booked; it need not balance.
--   accounting.journal_templates  a journal's lines kept to start another from, per book or
--                                  for every book of the client.
--   accounting.journal_documents  supporting documents: the files in the accounting-support
--                                  bucket (<client>/<book>/<file>), each on a journal or a draft.
--   accounting_post_manual_journals  a file of journals, booked all or none.
--   accounting_reverse_manual_journal  a booked journal reversed on a day a person chooses.
--   accounting_journal_desk       what the Journals area reads across every book the caller
--                                  sees: journals as known at a time, drafts, templates,
--                                  settings, and what waits for approval.
--   accounting.lock_refusal       now also refuses a day with a journal waiting for approval.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- 1. The amount at or below which a journal needs no second person.
-- ---------------------------------------------------------------------------

ALTER TABLE accounting.workflow_settings
    ADD COLUMN IF NOT EXISTS journal_approval_over NUMERIC(20, 2) CHECK (journal_approval_over IS NULL OR journal_approval_over >= 0);
COMMENT ON COLUMN accounting.workflow_settings.journal_approval_over IS
    'With maker-checker on: a manual journal whose debits are at or below this books at once; above it, a second person approves. Null means every journal waits.';

CREATE OR REPLACE FUNCTION accounting.journal_needs_approval(p_client_id UUID, p_debits NUMERIC)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.approval_required(p_client_id)
       AND COALESCE(p_debits > (SELECT s.journal_approval_over FROM accounting.workflow_settings s WHERE s.client_id = p_client_id), TRUE);
$$;
REVOKE ALL ON FUNCTION accounting.journal_needs_approval(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_journal_approval_over(p_client_id UUID, p_amount NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
BEGIN
    IF p_client_id IS NULL OR p_client_id NOT IN (SELECT tenancy.current_client_ids()) OR NOT tenancy.has_permission(p_client_id, 'accounting.manage') THEN
        RAISE EXCEPTION 'You need the accounting.manage permission in this client.' USING ERRCODE = '42501';
    END IF;
    IF p_amount IS NOT NULL AND p_amount < 0 THEN
        RAISE EXCEPTION 'The amount is zero or more.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.workflow_settings (client_id, approval_required, journal_approval_over, updated_by, updated_at)
    VALUES (p_client_id, FALSE, round(p_amount, 2), auth.uid(), NOW())
    ON CONFLICT (client_id) DO UPDATE
    SET journal_approval_over = EXCLUDED.journal_approval_over, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    RETURN jsonb_build_object('clientId', p_client_id, 'journalApprovalOver', round(p_amount, 2));
END;
$$;
COMMENT ON FUNCTION public.accounting_set_journal_approval_over(UUID, NUMERIC) IS
    'Sets the amount at or below which a manual journal books without a second person while maker-checker is on; null means every journal waits. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_workflow_settings()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'clientId', c.id,
        'approvalRequired', accounting.approval_required(c.id),
        'journalApprovalOver', s.journal_approval_over,
        'canChange', tenancy.has_permission(c.id, 'accounting.manage'),
        'updatedAt', s.updated_at,
        'updatedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.updated_by)
    ) ORDER BY c.id), '[]'::JSONB)
    FROM (SELECT DISTINCT x AS id FROM tenancy.current_client_ids() x) c
    LEFT JOIN accounting.workflow_settings s ON s.client_id = c.id;
$$;

-- Which control accounts a position adjustment may post to (the seed marks them).
ALTER TABLE accounting.accounts ADD COLUMN IF NOT EXISTS adjustable BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN accounting.accounts.adjustable IS
    'A control account a position adjustment may post to, each line naming its position: a balance kept line by line (a receivable, a reserve), not one worked out from lots or marks.';

-- ---------------------------------------------------------------------------
-- 2. Drafts, templates and supporting documents.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.journal_drafts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    effective_date DATE,
    description TEXT NOT NULL DEFAULT '',
    lines JSONB NOT NULL DEFAULT '[]'::JSONB CHECK (jsonb_typeof(lines) = 'array'),
    options JSONB NOT NULL DEFAULT '{}'::JSONB,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'BOOKED', 'DISCARDED')),
    journal_key TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_accounting_journal_drafts ON accounting.journal_drafts (client_id, status, updated_at DESC);
COMMENT ON TABLE accounting.journal_drafts IS
    'A manual journal saved before it is booked. It need not balance; booking it checks it as any journal. Booked or discarded drafts are kept.';
ALTER TABLE accounting.journal_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.journal_drafts FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS accounting.journal_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    description TEXT NOT NULL DEFAULT '',
    lines JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
    options JSONB NOT NULL DEFAULT '{}'::JSONB,
    retired_at TIMESTAMPTZ,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_journal_templates
    ON accounting.journal_templates (client_id, COALESCE(book_id, '00000000-0000-0000-0000-000000000000'::UUID), lower(btrim(name))) WHERE retired_at IS NULL;
COMMENT ON TABLE accounting.journal_templates IS
    'Lines kept to start a journal from: accounts with or without amounts, for one book or (book_id null) every book of the client.';
ALTER TABLE accounting.journal_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.journal_templates FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS accounting.journal_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    journal_key TEXT,
    draft_id UUID REFERENCES accounting.journal_drafts(id) ON DELETE SET NULL,
    storage_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT,
    size_bytes BIGINT,
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (journal_key IS NOT NULL OR draft_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_accounting_journal_documents ON accounting.journal_documents (book_id, journal_key);
COMMENT ON TABLE accounting.journal_documents IS
    'The supporting documents of a manual journal or a draft: files in the accounting-support bucket. Kept with the journal; never removed once it is booked.';
ALTER TABLE accounting.journal_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.journal_documents FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('accounting-support', 'accounting-support', FALSE, 20971520)
ON CONFLICT (id) DO NOTHING;

-- A file is at accounting-support/<client id>/<book id>/<file>: seen by who reads the book, added by who manages it.
CREATE OR REPLACE FUNCTION public.accounting_can_see_support_file(p_name TEXT, p_write BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_book UUID;
BEGIN
    IF split_part(p_name, '/', 2) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN FALSE;
    END IF;
    v_book := split_part(p_name, '/', 2)::UUID;
    RETURN accounting.client_of(v_book)::TEXT = split_part(p_name, '/', 1)
       AND CASE WHEN p_write THEN accounting.can_manage(v_book) ELSE accounting.can_read(v_book) END;
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_can_see_support_file(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_can_see_support_file(TEXT, BOOLEAN) TO authenticated;

DROP POLICY IF EXISTS "Accounting support files read by who reads the book" ON storage.objects;
CREATE POLICY "Accounting support files read by who reads the book" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'accounting-support' AND public.accounting_can_see_support_file(name, FALSE));
DROP POLICY IF EXISTS "Accounting support files added by who manages the book" ON storage.objects;
CREATE POLICY "Accounting support files added by who manages the book" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'accounting-support' AND public.accounting_can_see_support_file(name, TRUE));

-- ---------------------------------------------------------------------------
-- 3. Booking a journal.
-- ---------------------------------------------------------------------------

-- A journal's lines as the engine reads them: the account under "role", the amount, the basis it is
-- kept to, and the memo. Amounts may be turned round for a reversal.
-- A position adjustment's lines on a control account also carry the position and subledger: true.
CREATE OR REPLACE FUNCTION accounting.manual_journal_lines(p_lines JSONB, p_basis TEXT, p_sign NUMERIC DEFAULT 1, p_adjust BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'role', COALESCE(l ->> 'account', l ->> 'role'),
        'amount', round((l ->> 'amount')::NUMERIC, 2) * p_sign,
        'basis', p_basis,
        'memo', NULLIF(btrim(COALESCE(l ->> 'memo', '')), ''),
        'position', CASE WHEN p_adjust AND COALESCE((l ->> 'subledger')::BOOLEAN, FALSE) THEN l ->> 'position' END,
        'subledger', CASE WHEN p_adjust AND COALESCE((l ->> 'subledger')::BOOLEAN, FALSE) THEN TRUE END
    )) ORDER BY n), '[]'::JSONB)
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, n);
$$;
REVOKE ALL ON FUNCTION accounting.manual_journal_lines(JSONB, TEXT, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- Why a position adjustment cannot be booked: each line on an account that takes postings, or on an
-- adjustable control account with a position of this client; at least one such line; in balance.
-- Returns the refusal, or null and the lines with subledger marked.
CREATE OR REPLACE FUNCTION accounting.adjustment_lines(p_client_id UUID, p_lines JSONB, p_position_id UUID, OUT refusal TEXT, OUT lines JSONB)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_line JSONB;
    v_account accounting.accounts;
    v_position TEXT;
    v_total NUMERIC := 0;
    v_count INT := 0;
    v_sub INT := 0;
BEGIN
    lines := '[]'::JSONB;
    IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN
        refusal := 'A journal''s lines are a list.';
        RETURN;
    END IF;
    FOR v_line IN SELECT l FROM jsonb_array_elements(p_lines) l LOOP
        v_count := v_count + 1;
        SELECT * INTO v_account FROM accounting.accounts a
        WHERE a.code = COALESCE(v_line ->> 'account', v_line ->> 'role') AND (a.client_id = p_client_id OR a.client_id IS NULL) AND a.is_active
        ORDER BY a.client_id NULLS LAST LIMIT 1;
        IF NOT FOUND THEN
            refusal := format('Line %s: account %s is not in the chart.', v_count, COALESCE(v_line ->> 'account', ''));
            RETURN;
        END IF;
        IF v_account.is_header THEN
            refusal := format('Line %s: %s is a heading and takes no postings.', v_count, v_account.code);
            RETURN;
        END IF;
        IF (v_line ->> 'amount') IS NULL OR round((v_line ->> 'amount')::NUMERIC, 2) = 0 THEN
            refusal := format('Line %s needs an amount.', v_count);
            RETURN;
        END IF;
        v_position := NULL;
        IF v_account.is_control THEN
            IF NOT v_account.adjustable THEN
                refusal := format('Line %s: %s %s is worked out from lots or marks; a position adjustment cannot post to it.', v_count, v_account.code, v_account.name);
                RETURN;
            END IF;
            v_position := COALESCE(NULLIF(v_line ->> 'position', ''), p_position_id::TEXT);
            IF v_position IS NULL OR accounting.client_of(v_position::UUID) IS DISTINCT FROM p_client_id THEN
                refusal := format('Line %s: say which of this client''s positions the %s balance belongs to.', v_count, v_account.code);
                RETURN;
            END IF;
            v_sub := v_sub + 1;
        END IF;
        v_total := v_total + round((v_line ->> 'amount')::NUMERIC, 2);
        lines := lines || jsonb_build_array(v_line || jsonb_strip_nulls(jsonb_build_object('position', v_position, 'subledger', CASE WHEN v_position IS NOT NULL THEN TRUE END)));
    END LOOP;
    IF v_count < 2 THEN
        refusal := 'A journal needs at least two lines.';
    ELSIF v_sub = 0 THEN
        refusal := 'A position adjustment moves at least one position''s balance on an adjustable control account.';
    ELSIF v_total <> 0 THEN
        refusal := format('The journal does not balance: debits less credits is %s.', v_total);
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION accounting.adjustment_lines(UUID, JSONB, UUID) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID);
CREATE OR REPLACE FUNCTION public.accounting_post_manual_journal(
    p_book_id UUID,
    p_date DATE,
    p_description TEXT,
    p_lines JSONB,
    p_position_id UUID DEFAULT NULL,
    p_options JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_description TEXT := NULLIF(btrim(COALESCE(p_description, '')), '');
    v_options JSONB := COALESCE(p_options, '{}'::JSONB);
    v_currency TEXT := upper(NULLIF(btrim(COALESCE(v_options ->> 'currency', '')), ''));
    v_basis TEXT := NULLIF(btrim(COALESCE(v_options ->> 'basis', '')), '');
    v_reverses DATE := NULLIF(v_options ->> 'reversesOn', '')::DATE;
    v_reversal_of TEXT := NULLIF(v_options ->> 'reversalOf', '');
    v_draft UUID := NULLIF(v_options ->> 'draftId', '')::UUID;
    v_adjust BOOLEAN := COALESCE((v_options ->> 'adjustment')::BOOLEAN, FALSE);
    v_given JSONB := p_lines;
    v_refusal TEXT;
    v_starts DATE;
    v_status TEXT;
    v_lines JSONB;
    v_detail JSONB;
    v_key TEXT := 'mj:' || gen_random_uuid()::TEXT;
    v_debits NUMERIC;
    v_name TEXT;
    v_id UUID;
    v_hash TEXT;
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
    IF v_currency IS NOT NULL AND v_currency !~ '^[A-Z]{3}$' THEN
        RAISE EXCEPTION 'A currency is three letters, such as USD.' USING ERRCODE = '22023';
    END IF;
    IF v_basis IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.coverage WHERE book_id = p_book_id AND position_id IS NULL AND basis_code = v_basis) THEN
        RAISE EXCEPTION 'This book does not keep the % basis.', v_basis USING ERRCODE = '22023';
    END IF;
    IF v_reverses IS NOT NULL AND v_reverses <= p_date THEN
        RAISE EXCEPTION 'A journal reverses on a day after its own.' USING ERRCODE = '22023';
    END IF;
    IF v_reversal_of IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND event_key = v_reversal_of AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL'
    ) THEN
        RAISE EXCEPTION 'There is no such journal on this book to reverse.' USING ERRCODE = 'P0002';
    END IF;
    IF v_draft IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM accounting.journal_drafts WHERE id = v_draft AND book_id = p_book_id AND status = 'DRAFT'
    ) THEN
        RAISE EXCEPTION 'That draft is not open on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_adjust THEN
        SELECT a.refusal, a.lines INTO v_refusal, v_given FROM accounting.adjustment_lines(v_client, p_lines, p_position_id) a;
    ELSE
        v_refusal := accounting.manual_journal_refusal(v_client, (
            SELECT jsonb_agg(jsonb_build_object('account', COALESCE(l ->> 'account', l ->> 'role'), 'amount', l -> 'amount')) FROM jsonb_array_elements(p_lines) l
        ));
    END IF;
    IF v_refusal IS NOT NULL THEN
        RAISE EXCEPTION '%', v_refusal USING ERRCODE = '22023';
    END IF;
    v_lines := accounting.manual_journal_lines(v_given, v_basis, 1, v_adjust);
    SELECT SUM(GREATEST((l ->> 'amount')::NUMERIC, 0)) INTO v_debits FROM jsonb_array_elements(v_lines) l;
    v_status := CASE WHEN accounting.journal_needs_approval(v_client, v_debits) THEN 'PROPOSED' ELSE 'ACTIVE' END;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    v_detail := jsonb_strip_nulls(jsonb_build_object(
        'lines', v_lines, 'enteredBy', auth.uid(), 'enteredByName', v_name, 'enteredAt', clock_timestamp(),
        'basis', v_basis, 'reversesOn', v_reverses, 'reversalOf', v_reversal_of, 'draftId', v_draft,
        'templateKey', NULLIF(v_options ->> 'templateKey', ''), 'batch', v_options -> 'batch',
        'adjustment', CASE WHEN v_adjust THEN TRUE END
    ));
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    v_hash := md5(v_detail::TEXT || v_status || p_date::TEXT || v_description);
    INSERT INTO accounting.events (
        client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
        currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
    ) VALUES (
        v_client, p_book_id, p_position_id, v_key, 1, 'MANUAL', p_date, p_date, v_debits, NULL,
        COALESCE(v_currency, 'USD'), v_detail, 'MANUAL_JOURNAL', v_key, v_description, v_status, v_hash, auth.uid()
    ) RETURNING id INTO v_id;
    IF v_reverses IS NOT NULL THEN
        -- Its own reversal: the same lines turned round, on the day it comes off. It stands or falls with the journal.
        INSERT INTO accounting.events (
            client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
            currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
        ) VALUES (
            v_client, p_book_id, p_position_id, v_key || ':rev', 1, 'MANUAL', v_reverses, v_reverses, v_debits, NULL,
            COALESCE(v_currency, 'USD'),
            jsonb_strip_nulls(jsonb_build_object('lines', accounting.manual_journal_lines(v_given, v_basis, -1, v_adjust), 'enteredBy', auth.uid(), 'enteredByName', v_name,
                'enteredAt', clock_timestamp(), 'basis', v_basis, 'reversalOf', v_key, 'autoReversal', TRUE, 'adjustment', CASE WHEN v_adjust THEN TRUE END)),
            'MANUAL_JOURNAL', v_key || ':rev', 'Reversal: ' || v_description, v_status, md5(v_hash || ':rev'), auth.uid()
        );
    END IF;
    IF v_draft IS NOT NULL THEN
        UPDATE accounting.journal_drafts SET status = 'BOOKED', journal_key = v_key, updated_at = NOW() WHERE id = v_draft;
        UPDATE accounting.journal_documents SET journal_key = v_key WHERE draft_id = v_draft AND journal_key IS NULL;
    END IF;
    IF v_status = 'ACTIVE' THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'status', v_status, 'debits', v_debits, 'reversesOn', v_reverses);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID, JSONB) IS
    'Records a manual journal on a book: lines of { account, amount, memo } (debit positive, adding to zero) and options { currency, basis, reversesOn, reversalOf, draftId, templateKey, batch, adjustment }. A position adjustment may post to an adjustable control account, each such line with its position. Posted by the next run on the basis given or every basis the book keeps; held as PROPOSED for a second person when maker-checker is on and the debits are over the client''s journal amount. With reversesOn it books its own reversal on that day. Needs accounting.manage.';

-- A file of journals: every one books or none does.
CREATE OR REPLACE FUNCTION public.accounting_post_manual_journals(p_book_id UUID, p_journals JSONB, p_file JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_journal JSONB;
    v_at INT := 0;
    v_out JSONB := '[]'::JSONB;
    v_one JSONB;
BEGIN
    IF jsonb_typeof(p_journals) IS DISTINCT FROM 'array' OR jsonb_array_length(p_journals) = 0 THEN
        RAISE EXCEPTION 'The file has no journals.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_journals) > 500 THEN
        RAISE EXCEPTION 'A file holds at most 500 journals.' USING ERRCODE = '22023';
    END IF;
    FOR v_journal IN SELECT j FROM jsonb_array_elements(p_journals) j LOOP
        v_at := v_at + 1;
        BEGIN
            v_one := public.accounting_post_manual_journal(
                p_book_id, NULLIF(v_journal ->> 'date', '')::DATE, v_journal ->> 'description', COALESCE(v_journal -> 'lines', '[]'::JSONB), NULL,
                COALESCE(v_journal -> 'options', '{}'::JSONB) || jsonb_build_object('batch', jsonb_build_object('file', p_file ->> 'name', 'hash', p_file ->> 'hash', 'row', v_at, 'ref', v_journal ->> 'ref'))
            );
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'Journal % (%): %', v_at, COALESCE(v_journal ->> 'ref', v_journal ->> 'description', ''), SQLERRM USING ERRCODE = SQLSTATE;
        END;
        v_out := v_out || jsonb_build_array(v_one);
    END LOOP;
    RETURN jsonb_build_object('booked', jsonb_array_length(v_out), 'waiting', (SELECT COUNT(*) FROM jsonb_array_elements(v_out) o WHERE o ->> 'status' = 'PROPOSED'), 'journals', v_out);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_manual_journals(UUID, JSONB, JSONB) IS
    'Books a file of manual journals on a book, all or none: [{ ref, date, description, lines, options }]. A refusal names the journal. Each journal records the file and its row. Needs accounting.manage.';

-- ---------------------------------------------------------------------------
-- 4. Deciding, voiding and reversing. A journal and its own reversal move together.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.restate_with_reversal(p_current accounting.events, p_status TEXT, p_add JSONB)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_rev accounting.events;
BEGIN
    PERFORM accounting.restate_manual_journal(p_current, p_status, p_current.detail || p_add);
    SELECT * INTO v_rev FROM accounting.events
    WHERE book_id = p_current.book_id AND event_key = p_current.event_key || ':rev' AND superseded_at IS NULL AND status <> 'CANCELLED';
    IF FOUND THEN
        PERFORM accounting.restate_manual_journal(v_rev, p_status, v_rev.detail || p_add);
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION accounting.restate_with_reversal(accounting.events, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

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
    IF NOT tenancy.has_permission(accounting.client_of(p_book_id), 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to approve or reject a journal.' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events
    WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.detail ? 'autoReversal' THEN
        RAISE EXCEPTION 'This is a journal''s own reversal: decide the journal it reverses.' USING ERRCODE = '22023';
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
    PERFORM accounting.restate_with_reversal(v_current, v_status, CASE WHEN p_approve
        THEN jsonb_build_object('approvedBy', auth.uid(), 'approvedByName', v_name, 'approvedAt', clock_timestamp(), 'approvalNote', v_note)
        ELSE jsonb_build_object('rejectedBy', auth.uid(), 'rejectedByName', v_name, 'rejectedAt', clock_timestamp(), 'rejectionNote', v_note) END);
    IF p_approve THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', v_status);
END;
$$;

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
    IF v_current.detail ? 'autoReversal' THEN
        RAISE EXCEPTION 'This is a journal''s own reversal: void the journal it reverses.' USING ERRCODE = '22023';
    END IF;
    IF v_current.status = 'CANCELLED' THEN
        RAISE EXCEPTION 'This journal is already voided or rejected.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    PERFORM accounting.restate_with_reversal(v_current, 'CANCELLED',
        jsonb_build_object('voidedBy', auth.uid(), 'voidedByName', v_name, 'voidedAt', clock_timestamp(), 'voidReason', v_reason));
    IF v_current.status = 'ACTIVE' THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', 'CANCELLED');
END;
$$;

-- A booked journal reversed on a day a person chooses: a new journal with the lines turned round, which
-- goes through approval as any journal does. A journal is reversed once.
CREATE OR REPLACE FUNCTION public.accounting_reverse_manual_journal(p_book_id UUID, p_key TEXT, p_date DATE, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_current accounting.events;
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the journal is reversed.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_current FROM accounting.events
    WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.status <> 'ACTIVE' OR v_current.detail ? 'autoReversal' THEN
        RAISE EXCEPTION 'Only a booked journal can be reversed.' USING ERRCODE = '22023';
    END IF;
    IF p_date IS NULL OR p_date < v_current.effective_date THEN
        RAISE EXCEPTION 'A reversal is on the journal''s day or later.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
        SELECT 1 FROM accounting.events e
        WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.source_kind = 'MANUAL_JOURNAL' AND e.status <> 'CANCELLED'
          AND (e.detail ->> 'reversalOf' = p_key)
    ) THEN
        RAISE EXCEPTION 'This journal is already reversed.' USING ERRCODE = '22023';
    END IF;
    RETURN public.accounting_post_manual_journal(
        p_book_id, p_date, 'Reversal of ' || v_current.source_label || ': ' || v_reason,
        (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('account', l ->> 'role', 'amount', -((l ->> 'amount')::NUMERIC), 'memo', l ->> 'memo',
                'position', l ->> 'position', 'subledger', l -> 'subledger')) ORDER BY n)
         FROM jsonb_array_elements(v_current.detail -> 'lines') WITH ORDINALITY x(l, n)),
        v_current.position_id,
        jsonb_strip_nulls(jsonb_build_object('currency', v_current.currency, 'basis', v_current.detail ->> 'basis', 'reversalOf', p_key,
            'adjustment', CASE WHEN v_current.detail ? 'adjustment' THEN TRUE END))
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_reverse_manual_journal(UUID, TEXT, DATE, TEXT) IS
    'Reverses a booked manual journal on a day from its own to today: a new journal with the lines turned round, approved as any journal is. A journal is reversed once. Needs accounting.manage.';

-- ---------------------------------------------------------------------------
-- 5. Drafts, templates and documents: the functions.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accounting_save_journal_draft(
    p_draft_id UUID, p_book_id UUID, p_date DATE, p_description TEXT, p_lines JSONB, p_options JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(COALESCE(p_lines, '[]'::JSONB)) <> 'array' THEN
        RAISE EXCEPTION 'A draft''s lines are a list.' USING ERRCODE = '22023';
    END IF;
    IF p_draft_id IS NULL THEN
        INSERT INTO accounting.journal_drafts (client_id, book_id, effective_date, description, lines, options, created_by)
        VALUES (v_client, p_book_id, p_date, COALESCE(p_description, ''), COALESCE(p_lines, '[]'::JSONB), COALESCE(p_options, '{}'::JSONB), auth.uid())
        RETURNING id INTO v_id;
    ELSE
        UPDATE accounting.journal_drafts
        SET book_id = p_book_id, effective_date = p_date, description = COALESCE(p_description, ''), lines = COALESCE(p_lines, '[]'::JSONB),
            options = COALESCE(p_options, '{}'::JSONB), updated_at = NOW()
        WHERE id = p_draft_id AND client_id = v_client AND status = 'DRAFT'
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RAISE EXCEPTION 'That draft is not open.' USING ERRCODE = 'P0002';
        END IF;
        UPDATE accounting.journal_documents SET book_id = p_book_id WHERE draft_id = v_id AND journal_key IS NULL;
    END IF;
    RETURN jsonb_build_object('id', v_id);
END;
$$;
COMMENT ON FUNCTION public.accounting_save_journal_draft(UUID, UUID, DATE, TEXT, JSONB, JSONB) IS
    'Saves a manual journal as a draft (a new one when the id is null). It need not balance. Needs accounting.manage on the book.';

CREATE OR REPLACE FUNCTION public.accounting_discard_journal_draft(p_draft_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_book UUID;
BEGIN
    SELECT book_id INTO v_book FROM accounting.journal_drafts WHERE id = p_draft_id AND status = 'DRAFT';
    IF v_book IS NULL OR NOT accounting.can_manage(v_book) THEN
        RAISE EXCEPTION 'That draft is not open, or you cannot change it.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE accounting.journal_drafts SET status = 'DISCARDED', updated_at = NOW() WHERE id = p_draft_id;
    RETURN jsonb_build_object('id', p_draft_id, 'status', 'DISCARDED');
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_save_journal_template(p_client_id UUID, p_book_id UUID, p_name TEXT, p_description TEXT, p_lines JSONB, p_options JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := COALESCE(accounting.client_of(p_book_id), p_client_id);
    v_id UUID;
BEGIN
    IF v_client IS NULL OR v_client NOT IN (SELECT tenancy.current_client_ids()) OR NOT tenancy.has_permission(v_client, 'accounting.manage')
       OR (p_book_id IS NOT NULL AND NOT accounting.can_manage(p_book_id)) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission in this client.' USING ERRCODE = '42501';
    END IF;
    IF NULLIF(btrim(COALESCE(p_name, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Name the template.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) < 2 THEN
        RAISE EXCEPTION 'A template has at least two lines.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_lines) l
        LEFT JOIN accounting.accounts a ON a.code = l ->> 'account' AND (a.client_id = v_client OR a.client_id IS NULL)
        WHERE a.code IS NULL OR a.is_header OR a.is_control
    ) THEN
        RAISE EXCEPTION 'Every line of a template is on an account that takes postings.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.journal_templates SET retired_at = NOW()
    WHERE client_id = v_client AND book_id IS NOT DISTINCT FROM p_book_id AND lower(btrim(name)) = lower(btrim(p_name)) AND retired_at IS NULL;
    INSERT INTO accounting.journal_templates (client_id, book_id, name, description, lines, options, created_by)
    VALUES (v_client, p_book_id, btrim(p_name), COALESCE(p_description, ''), p_lines, COALESCE(p_options, '{}'::JSONB), auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id);
END;
$$;
COMMENT ON FUNCTION public.accounting_save_journal_template(UUID, UUID, TEXT, TEXT, JSONB, JSONB) IS
    'Keeps a journal''s lines as a template, for one book or (book null) every book of the client. A template of the same name is replaced; the old one is kept retired. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_retire_journal_template(p_template_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
BEGIN
    SELECT client_id INTO v_client FROM accounting.journal_templates WHERE id = p_template_id AND retired_at IS NULL;
    IF v_client IS NULL OR v_client NOT IN (SELECT tenancy.current_client_ids()) OR NOT tenancy.has_permission(v_client, 'accounting.manage') THEN
        RAISE EXCEPTION 'There is no such template, or you cannot change it.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE accounting.journal_templates SET retired_at = NOW() WHERE id = p_template_id;
    RETURN jsonb_build_object('id', p_template_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_add_journal_document(
    p_book_id UUID, p_journal_key TEXT, p_draft_id UUID, p_storage_path TEXT, p_file_name TEXT, p_content_type TEXT, p_size_bytes BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF split_part(COALESCE(p_storage_path, ''), '/', 1) <> v_client::TEXT OR split_part(p_storage_path, '/', 2) <> p_book_id::TEXT THEN
        RAISE EXCEPTION 'The file is not in this book''s folder.' USING ERRCODE = '22023';
    END IF;
    IF (p_journal_key IS NULL) = (p_draft_id IS NULL) THEN
        RAISE EXCEPTION 'A document is on a journal or on a draft.' USING ERRCODE = '22023';
    END IF;
    IF p_journal_key IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND event_key = p_journal_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL'
    ) THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF p_draft_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.journal_drafts WHERE id = p_draft_id AND book_id = p_book_id AND status = 'DRAFT') THEN
        RAISE EXCEPTION 'That draft is not open on this book.' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO accounting.journal_documents (client_id, book_id, journal_key, draft_id, storage_path, file_name, content_type, size_bytes, uploaded_by)
    VALUES (v_client, p_book_id, p_journal_key, p_draft_id, p_storage_path, COALESCE(NULLIF(btrim(p_file_name), ''), 'file'), p_content_type, p_size_bytes, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id);
END;
$$;
COMMENT ON FUNCTION public.accounting_add_journal_document(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT) IS
    'Records a supporting document uploaded to accounting-support/<client>/<book>/ on a journal or a draft. Needs accounting.manage.';

-- ---------------------------------------------------------------------------
-- 6. What the Journals area reads: every book the caller sees, as known at a time. Names of books and
--    positions are read by the caller through the shared record readers.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.journal_json(j accounting.events, p_client UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT jsonb_build_object(
        'key', j.event_key, 'bookId', j.book_id, 'date', j.effective_date, 'description', j.source_label, 'status', j.status, 'version', j.version,
        'debits', j.amount, 'currency', j.currency, 'positionId', j.position_id, 'basis', j.detail ->> 'basis',
        'reversesOn', j.detail ->> 'reversesOn', 'reversalOf', j.detail ->> 'reversalOf', 'autoReversal', COALESCE((j.detail ->> 'autoReversal')::BOOLEAN, FALSE),
        'batch', j.detail -> 'batch', 'templateKey', j.detail ->> 'templateKey', 'recordedAt', j.recorded_at,
        'adjustment', COALESCE((j.detail ->> 'adjustment')::BOOLEAN, FALSE), 'scheduleId', j.detail ->> 'scheduleId',
        'lines', (
            SELECT jsonb_agg(jsonb_build_object('account', l ->> 'role', 'amount', (l ->> 'amount')::NUMERIC, 'memo', l ->> 'memo', 'positionId', l ->> 'position', 'name', (
                SELECT a.name FROM accounting.accounts a WHERE a.code = l ->> 'role' AND (a.client_id = p_client OR a.client_id IS NULL)
                ORDER BY a.client_id NULLS LAST LIMIT 1)) ORDER BY n)
            FROM jsonb_array_elements(j.detail -> 'lines') WITH ORDINALITY x(l, n)
        ),
        'documents', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', d.id, 'fileName', d.file_name, 'storagePath', d.storage_path, 'uploadedAt', d.uploaded_at) ORDER BY d.uploaded_at)
            FROM accounting.journal_documents d WHERE d.book_id = j.book_id AND d.journal_key = j.event_key
        ), '[]'::JSONB),
        'enteredBy', j.detail ->> 'enteredBy', 'enteredByName', j.detail ->> 'enteredByName', 'enteredAt', j.detail ->> 'enteredAt',
        'approvedByName', j.detail ->> 'approvedByName', 'approvedAt', j.detail ->> 'approvedAt',
        'rejectedByName', j.detail ->> 'rejectedByName', 'rejectionNote', j.detail ->> 'rejectionNote',
        'voidedByName', j.detail ->> 'voidedByName', 'voidedAt', j.detail ->> 'voidedAt', 'voidReason', j.detail ->> 'voidReason'
    );
$$;
REVOKE ALL ON FUNCTION accounting.journal_json(accounting.events, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_journal_desk(p_to DATE DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL, p_limit INTEGER DEFAULT 300)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
    v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 300), 1), 1000);
    v_books UUID[];
BEGIN
    -- The books the caller reads: every book set up in Accounting in their clients.
    SELECT COALESCE(array_agg(DISTINCT c.book_id), '{}') INTO v_books
    FROM accounting.coverage c
    WHERE c.position_id IS NULL AND c.client_id IN (SELECT tenancy.current_client_ids()) AND accounting.can_read(c.book_id);
    RETURN jsonb_build_object(
        'to', v_to,
        'knowledge', p_knowledge,
        'me', auth.uid(),
        'settings', public.accounting_workflow_settings(),
        'adjustable', COALESCE((
            SELECT jsonb_agg(DISTINCT a.code) FROM accounting.accounts a
            WHERE a.adjustable AND a.is_control AND NOT a.is_header AND a.is_active AND (a.client_id IS NULL OR a.client_id IN (SELECT tenancy.current_client_ids()))
        ), '[]'::JSONB),
        'books', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', b, 'clientId', accounting.client_of(b),
                'canManage', accounting.can_manage(b), 'canApprove', tenancy.has_permission(accounting.client_of(b), 'accounting.approve'),
                'bases', (SELECT jsonb_agg(DISTINCT c.basis_code) FROM accounting.coverage c WHERE c.book_id = b AND c.position_id IS NULL),
                'startsOn', (SELECT MIN(c.starts_on) FROM accounting.coverage c WHERE c.book_id = b AND c.position_id IS NULL),
                'lockedThrough', (SELECT MIN(accounting.locked_through(b, c.basis_code)) FROM (SELECT DISTINCT basis_code FROM accounting.coverage WHERE book_id = b AND position_id IS NULL) c),
                'positions', COALESCE((SELECT jsonb_agg(DISTINCT l.position_id) FROM accounting.lots l WHERE l.book_id = b), '[]'::JSONB)
            ))
            FROM unnest(v_books) b
        ), '[]'::JSONB),
        -- Journals as known at the time asked for (the version in force then), dated up to the day asked for,
        -- newest first; a journal waiting for approval is listed whatever its day.
        'count', (
            SELECT COUNT(*) FROM accounting.events e
            WHERE e.book_id = ANY (v_books) AND e.source_kind = 'MANUAL_JOURNAL'
              AND CASE WHEN p_knowledge IS NULL THEN e.superseded_at IS NULL
                       ELSE e.recorded_at <= p_knowledge AND (e.superseded_at IS NULL OR e.superseded_at > p_knowledge) END
              AND (e.effective_date <= v_to OR e.status = 'PROPOSED')
        ),
        'journals', COALESCE((
            SELECT jsonb_agg(accounting.journal_json(j, accounting.client_of(j.book_id)) ORDER BY j.effective_date DESC, j.recorded_at DESC)
            FROM (
                SELECT e.* FROM accounting.events e
                WHERE e.book_id = ANY (v_books) AND e.source_kind = 'MANUAL_JOURNAL'
                  AND CASE WHEN p_knowledge IS NULL THEN e.superseded_at IS NULL
                           ELSE e.recorded_at <= p_knowledge AND (e.superseded_at IS NULL OR e.superseded_at > p_knowledge) END
                  AND (e.effective_date <= v_to OR e.status = 'PROPOSED')
                ORDER BY e.effective_date DESC, e.recorded_at DESC
                LIMIT v_limit
            ) j
        ), '[]'::JSONB),
        -- Reversals booked for a day after the one asked for: they wait for their day.
        'scheduled', COALESCE((
            SELECT jsonb_agg(accounting.journal_json(e, accounting.client_of(e.book_id)) ORDER BY e.effective_date)
            FROM accounting.events e
            WHERE e.book_id = ANY (v_books) AND e.source_kind = 'MANUAL_JOURNAL' AND e.superseded_at IS NULL
              AND e.status = 'ACTIVE' AND e.effective_date > v_to
        ), '[]'::JSONB),
        'drafts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', d.id, 'bookId', d.book_id, 'date', d.effective_date, 'description', d.description, 'lines', d.lines, 'options', d.options,
                'createdBy', d.created_by, 'createdByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = d.created_by), 'updatedAt', d.updated_at,
                'documents', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'fileName', x.file_name, 'storagePath', x.storage_path) ORDER BY x.uploaded_at)
                    FROM accounting.journal_documents x WHERE x.draft_id = d.id AND x.journal_key IS NULL), '[]'::JSONB)
            ) ORDER BY d.updated_at DESC)
            FROM accounting.journal_drafts d
            WHERE d.book_id = ANY (v_books) AND d.status = 'DRAFT'
        ), '[]'::JSONB),
        'templates', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', t.id, 'clientId', t.client_id, 'bookId', t.book_id, 'name', t.name, 'description', t.description, 'lines', t.lines, 'options', t.options,
                'createdByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = t.created_by), 'createdAt', t.created_at) ORDER BY t.name)
            FROM accounting.journal_templates t
            WHERE t.retired_at IS NULL AND t.client_id IN (SELECT tenancy.current_client_ids()) AND (t.book_id IS NULL OR t.book_id = ANY (v_books))
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_journal_desk(DATE, TIMESTAMPTZ, INTEGER) IS
    'The Journals area: the books the caller reads (with bases, lock and rights), manual journals dated up to p_to as known at p_knowledge (now when null; one waiting for approval whatever its day), reversals waiting for a later day, open drafts and templates.';

-- ---------------------------------------------------------------------------
-- 7. A day with a journal waiting for approval is not locked.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.lock_refusal(p_book_id UUID, p_basis_code TEXT)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_run accounting.runs;
    v_blocking INTEGER;
    v_waiting INTEGER;
BEGIN
    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RETURN 'Run the books before locking a day.';
    END IF;
    -- A journal waiting for a second person would land in the locked days as a prior-day adjustment.
    SELECT COUNT(*) INTO v_waiting FROM accounting.events
    WHERE book_id = p_book_id AND superseded_at IS NULL AND status = 'PROPOSED' AND source_kind = 'MANUAL_JOURNAL'
      AND effective_date <= CURRENT_DATE AND (detail ->> 'basis' IS NULL OR detail ->> 'basis' = p_basis_code);
    IF v_waiting > 0 THEN
        RETURN format('%s manual journal(s) on this book wait for approval. Approve or reject them in Accounting > Journals, then lock.', v_waiting);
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
    'Why a day cannot be locked or a month closed on a basis: no run yet, a manual journal waiting for approval, events changed since the last run, or a blocking flag on the last run. Null when it can.';
REVOKE ALL ON FUNCTION accounting.lock_refusal(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Rights.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_post_manual_journals(UUID, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_decide_manual_journal(UUID, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_void_manual_journal(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_reverse_manual_journal(UUID, TEXT, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_save_journal_draft(UUID, UUID, DATE, TEXT, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_discard_journal_draft(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_save_journal_template(UUID, UUID, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_retire_journal_template(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_add_journal_document(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_journal_desk(DATE, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_set_journal_approval_over(UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_manual_journal(UUID, DATE, TEXT, JSONB, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_post_manual_journals(UUID, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_decide_manual_journal(UUID, TEXT, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_void_manual_journal(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_reverse_manual_journal(UUID, TEXT, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_save_journal_draft(UUID, UUID, DATE, TEXT, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_discard_journal_draft(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_save_journal_template(UUID, UUID, TEXT, TEXT, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_retire_journal_template(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_add_journal_document(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_journal_desk(DATE, TIMESTAMPTZ, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_set_journal_approval_over(UUID, NUMERIC) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
