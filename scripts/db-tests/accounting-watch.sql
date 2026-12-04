-- The watch: a value written on a record that feeds a book queues one run of that book, and only one;
-- a run working now holds the cursor until it finishes; the figures the engine writes, calculated
-- attributes and books the engine does not keep queue nothing. Run by scripts/db-tests/accounting-watch.ts,
-- which puts the shared setup in first, and the migrations too when the database does not have them yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261213130000_accounting_watch.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as_worker() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.link(p_parent UUID, p_child UUID, p_code TEXT) RETURNS VOID LANGUAGE sql AS $f$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    VALUES (p_parent, p_child, p_code, p_code, DATE '2024-01-01');
$f$;
-- Everything here is one transaction, so every value would carry the same created_at (now()), and the
-- cursor would order them by their random ids alone. Each write is stamped with the clock instead, as a
-- write in its own transaction would be.
CREATE OR REPLACE FUNCTION pg_temp.stamp() RETURNS VOID LANGUAGE sql AS $f$
    UPDATE golden_master.entity_attribute_values SET created_at = clock_timestamp() WHERE created_at = now();
$f$;
CREATE OR REPLACE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value NUMERIC) RETURNS VOID LANGUAGE sql AS $f$
    SELECT golden_master.write_value(p_entity, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = p_code),
        (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL'), DATE '2026-01-01',
        jsonb_build_object('golden_value', p_value::TEXT, 'golden_value_numeric', p_value));
    SELECT pg_temp.stamp();
$f$;
CREATE OR REPLACE FUNCTION pg_temp.jobs(p_book UUID, p_status TEXT DEFAULT NULL) RETURNS BIGINT LANGUAGE sql AS $f$
    SELECT COUNT(*) FROM ops.job_runs WHERE job_type = 'accounting.process' AND payload ->> 'bookId' = p_book::TEXT
      AND (p_status IS NULL OR status = p_status);
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_other_pos UUID := gen_random_uuid();
    v_flow UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_out JSONB;
    v_cursor TIMESTAMPTZ;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AWT_A', 'Watch A');
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code = 'FUND';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'AWT_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Watched fund', v_a),
        (v_other, 'AWT_OTHER_' || left(v_other::TEXT, 8), v_book_domain, 'Fund the engine does not keep', v_a),
        (v_pos, 'AWT_POS_' || left(v_pos::TEXT, 8), 'POSITION', 'Watched loan', v_a),
        (v_other_pos, 'AWT_POS_' || left(v_other_pos::TEXT, 8), 'POSITION', 'Loan in the other fund', v_a),
        (v_flow, 'AWT_CF_' || left(v_flow::TEXT, 8), 'CASH_FLOW', 'Paydown', v_a);
    PERFORM pg_temp.link(v_pos, v_book, 'POSITION_FUND');
    PERFORM pg_temp.link(v_other_pos, v_other, 'POSITION_FUND');
    PERFORM pg_temp.link(v_pos, v_flow, 'POSITION_CASHFLOW');
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on, set_at)
    VALUES (v_a, v_book, 'GAAP', 'SHADOW', DATE '2026-01-01', NOW() - INTERVAL '1 day');

    PERFORM pg_temp.act_as_worker();
    -- The first watch of a client starts its cursors and queues nothing.
    v_out := public.job_run_accounting_watch();
    IF NOT EXISTS (SELECT 1 FROM accounting.watch_cursors WHERE client_id = v_a AND domain_code = 'CASH_FLOW') THEN
        RAISE EXCEPTION 'no cursor started: %', v_out;
    END IF;
    IF pg_temp.jobs(v_book) <> 0 THEN RAISE EXCEPTION 'the first watch queued a run'; END IF;

    -- A paydown's amount, on a cash flow of a position in the book: one run of the book.
    PERFORM pg_temp.put(v_flow, 'AMOUNT', 100000);
    v_out := public.job_run_accounting_watch();
    IF pg_temp.jobs(v_book, 'QUEUED') <> 1 THEN RAISE EXCEPTION 'paydown did not queue one run: %', v_out; END IF;
    IF (SELECT payload ->> 'basis' FROM ops.job_runs WHERE job_type = 'accounting.process' AND payload ->> 'bookId' = v_book::TEXT) <> '' THEN
        RAISE EXCEPTION 'the run is not for every basis of the book';
    END IF;

    -- More changes while it waits: still one run. Nothing new: nothing queued.
    PERFORM pg_temp.put(v_pos, 'FUNDED_PAR_AMOUNT', 900000);
    v_out := public.job_run_accounting_watch();
    IF pg_temp.jobs(v_book) <> 1 THEN RAISE EXCEPTION 'a second run was queued while one waits'; END IF;
    v_out := public.job_run_accounting_watch();
    IF (v_out ->> 'changes')::INT <> 0 THEN RAISE EXCEPTION 'values read again: %', v_out; END IF;

    -- While the run works, a new change holds the cursor; once it finishes, the change queues a new run.
    UPDATE ops.job_runs SET status = 'RUNNING' WHERE job_type = 'accounting.process' AND payload ->> 'bookId' = v_book::TEXT;
    SELECT cursor_at INTO v_cursor FROM accounting.watch_cursors WHERE client_id = v_a AND domain_code = 'CASH_FLOW';
    PERFORM pg_temp.put(v_flow, 'AMOUNT', 90000);
    v_out := public.job_run_accounting_watch();
    IF (v_out ->> 'waiting')::INT <> 1 OR pg_temp.jobs(v_book) <> 1 THEN RAISE EXCEPTION 'a running book did not hold the cursor: %', v_out; END IF;
    UPDATE ops.job_runs SET status = 'SUCCEEDED' WHERE job_type = 'accounting.process' AND payload ->> 'bookId' = v_book::TEXT;
    v_out := public.job_run_accounting_watch();
    IF pg_temp.jobs(v_book, 'QUEUED') <> 1 THEN RAISE EXCEPTION 'the held change did not queue a run once the first finished: %', v_out; END IF;
    UPDATE ops.job_runs SET status = 'SUCCEEDED' WHERE job_type = 'accounting.process' AND payload ->> 'bookId' = v_book::TEXT;

    -- The engine's own figures, and a book the engine does not keep: nothing.
    PERFORM golden_master.write_derived_slices(v_pos, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'ACCT_GAAP_FUNDED_PAR'),
        '[{"valid_from": "2026-01-01", "valid_to": "9999-12-31", "value": 900000}]'::JSONB, 'ACCOUNTING');
    PERFORM pg_temp.stamp();
    PERFORM pg_temp.put(v_other_pos, 'FUNDED_PAR_AMOUNT', 5);
    v_out := public.job_run_accounting_watch();
    IF pg_temp.jobs(v_book, 'QUEUED') <> 0 OR pg_temp.jobs(v_other) <> 0 THEN
        RAISE EXCEPTION 'the engine''s figures or a book it does not keep queued a run: %', v_out;
    END IF;

    RAISE NOTICE 'accounting watch: all checks passed';
END $$;
ROLLBACK;
