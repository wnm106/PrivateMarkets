-- The accounting engine, on or off for each client, and cash that waits for the bank.
-- docs/CASH_POSTING.md.
--
--   1. accounting.engine_settings: an append-only history, per client, of whether the engine keeps the
--      client's books, and from which day a cash flow's cash waits for the bank. The newest row set by an
--      instant is in force at that instant (Known); a client with no row is on, as before this migration.
--   2. While a client's engine is off nothing posts: accounting_engine_books leaves its books out, so the
--      watch and the daily run skip them, and a trigger refuses a live run, an event, a day lock, a close,
--      a capital event, an administrator load, an owner allocation or a GL batch for it. As-known runs
--      (reading the books as they stood) still work.
--   3. accounting_set_engine turns it on or off (accounting.manage). Off cancels the client's queued
--      accounting runs; on restarts the watch from now and queues one run of every book.
--   4. A cash rec pair becomes the event CASH_SETTLED (effect CASH_SETTLED, amounts BANK, EXPECTED and
--      DIFFERENCE). Its event type, roles, accounts, rules and watch path are in
--      supabase/seed/accounting_standard.sql.
--
-- Schema and functions only.

-- 1. The setting.
CREATE TABLE IF NOT EXISTS accounting.engine_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    is_on BOOLEAN NOT NULL,
    cash_waits_for_bank_from DATE,
    note TEXT NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_engine_settings ON accounting.engine_settings (client_id, set_at DESC);
COMMENT ON TABLE accounting.engine_settings IS
    'Append-only history of whether the accounting engine keeps a client''s books. The newest row set by an instant is in force then; no row means on. cash_waits_for_bank_from: from that day a position cash flow posts its cash to Cash awaiting bank, and an approved cash rec pair moves it to Cash on the bank''s date.';
ALTER TABLE accounting.engine_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.engine_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON accounting.engine_settings TO service_role;

CREATE OR REPLACE FUNCTION accounting.guard_engine_settings()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'accounting.engine_settings is append-only.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION accounting.guard_engine_settings() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_accounting_engine_settings_append_only ON accounting.engine_settings;
CREATE TRIGGER trg_accounting_engine_settings_append_only
    BEFORE UPDATE OR DELETE ON accounting.engine_settings
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_engine_settings();

-- The row in force for a client at an instant (now when none is given), or nothing.
CREATE OR REPLACE FUNCTION accounting.engine_setting(p_client_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS accounting.engine_settings
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT s.* FROM accounting.engine_settings s
    WHERE s.client_id = p_client_id AND s.set_at <= COALESCE(p_knowledge, clock_timestamp())
    ORDER BY s.set_at DESC, s.id DESC
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION accounting.engine_on(p_client_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE((SELECT s.is_on FROM accounting.engine_settings s
                     WHERE s.client_id = p_client_id AND s.set_at <= COALESCE(p_knowledge, clock_timestamp())
                     ORDER BY s.set_at DESC, s.id DESC LIMIT 1), TRUE);
$$;
REVOKE ALL ON FUNCTION accounting.engine_setting(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.engine_on(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- What the run needs: on or off, and from which day cash waits for the bank, as known at an instant.
CREATE OR REPLACE FUNCTION public.accounting_engine_state(p_client_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_row accounting.engine_settings;
BEGIN
    PERFORM accounting.require_service_role();
    v_row := accounting.engine_setting(p_client_id, p_knowledge);
    RETURN jsonb_build_object(
        'on', COALESCE(v_row.is_on, TRUE),
        'cashWaitsForBankFrom', CASE WHEN COALESCE(v_row.is_on, TRUE) THEN v_row.cash_waits_for_bank_from END,
        'setAt', v_row.set_at);
END;
$$;

-- 2. The engine's books leave out a client whose engine is off, so the watch and the daily run skip it.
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
        WHERE c.mode <> 'REPORTING_ONLY' AND accounting.engine_on(c.client_id)
    ), '[]'::JSONB);
END;
$$;

-- Nothing posts for a client whose engine is off. As-known runs only read how the books stood.
CREATE OR REPLACE FUNCTION accounting.refuse_when_engine_off()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF TG_TABLE_NAME = 'runs' AND COALESCE(to_jsonb(NEW) ->> 'kind', 'LIVE') <> 'LIVE' THEN
        RETURN NEW;
    END IF;
    IF NOT accounting.engine_on(NEW.client_id) THEN
        RAISE EXCEPTION 'The accounting engine is off for this client. Turn it on at Accounting > Setup > Engine before running, posting, locking or closing the books.'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION accounting.refuse_when_engine_off() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    v_table TEXT;
BEGIN
    FOREACH v_table IN ARRAY ARRAY['runs', 'events', 'day_locks', 'period_closes', 'capital_events', 'admin_loads', 'owner_allocations', 'gl_batches'] LOOP
        IF to_regclass('accounting.' || v_table) IS NOT NULL THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_engine_on ON accounting.%1$I', v_table);
            EXECUTE format('CREATE TRIGGER trg_%1$s_engine_on BEFORE INSERT ON accounting.%1$I FOR EACH ROW EXECUTE FUNCTION accounting.refuse_when_engine_off()', v_table);
        END IF;
    END LOOP;
END;
$$;

-- 3. Read and set it. The client is the one whose books are in Accounting, as accounting_setup picks it.
CREATE OR REPLACE FUNCTION accounting.engine_client(p_client_id UUID)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
BEGIN
    IF p_client_id IS NOT NULL THEN
        IF NOT ops.is_service_role() AND NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = p_client_id) THEN
            RAISE EXCEPTION 'You cannot see that client.' USING ERRCODE = '42501';
        END IF;
        RETURN p_client_id;
    END IF;
    SELECT c INTO v_client
    FROM tenancy.current_client_ids() c
    ORDER BY EXISTS (SELECT 1 FROM accounting.coverage cv WHERE cv.client_id = c) DESC, c
    LIMIT 1;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'You are not in a client.' USING ERRCODE = '42501';
    END IF;
    RETURN v_client;
END;
$$;
REVOKE ALL ON FUNCTION accounting.engine_client(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_engine(p_client_id UUID DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, ops, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.engine_client(p_client_id);
    v_at TIMESTAMPTZ := COALESCE(p_knowledge, clock_timestamp());
    v_row accounting.engine_settings;
BEGIN
    v_row := accounting.engine_setting(v_client, v_at);
    RETURN jsonb_build_object(
        'clientId', v_client,
        'clientName', (SELECT COALESCE(NULLIF(c.client_name, ''), c.client_code) FROM tenancy.clients c WHERE c.id = v_client),
        'knowledge', v_at,
        'canManage', ops.is_service_role() OR COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE),
        'on', COALESCE(v_row.is_on, TRUE),
        'everSet', v_row.id IS NOT NULL,
        'cashWaitsForBankFrom', v_row.cash_waits_for_bank_from,
        'setAt', v_row.set_at,
        'setBy', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = v_row.set_by),
        'note', v_row.note,
        'history', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'on', s.is_on, 'cashWaitsForBankFrom', s.cash_waits_for_bank_from, 'note', s.note, 'setAt', s.set_at,
                'setBy', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.set_by)) ORDER BY s.set_at DESC, s.id DESC)
            FROM accounting.engine_settings s WHERE s.client_id = v_client AND s.set_at <= v_at
        ), '[]'::JSONB),
        'books', (SELECT COUNT(DISTINCT cv.book_id) FROM accounting.coverage cv WHERE cv.client_id = v_client AND cv.position_id IS NULL AND cv.mode <> 'REPORTING_ONLY'),
        'jobs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'code', s.schedule_code, 'name', s.schedule_name, 'jobType', s.job_type, 'active', s.is_active,
                'cron', s.cron_expression, 'nextRunAt', s.next_run_at) ORDER BY s.schedule_name)
            FROM ops.job_schedules s WHERE s.client_id = v_client AND s.job_type LIKE 'accounting.%'
        ), '[]'::JSONB),
        'queued', (SELECT COUNT(*) FROM ops.job_runs r WHERE r.client_id = v_client AND r.job_type = 'accounting.process' AND r.status IN ('QUEUED', 'RUNNING')),
        'lastRun', (SELECT max(r.finished_at) FROM accounting.runs r WHERE r.client_id = v_client AND r.kind = 'LIVE')
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_set_engine(
    p_on BOOLEAN,
    p_note TEXT,
    p_cash_waits_for_bank_from DATE DEFAULT NULL,
    p_client_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, ops, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.engine_client(p_client_id);
    v_was BOOLEAN;
    v_id UUID;
    v_cancelled INTEGER := 0;
    v_queued INTEGER := 0;
BEGIN
    IF p_on IS NULL THEN
        RAISE EXCEPTION 'Say whether the engine is on or off.' USING ERRCODE = '22023';
    END IF;
    IF length(btrim(COALESCE(p_note, ''))) = 0 THEN
        RAISE EXCEPTION 'Say why the engine is turned % for this client.', CASE WHEN p_on THEN 'on' ELSE 'off' END USING ERRCODE = '22023';
    END IF;
    IF NOT ops.is_service_role() AND NOT COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission for this client.' USING ERRCODE = '42501';
    END IF;

    v_was := accounting.engine_on(v_client);
    INSERT INTO accounting.engine_settings (client_id, is_on, cash_waits_for_bank_from, note, set_by)
    VALUES (v_client, p_on, p_cash_waits_for_bank_from, left(btrim(p_note), 500), auth.uid())
    RETURNING id INTO v_id;

    IF NOT p_on THEN
        -- Runs already asked for would only be refused.
        UPDATE ops.job_runs SET status = 'CANCELLED', finished_at = NOW(),
               error_message = 'The accounting engine was turned off for this client.'
        WHERE client_id = v_client AND job_type = 'accounting.process' AND status = 'QUEUED';
        GET DIAGNOSTICS v_cancelled = ROW_COUNT;
    ELSE
        IF NOT v_was THEN
            -- The watch starts again from now; the run below catches up on what changed while it was off.
            DELETE FROM accounting.watch_cursors WHERE client_id = v_client;
        END IF;
        INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
        VALUES (v_client, 'accounting.process', jsonb_build_object('reason', 'engine turned on'), 3, 'accounting-engine-on:' || v_client::TEXT)
        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING;
        GET DIAGNOSTICS v_queued = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object('id', v_id, 'on', p_on, 'was', v_was, 'cancelled', v_cancelled, 'queued', v_queued);
END;
$$;

-- 4. A cash rec pair's event: what the bank paid, what the cash flows expected, and the difference.
ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD', 'CARRY_OUT', 'CARRY_IN', 'CASH_SETTLED'));

ALTER TABLE accounting.posting_rules DROP CONSTRAINT IF EXISTS posting_rules_amount_key_check;
ALTER TABLE accounting.posting_rules ADD CONSTRAINT posting_rules_amount_key_check
    CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL', 'AMORTIZATION', 'AMORTIZATION_RELIEVED', 'AMOUNT',
                          'BANK', 'EXPECTED', 'DIFFERENCE'));

REVOKE ALL ON FUNCTION public.accounting_engine_state(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounting_engine(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_set_engine(BOOLEAN, TEXT, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_engine_state(UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.accounting_engine(UUID, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_set_engine(BOOLEAN, TEXT, DATE, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
