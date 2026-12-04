-- The books' figures on each position: written by each live run for the day each belongs to, only
-- where they differ from the values on file, as a new version a read at an earlier Known does not
-- see, and never by an as-known run. Run by scripts/db-tests/accounting-position-figures.ts, which
-- puts the shared setup in first, and the migrations too when the database does not have them yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261213120000_accounting_position_figures.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as_worker() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.entry(p_key TEXT, p_day DATE, p_adjusts DATE, p_kind TEXT, p_lines JSONB) RETURNS JSONB LANGUAGE sql AS $f$
    SELECT jsonb_build_object('key', p_key, 'accountingDate', p_day, 'adjustsDate', p_adjusts, 'kind', p_kind, 'description', p_key, 'lines', p_lines);
$f$;
CREATE OR REPLACE FUNCTION pg_temp.line(p_account TEXT, p_role TEXT, p_amount NUMERIC, p_pos UUID) RETURNS JSONB LANGUAGE sql AS $f$
    SELECT jsonb_build_object('account', p_account, 'role', p_role, 'amount', p_amount, 'positionId', p_pos, 'cause', p_role);
$f$;
-- The open slices of one figure, as "from..to=value" in order.
CREATE OR REPLACE FUNCTION pg_temp.figure(p_pos UUID, p_measure TEXT, p_at TIMESTAMPTZ DEFAULT NULL) RETURNS TEXT LANGUAGE sql AS $f$
    SELECT string_agg(eav.valid_from || '..' || eav.valid_to || '=' || COALESCE(eav.golden_value_numeric::TEXT, eav.golden_value), ' ' ORDER BY eav.valid_from)
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register a ON a.id = eav.attribute_id AND a.attribute_code = 'ACCT_GAAP_' || p_measure
    JOIN entity_instances.source_registry s ON s.id = eav.source_id AND s.source_code = 'ACCOUNTING'
    WHERE eav.entity_id = p_pos
      AND CASE WHEN p_at IS NULL THEN eav.system_to = golden_master.open_system_to()
               ELSE eav.system_from <= p_at AND eav.system_to > p_at END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.rows_of(p_pos UUID) RETURNS BIGINT LANGUAGE sql AS $f$
    SELECT COUNT(*) FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry s ON s.id = eav.source_id AND s.source_code = 'ACCOUNTING'
    WHERE eav.entity_id = p_pos;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_entries JSONB;
    v_moves JSONB;
    v_rows BIGINT;
    v_before TIMESTAMPTZ;
    v_got TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'APF_A', 'Position figures A');
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'APF_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Figures test fund', v_a),
        (v_pos, 'APF_POS_' || left(v_pos::TEXT, 8), 'POSITION', 'Figures test loan', v_a);
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on, set_at)
    VALUES (v_a, v_book, 'GAAP', 'SHADOW', DATE '2026-01-01', TIMESTAMPTZ '2026-01-01 00:00:00+00');

    IF NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'ACCT_GAAP_FUNDED_PAR' AND domain_code = 'POSITION'
                   AND metadata ->> 'accounting_measure' = 'FUNDED_PAR' AND NOT is_editable) THEN
        RAISE EXCEPTION 'GAAP figures not registered on POSITION';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'ACCT_CASH_COST') THEN
        RAISE EXCEPTION 'cash figures not registered';
    END IF;

    -- Bought 1,000 face for 950 on 2 January; 10 of interest accrued on 10 January.
    v_entries := jsonb_build_array(
        pg_temp.entry('buy', DATE '2026-01-02', NULL, 'ENGINE', jsonb_build_array(
            pg_temp.line('1100', 'INVESTMENT_COST', 950, v_pos), pg_temp.line('1000', 'CASH', -950, v_pos))),
        pg_temp.entry('acc', DATE '2026-01-10', NULL, 'ENGINE', jsonb_build_array(
            pg_temp.line('1200', 'INTEREST_RECEIVABLE', 10, v_pos), pg_temp.line('4000', 'INTEREST_INCOME', -10, v_pos))));
    v_moves := jsonb_build_array(jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'buy', 'date', '2026-01-02', 'face', 1000, 'cost', 950, 'cause', 'PURCHASE'));
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object('entries', v_entries, 'faceMoves', v_moves));

    v_got := pg_temp.figure(v_pos, 'COST');
    IF v_got IS DISTINCT FROM '2026-01-02..9999-12-31=950.00' THEN RAISE EXCEPTION 'cost: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'ACCRUED_INTEREST');
    IF v_got IS DISTINCT FROM '2026-01-10..9999-12-31=10.00' THEN RAISE EXCEPTION 'accrued interest: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'FUNDED_PAR');
    IF v_got IS DISTINCT FROM '2026-01-02..9999-12-31=1000.00' THEN RAISE EXCEPTION 'funded par: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'UNAMORTIZED_DISCOUNT');
    IF v_got IS DISTINCT FROM '2026-01-02..9999-12-31=50.00' THEN RAISE EXCEPTION 'discount: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'MODE');
    IF v_got IS DISTINCT FROM '2026-01-01..9999-12-31=SHADOW' THEN RAISE EXCEPTION 'mode: %', v_got; END IF;
    IF pg_temp.figure(v_pos, 'REALIZED_GAIN') IS NOT NULL THEN RAISE EXCEPTION 'a gain written with nothing realized'; END IF;

    -- The same books again: nothing written.
    v_rows := pg_temp.rows_of(v_pos);
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object('entries', v_entries, 'faceMoves', v_moves));
    IF pg_temp.rows_of(v_pos) <> v_rows THEN RAISE EXCEPTION 'an unchanged run wrote % rows', pg_temp.rows_of(v_pos) - v_rows; END IF;
    IF accounting.write_position_figures(v_book, 'GAAP') <> 0 THEN RAISE EXCEPTION 'unchanged figures written again'; END IF;

    -- A paydown of 100 face on 20 January, learnt on 1 February after January was locked: a prior-day
    -- adjustment booked on 1 February. Each figure moves on 20 January, the day it belongs to.
    v_before := clock_timestamp();
    PERFORM pg_sleep(0.01);
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'entries', v_entries || jsonb_build_array(pg_temp.entry('pd', DATE '2026-02-01', DATE '2026-01-20', 'PRIOR_DAY', jsonb_build_array(
            pg_temp.line('1000', 'CASH', 100, v_pos), pg_temp.line('1100', 'INVESTMENT_COST', -95, v_pos), pg_temp.line('4500', 'REALIZED_GAIN', -5, v_pos)))),
        'faceMoves', v_moves || jsonb_build_array(jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'pd', 'date', '2026-01-20', 'face', -100, 'cost', -95, 'cause', 'PAYDOWN'))));

    v_got := pg_temp.figure(v_pos, 'COST');
    IF v_got IS DISTINCT FROM '2026-01-02..2026-01-19=950.00 2026-01-20..9999-12-31=855.00' THEN RAISE EXCEPTION 'cost after the paydown: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'FUNDED_PAR');
    IF v_got IS DISTINCT FROM '2026-01-02..2026-01-19=1000.00 2026-01-20..9999-12-31=900.00' THEN RAISE EXCEPTION 'funded par after the paydown: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'REALIZED_GAIN');
    IF v_got IS DISTINCT FROM '2026-01-20..9999-12-31=5.00' THEN RAISE EXCEPTION 'realized gain: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'ACCRUED_INTEREST');
    IF v_got IS DISTINCT FROM '2026-01-10..9999-12-31=10.00' THEN RAISE EXCEPTION 'accrued interest moved: %', v_got; END IF;
    -- As known before the paydown was booked, the figures are as they were.
    v_got := pg_temp.figure(v_pos, 'FUNDED_PAR', v_before);
    IF v_got IS DISTINCT FROM '2026-01-02..9999-12-31=1000.00' THEN RAISE EXCEPTION 'funded par as known before the paydown: %', v_got; END IF;

    -- The purchase corrected to 5 January: the figures start then, and 2 to 4 January have none.
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'entries', jsonb_build_array(
            pg_temp.entry('buy', DATE '2026-01-05', NULL, 'ENGINE', jsonb_build_array(
                pg_temp.line('1100', 'INVESTMENT_COST', 950, v_pos), pg_temp.line('1000', 'CASH', -950, v_pos))),
            pg_temp.entry('acc', DATE '2026-01-10', NULL, 'ENGINE', jsonb_build_array(
                pg_temp.line('1200', 'INTEREST_RECEIVABLE', 10, v_pos), pg_temp.line('4000', 'INTEREST_INCOME', -10, v_pos))),
            pg_temp.entry('pd', DATE '2026-02-01', DATE '2026-01-20', 'PRIOR_DAY', jsonb_build_array(
                pg_temp.line('1000', 'CASH', 100, v_pos), pg_temp.line('1100', 'INVESTMENT_COST', -95, v_pos), pg_temp.line('4500', 'REALIZED_GAIN', -5, v_pos)))),
        'faceMoves', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'buy', 'date', '2026-01-05', 'face', 1000, 'cost', 950, 'cause', 'PURCHASE'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'pd', 'date', '2026-01-20', 'face', -100, 'cost', -95, 'cause', 'PAYDOWN'))));
    v_got := pg_temp.figure(v_pos, 'COST');
    IF v_got IS DISTINCT FROM '2026-01-05..2026-01-19=950.00 2026-01-20..9999-12-31=855.00' THEN RAISE EXCEPTION 'cost after the purchase moved: %', v_got; END IF;
    v_got := pg_temp.figure(v_pos, 'ACCRUED_INTEREST');
    IF v_got IS DISTINCT FROM '2026-01-10..9999-12-31=10.00' THEN RAISE EXCEPTION 'accrued interest rewritten when it had not moved: %', v_got; END IF;

    -- The books as known before then write no figures.
    v_rows := pg_temp.rows_of(v_pos);
    PERFORM public.accounting_write_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-01-31 12:00:00+00', NULL, jsonb_build_object(
        'entries', jsonb_build_array(pg_temp.entry('buy', DATE '2026-01-02', NULL, 'ENGINE', jsonb_build_array(
            pg_temp.line('1100', 'INVESTMENT_COST', 1, v_pos), pg_temp.line('1000', 'CASH', -1, v_pos))))));
    IF pg_temp.rows_of(v_pos) <> v_rows THEN RAISE EXCEPTION 'an as-known run wrote figures'; END IF;

    RAISE NOTICE 'accounting position figures: all checks passed';
END $$;
ROLLBACK;
