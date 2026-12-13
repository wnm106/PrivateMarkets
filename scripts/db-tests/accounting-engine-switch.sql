-- The accounting engine per client: off leaves the client's books out of the watch and the daily run,
-- refuses what would post, cancels queued runs and reads as off only from when it was set (Known);
-- on queues a run; only accounting.manage may set it. Run by scripts/db-tests/accounting-engine-switch.ts,
-- which puts the shared setup in first, and the migration too when the database does not have it yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270240100000_accounting_engine_switch.sql and docs/CASH_POSTING.md.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.act_as_worker() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.event(p_client UUID, p_book UUID, p_key TEXT) RETURNS VOID LANGUAGE sql AS $f$
    INSERT INTO accounting.events (client_id, book_id, event_key, type_code, effective_date, settle_date, amount, source_kind, payload_hash)
    VALUES (p_client, p_book, p_key, 'MANUAL', DATE '2026-01-05', DATE '2026-01-05', 10, 'TEST', p_key);
$f$;
CREATE OR REPLACE FUNCTION pg_temp.books(p_client UUID) RETURNS BIGINT LANGUAGE sql AS $f$
    SELECT COUNT(*) FROM jsonb_array_elements(public.accounting_engine_books(p_client));
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_book_b UUID := gen_random_uuid();
    v_domain TEXT;
    v_before TIMESTAMPTZ;
    v_out JSONB;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AES_A', 'Engine A'), (v_b, 'AES_B', 'Engine B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'aes-admin@example.test'), (v_viewer, 'aes-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_a, v_viewer, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'AES_BOOK_' || left(v_book::TEXT, 8), v_domain, 'Engine fund A', v_a),
        (v_book_b, 'AES_BOOK_' || left(v_book_b::TEXT, 8), v_domain, 'Engine fund B', v_b);
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on) VALUES
        (v_a, v_book, 'GAAP', 'SHADOW', DATE '2026-01-01'), (v_b, v_book_b, 'GAAP', 'SHADOW', DATE '2026-01-01');

    PERFORM pg_temp.act_as_worker();
    -- Nobody has set it: on, as before.
    IF pg_temp.books(v_a) <> 1 THEN RAISE EXCEPTION 'a client never set is not on'; END IF;
    IF NOT (public.accounting_engine_state(v_a) ->> 'on')::BOOLEAN THEN RAISE EXCEPTION 'state of a client never set is not on'; END IF;
    PERFORM pg_temp.event(v_a, v_book, 'aes:1');
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts) VALUES (v_a, 'accounting.process', '{}'::JSONB, 3);

    -- A member with no accounting.manage cannot turn it off; the admin can, and must give a reason.
    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_engine(FALSE, 'Moving to the administrator', NULL, v_a); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer turned the engine off'; END IF;
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_engine(FALSE, '  ', NULL, v_a); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the engine was turned off with no reason'; END IF;

    v_before := clock_timestamp();
    v_out := public.accounting_set_engine(FALSE, 'Moving to the administrator', NULL, NULL);
    IF (v_out ->> 'cancelled')::INT <> 1 THEN RAISE EXCEPTION 'the queued run was not cancelled: %', v_out; END IF;
    v_out := public.accounting_engine(NULL, NULL);
    IF (v_out ->> 'on')::BOOLEAN OR v_out ->> 'setBy' <> 'Admin' OR jsonb_array_length(v_out -> 'history') <> 1 THEN RAISE EXCEPTION 'the engine read is wrong: %', v_out; END IF;
    -- As known before it was turned off, it was on.
    IF NOT (public.accounting_engine(NULL, v_before) ->> 'on')::BOOLEAN THEN RAISE EXCEPTION 'off reads back before it was set'; END IF;

    PERFORM pg_temp.act_as_worker();
    IF pg_temp.books(v_a) <> 0 THEN RAISE EXCEPTION 'the books of a client whose engine is off are still run'; END IF;
    IF pg_temp.books(NULL) < 1 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_engine_books(NULL)) b WHERE (b ->> 'bookId')::UUID = v_book_b) THEN
        RAISE EXCEPTION 'another client''s books were left out';
    END IF;
    IF (public.accounting_engine_state(v_a, v_before) ->> 'on')::BOOLEAN IS NOT TRUE THEN RAISE EXCEPTION 'state as known before is not on'; END IF;

    -- Nothing posts while it is off: an event, a live run, a day lock. An as-known run still writes. Another client posts.
    v_failed := FALSE;
    BEGIN PERFORM pg_temp.event(v_a, v_book, 'aes:2'); EXCEPTION WHEN object_not_in_prerequisite_state THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an event was recorded while the engine is off'; END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO accounting.runs (client_id, book_id, basis_code) VALUES (v_a, v_book, 'GAAP');
    EXCEPTION WHEN object_not_in_prerequisite_state THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a live run was written while the engine is off'; END IF;
    INSERT INTO accounting.runs (client_id, book_id, basis_code, kind, knowledge_at) VALUES (v_a, v_book, 'GAAP', 'AS_KNOWN', v_before);
    v_failed := FALSE;
    BEGIN
        INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_book, 'GAAP', DATE '2026-01-31');
    EXCEPTION WHEN object_not_in_prerequisite_state THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a day was locked while the engine is off'; END IF;
    PERFORM pg_temp.event(v_b, v_book_b, 'aes:b');

    -- The setting is append-only.
    v_failed := FALSE;
    BEGIN DELETE FROM accounting.engine_settings WHERE client_id = v_a; EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an engine setting was deleted'; END IF;

    -- On again, with cash waiting for the bank from a day: one run queued, the setting read by the run.
    PERFORM pg_temp.act_as(v_admin);
    v_out := public.accounting_set_engine(TRUE, 'Back on, cash waits for the bank', DATE '2026-02-01', NULL);
    IF (v_out ->> 'queued')::INT <> 1 THEN RAISE EXCEPTION 'turning it on queued no run: %', v_out; END IF;
    PERFORM pg_temp.act_as_worker();
    IF pg_temp.books(v_a) <> 1 THEN RAISE EXCEPTION 'books not back after turning it on'; END IF;
    IF public.accounting_engine_state(v_a) ->> 'cashWaitsForBankFrom' <> '2026-02-01' THEN RAISE EXCEPTION 'the run does not read the day cash waits from'; END IF;
    PERFORM pg_temp.event(v_a, v_book, 'aes:3');

    -- The cash rec pair's event type and rules are in the setup.
    IF (SELECT COUNT(*) FROM accounting.posting_rules WHERE event_type = 'CASH_SETTLED' AND client_id IS NULL) <> 3 THEN RAISE EXCEPTION 'CASH_SETTLED has no rules'; END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.watch_paths WHERE domain_code = 'CASH_MATCH') THEN RAISE EXCEPTION 'cash rec pairs are not watched'; END IF;

    RAISE NOTICE 'accounting engine switch: all checks passed';
END;
$$;
ROLLBACK;
