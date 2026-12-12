-- Accounting: the general ledger feed, as files
-- (docs/INVESTMENT_ACCOUNTING.md, section 9).
--
--   accounting.external_ledgers    a client's own general ledger: its name and
--                                  the grain it takes (every line, or summed by
--                                  account and day).
--   accounting.external_accounts   that ledger's chart, loaded, so a mapping
--                                  can only point at an account that exists.
--   accounting.gl_book_entities    a book's entity code in that ledger.
--   accounting.gl_mappings         our account -> their account, from a day,
--                                  for one book or every book. Append-only; the
--                                  newest row in force on a line's day wins and
--                                  a book's own row wins over the client's.
--   accounting.gl_batches          each batch built, with its lines as sent.
--                                  A batch is never changed; only its standing
--                                  moves (BUILT, SENT, ACKNOWLEDGED, REJECTED).
--
--   accounting_set_external_ledger, accounting_load_external_accounts,
--   accounting_set_gl_entity, accounting_set_gl_mapping   the setup.
--   accounting_gl_feed            a book's feed: its ledgers, what is waiting
--                                 with the accounts not mapped, and its batches.
--   accounting_build_gl_batch     builds the next batch from the locked days not
--                                 yet sent. Refused while an account has no
--                                 mapping, the book has no entity code, a day is
--                                 not locked, or the batch does not balance.
--   accounting_mark_gl_batch      records that a batch was sent, acknowledged or
--                                 rejected. A rejected batch's days wait again.
--   accounting_gl_batch           one batch with its lines, for the file.
--
-- Delivery through a connection and reconciling their trial balance back are
-- not in this migration. Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.external_ledgers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
    name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    grain TEXT NOT NULL DEFAULT 'SUMMARY' CHECK (grain IN ('LINE', 'SUMMARY')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (client_id, code)
);
ALTER TABLE accounting.external_ledgers ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.external_ledgers IS
    'A general ledger the client keeps outside the platform and is fed from here. grain: LINE sends every journal line, SUMMARY sums by their account and day.';

CREATE TABLE IF NOT EXISTS accounting.external_accounts (
    ledger_id UUID NOT NULL REFERENCES accounting.external_ledgers(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 120),
    name TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (ledger_id, code)
);
ALTER TABLE accounting.external_accounts ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.external_accounts IS
    'The chart of accounts of an external ledger, as loaded. While one is loaded, a mapping can only point at an account in it.';

CREATE TABLE IF NOT EXISTS accounting.gl_book_entities (
    ledger_id UUID NOT NULL REFERENCES accounting.external_ledgers(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    their_entity TEXT NOT NULL CHECK (length(btrim(their_entity)) BETWEEN 1 AND 120),
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (ledger_id, book_id)
);
ALTER TABLE accounting.gl_book_entities ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.gl_book_entities IS
    'A book''s legal entity or company code in an external ledger. A book with none cannot be fed to that ledger.';

CREATE TABLE IF NOT EXISTS accounting.gl_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ledger_id UUID NOT NULL REFERENCES accounting.external_ledgers(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    account_code TEXT NOT NULL,
    their_account TEXT NOT NULL CHECK (length(btrim(their_account)) BETWEEN 1 AND 120),
    valid_from DATE NOT NULL,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_gl_mappings ON accounting.gl_mappings (ledger_id, account_code, valid_from DESC, set_at DESC);
ALTER TABLE accounting.gl_mappings ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS trg_accounting_gl_mappings_append_only ON accounting.gl_mappings;
CREATE TRIGGER trg_accounting_gl_mappings_append_only
    BEFORE UPDATE OR DELETE ON accounting.gl_mappings
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();
COMMENT ON TABLE accounting.gl_mappings IS
    'One of our accounts mapped to an account of an external ledger from a day, for one book or (book_id null) every book of the client. Append-only: a change is a new row from its own day, so a batch already sent is never altered. On a line''s day the book''s own row wins, then the latest valid_from, then the newest row.';

CREATE TABLE IF NOT EXISTS accounting.gl_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    ledger_id UUID NOT NULL REFERENCES accounting.external_ledgers(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    batch_key TEXT NOT NULL,
    from_day DATE,
    to_day DATE NOT NULL,
    grain TEXT NOT NULL,
    their_entity TEXT NOT NULL,
    lines JSONB NOT NULL,
    line_count INTEGER NOT NULL,
    debits NUMERIC(20,2) NOT NULL,
    status TEXT NOT NULL DEFAULT 'BUILT' CHECK (status IN ('BUILT', 'SENT', 'ACKNOWLEDGED', 'REJECTED')),
    status_note TEXT,
    status_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    status_at TIMESTAMPTZ,
    built_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    built_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (client_id, batch_key)
);
CREATE INDEX IF NOT EXISTS idx_accounting_gl_batches ON accounting.gl_batches (book_id, basis_code, ledger_id, to_day DESC);
ALTER TABLE accounting.gl_batches ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.gl_batches IS
    'A batch of journals mapped for an external ledger: the days it covers, the lines as built (debits positive, adding to zero) and its standing. Lines never change. batch_key is what the other ledger can use to refuse a duplicate.';

-- Their account for one of ours on a day: the book's own row first, then the latest valid_from, then the newest row.
CREATE OR REPLACE FUNCTION accounting.gl_their_account(p_ledger_id UUID, p_book_id UUID, p_account_code TEXT, p_day DATE)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT m.their_account FROM accounting.gl_mappings m
    WHERE m.ledger_id = p_ledger_id AND m.account_code = p_account_code AND m.valid_from <= p_day
      AND (m.book_id = p_book_id OR m.book_id IS NULL)
    ORDER BY (m.book_id IS NOT NULL) DESC, m.valid_from DESC, m.set_at DESC
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION accounting.gl_their_account(UUID, UUID, TEXT, DATE) FROM PUBLIC, anon, authenticated;

-- The day after the last batch that still stands for a ledger, book and basis; null when none was built.
CREATE OR REPLACE FUNCTION accounting.gl_next_day(p_ledger_id UUID, p_book_id UUID, p_basis_code TEXT)
RETURNS DATE
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT MAX(b.to_day) + 1 FROM accounting.gl_batches b
    WHERE b.ledger_id = p_ledger_id AND b.book_id = p_book_id AND b.basis_code = p_basis_code AND b.status <> 'REJECTED';
$$;
REVOKE ALL ON FUNCTION accounting.gl_next_day(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- Checks a caller may change a book's feed, and returns the book's client.
CREATE OR REPLACE FUNCTION accounting.gl_manage_check(p_book_id UUID)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    RETURN v_client;
END;
$$;
REVOKE ALL ON FUNCTION accounting.gl_manage_check(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_external_ledger(p_book_id UUID, p_code TEXT, p_name TEXT, p_grain TEXT DEFAULT 'SUMMARY')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.gl_manage_check(p_book_id);
    v_code TEXT := upper(regexp_replace(btrim(COALESCE(p_code, '')), '[^A-Za-z0-9]+', '_', 'g'));
    v_grain TEXT := upper(COALESCE(NULLIF(btrim(p_grain), ''), 'SUMMARY'));
    v_id UUID;
BEGIN
    IF v_code !~ '^[A-Z0-9_]{2,40}$' THEN
        RAISE EXCEPTION 'Give the ledger a code of 2 to 40 letters and digits.' USING ERRCODE = '22023';
    END IF;
    IF NULLIF(btrim(COALESCE(p_name, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Give the ledger a name.' USING ERRCODE = '22023';
    END IF;
    IF v_grain NOT IN ('LINE', 'SUMMARY') THEN
        RAISE EXCEPTION 'The grain is LINE (every line) or SUMMARY (summed by account and day).' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.external_ledgers (client_id, code, name, grain, set_by)
    VALUES (v_client, v_code, btrim(p_name), v_grain, auth.uid())
    ON CONFLICT (client_id, code) DO UPDATE SET name = EXCLUDED.name, grain = EXCLUDED.grain, is_active = TRUE, set_by = EXCLUDED.set_by, set_at = clock_timestamp()
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'code', v_code, 'grain', v_grain);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_external_ledger(UUID, TEXT, TEXT, TEXT) IS
    'Records or changes an external general ledger of the book''s client: its code, name and grain (LINE or SUMMARY). The grain applies to batches built after it. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_set_external_ledger(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_external_ledger(UUID, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_load_external_accounts(p_book_id UUID, p_ledger_id UUID, p_accounts JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.gl_manage_check(p_book_id);
    v_n INTEGER;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM accounting.external_ledgers l WHERE l.id = p_ledger_id AND l.client_id = v_client) THEN
        RAISE EXCEPTION 'There is no such ledger.' USING ERRCODE = 'P0002';
    END IF;
    IF jsonb_typeof(p_accounts) IS DISTINCT FROM 'array' OR jsonb_array_length(p_accounts) = 0 THEN
        RAISE EXCEPTION 'The chart has no accounts.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_accounts) > 20000 THEN
        RAISE EXCEPTION 'A chart of more than 20,000 accounts is not loaded here.' USING ERRCODE = '22023';
    END IF;
    DELETE FROM accounting.external_accounts WHERE ledger_id = p_ledger_id;
    INSERT INTO accounting.external_accounts (ledger_id, client_id, code, name)
    SELECT DISTINCT ON (btrim(a ->> 'code')) p_ledger_id, v_client, btrim(a ->> 'code'), left(COALESCE(btrim(a ->> 'name'), ''), 200)
    FROM jsonb_array_elements(p_accounts) a
    WHERE NULLIF(btrim(COALESCE(a ->> 'code', '')), '') IS NOT NULL AND length(btrim(a ->> 'code')) <= 120
    ORDER BY btrim(a ->> 'code');
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN jsonb_build_object('accounts', v_n);
END;
$$;
COMMENT ON FUNCTION public.accounting_load_external_accounts(UUID, UUID, JSONB) IS
    'Loads an external ledger''s chart of accounts ([{ code, name }]), replacing the chart loaded before. Mappings already saved are kept. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_load_external_accounts(UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_load_external_accounts(UUID, UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_gl_entity(p_book_id UUID, p_ledger_id UUID, p_their_entity TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.gl_manage_check(p_book_id);
    v_entity TEXT := NULLIF(btrim(COALESCE(p_their_entity, '')), '');
BEGIN
    IF NOT EXISTS (SELECT 1 FROM accounting.external_ledgers l WHERE l.id = p_ledger_id AND l.client_id = v_client) THEN
        RAISE EXCEPTION 'There is no such ledger.' USING ERRCODE = 'P0002';
    END IF;
    IF v_entity IS NULL THEN
        RAISE EXCEPTION 'Give the book''s entity code in that ledger.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.gl_book_entities (ledger_id, client_id, book_id, their_entity, set_by)
    VALUES (p_ledger_id, v_client, p_book_id, v_entity, auth.uid())
    ON CONFLICT (ledger_id, book_id) DO UPDATE SET their_entity = EXCLUDED.their_entity, set_by = EXCLUDED.set_by, set_at = clock_timestamp();
    RETURN jsonb_build_object('entity', v_entity);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_gl_entity(UUID, UUID, TEXT) IS
    'Sets a book''s entity code in an external ledger. It is written on batches built after it. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_set_gl_entity(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_gl_entity(UUID, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_gl_mapping(p_book_id UUID, p_ledger_id UUID, p_account_code TEXT, p_their_account TEXT, p_valid_from DATE, p_every_book BOOLEAN DEFAULT TRUE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.gl_manage_check(p_book_id);
    v_theirs TEXT := NULLIF(btrim(COALESCE(p_their_account, '')), '');
    v_from DATE := COALESCE(p_valid_from, DATE '1900-01-01');
    v_sent DATE;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM accounting.external_ledgers l WHERE l.id = p_ledger_id AND l.client_id = v_client) THEN
        RAISE EXCEPTION 'There is no such ledger.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.accounts a WHERE a.code = p_account_code AND (a.client_id = v_client OR a.client_id IS NULL) AND NOT a.is_header) THEN
        RAISE EXCEPTION 'Account % is not an account in the chart that takes postings.', p_account_code USING ERRCODE = '22023';
    END IF;
    IF v_theirs IS NULL THEN
        RAISE EXCEPTION 'Name the account in the other ledger.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.external_accounts x WHERE x.ledger_id = p_ledger_id)
       AND NOT EXISTS (SELECT 1 FROM accounting.external_accounts x WHERE x.ledger_id = p_ledger_id AND x.code = v_theirs) THEN
        RAISE EXCEPTION 'Account % is not in the chart loaded for that ledger.', v_theirs USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.gl_mappings (ledger_id, client_id, book_id, account_code, their_account, valid_from, set_by)
    VALUES (p_ledger_id, v_client, CASE WHEN p_every_book THEN NULL ELSE p_book_id END, p_account_code, v_theirs, v_from, auth.uid());
    RETURN jsonb_build_object('account', p_account_code, 'theirAccount', v_theirs, 'validFrom', v_from);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_gl_mapping(UUID, UUID, TEXT, TEXT, DATE, BOOLEAN) IS
    'Maps one of our accounts to an account of an external ledger from a day (the start of time when none is given), for every book of the client or this book only. A new row, never a change: batches already built keep the mapping they were built with. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_set_gl_mapping(UUID, UUID, TEXT, TEXT, DATE, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_gl_mapping(UUID, UUID, TEXT, TEXT, DATE, BOOLEAN) TO authenticated;

-- The journal lines of a book waiting for a ledger: from the day after its last standing batch through a day.
CREATE OR REPLACE FUNCTION accounting.gl_waiting_lines(p_client_id UUID, p_ledger_id UUID, p_book_id UUID, p_basis_code TEXT, p_through DATE)
RETURNS TABLE (day DATE, account_code TEXT, their_account TEXT, amount NUMERIC, description TEXT, entry_key TEXT)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT e.accounting_date, jl.account_code, accounting.gl_their_account(p_ledger_id, p_book_id, jl.account_code, e.accounting_date),
           jl.amount, e.description, e.entry_key
    FROM accounting.journal_entries e
    JOIN accounting.journal_lines jl ON jl.entry_id = e.id
    WHERE e.client_id = p_client_id AND e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.as_known_run IS NULL
      AND e.accounting_date <= p_through
      AND e.accounting_date >= COALESCE(accounting.gl_next_day(p_ledger_id, p_book_id, p_basis_code), DATE '1900-01-01')
      AND jl.amount <> 0;
$$;
REVOKE ALL ON FUNCTION accounting.gl_waiting_lines(UUID, UUID, UUID, TEXT, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_gl_feed(p_book_id UUID, p_basis_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    RETURN jsonb_build_object(
        'canManage', accounting.can_manage(p_book_id),
        'lockedThrough', v_locked,
        'ledgers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', l.id, 'code', l.code, 'name', l.name, 'grain', l.grain,
                'chartAccounts', (SELECT COUNT(*) FROM accounting.external_accounts x WHERE x.ledger_id = l.id),
                'entity', (SELECT g.their_entity FROM accounting.gl_book_entities g WHERE g.ledger_id = l.id AND g.book_id = p_book_id),
                'sentThrough', accounting.gl_next_day(l.id, p_book_id, p_basis_code) - 1,
                -- What is waiting: the locked days after the last standing batch, by our account, with where each maps today.
                'waiting', CASE WHEN v_locked IS NULL THEN '[]'::JSONB ELSE COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('account', w.account_code, 'name', COALESCE(w.name, w.account_code), 'lines', w.lines, 'amount', w.amount, 'unmappedLines', w.unmapped, 'theirAccount', w.theirs, 'firstDay', w.first_day, 'lastDay', w.last_day) ORDER BY w.account_code)
                    FROM (
                        SELECT x.account_code, COUNT(*) AS lines, SUM(x.amount) AS amount, COUNT(*) FILTER (WHERE x.their_account IS NULL) AS unmapped,
                               MAX(x.their_account) AS theirs, MIN(x.day) AS first_day, MAX(x.day) AS last_day,
                               (SELECT a.name FROM accounting.accounts a WHERE a.code = x.account_code AND (a.client_id IS NULL OR a.client_id = v_client) ORDER BY a.client_id NULLS LAST LIMIT 1) AS name
                        FROM accounting.gl_waiting_lines(v_client, l.id, p_book_id, p_basis_code, v_locked) x
                        GROUP BY x.account_code
                    ) w
                ), '[]'::JSONB) END,
                'mappings', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('account', m.account_code, 'theirAccount', m.their_account, 'validFrom', m.valid_from, 'everyBook', m.book_id IS NULL, 'setAt', m.set_at) ORDER BY m.account_code, m.valid_from DESC, m.set_at DESC)
                    FROM accounting.gl_mappings m WHERE m.ledger_id = l.id AND (m.book_id IS NULL OR m.book_id = p_book_id)
                ), '[]'::JSONB)
            ) ORDER BY l.code)
            FROM accounting.external_ledgers l WHERE l.client_id = v_client AND l.is_active
        ), '[]'::JSONB),
        'batches', COALESCE((
            SELECT jsonb_agg(to_jsonb(t) ORDER BY t."builtAt" DESC)
            FROM (
                SELECT b.id, b.ledger_id AS "ledgerId", b.batch_key AS "key", b.from_day AS "from", b.to_day AS "to", b.grain, b.their_entity AS "entity",
                       b.line_count AS "lines", b.debits, b.status, b.status_note AS "note", b.status_at AS "statusAt", b.built_at AS "builtAt",
                       (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.built_by) AS "builtByName"
                FROM accounting.gl_batches b
                WHERE b.book_id = p_book_id AND b.basis_code = p_basis_code
                ORDER BY b.built_at DESC LIMIT 60
            ) t
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_gl_feed(UUID, TEXT) IS
    'A book''s general ledger feed on a basis: the day it is locked through; each external ledger of the client with its grain, the book''s entity code there, the day it is sent through, the journal lines waiting by our account (with those that have no mapping) and the mappings; and the batches built, newest first. Read-only.';
REVOKE ALL ON FUNCTION public.accounting_gl_feed(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_gl_feed(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_build_gl_batch(p_book_id UUID, p_basis_code TEXT, p_ledger_id UUID, p_through DATE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.gl_manage_check(p_book_id);
    v_ledger accounting.external_ledgers;
    v_entity TEXT;
    v_locked DATE := accounting.locked_through(p_book_id, p_basis_code);
    v_from DATE;
    v_unmapped TEXT;
    v_lines JSONB;
    v_count INTEGER;
    v_sum NUMERIC;
    v_debits NUMERIC;
    v_key TEXT;
    v_id UUID;
BEGIN
    SELECT * INTO v_ledger FROM accounting.external_ledgers l WHERE l.id = p_ledger_id AND l.client_id = v_client AND l.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such ledger.' USING ERRCODE = 'P0002';
    END IF;
    -- One batch at a time for a ledger, book and basis.
    PERFORM pg_advisory_xact_lock(hashtextextended('gl:' || p_ledger_id::TEXT || ':' || p_book_id::TEXT || ':' || p_basis_code, 0));
    SELECT g.their_entity INTO v_entity FROM accounting.gl_book_entities g WHERE g.ledger_id = p_ledger_id AND g.book_id = p_book_id;
    IF v_entity IS NULL THEN
        RAISE EXCEPTION 'This book has no entity code in %. Set it first.', v_ledger.name USING ERRCODE = '22023';
    END IF;
    IF p_through IS NULL OR v_locked IS NULL OR p_through > v_locked THEN
        RAISE EXCEPTION 'A batch carries locked days only. The book is locked through %.', COALESCE(v_locked::TEXT, 'no day') USING ERRCODE = '22023';
    END IF;
    v_from := accounting.gl_next_day(p_ledger_id, p_book_id, p_basis_code);
    IF v_from IS NOT NULL AND p_through < v_from THEN
        RAISE EXCEPTION 'Everything through % is already in a batch.', (v_from - 1)::TEXT USING ERRCODE = '22023';
    END IF;
    SELECT string_agg(DISTINCT w.account_code, ', ' ORDER BY w.account_code) INTO v_unmapped
    FROM accounting.gl_waiting_lines(v_client, p_ledger_id, p_book_id, p_basis_code, p_through) w WHERE w.their_account IS NULL;
    IF v_unmapped IS NOT NULL THEN
        RAISE EXCEPTION 'No mapping to % for: %. Map each account, then build the batch.', v_ledger.name, v_unmapped USING ERRCODE = '22023';
    END IF;
    IF v_ledger.grain = 'LINE' THEN
        SELECT jsonb_agg(jsonb_build_object('day', w.day, 'theirAccount', w.their_account, 'amount', w.amount, 'account', w.account_code, 'description', w.description, 'entry', w.entry_key) ORDER BY w.day, w.entry_key, w.their_account),
               COUNT(*), COALESCE(SUM(w.amount), 0), COALESCE(SUM(w.amount) FILTER (WHERE w.amount > 0), 0)
        INTO v_lines, v_count, v_sum, v_debits
        FROM accounting.gl_waiting_lines(v_client, p_ledger_id, p_book_id, p_basis_code, p_through) w;
    ELSE
        SELECT jsonb_agg(jsonb_build_object('day', s.day, 'theirAccount', s.their_account, 'amount', s.amount, 'journalLines', s.n) ORDER BY s.day, s.their_account),
               COUNT(*), COALESCE(SUM(s.amount), 0), COALESCE(SUM(s.amount) FILTER (WHERE s.amount > 0), 0)
        INTO v_lines, v_count, v_sum, v_debits
        FROM (
            SELECT w.day, w.their_account, SUM(w.amount) AS amount, COUNT(*) AS n
            FROM accounting.gl_waiting_lines(v_client, p_ledger_id, p_book_id, p_basis_code, p_through) w
            GROUP BY w.day, w.their_account HAVING SUM(w.amount) <> 0
        ) s;
    END IF;
    IF COALESCE(v_count, 0) = 0 THEN
        RAISE EXCEPTION 'No journal line is waiting through %.', p_through::TEXT USING ERRCODE = '22023';
    END IF;
    IF v_sum <> 0 THEN
        RAISE EXCEPTION 'The batch does not balance: it is out by %.', v_sum::TEXT USING ERRCODE = '22023';
    END IF;
    v_key := v_ledger.code || ':' || v_entity || ':' || p_basis_code || ':' || to_char(p_through, 'YYYYMMDD') || ':' || left(gen_random_uuid()::TEXT, 8);
    INSERT INTO accounting.gl_batches (client_id, ledger_id, book_id, basis_code, batch_key, from_day, to_day, grain, their_entity, lines, line_count, debits, built_by)
    VALUES (v_client, p_ledger_id, p_book_id, p_basis_code, v_key, v_from, p_through, v_ledger.grain, v_entity, v_lines, v_count, v_debits, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'lines', v_count, 'debits', v_debits, 'from', v_from, 'to', p_through);
END;
$$;
COMMENT ON FUNCTION public.accounting_build_gl_batch(UUID, TEXT, UUID, DATE) IS
    'Builds the next batch for an external ledger from a book''s journal lines on locked days not yet in a standing batch, through a day, mapped to that ledger''s accounts at each line''s day and written at the ledger''s grain. Refused while an account has no mapping, the book has no entity code there, the day is not locked, nothing is waiting or the batch does not balance. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_build_gl_batch(UUID, TEXT, UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_build_gl_batch(UUID, TEXT, UUID, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_mark_gl_batch(p_batch_id UUID, p_status TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_batch accounting.gl_batches;
    v_status TEXT := upper(btrim(COALESCE(p_status, '')));
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
    SELECT * INTO v_batch FROM accounting.gl_batches b WHERE b.id = p_batch_id;
    IF NOT FOUND OR NOT accounting.can_read(v_batch.book_id) THEN
        RAISE EXCEPTION 'There is no such batch, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM accounting.gl_manage_check(v_batch.book_id);
    IF v_status NOT IN ('SENT', 'ACKNOWLEDGED', 'REJECTED') THEN
        RAISE EXCEPTION 'A batch is marked SENT, ACKNOWLEDGED or REJECTED.' USING ERRCODE = '22023';
    END IF;
    IF v_batch.status IN ('ACKNOWLEDGED', 'REJECTED') THEN
        RAISE EXCEPTION 'This batch is already %.', lower(v_batch.status) USING ERRCODE = '22023';
    END IF;
    IF v_status = 'SENT' AND v_batch.status <> 'BUILT' THEN
        RAISE EXCEPTION 'This batch is already sent.' USING ERRCODE = '22023';
    END IF;
    IF v_status = 'ACKNOWLEDGED' AND v_batch.status <> 'SENT' THEN
        RAISE EXCEPTION 'Mark the batch sent before it is acknowledged.' USING ERRCODE = '22023';
    END IF;
    IF v_status = 'REJECTED' THEN
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the batch was rejected.' USING ERRCODE = '22023';
        END IF;
        -- Its days wait again, so no later batch may stand on top of it.
        IF EXISTS (SELECT 1 FROM accounting.gl_batches b WHERE b.ledger_id = v_batch.ledger_id AND b.book_id = v_batch.book_id AND b.basis_code = v_batch.basis_code AND b.status <> 'REJECTED' AND b.to_day > v_batch.to_day) THEN
            RAISE EXCEPTION 'A later batch stands after this one. Reject the later batch first.' USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE accounting.gl_batches SET status = v_status, status_note = v_note, status_by = auth.uid(), status_at = clock_timestamp() WHERE id = p_batch_id;
    RETURN jsonb_build_object('id', p_batch_id, 'status', v_status);
END;
$$;
COMMENT ON FUNCTION public.accounting_mark_gl_batch(UUID, TEXT, TEXT) IS
    'Records where a batch stands: SENT (from BUILT), ACKNOWLEDGED (from SENT) or REJECTED (from BUILT or SENT, with a reason, and only the latest standing batch). A rejected batch''s days wait again and go out in a new batch. The batch''s lines never change. Needs accounting.manage on the book.';
REVOKE ALL ON FUNCTION public.accounting_mark_gl_batch(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_mark_gl_batch(UUID, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_gl_batch(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_batch accounting.gl_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.gl_batches b WHERE b.id = p_batch_id;
    IF NOT FOUND OR NOT accounting.can_read(v_batch.book_id) THEN
        RAISE EXCEPTION 'There is no such batch, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'id', v_batch.id, 'key', v_batch.batch_key, 'from', v_batch.from_day, 'to', v_batch.to_day, 'grain', v_batch.grain, 'entity', v_batch.their_entity,
        'basis', v_batch.basis_code, 'status', v_batch.status, 'debits', v_batch.debits,
        'ledger', (SELECT jsonb_build_object('code', l.code, 'name', l.name) FROM accounting.external_ledgers l WHERE l.id = v_batch.ledger_id),
        'lines', v_batch.lines
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_gl_batch(UUID) IS
    'One general ledger batch with its lines as built (day, their account, amount with debits positive; our account, description and entry on a LINE batch), for writing the file. Read-only.';
REVOKE ALL ON FUNCTION public.accounting_gl_batch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_gl_batch(UUID) TO authenticated;
