-- Investment accounting, phase 1: the ledger core and the Cash ledger.
-- See docs/INVESTMENT_ACCOUNTING.md.
--
-- One event log, many ledgers. Events (a purchase, a paydown, interest received)
-- are recorded once per book. Each basis (Cash, GAAP, later the tax ledgers)
-- reads the same events by its own policies and posting rules and keeps its own
-- journals and tax lots. The engine that does this is TypeScript
-- (packages/graphql/src/lib/accounting) and runs in the worker as the
-- accounting.process job; this schema keeps what it is given and enforces the
-- controls an accountant relies on:
--
--   - Every journal entry balances, checked by the database on every insert.
--   - Journals in an open day are COMPUTED and replaced on each run. Locking a
--     day posts them (POSTED), and a posted line never changes or goes away.
--     When a later run gives a locked day different figures, the difference is
--     booked in the first open day as a prior-day adjustment naming the day.
--   - Events are append-only: a change is a new version that supersedes the
--     last, so what the books were run on is always readable.
--   - A client says which books (and positions) it accounts for, on which
--     basis, and from when (coverage). A book with no coverage is reported on
--     only, and the engine leaves it alone.
--
-- The accounting schema is not exposed. Everything is reached through the
-- accounting_* functions below. Reads follow the book's own access; changes
-- need write access to the book and the accounting.manage permission. The
-- engine's own inputs and outputs are for the service role (the worker) only.
--
-- The shared chart, posting rules and event types are records and are in
-- supabase/seed/accounting_standard.sql. A client's own rows sit beside the
-- shared ones and replace them, code for code.
--
-- Safe to run again.

CREATE SCHEMA IF NOT EXISTS accounting;
REVOKE ALL ON SCHEMA accounting FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA accounting TO service_role;

-- ---------------------------------------------------------------------------
-- 1. Permission and certification
-- ---------------------------------------------------------------------------

INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('accounting.manage', 'Set which books are accounted for, run the books, lock days and close months')
ON CONFLICT (permission_code) DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM tenancy.roles r
JOIN tenancy.permissions p ON p.permission_code = 'accounting.manage'
WHERE r.role_code = 'CLIENT_ADMIN' AND r.client_id IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO golden_master.certification_processes (code, label, description, has_period) VALUES
    ('ACCOUNTING_CLOSE', 'Accounting month close', 'A book''s ledger for one basis certified for a month end. The month''s days are locked first.', TRUE)
ON CONFLICT (code) DO UPDATE
    SET label = EXCLUDED.label, description = EXCLUDED.description, has_period = EXCLUDED.has_period;

-- ---------------------------------------------------------------------------
-- 2. Setup: bases, policies, event types, chart, roles, map, posting rules
-- ---------------------------------------------------------------------------
-- client_id NULL is the shared row every client starts from. A client's own
-- row with the same key replaces it for that client.

CREATE TABLE IF NOT EXISTS accounting.bases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,39}$'),
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('GAAP', 'CASH', 'TAX', 'STAT', 'OTHER')),
    engine_ready BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_bases
    ON accounting.bases (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID), code);
COMMENT ON TABLE accounting.bases IS
    'The ledgers a book can be kept on: Cash, GAAP, later Tax and Stat. engine_ready says whether the engine keeps that basis yet.';

CREATE TABLE IF NOT EXISTS accounting.policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    policy_key TEXT NOT NULL,
    value TEXT NOT NULL,
    book_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    position_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    valid_from DATE NOT NULL DEFAULT DATE '1900-01-01',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_accounting_policies ON accounting.policies (client_id, basis_code, policy_key);
COMMENT ON TABLE accounting.policies IS
    'A choice a basis makes (lot relief method, trade or settle date recognition), for the client, a book or a position, from a date. The narrowest scope wins, then the latest in force.';

CREATE TABLE IF NOT EXISTS accounting.event_types (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,39}$'),
    label TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'POSITION' CHECK (level IN ('GLOBAL', 'POSITION')),
    effect TEXT NOT NULL CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL')),
    cashflow_types TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_event_types
    ON accounting.event_types (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID), code);
COMMENT ON TABLE accounting.event_types IS
    'What can happen to a position, what it does to the lots (effect), and which position cash flow types (CASHFLOW_TYPE) it is made from.';

CREATE TABLE IF NOT EXISTS accounting.account_roles (
    code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{0,39}$'),
    label TEXT NOT NULL,
    description TEXT
);
COMMENT ON TABLE accounting.account_roles IS
    'What a posting line is for (cash, investment cost, interest income). Posting rules name roles; the account map turns a role into an account.';

CREATE TABLE IF NOT EXISTS accounting.accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 40),
    name TEXT NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')),
    parent_code TEXT,
    is_control BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_accounts
    ON accounting.accounts (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID), code);
COMMENT ON TABLE accounting.accounts IS
    'The chart of accounts. A control account (investments at cost) is posted only by the subledger, never by a manual journal.';

CREATE TABLE IF NOT EXISTS accounting.account_map (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    basis_code TEXT,
    book_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    role_code TEXT NOT NULL REFERENCES accounting.account_roles(code),
    account_code TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_account_map ON accounting.account_map (
    COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID),
    COALESCE(basis_code, ''),
    COALESCE(book_id, '00000000-0000-0000-0000-000000000000'::UUID),
    role_code
);
COMMENT ON TABLE accounting.account_map IS
    'Which account a role posts to, for every basis or one, for every book or one. The basis and book''s own row wins.';

CREATE TABLE IF NOT EXISTS accounting.posting_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    basis_code TEXT,
    line_no INTEGER NOT NULL CHECK (line_no > 0),
    role_code TEXT NOT NULL REFERENCES accounting.account_roles(code),
    side TEXT NOT NULL CHECK (side IN ('DEBIT', 'CREDIT')),
    amount_key TEXT NOT NULL CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME')),
    cause TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_posting_rules ON accounting.posting_rules (
    COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID),
    event_type,
    COALESCE(basis_code, ''),
    line_no
);
COMMENT ON TABLE accounting.posting_rules IS
    'How an event type posts: one row per journal line. A basis''s own rows replace the shared rows for that event type. A client''s rows for an event type and basis replace the shared ones.';

-- ---------------------------------------------------------------------------
-- 3. Coverage: what the client accounts for, and what it only reports on
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.coverage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    position_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('REPORTING_ONLY', 'SHADOW', 'BOOK_OF_RECORD')),
    starts_on DATE NOT NULL,
    note TEXT,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_accounting_coverage ON accounting.coverage (book_id, basis_code, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_coverage_client ON accounting.coverage (client_id);
COMMENT ON TABLE accounting.coverage IS
    'Append-only history of what is accounted for. The latest row for a book and basis (or a position in it) is in force. REPORTING_ONLY: figures come from what is loaded; the engine leaves it alone. SHADOW: the engine keeps books to compare. BOOK_OF_RECORD: the engine''s books are the books.';

-- ---------------------------------------------------------------------------
-- 4. Events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    position_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
    version INTEGER NOT NULL DEFAULT 1,
    type_code TEXT NOT NULL,
    effective_date DATE NOT NULL,
    settle_date DATE NOT NULL,
    amount NUMERIC(20, 2) NOT NULL CHECK (amount >= 0),
    face NUMERIC(20, 2),
    currency TEXT NOT NULL DEFAULT 'USD',
    detail JSONB NOT NULL DEFAULT '{}'::JSONB,
    source_kind TEXT NOT NULL,
    source_id TEXT,
    source_label TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PROPOSED', 'ACTIVE', 'CANCELLED')),
    payload_hash TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    superseded_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_events_current
    ON accounting.events (book_id, event_key) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounting_events_book ON accounting.events (book_id, effective_date) WHERE superseded_at IS NULL;
-- recorded_at and finished_at use the wall clock, not the transaction's start, so
-- "events changed since the last run" holds even inside one transaction.
COMMENT ON TABLE accounting.events IS
    'What happened, once per book, for every basis to read. Keyed by a natural key (cf:<cash flow id>, open:<book>:<position>) so recording the same thing twice changes nothing. A change is a new version; the old one is kept with superseded_at.';

-- ---------------------------------------------------------------------------
-- 5. Runs, journals, locks, lots
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    job_run_id UUID,
    locked_through DATE,
    event_count INTEGER NOT NULL DEFAULT 0,
    entry_count INTEGER NOT NULL DEFAULT 0,
    adjustment_count INTEGER NOT NULL DEFAULT 0,
    flags JSONB NOT NULL DEFAULT '[]'::JSONB,
    skipped JSONB NOT NULL DEFAULT '[]'::JSONB,
    replaced JSONB NOT NULL DEFAULT '{}'::JSONB,
    finished_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_runs_book ON accounting.runs (book_id, basis_code, finished_at DESC);
COMMENT ON TABLE accounting.runs IS
    'The recompute log: each run of a book''s ledger, what it read, what it flagged, and what it replaced in the open days. Open-day journals a run replaces are not kept; this row says how many there were and what they came to.';

CREATE TABLE IF NOT EXISTS accounting.day_locks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    locked_through DATE NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    posted_entries INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    locked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_accounting_day_locks ON accounting.day_locks (book_id, basis_code, locked_through DESC);
COMMENT ON TABLE accounting.day_locks IS
    'Each day lock: who locked a book''s basis through which day, from which run. Append-only; the latest locked_through is in force.';

CREATE TABLE IF NOT EXISTS accounting.journal_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    entry_key TEXT NOT NULL,
    accounting_date DATE NOT NULL,
    adjusts_date DATE,
    kind TEXT NOT NULL CHECK (kind IN ('ENGINE', 'MANUAL', 'PRIOR_DAY')),
    status TEXT NOT NULL DEFAULT 'COMPUTED' CHECK (status IN ('COMPUTED', 'POSTED')),
    event_key TEXT,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    posted_at TIMESTAMPTZ,
    posted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    CHECK (adjusts_date IS NULL OR adjusts_date < accounting_date)
);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_book ON accounting.journal_entries (book_id, basis_code, accounting_date);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_status ON accounting.journal_entries (book_id, basis_code, status);
COMMENT ON TABLE accounting.journal_entries IS
    'Journal entries. COMPUTED entries sit in open days and are replaced by each run; POSTED entries are in locked days and never change.';

CREATE TABLE IF NOT EXISTS accounting.journal_lines (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entry_id UUID NOT NULL REFERENCES accounting.journal_entries(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    account_code TEXT NOT NULL,
    role_code TEXT NOT NULL DEFAULT '',
    amount NUMERIC(20, 2) NOT NULL,
    position_id UUID,
    lot_key TEXT,
    cause TEXT NOT NULL,
    UNIQUE (entry_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_accounting_lines_entry ON accounting.journal_lines (entry_id);
COMMENT ON TABLE accounting.journal_lines IS
    'Journal lines in book currency, debit positive and credit negative. The lines of an entry always add to zero.';
COMMENT ON COLUMN accounting.journal_lines.cause IS
    'Why the line moved (INTEREST_INCOME, REALIZED_GAIN, PURCHASE): daily P&L is read by cause.';

CREATE TABLE IF NOT EXISTS accounting.lots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    lot_key TEXT NOT NULL,
    position_id UUID NOT NULL,
    opened_by TEXT NOT NULL,
    trade_date DATE NOT NULL,
    original_face NUMERIC(20, 2) NOT NULL,
    original_cost NUMERIC(20, 2) NOT NULL,
    face NUMERIC(20, 2) NOT NULL,
    cost NUMERIC(20, 2) NOT NULL,
    UNIQUE (book_id, basis_code, lot_key)
);
COMMENT ON TABLE accounting.lots IS
    'Tax lots as the latest run left them, per basis: what each opened with and what is still held.';

CREATE TABLE IF NOT EXISTS accounting.lot_reliefs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    lot_key TEXT NOT NULL,
    position_id UUID NOT NULL,
    event_key TEXT NOT NULL,
    relief_date DATE NOT NULL,
    face NUMERIC(20, 2) NOT NULL,
    cost NUMERIC(20, 2) NOT NULL,
    proceeds NUMERIC(20, 2) NOT NULL,
    gain NUMERIC(20, 2) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounting_reliefs_book ON accounting.lot_reliefs (book_id, basis_code);
COMMENT ON TABLE accounting.lot_reliefs IS
    'What each sale, paydown or call took out of each lot, and the gain on it, as the latest run worked it out.';

ALTER TABLE accounting.bases ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.event_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.account_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.account_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.posting_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.day_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.lot_reliefs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA accounting FROM PUBLIC, anon, authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA accounting TO service_role;
-- The service role writes only through the functions below; it can read for support.

-- ---------------------------------------------------------------------------
-- 6. Controls the database keeps
-- ---------------------------------------------------------------------------

-- Every entry an insert touches must add to zero.
CREATE OR REPLACE FUNCTION accounting.check_entries_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_entry UUID;
BEGIN
    SELECT l.entry_id INTO v_entry
    FROM accounting.journal_lines l
    WHERE l.entry_id IN (SELECT DISTINCT n.entry_id FROM new_lines n)
    GROUP BY l.entry_id
    HAVING SUM(l.amount) <> 0
    LIMIT 1;
    IF v_entry IS NOT NULL THEN
        RAISE EXCEPTION 'Journal entry % does not balance.', v_entry USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounting_lines_balance ON accounting.journal_lines;
CREATE TRIGGER trg_accounting_lines_balance
    AFTER INSERT ON accounting.journal_lines
    REFERENCING NEW TABLE AS new_lines
    FOR EACH STATEMENT EXECUTE FUNCTION accounting.check_entries_balance();

-- A posted entry never changes or goes away. A computed one may be posted (and
-- nothing else about it changes) or replaced by a later run.
CREATE OR REPLACE FUNCTION accounting.guard_entries()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'POSTED' THEN
            RAISE EXCEPTION 'A posted journal entry cannot be removed. Book a correction in an open day.' USING ERRCODE = '42501';
        END IF;
        RETURN OLD;
    END IF;
    IF OLD.status = 'POSTED' THEN
        RAISE EXCEPTION 'A posted journal entry cannot be changed. Book a correction in an open day.' USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'POSTED'
       OR (NEW.id, NEW.client_id, NEW.book_id, NEW.basis_code, NEW.entry_key, NEW.accounting_date, NEW.adjusts_date, NEW.kind, NEW.event_key, NEW.description)
          IS DISTINCT FROM
          (OLD.id, OLD.client_id, OLD.book_id, OLD.basis_code, OLD.entry_key, OLD.accounting_date, OLD.adjusts_date, OLD.kind, OLD.event_key, OLD.description) THEN
        RAISE EXCEPTION 'A computed journal entry can only be posted; a run replaces it otherwise.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounting_entries_guard ON accounting.journal_entries;
CREATE TRIGGER trg_accounting_entries_guard
    BEFORE UPDATE OR DELETE ON accounting.journal_entries
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_entries();

CREATE OR REPLACE FUNCTION accounting.guard_lines()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Journal lines are never changed. A run replaces computed entries whole.' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.journal_entries e WHERE e.id = OLD.entry_id AND e.status = 'POSTED') THEN
        RAISE EXCEPTION 'A line of a posted journal entry cannot be removed.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounting_lines_guard ON accounting.journal_lines;
CREATE TRIGGER trg_accounting_lines_guard
    BEFORE UPDATE OR DELETE ON accounting.journal_lines
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_lines();

-- Events, locks and coverage are append-only. An event version may only be
-- marked superseded, once.
CREATE OR REPLACE FUNCTION accounting.guard_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'events'
       AND OLD.superseded_at IS NULL AND NEW.superseded_at IS NOT NULL
       AND (to_jsonb(NEW) - 'superseded_at') = (to_jsonb(OLD) - 'superseded_at') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'accounting.% is append-only.', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_accounting_events_append_only ON accounting.events;
CREATE TRIGGER trg_accounting_events_append_only
    BEFORE UPDATE OR DELETE ON accounting.events
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_append_only();
DROP TRIGGER IF EXISTS trg_accounting_day_locks_append_only ON accounting.day_locks;
CREATE TRIGGER trg_accounting_day_locks_append_only
    BEFORE UPDATE OR DELETE ON accounting.day_locks
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_append_only();
DROP TRIGGER IF EXISTS trg_accounting_coverage_append_only ON accounting.coverage;
CREATE TRIGGER trg_accounting_coverage_append_only
    BEFORE UPDATE OR DELETE ON accounting.coverage
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_append_only();

-- ---------------------------------------------------------------------------
-- 7. Who may do what
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.client_of(p_entity_id UUID)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, pg_temp
AS $$
    SELECT client_id FROM entity_instances.master_entities WHERE id = p_entity_id;
$$;

CREATE OR REPLACE FUNCTION accounting.can_read(p_book_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT ops.is_service_role() OR COALESCE(tenancy.has_entity_access(p_book_id, 'READ'), FALSE);
$$;

CREATE OR REPLACE FUNCTION accounting.can_manage(p_book_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT ops.is_service_role()
        OR (
            COALESCE(tenancy.has_entity_access(p_book_id, 'WRITE'), FALSE)
            AND COALESCE(tenancy.has_permission(accounting.client_of(p_book_id), 'accounting.manage'), FALSE)
        );
$$;

CREATE OR REPLACE FUNCTION accounting.require_service_role()
RETURNS VOID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF NOT ops.is_service_role() THEN
        RAISE EXCEPTION 'Only the accounting worker may do this.' USING ERRCODE = '42501';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION accounting.locked_through(p_book_id UUID, p_basis_code TEXT)
RETURNS DATE
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT MAX(locked_through) FROM accounting.day_locks WHERE book_id = p_book_id AND basis_code = p_basis_code;
$$;

-- The setup a client's book runs on: the client's own rows, and the shared
-- rows the client has not replaced.
CREATE OR REPLACE FUNCTION accounting.setup_for(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT jsonb_build_object(
        'bases', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'kind', b.kind, 'engineReady', b.engine_ready) ORDER BY b.kind, b.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.bases
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) b
        ), '[]'::JSONB),
        'eventTypes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label, 'level', t.level, 'effect', t.effect, 'cashflowTypes', to_jsonb(t.cashflow_types)) ORDER BY t.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.event_types
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) t
        ), '[]'::JSONB),
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.account_type, 'parent', a.parent_code, 'isControl', a.is_control) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = p_client_id) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('basis', m.basis_code, 'bookId', m.book_id, 'role', m.role_code, 'account', m.account_code))
            FROM (
                SELECT DISTINCT ON (COALESCE(basis_code, ''), book_id, role_code) * FROM accounting.account_map
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY COALESCE(basis_code, ''), book_id, role_code, client_id NULLS LAST
            ) m
        ), '[]'::JSONB),
        -- A client's rows for an event type and basis replace every shared row for that pair.
        'rules', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('eventType', r.event_type, 'basis', r.basis_code, 'lineNo', r.line_no, 'role', r.role_code, 'side', r.side, 'amountKey', r.amount_key, 'cause', r.cause) ORDER BY r.event_type, r.basis_code, r.line_no)
            FROM accounting.posting_rules r
            WHERE r.client_id = p_client_id
               OR (r.client_id IS NULL AND NOT EXISTS (
                    SELECT 1 FROM accounting.posting_rules c
                    WHERE c.client_id = p_client_id AND c.event_type = r.event_type
                      AND c.basis_code IS NOT DISTINCT FROM r.basis_code
               ))
        ), '[]'::JSONB),
        'policies', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('basis', p.basis_code, 'key', p.policy_key, 'value', p.value, 'bookId', p.book_id, 'positionId', p.position_id, 'validFrom', p.valid_from))
            FROM accounting.policies p
            WHERE p.client_id IS NULL OR p.client_id = p_client_id
        ), '[]'::JSONB),
        'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label) ORDER BY code) FROM accounting.account_roles), '[]'::JSONB)
    );
$$;

-- The coverage in force for a book: the latest row per basis and position.
CREATE OR REPLACE FUNCTION accounting.coverage_for(p_book_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'basis', c.basis_code, 'positionId', c.position_id, 'mode', c.mode, 'startsOn', c.starts_on,
        'note', c.note, 'setAt', c.set_at, 'setBy', c.set_by
    ) ORDER BY c.basis_code, c.position_id NULLS FIRST), '[]'::JSONB)
    FROM (
        SELECT DISTINCT ON (basis_code, position_id) *
        FROM accounting.coverage
        WHERE book_id = p_book_id
        ORDER BY basis_code, position_id, set_at DESC
    ) c;
$$;

-- ---------------------------------------------------------------------------
-- 8. What people call
-- ---------------------------------------------------------------------------

-- Books with coverage the caller can read, with where each basis stands.
CREATE OR REPLACE FUNCTION public.accounting_books()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
    WITH current AS (
        SELECT DISTINCT ON (book_id, basis_code) *
        FROM accounting.coverage
        WHERE position_id IS NULL
          AND client_id IN (SELECT tenancy.current_client_ids())
        ORDER BY book_id, basis_code, set_at DESC
    ),
    visible AS (
        SELECT c.* FROM current c WHERE accounting.can_read(c.book_id)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'bookId', v.book_id,
        'bookCode', e.entity_code,
        'bookName', e.entity_name,
        'clientId', v.client_id,
        'basis', v.basis_code,
        'mode', v.mode,
        'startsOn', v.starts_on,
        'lockedThrough', accounting.locked_through(v.book_id, v.basis_code),
        'positionOverrides', (SELECT COUNT(DISTINCT p.position_id) FROM accounting.coverage p WHERE p.book_id = v.book_id AND p.basis_code = v.basis_code AND p.position_id IS NOT NULL),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                      'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags))
            FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'eventsSinceRun', (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = v.book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code), '-infinity'::TIMESTAMPTZ)
        ),
        'canManage', accounting.can_manage(v.book_id)
    ) ORDER BY e.entity_name, v.basis_code), '[]'::JSONB)
    FROM visible v
    JOIN entity_instances.master_entities e ON e.id = v.book_id;
$$;

-- The bases the caller's clients can keep books on: the shared ones and their own.
CREATE OR REPLACE FUNCTION public.accounting_bases()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'kind', b.kind, 'engineReady', b.engine_ready)
                              ORDER BY b.engine_ready DESC, b.code), '[]'::JSONB)
    FROM (
        SELECT DISTINCT ON (code) *
        FROM accounting.bases
        WHERE client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())
        ORDER BY code, client_id NULLS LAST
    ) b;
$$;

-- One book and basis: setup, coverage, locks, the last run, the journal
-- between two days, balances brought forward to the first, and the lots.
CREATE OR REPLACE FUNCTION public.accounting_book(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE DEFAULT NULL,
    p_to DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
    v_from DATE := COALESCE(p_from, date_trunc('month', COALESCE(p_to, CURRENT_DATE))::DATE);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from > v_to THEN
        RAISE EXCEPTION 'The first day is after the last.' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
        'bookId', p_book_id,
        'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = p_book_id),
        'basis', p_basis_code,
        'from', v_from,
        'to', v_to,
        'setup', accounting.setup_for(v_client),
        'coverage', accounting.coverage_for(p_book_id),
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code),
        'canManage', accounting.can_manage(p_book_id),
        'locks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lockedThrough', l.locked_through, 'postedEntries', l.posted_entries, 'note', l.note,
                                                'lockedAt', l.locked_at, 'lockedBy', l.locked_by) ORDER BY l.locked_at DESC)
            FROM (SELECT * FROM accounting.day_locks WHERE book_id = p_book_id AND basis_code = p_basis_code ORDER BY locked_at DESC LIMIT 60) l
        ), '[]'::JSONB),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'lockedThrough', r.locked_through, 'events', r.event_count,
                                      'entries', r.entry_count, 'adjustments', r.adjustment_count, 'flags', r.flags, 'skipped', r.skipped, 'replaced', r.replaced)
            FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'runs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                                'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags), 'replaced', r.replaced) ORDER BY r.finished_at DESC)
            FROM (SELECT * FROM accounting.runs WHERE book_id = p_book_id AND basis_code = p_basis_code ORDER BY finished_at DESC LIMIT 20) r
        ), '[]'::JSONB),
        'eventsSinceRun', (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = p_book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code), '-infinity'::TIMESTAMPTZ)
        ),
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'amount', b.amount) ORDER BY b.account_code)
            FROM (
                SELECT l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date < v_from
                GROUP BY l.account_code
                HAVING SUM(l.amount) <> 0
            ) b
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind, 'status', e.status,
                'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount
            ) ORDER BY e.accounting_date, e.entry_key, l.line_no)
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN v_from AND v_to
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', lot_key, 'positionId', position_id, 'openedBy', opened_by, 'tradeDate', trade_date,
                                                'originalFace', original_face, 'originalCost', original_cost, 'face', face, 'cost', cost) ORDER BY position_id, trade_date, lot_key)
            FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', relief_date,
                                                'face', face, 'cost', cost, 'proceeds', proceeds, 'gain', gain) ORDER BY relief_date, id)
            FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB)
    );
END;
$$;

-- Say whether a book (or one position in it) is accounted for on a basis, and from when.
CREATE OR REPLACE FUNCTION public.accounting_set_coverage(
    p_book_id UUID,
    p_basis_code TEXT,
    p_mode TEXT,
    p_starts_on DATE,
    p_position_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_basis RECORD;
    v_current accounting.coverage;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_mode NOT IN ('REPORTING_ONLY', 'SHADOW', 'BOOK_OF_RECORD') THEN
        RAISE EXCEPTION 'Mode must be REPORTING_ONLY, SHADOW or BOOK_OF_RECORD.' USING ERRCODE = '22023';
    END IF;
    IF p_starts_on IS NULL THEN
        RAISE EXCEPTION 'Say the day accounting starts.' USING ERRCODE = '22023';
    END IF;
    IF p_position_id IS NOT NULL AND accounting.client_of(p_position_id) IS DISTINCT FROM v_client THEN
        RAISE EXCEPTION 'That position is not in this book''s client.' USING ERRCODE = '22023';
    END IF;

    SELECT b.* INTO v_basis
    FROM accounting.bases b
    WHERE b.code = p_basis_code AND (b.client_id IS NULL OR b.client_id = v_client)
    ORDER BY b.client_id NULLS LAST LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no basis %.', p_basis_code USING ERRCODE = '22023';
    END IF;
    IF p_mode <> 'REPORTING_ONLY' AND NOT v_basis.engine_ready THEN
        RAISE EXCEPTION 'The engine does not keep the % ledger yet.', v_basis.label USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_current FROM accounting.coverage
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND position_id IS NOT DISTINCT FROM p_position_id
    ORDER BY set_at DESC LIMIT 1;

    -- Once a day is locked, the start date is part of the books: moving it would
    -- change posted days.
    IF FOUND AND v_current.starts_on <> p_starts_on AND accounting.locked_through(p_book_id, p_basis_code) IS NOT NULL THEN
        RAISE EXCEPTION 'Days are locked on this book, so the start date (%) cannot move.', v_current.starts_on USING ERRCODE = '22023';
    END IF;

    INSERT INTO accounting.coverage (client_id, book_id, position_id, basis_code, mode, starts_on, note, set_by)
    VALUES (v_client, p_book_id, p_position_id, p_basis_code, p_mode, p_starts_on, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- Queue a run of a book's ledger (every basis it keeps, or one).
CREATE OR REPLACE FUNCTION public.accounting_request_run(p_book_id UUID, p_basis_code TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_key TEXT := 'accounting:' || p_book_id::TEXT || ':' || COALESCE(p_basis_code, '*');
    v_run UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;

    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, run_after, dedupe_key, requested_by)
    VALUES (v_client, 'accounting.process',
            jsonb_strip_nulls(jsonb_build_object('bookId', p_book_id, 'basis', p_basis_code)),
            3, NOW(), v_key, auth.uid())
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
    RETURNING id INTO v_run;

    IF v_run IS NULL THEN
        SELECT id INTO v_run FROM ops.job_runs WHERE dedupe_key = v_key AND status IN ('QUEUED', 'RUNNING');
    END IF;
    RETURN v_run;
END;
$$;

-- Lock a book's basis through a day: its computed journals become posted.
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
    v_run accounting.runs;
    v_blocking INTEGER;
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

    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Run the books before locking a day.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RAISE EXCEPTION 'Events have changed since the last run. Run the books, then lock.' USING ERRCODE = '22023';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE');
    IF v_blocking > 0 THEN
        RAISE EXCEPTION 'The last run left % event(s) unposted (no account, no rule, or not in balance). Fix them before locking.', v_blocking USING ERRCODE = '22023';
    END IF;

    UPDATE accounting.journal_entries
    SET status = 'POSTED', posted_at = NOW(), posted_by = auth.uid()
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND accounting_date <= p_through;
    GET DIAGNOSTICS v_posted = ROW_COUNT;

    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through, run_id, posted_entries, note, locked_by)
    VALUES (v_client, p_book_id, p_basis_code, p_through, v_run.id, v_posted, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());

    RETURN jsonb_build_object('lockedThrough', p_through, 'postedEntries', v_posted, 'previous', v_locked);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. What the worker calls
-- ---------------------------------------------------------------------------

-- Books and bases the engine keeps for a client (or every client).
CREATE OR REPLACE FUNCTION public.accounting_engine_books(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.require_service_role();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('clientId', c.client_id, 'bookId', c.book_id, 'basis', c.basis_code, 'mode', c.mode, 'startsOn', c.starts_on)
                         ORDER BY c.client_id, c.book_id, c.basis_code)
        FROM (
            SELECT DISTINCT ON (book_id, basis_code) *
            FROM accounting.coverage
            WHERE position_id IS NULL AND (p_client_id IS NULL OR client_id = p_client_id)
            ORDER BY book_id, basis_code, set_at DESC
        ) c
        WHERE c.mode <> 'REPORTING_ONLY'
    ), '[]'::JSONB);
END;
$$;

-- Record events for a book. The same event recorded again changes nothing; a
-- changed one becomes a new version. For each source kind in p_complete_kinds,
-- p_events is every event of that kind, so one that is no longer there is
-- cancelled (a cash flow taken off the position).
CREATE OR REPLACE FUNCTION public.accounting_record_events(
    p_book_id UUID,
    p_events JSONB,
    p_complete_kinds TEXT[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_item JSONB;
    v_current accounting.events;
    v_hash TEXT;
    v_new UUID;
    v_inserted INTEGER := 0;
    v_changed INTEGER := 0;
    v_unchanged INTEGER := 0;
    v_cancelled INTEGER := 0;
    v_keys TEXT[] := '{}';
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));

    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_events, '[]'::JSONB)) LOOP
        v_keys := v_keys || (v_item ->> 'key');
        v_hash := md5(jsonb_build_object(
            'type', v_item ->> 'typeCode', 'position', v_item ->> 'positionId', 'effective', v_item ->> 'effectiveDate',
            'settle', v_item ->> 'settleDate', 'amount', round((v_item ->> 'amount')::NUMERIC, 2),
            'face', round((v_item ->> 'face')::NUMERIC, 2), 'currency', v_item ->> 'currency',
            'detail', COALESCE(v_item -> 'detail', '{}'::JSONB), 'status', COALESCE(v_item ->> 'status', 'ACTIVE')
        )::TEXT);

        SELECT * INTO v_current FROM accounting.events
        WHERE book_id = p_book_id AND event_key = v_item ->> 'key' AND superseded_at IS NULL;

        IF FOUND AND v_current.payload_hash = v_hash THEN
            v_unchanged := v_unchanged + 1;
            CONTINUE;
        END IF;

        IF FOUND THEN
            UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
        END IF;

        INSERT INTO accounting.events (
            client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
            currency, detail, source_kind, source_id, source_label, status, payload_hash
        ) VALUES (
            v_client, p_book_id, NULLIF(v_item ->> 'positionId', '')::UUID, v_item ->> 'key',
            CASE WHEN v_current.id IS NULL THEN 1 ELSE v_current.version + 1 END,
            v_item ->> 'typeCode', (v_item ->> 'effectiveDate')::DATE,
            COALESCE(NULLIF(v_item ->> 'settleDate', ''), v_item ->> 'effectiveDate')::DATE,
            round((v_item ->> 'amount')::NUMERIC, 2), round(NULLIF(v_item ->> 'face', '')::NUMERIC, 2),
            COALESCE(NULLIF(v_item ->> 'currency', ''), 'USD'), COALESCE(v_item -> 'detail', '{}'::JSONB),
            v_item ->> 'sourceKind', v_item ->> 'sourceId', v_item ->> 'sourceLabel',
            COALESCE(v_item ->> 'status', 'ACTIVE'), v_hash
        ) RETURNING id INTO v_new;

        IF v_current.id IS NULL THEN
            v_inserted := v_inserted + 1;
        ELSE
            v_changed := v_changed + 1;
        END IF;
        v_current := NULL;
    END LOOP;

    -- Events of a complete source kind that are no longer given are cancelled.
    FOR v_current IN
        SELECT * FROM accounting.events
        WHERE book_id = p_book_id AND superseded_at IS NULL AND status <> 'CANCELLED'
          AND source_kind = ANY (COALESCE(p_complete_kinds, '{}'))
          AND NOT (event_key = ANY (v_keys))
    LOOP
        UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
        INSERT INTO accounting.events (
            client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
            currency, detail, source_kind, source_id, source_label, status, payload_hash
        ) VALUES (
            v_current.client_id, v_current.book_id, v_current.position_id, v_current.event_key, v_current.version + 1,
            v_current.type_code, v_current.effective_date, v_current.settle_date, v_current.amount, v_current.face,
            v_current.currency, v_current.detail, v_current.source_kind, v_current.source_id, v_current.source_label,
            'CANCELLED', md5(v_current.payload_hash || ':CANCELLED')
        );
        v_cancelled := v_cancelled + 1;
    END LOOP;

    RETURN jsonb_build_object('inserted', v_inserted, 'changed', v_changed, 'unchanged', v_unchanged, 'cancelled', v_cancelled);
END;
$$;

-- Everything one run of a book's basis reads.
CREATE OR REPLACE FUNCTION public.accounting_run_inputs(p_book_id UUID, p_basis_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE := accounting.locked_through(p_book_id, p_basis_code);
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'clientId', v_client,
        'bookId', p_book_id,
        'basis', p_basis_code,
        'lockedThrough', v_locked,
        'setup', accounting.setup_for(v_client),
        'coverage', accounting.coverage_for(p_book_id),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', e.event_key, 'typeCode', e.type_code, 'bookId', e.book_id, 'positionId', e.position_id,
                'effectiveDate', e.effective_date, 'settleDate', e.settle_date, 'amount', e.amount, 'face', e.face,
                'currency', e.currency, 'lines', e.detail -> 'lines', 'lotIds', e.detail -> 'lotIds',
                'source', jsonb_build_object('kind', e.source_kind, 'id', e.source_id, 'label', e.source_label)
            ) ORDER BY e.effective_date, e.event_key)
            FROM accounting.events e
            WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.status = 'ACTIVE'
        ), '[]'::JSONB),
        'posted', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'cause', l.cause, 'amount', l.amount
            ))
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'POSTED'
        ), '[]'::JSONB)
    );
END;
$$;

-- Write a run: replace every computed journal of the book's basis, replace its
-- lots, and log the run. p_locked_through is the lock the run was computed
-- against; if a day was locked since, the run is refused and should be redone.
CREATE OR REPLACE FUNCTION public.accounting_write_run(
    p_book_id UUID,
    p_basis_code TEXT,
    p_locked_through DATE,
    p_run JSONB,
    p_job_run_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_run UUID;
    v_entry JSONB;
    v_entry_id UUID;
    v_replaced_entries INTEGER;
    v_replaced_pnl NUMERIC;
    v_entries INTEGER := 0;
    v_adjustments INTEGER := 0;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    -- What is being replaced, for the recompute log.
    SELECT COUNT(DISTINCT e.id), COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0)
    INTO v_replaced_entries, v_replaced_pnl
    FROM accounting.journal_entries e
    JOIN accounting.journal_lines l ON l.entry_id = e.id
    LEFT JOIN LATERAL (
        SELECT account_type FROM accounting.accounts x
        WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
        ORDER BY x.client_id NULLS LAST LIMIT 1
    ) a ON TRUE
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED';

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl)
    ) RETURNING id INTO v_run;

    DELETE FROM accounting.journal_entries
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED';

    FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_run -> 'entries', '[]'::JSONB)) LOOP
        IF p_locked_through IS NOT NULL AND (v_entry ->> 'accountingDate')::DATE <= p_locked_through THEN
            RAISE EXCEPTION 'An entry for % falls in a locked day.', v_entry ->> 'accountingDate' USING ERRCODE = '22023';
        END IF;
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, run_id, entry_key, accounting_date, adjusts_date, kind, event_key, description)
        VALUES (
            v_client, p_book_id, p_basis_code, v_run, v_entry ->> 'key', (v_entry ->> 'accountingDate')::DATE,
            NULLIF(v_entry ->> 'adjustsDate', '')::DATE, v_entry ->> 'kind', v_entry ->> 'eventId', COALESCE(v_entry ->> 'description', '')
        ) RETURNING id INTO v_entry_id;

        INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, role_code, amount, position_id, lot_key, cause)
        SELECT v_entry_id, l.ordinality::INTEGER, l.value ->> 'account', COALESCE(l.value ->> 'role', ''),
               round((l.value ->> 'amount')::NUMERIC, 2), NULLIF(l.value ->> 'positionId', '')::UUID,
               NULLIF(l.value ->> 'lotId', ''), l.value ->> 'cause'
        FROM jsonb_array_elements(v_entry -> 'lines') WITH ORDINALITY l;

        v_entries := v_entries + 1;
        IF v_entry ->> 'kind' = 'PRIOR_DAY' THEN
            v_adjustments := v_adjustments + 1;
        END IF;
    END LOOP;

    DELETE FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code;

    INSERT INTO accounting.lots (client_id, book_id, basis_code, run_id, lot_key, position_id, opened_by, trade_date, original_face, original_cost, face, cost)
    SELECT v_client, p_book_id, p_basis_code, v_run, l ->> 'id', (l ->> 'positionId')::UUID, l ->> 'openedBy', (l ->> 'tradeDate')::DATE,
           round((l ->> 'originalFace')::NUMERIC, 2), round((l ->> 'originalCost')::NUMERIC, 2),
           round((l ->> 'face')::NUMERIC, 2), round((l ->> 'cost')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'lots', '[]'::JSONB)) l;

    INSERT INTO accounting.lot_reliefs (client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, relief_date, face, cost, proceeds, gain)
    SELECT v_client, p_book_id, p_basis_code, v_run, r ->> 'lotId', (r ->> 'positionId')::UUID, r ->> 'eventId', (r ->> 'date')::DATE,
           round((r ->> 'face')::NUMERIC, 2), round((r ->> 'cost')::NUMERIC, 2),
           round((r ->> 'proceeds')::NUMERIC, 2), round((r ->> 'gain')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'reliefs', '[]'::JSONB)) r;

    -- runs is not append-only: the counts are filled in once the entries are written.
    UPDATE accounting.runs SET entry_count = v_entries, adjustment_count = v_adjustments WHERE id = v_run;
    RETURN v_run;
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION accounting.check_entries_balance() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.guard_entries() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.guard_lines() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.guard_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.client_of(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.can_read(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.can_manage(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.require_service_role() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.locked_through(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.setup_for(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.coverage_for(UUID) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.accounting_books() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_bases() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_set_coverage(UUID, TEXT, TEXT, DATE, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_request_run(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_lock_day(UUID, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_books() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_bases() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_set_coverage(UUID, TEXT, TEXT, DATE, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_request_run(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_lock_day(UUID, TEXT, DATE, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.accounting_engine_books(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounting_record_events(UUID, JSONB, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounting_run_inputs(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounting_write_run(UUID, TEXT, DATE, JSONB, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_engine_books(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.accounting_record_events(UUID, JSONB, TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.accounting_run_inputs(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.accounting_write_run(UUID, TEXT, DATE, JSONB, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
