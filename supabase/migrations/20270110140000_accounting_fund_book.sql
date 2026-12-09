-- Accounting: the fund book, part by part, and the administrator's entries on
-- our books (docs/FUND_ACCOUNTING.md, sections 1 and 2).
--
-- Until now a book was the investment book and nothing else. A fund's own
-- books (cash, capital, fees and expenses, the allocation to owners, carry)
-- had nowhere to go, so a manager who wanted a NAV had to shadow-book them.
--
--   accounting.accounts.fund_part    which part of a fund's books an account
--                                    belongs to. Data: a client sets its own.
--   accounting.fund_parts            who keeps each part of a book, from a day:
--                                    us, the administrator, or nobody (off).
--                                    Append-only; the newest row for a part wins.
--   accounting.admin_account_map     the administrator's account -> our account.
--   accounting.admin_loads           each file loaded, and what it wrote.
--   accounting.admin_entries         the administrator's journals as loaded,
--                                    every line, versioned. This is the
--                                    administrator's side of the NAV proof.
--
--   accounting_set_fund_book         sets who keeps each part.
--   accounting_map_admin_account     maps one administrator account.
--   accounting_load_admin_entries    loads a file's journals. Lines on parts the
--                                    administrator keeps post to our books as
--                                    loaded (a MANUAL event the engine posts as
--                                    written). Lines on parts we keep do not
--                                    post: our own events already book them, and
--                                    the entry's other side goes to the clearing
--                                    account our event clears. A load is refused
--                                    whole while an account has no mapping or an
--                                    entry does not balance. Loading a file again
--                                    writes nothing; a changed entry is a new
--                                    version.
--   accounting_admin_book            reads the parts, the loads, the entries and
--                                    the administrator's balance on each of our
--                                    accounts to a day.
--
-- Safe to run again.

ALTER TABLE accounting.accounts ADD COLUMN IF NOT EXISTS fund_part TEXT NOT NULL DEFAULT 'INVESTMENTS';
DO $$ BEGIN
    ALTER TABLE accounting.accounts ADD CONSTRAINT accounts_fund_part_check
        CHECK (fund_part IN ('INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN accounting.accounts.fund_part IS
    'The part of a fund''s books the account belongs to: INVESTMENTS, CASH, CAPITAL, FEES (fees and expenses), ALLOCATION or CARRY. Who keeps each part of a book is accounting.fund_parts.';

CREATE TABLE IF NOT EXISTS accounting.fund_parts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    part TEXT NOT NULL CHECK (part IN ('INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY')),
    kept_by TEXT NOT NULL CHECK (kept_by IN ('OURS', 'ADMINISTRATOR', 'OFF')),
    starts_on DATE NOT NULL,
    note TEXT,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_fund_parts ON accounting.fund_parts (book_id, part, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_fund_parts_client ON accounting.fund_parts (client_id);
ALTER TABLE accounting.fund_parts ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.fund_parts IS
    'Who keeps each part of a book''s fund accounting, from a day: OURS, ADMINISTRATOR (loaded) or OFF. Append-only; the newest row for a part wins. A book with no row keeps investments and cash and nothing else.';

CREATE TABLE IF NOT EXISTS accounting.admin_account_map (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    admin_account TEXT NOT NULL CHECK (length(btrim(admin_account)) BETWEEN 1 AND 120),
    account_code TEXT NOT NULL,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_admin_account_map
    ON accounting.admin_account_map (client_id, COALESCE(book_id, '00000000-0000-0000-0000-000000000000'::UUID), admin_account);
ALTER TABLE accounting.admin_account_map ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.admin_account_map IS
    'An administrator''s account mapped to one of our accounts, for one book or (book_id null) every book of the client. A book''s own row wins.';

CREATE TABLE IF NOT EXISTS accounting.admin_loads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    file_hash TEXT,
    entries INTEGER NOT NULL,
    entries_new INTEGER NOT NULL,
    entries_changed INTEGER NOT NULL,
    entries_same INTEGER NOT NULL,
    first_date DATE,
    last_date DATE,
    loaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    loaded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_admin_loads ON accounting.admin_loads (book_id, loaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_admin_loads_client ON accounting.admin_loads (client_id);
ALTER TABLE accounting.admin_loads ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.admin_loads IS 'Each administrator file loaded onto a book, and how many of its journals were new, changed or already there.';

CREATE TABLE IF NOT EXISTS accounting.admin_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    load_id UUID NOT NULL REFERENCES accounting.admin_loads(id) ON DELETE CASCADE,
    entry_ref TEXT NOT NULL CHECK (length(entry_ref) BETWEEN 1 AND 160),
    version INTEGER NOT NULL DEFAULT 1,
    effective_date DATE NOT NULL,
    description TEXT,
    lines JSONB NOT NULL,
    posted_debits NUMERIC(20,2) NOT NULL DEFAULT 0,
    payload_hash TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    superseded_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_admin_entries_current ON accounting.admin_entries (book_id, entry_ref) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounting_admin_entries_day ON accounting.admin_entries (book_id, effective_date) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounting_admin_entries_client ON accounting.admin_entries (client_id);
CREATE INDEX IF NOT EXISTS idx_accounting_admin_entries_load ON accounting.admin_entries (load_id);
ALTER TABLE accounting.admin_entries ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.admin_entries IS
    'The administrator''s journals as loaded, versioned by its own reference. lines: [{ adminAccount, account, part, keptBy, amount, posted }], debit positive. A line on a part we keep is not posted; it is the administrator''s side of the NAV proof.';

-- Rows are never deleted, and only superseded_at may be set, once.
CREATE OR REPLACE FUNCTION accounting.guard_admin_entries()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND to_jsonb(OLD) ? 'superseded_at' AND (to_jsonb(OLD) ->> 'superseded_at') IS NULL
       AND (to_jsonb(NEW) ->> 'superseded_at') IS NOT NULL
       AND (to_jsonb(NEW) - 'superseded_at') = (to_jsonb(OLD) - 'superseded_at') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'accounting.% is append-only.', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION accounting.guard_admin_entries() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_accounting_admin_entries_append_only ON accounting.admin_entries;
CREATE TRIGGER trg_accounting_admin_entries_append_only
    BEFORE UPDATE OR DELETE ON accounting.admin_entries
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();
DROP TRIGGER IF EXISTS trg_accounting_fund_parts_append_only ON accounting.fund_parts;
CREATE TRIGGER trg_accounting_fund_parts_append_only
    BEFORE UPDATE OR DELETE ON accounting.fund_parts
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

-- Who keeps each part of a book. A book nobody has set keeps what it always kept: investments and cash.
CREATE OR REPLACE FUNCTION accounting.fund_part_keepers(p_book_id UUID)
RETURNS TABLE (part TEXT, kept_by TEXT, starts_on DATE)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT p.part,
           COALESCE(s.kept_by, CASE WHEN p.part IN ('INVESTMENTS', 'CASH') THEN 'OURS' ELSE 'OFF' END),
           s.starts_on
    FROM unnest(ARRAY['INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY']) WITH ORDINALITY p(part, n)
    LEFT JOIN LATERAL (
        SELECT f.kept_by, f.starts_on FROM accounting.fund_parts f
        WHERE f.book_id = p_book_id AND f.part = p.part ORDER BY f.set_at DESC LIMIT 1
    ) s ON TRUE
    ORDER BY p.n;
$$;
REVOKE ALL ON FUNCTION accounting.fund_part_keepers(UUID) FROM PUBLIC, anon, authenticated;

-- The account a role resolves to for a client's book, with no basis: the book's own row, then the client's, then the shared one.
CREATE OR REPLACE FUNCTION accounting.role_account(p_client_id UUID, p_book_id UUID, p_role TEXT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT m.account_code FROM accounting.account_map m
    WHERE m.role_code = p_role AND m.basis_code IS NULL
      AND (m.client_id = p_client_id OR m.client_id IS NULL)
      AND (m.book_id = p_book_id OR m.book_id IS NULL)
    ORDER BY (m.book_id IS NOT NULL) DESC, (m.client_id IS NOT NULL) DESC
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION accounting.role_account(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_fund_book(p_book_id UUID, p_parts JSONB, p_starts_on DATE, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_part RECORD;
    v_now RECORD;
    v_changed INTEGER := 0;
    v_clearing TEXT;
    v_cash TEXT;
    v_cash_keeper TEXT;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.coverage WHERE book_id = p_book_id AND position_id IS NULL) THEN
        RAISE EXCEPTION 'This book is not set up in Accounting.' USING ERRCODE = '22023';
    END IF;
    IF p_parts IS NULL OR jsonb_typeof(p_parts) <> 'object' OR p_starts_on IS NULL THEN
        RAISE EXCEPTION 'Say who keeps each part, and from which day.' USING ERRCODE = '22023';
    END IF;
    FOR v_part IN SELECT key AS part, value #>> '{}' AS kept_by FROM jsonb_each(p_parts) LOOP
        IF v_part.part NOT IN ('INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY') THEN
            RAISE EXCEPTION '% is not a part of a fund''s books.', v_part.part USING ERRCODE = '22023';
        END IF;
        IF v_part.kept_by IS NULL OR v_part.kept_by NOT IN ('OURS', 'ADMINISTRATOR', 'OFF') THEN
            RAISE EXCEPTION 'A part is kept by us (OURS), by the ADMINISTRATOR, or is OFF.' USING ERRCODE = '22023';
        END IF;
        IF v_part.part = 'INVESTMENTS' AND v_part.kept_by <> 'OURS' THEN
            RAISE EXCEPTION 'The investment book is always kept here: it is what the fund book is built against.' USING ERRCODE = '22023';
        END IF;
        SELECT * INTO v_now FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = v_part.part;
        IF v_now.kept_by IS DISTINCT FROM v_part.kept_by THEN
            INSERT INTO accounting.fund_parts (client_id, book_id, part, kept_by, starts_on, note, set_by)
            VALUES (v_client, p_book_id, v_part.part, v_part.kept_by, p_starts_on, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());
            v_changed := v_changed + 1;
        END IF;
    END LOOP;

    -- Cash the administrator keeps: our own events' cash side goes to the clearing account the
    -- administrator's entry for the same cash clears, so cash is never counted twice.
    SELECT k.kept_by INTO v_cash_keeper FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = 'CASH';
    v_clearing := accounting.role_account(v_client, NULL, 'ADMIN_CLEARING');
    IF v_cash_keeper = 'OURS' THEN
        DELETE FROM accounting.account_map
        WHERE client_id = v_client AND book_id = p_book_id AND basis_code IS NULL AND role_code = 'CASH' AND account_code = v_clearing;
    ELSE
        IF v_clearing IS NULL THEN
            RAISE EXCEPTION 'No account is mapped to the administrator clearing role. Map one in Setup first.' USING ERRCODE = '22023';
        END IF;
        SELECT m.account_code INTO v_cash FROM accounting.account_map m
        WHERE m.client_id = v_client AND m.book_id = p_book_id AND m.basis_code IS NULL AND m.role_code = 'CASH';
        IF NOT FOUND THEN
            INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code)
            VALUES (v_client, NULL, p_book_id, 'CASH', v_clearing);
        ELSIF v_cash <> v_clearing THEN
            RAISE EXCEPTION 'This book has its own cash account (%). Remove that mapping in Setup before the administrator keeps its cash.', v_cash USING ERRCODE = '22023';
        END IF;
    END IF;

    IF v_changed > 0 THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('changed', v_changed,
        'parts', (SELECT jsonb_agg(jsonb_build_object('part', k.part, 'keptBy', k.kept_by, 'startsOn', k.starts_on)) FROM accounting.fund_part_keepers(p_book_id) k));
END;
$$;
COMMENT ON FUNCTION public.accounting_set_fund_book(UUID, JSONB, DATE, TEXT) IS
    'Sets who keeps each part of a book''s fund accounting from a day. parts: { CASH | CAPITAL | FEES | ALLOCATION | CARRY: OURS | ADMINISTRATOR | OFF }. Investments are always ours. When the administrator keeps cash, the book''s cash role moves to the administrator clearing account. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_fund_book(UUID, JSONB, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_fund_book(UUID, JSONB, DATE, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_map_admin_account(p_book_id UUID, p_admin_account TEXT, p_account_code TEXT, p_every_book BOOLEAN DEFAULT TRUE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_admin TEXT := NULLIF(btrim(COALESCE(p_admin_account, '')), '');
    v_account accounting.accounts;
    v_book UUID := CASE WHEN p_every_book THEN NULL ELSE p_book_id END;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_admin IS NULL THEN
        RAISE EXCEPTION 'Name the administrator''s account.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_account FROM accounting.accounts a
    WHERE a.code = p_account_code AND (a.client_id = v_client OR a.client_id IS NULL) AND a.is_active
    ORDER BY a.client_id NULLS LAST LIMIT 1;
    IF NOT FOUND OR v_account.is_header THEN
        RAISE EXCEPTION 'Account % is not an account in the chart that takes postings.', p_account_code USING ERRCODE = '22023';
    END IF;
    DELETE FROM accounting.admin_account_map
    WHERE client_id = v_client AND book_id IS NOT DISTINCT FROM v_book AND admin_account = v_admin;
    INSERT INTO accounting.admin_account_map (client_id, book_id, admin_account, account_code, set_by)
    VALUES (v_client, v_book, v_admin, v_account.code, auth.uid());
    RETURN jsonb_build_object('adminAccount', v_admin, 'account', v_account.code, 'name', v_account.name, 'part', v_account.fund_part);
END;
$$;
COMMENT ON FUNCTION public.accounting_map_admin_account(UUID, TEXT, TEXT, BOOLEAN) IS
    'Maps an administrator''s account to one of our accounts, for every book of the client or this book only. Applies to files loaded after it. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_map_admin_account(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_map_admin_account(UUID, TEXT, TEXT, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_load_admin_entries(p_book_id UUID, p_file JSONB, p_entries JSONB, p_check_only BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_starts DATE;
    v_clearing TEXT;
    v_unmapped JSONB;
    v_problems JSONB;
    v_load UUID;
    v_entry RECORD;
    v_current accounting.admin_entries;
    v_event accounting.events;
    v_new INTEGER := 0;
    v_changed INTEGER := 0;
    v_same INTEGER := 0;
    v_total INTEGER;
    v_first DATE;
    v_last DATE;
    v_posting JSONB;
    v_detail JSONB;
    v_key TEXT;
    v_hash TEXT;
    v_file TEXT := COALESCE(NULLIF(btrim(p_file ->> 'name'), ''), 'Administrator file');
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    SELECT MIN(c.starts_on) INTO v_starts FROM (
        SELECT DISTINCT ON (basis_code) basis_code, starts_on FROM accounting.coverage
        WHERE book_id = p_book_id AND position_id IS NULL ORDER BY basis_code, set_at DESC
    ) c;
    IF v_starts IS NULL THEN
        RAISE EXCEPTION 'This book is not set up in Accounting.' USING ERRCODE = '22023';
    END IF;
    IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
        RAISE EXCEPTION 'The file has no journal to load.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_entries) > 20000 THEN
        RAISE EXCEPTION 'A file holds at most 20,000 journals. Split it by month.' USING ERRCODE = '22023';
    END IF;
    v_clearing := accounting.role_account(v_client, NULL, 'ADMIN_CLEARING');

    -- Every line with the account it maps to, the part that account belongs to and who keeps it.
    DROP TABLE IF EXISTS pg_temp._admin_lines;
    CREATE TEMP TABLE _admin_lines ON COMMIT DROP AS
    SELECT e.n AS entry_no,
           NULLIF(btrim(e.j ->> 'ref'), '') AS entry_ref,
           CASE WHEN (e.j ->> 'date') ~ '^\d{4}-\d{2}-\d{2}$' THEN (e.j ->> 'date')::DATE END AS effective_date,
           NULLIF(btrim(e.j ->> 'description'), '') AS description,
           l.n AS line_no,
           NULLIF(btrim(l.j ->> 'account'), '') AS admin_account,
           CASE WHEN (l.j ->> 'amount') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN round((l.j ->> 'amount')::NUMERIC, 2) END AS amount,
           m.account_code, a.name AS account_name, a.fund_part, a.is_header, a.is_control, k.kept_by
    FROM jsonb_array_elements(p_entries) WITH ORDINALITY e(j, n)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.j -> 'lines') = 'array' THEN e.j -> 'lines' ELSE '[]'::JSONB END) WITH ORDINALITY l(j, n)
    LEFT JOIN LATERAL (
        SELECT x.account_code FROM accounting.admin_account_map x
        WHERE x.client_id = v_client AND x.admin_account = NULLIF(btrim(l.j ->> 'account'), '') AND (x.book_id = p_book_id OR x.book_id IS NULL)
        ORDER BY (x.book_id IS NOT NULL) DESC LIMIT 1
    ) m ON TRUE
    LEFT JOIN LATERAL (
        SELECT y.* FROM accounting.accounts y
        WHERE y.code = m.account_code AND (y.client_id = v_client OR y.client_id IS NULL) AND y.is_active
        ORDER BY y.client_id NULLS LAST LIMIT 1
    ) a ON TRUE
    LEFT JOIN accounting.fund_part_keepers(p_book_id) k ON k.part = a.fund_part;

    SELECT jsonb_agg(u ORDER BY u ->> 'adminAccount') INTO v_unmapped FROM (
        SELECT jsonb_build_object('adminAccount', admin_account, 'lines', COUNT(*), 'debits', SUM(GREATEST(amount, 0)), 'credits', SUM(GREATEST(-amount, 0))) AS u
        FROM _admin_lines WHERE admin_account IS NOT NULL AND account_name IS NULL GROUP BY admin_account
    ) x;

    SELECT jsonb_agg(p ORDER BY n) INTO v_problems FROM (
        SELECT entry_no AS n, format('Journal %s has no reference.', entry_no) AS p FROM _admin_lines GROUP BY entry_no HAVING bool_or(entry_ref IS NULL)
        UNION ALL
        SELECT MIN(entry_no), format('Reference %s is on %s journals in the file. Each journal needs its own.', entry_ref, COUNT(DISTINCT entry_no))
        FROM _admin_lines WHERE entry_ref IS NOT NULL GROUP BY entry_ref HAVING COUNT(DISTINCT entry_no) > 1
        UNION ALL
        SELECT entry_no, format('Journal %s has no day, or a day before %s (when the books start) or after today.', COALESCE(MIN(entry_ref), entry_no::TEXT), v_starts)
        FROM _admin_lines GROUP BY entry_no HAVING bool_or(effective_date IS NULL OR effective_date < v_starts OR effective_date > CURRENT_DATE)
        UNION ALL
        SELECT entry_no, format('Journal %s has a line with no account or no amount.', COALESCE(MIN(entry_ref), entry_no::TEXT))
        FROM _admin_lines GROUP BY entry_no HAVING bool_or(admin_account IS NULL OR amount IS NULL)
        UNION ALL
        SELECT entry_no, format('Journal %s does not balance: debits less credits is %s.', COALESCE(MIN(entry_ref), entry_no::TEXT), SUM(amount))
        FROM _admin_lines GROUP BY entry_no HAVING SUM(amount) <> 0
        UNION ALL
        SELECT MIN(entry_no), format('%s maps to %s %s, a heading that takes no postings.', admin_account, account_code, account_name)
        FROM _admin_lines WHERE is_header GROUP BY admin_account, account_code, account_name
        UNION ALL
        SELECT MIN(entry_no), format('%s maps to %s %s, a control account on a part the administrator keeps. Only a subledger posts to a control account.', admin_account, account_code, account_name)
        FROM _admin_lines WHERE is_control AND kept_by = 'ADMINISTRATOR' GROUP BY admin_account, account_code, account_name
        UNION ALL
        SELECT MIN(entry_no), format('%s maps to %s %s, on a part of the fund''s books that is off. Say who keeps it first.', admin_account, account_code, account_name)
        FROM _admin_lines WHERE kept_by = 'OFF' GROUP BY admin_account, account_code, account_name
        UNION ALL
        SELECT 0, 'No account is mapped to the administrator clearing role, and the file has lines on accounts kept here.'
        WHERE v_clearing IS NULL AND EXISTS (SELECT 1 FROM _admin_lines WHERE kept_by = 'OURS')
    ) x;

    SELECT COUNT(DISTINCT entry_no), MIN(effective_date), MAX(effective_date) INTO v_total, v_first, v_last FROM _admin_lines;
    IF v_unmapped IS NOT NULL OR v_problems IS NOT NULL OR p_check_only THEN
        RETURN jsonb_build_object(
            'loaded', FALSE, 'entries', v_total, 'firstDate', v_first, 'lastDate', v_last,
            'unmapped', COALESCE(v_unmapped, '[]'::JSONB),
            'problems', COALESCE((SELECT jsonb_agg(p) FROM (SELECT p FROM jsonb_array_elements_text(v_problems) p LIMIT 50) x), '[]'::JSONB),
            'problemCount', COALESCE(jsonb_array_length(v_problems), 0),
            'posts', (SELECT COALESCE(SUM(GREATEST(amount, 0)), 0) FROM _admin_lines WHERE kept_by = 'ADMINISTRATOR'),
            'keptBeside', (SELECT COALESCE(SUM(GREATEST(amount, 0)), 0) FROM _admin_lines WHERE kept_by = 'OURS'));
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    INSERT INTO accounting.admin_loads (client_id, book_id, file_name, file_hash, entries, entries_new, entries_changed, entries_same, first_date, last_date, loaded_by)
    VALUES (v_client, p_book_id, v_file, NULLIF(p_file ->> 'hash', ''), v_total, 0, 0, 0, v_first, v_last, auth.uid())
    RETURNING id INTO v_load;

    FOR v_entry IN
        SELECT entry_ref, MIN(effective_date) AS effective_date, MIN(description) AS description,
               jsonb_agg(jsonb_build_object('adminAccount', admin_account, 'account', account_code, 'part', fund_part, 'keptBy', kept_by,
                                            'amount', amount, 'posted', kept_by = 'ADMINISTRATOR') ORDER BY line_no) AS lines,
               COALESCE(jsonb_agg(jsonb_build_object('role', account_code, 'amount', amount) ORDER BY line_no) FILTER (WHERE kept_by = 'ADMINISTRATOR'), '[]'::JSONB) AS posting,
               COALESCE(SUM(amount) FILTER (WHERE kept_by = 'ADMINISTRATOR'), 0) AS posted_net,
               COALESCE(SUM(GREATEST(amount, 0)) FILTER (WHERE kept_by = 'ADMINISTRATOR'), 0) AS posted_debits
        FROM _admin_lines GROUP BY entry_ref ORDER BY MIN(entry_no)
    LOOP
        v_hash := md5(v_entry.effective_date::TEXT || '|' || COALESCE(v_entry.description, '') || '|' || v_entry.lines::TEXT);
        v_key := 'adm:' || v_entry.entry_ref;
        SELECT * INTO v_current FROM accounting.admin_entries WHERE book_id = p_book_id AND entry_ref = v_entry.entry_ref AND superseded_at IS NULL;
        IF FOUND AND v_current.payload_hash = v_hash THEN
            v_same := v_same + 1;
            CONTINUE;
        END IF;
        IF FOUND THEN
            UPDATE accounting.admin_entries SET superseded_at = clock_timestamp() WHERE id = v_current.id;
            v_changed := v_changed + 1;
        ELSE
            v_new := v_new + 1;
        END IF;
        INSERT INTO accounting.admin_entries (client_id, book_id, load_id, entry_ref, version, effective_date, description, lines, posted_debits, payload_hash)
        VALUES (v_client, p_book_id, v_load, v_entry.entry_ref, COALESCE(v_current.version, 0) + 1, v_entry.effective_date, v_entry.description, v_entry.lines, v_entry.posted_debits, v_hash);

        -- What posts: the lines on parts the administrator keeps, and their other side in clearing.
        v_posting := v_entry.posting;
        IF v_entry.posted_net <> 0 THEN
            v_posting := v_posting || jsonb_build_array(jsonb_build_object('role', 'ADMIN_CLEARING', 'amount', -v_entry.posted_net));
        END IF;
        SELECT * INTO v_event FROM accounting.events WHERE book_id = p_book_id AND event_key = v_key AND superseded_at IS NULL;
        IF FOUND THEN
            UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_event.id;
        END IF;
        IF jsonb_array_length(v_posting) > 0 OR v_event.id IS NOT NULL THEN
            v_detail := jsonb_build_object('lines', v_posting, 'loadId', v_load, 'file', v_file, 'adminRef', v_entry.entry_ref);
            INSERT INTO accounting.events (
                client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
                currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
            ) VALUES (
                v_client, p_book_id, NULL, v_key, COALESCE(v_event.version, 0) + 1, 'MANUAL', v_entry.effective_date, v_entry.effective_date,
                v_entry.posted_debits + GREATEST(-v_entry.posted_net, 0), NULL,
                'USD', v_detail, 'ADMIN_ENTRY', v_entry.entry_ref,
                left('Administrator: ' || COALESCE(v_entry.description, v_entry.entry_ref), 200),
                CASE WHEN jsonb_array_length(v_posting) > 0 THEN 'ACTIVE' ELSE 'CANCELLED' END, v_hash, auth.uid()
            );
        END IF;
    END LOOP;

    UPDATE accounting.admin_loads SET entries_new = v_new, entries_changed = v_changed, entries_same = v_same WHERE id = v_load;
    IF v_new + v_changed > 0 THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('loaded', TRUE, 'loadId', v_load, 'entries', v_total, 'new', v_new, 'changed', v_changed, 'same', v_same,
                              'firstDate', v_first, 'lastDate', v_last, 'unmapped', '[]'::JSONB, 'problems', '[]'::JSONB, 'problemCount', 0);
END;
$$;
COMMENT ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) IS
    'Loads an administrator''s journals onto a book. file: { name, hash }. entries: [{ ref, date, description, lines: [{ account, amount }] }] with the administrator''s account names and debit-positive amounts. Returns unmapped accounts and problems and writes nothing while there are any (or when check_only). Lines on parts the administrator keeps post as loaded; lines on parts kept here are held as the administrator''s side and their other side goes to clearing. Loading the same journal again writes nothing; a changed journal is a new version. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_admin_book(p_book_id UUID, p_to DATE DEFAULT NULL, p_entries INTEGER DEFAULT 100)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'to', v_to,
        'canManage', accounting.can_manage(p_book_id),
        'clearingAccount', accounting.role_account(v_client, NULL, 'ADMIN_CLEARING'),
        'parts', (SELECT jsonb_agg(jsonb_build_object('part', k.part, 'keptBy', k.kept_by, 'startsOn', k.starts_on)) FROM accounting.fund_part_keepers(p_book_id) k),
        -- Every account of the chart that takes postings, with its part and who keeps it, and what the administrator's journals to the day add up to on it.
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', a.code, 'name', a.name, 'type', a.account_type, 'part', a.fund_part, 'keptBy', k.kept_by,
                                                'adminBalance', COALESCE(b.balance, 0), 'adminLines', COALESCE(b.lines, 0)) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = v_client) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
            JOIN accounting.fund_part_keepers(p_book_id) k ON k.part = a.fund_part
            LEFT JOIN (
                SELECT l ->> 'account' AS account, SUM((l ->> 'amount')::NUMERIC) AS balance, COUNT(*) AS lines
                FROM accounting.admin_entries e CROSS JOIN LATERAL jsonb_array_elements(e.lines) l
                WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.effective_date <= v_to
                GROUP BY 1
            ) b ON b.account = a.code
            WHERE NOT a.is_header
        ), '[]'::JSONB),
        'entryCount', (SELECT COUNT(*) FROM accounting.admin_entries e WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.effective_date <= v_to),
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('ref', e.entry_ref, 'date', e.effective_date, 'description', e.description, 'version', e.version,
                                                'postedDebits', e.posted_debits, 'recordedAt', e.recorded_at, 'lines', e.lines) ORDER BY e.effective_date DESC, e.entry_ref)
            FROM (
                SELECT * FROM accounting.admin_entries x
                WHERE x.book_id = p_book_id AND x.superseded_at IS NULL AND x.effective_date <= v_to
                ORDER BY x.effective_date DESC, x.entry_ref LIMIT GREATEST(1, LEAST(COALESCE(p_entries, 100), 1000))
            ) e
        ), '[]'::JSONB),
        'loads', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', d.id, 'file', d.file_name, 'entries', d.entries, 'new', d.entries_new, 'changed', d.entries_changed, 'same', d.entries_same,
                                                'firstDate', d.first_date, 'lastDate', d.last_date, 'loadedAt', d.loaded_at, 'loadedByName', p.display_name) ORDER BY d.loaded_at DESC)
            FROM (SELECT * FROM accounting.admin_loads x WHERE x.book_id = p_book_id ORDER BY x.loaded_at DESC LIMIT 20) d
            LEFT JOIN tenancy.profiles p ON p.id = d.loaded_by
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('adminAccount', m.admin_account, 'account', m.account_code, 'thisBookOnly', m.book_id IS NOT NULL) ORDER BY m.admin_account)
            FROM (
                SELECT DISTINCT ON (admin_account) * FROM accounting.admin_account_map
                WHERE client_id = v_client AND (book_id = p_book_id OR book_id IS NULL)
                ORDER BY admin_account, (book_id IS NOT NULL) DESC
            ) m
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER) IS
    'A book''s fund book setting and administrator side to a day: who keeps each part, each account with its part and the administrator''s balance on it, the newest journals loaded, the files loaded and the account map. The NAV proof is built from this and the book''s trial balance (nav-proof.ts).';
REVOKE ALL ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER) TO authenticated;
