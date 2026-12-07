-- The compliance watch: a write to anything a rule reads marks the results it touches dirty, for the
-- anchors and as-of dates it reaches and no others; a run is queued per (client, rule, date) with those
-- anchors; a run that succeeds clears what was dirty before it was claimed and leaves what came later.
-- Run by scripts/db-tests/compliance-watch.ts, which puts the migration in first when the database
-- does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261219130000_compliance_dirty_scopes.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as_worker() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END;
$f$;
-- Writes are stamped k minutes after an hour ago, so each step's writes sit between its cursor and the
-- settle limit, in order.
CREATE OR REPLACE FUNCTION pg_temp.at(p_k INTEGER) RETURNS TIMESTAMPTZ LANGUAGE sql AS $f$
    SELECT now() - INTERVAL '1 hour' + p_k * INTERVAL '1 minute'
$f$;
CREATE OR REPLACE FUNCTION pg_temp.step(p_client UUID, p_k INTEGER) RETURNS VOID LANGUAGE sql AS $f$
    UPDATE compliance.watch_cursors SET cursor_at = pg_temp.at(p_k - 1) + INTERVAL '30 seconds', cursor_id = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
    WHERE client_id = p_client
$f$;
CREATE OR REPLACE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value NUMERIC, p_from DATE, p_k INTEGER) RETURNS VOID LANGUAGE sql AS $f$
    SELECT golden_master.write_value(p_entity, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = p_code),
        (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL'), p_from,
        jsonb_build_object('golden_value', p_value::TEXT, 'golden_value_numeric', p_value));
    UPDATE golden_master.entity_attribute_values SET created_at = pg_temp.at(p_k) WHERE created_at = now();
$f$;
CREATE OR REPLACE FUNCTION pg_temp.link(p_parent UUID, p_child UUID, p_code TEXT, p_from DATE, p_k INTEGER) RETURNS VOID LANGUAGE sql AS $f$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from, created_at)
    VALUES (p_parent, p_child, p_code, p_code, p_from, pg_temp.at(p_k));
$f$;
CREATE OR REPLACE FUNCTION pg_temp.dirty(p_rule UUID, p_anchor UUID, p_date DATE) RETURNS BIGINT LANGUAGE sql AS $f$
    SELECT COUNT(*) FROM compliance.dirty_scopes WHERE rule_id = p_rule AND anchor_id IS NOT DISTINCT FROM p_anchor AND as_of_date = p_date
$f$;
CREATE OR REPLACE FUNCTION pg_temp.expect(p_label TEXT, p_ok BOOLEAN, p_detail TEXT DEFAULT '') RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    IF NOT COALESCE(p_ok, FALSE) THEN RAISE EXCEPTION 'FAILED: % %', p_label, p_detail; END IF;
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_fund_a UUID := gen_random_uuid();
    v_fund_b UUID := gen_random_uuid();
    v_pos1 UUID := gen_random_uuid();
    v_pos2 UUID := gen_random_uuid();
    v_pos3 UUID := gen_random_uuid();
    v_flow UUID := gen_random_uuid();
    v_rule UUID := gen_random_uuid();
    v_ver UUID := gen_random_uuid();
    v_run UUID := gen_random_uuid();
    v_today DATE := CURRENT_DATE;
    v_out JSONB;
    v_date DATE;
    v_payload JSONB;
    v_n BIGINT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CWT_A', 'Compliance watch A');
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_fund_a, 'CWT_FA_' || left(v_fund_a::TEXT, 8), 'FUND', 'Fund A', v_a),
        (v_fund_b, 'CWT_FB_' || left(v_fund_b::TEXT, 8), 'FUND', 'Fund B', v_a),
        (v_pos1, 'CWT_P1_' || left(v_pos1::TEXT, 8), 'POSITION', 'Position 1', v_a),
        (v_pos2, 'CWT_P2_' || left(v_pos2::TEXT, 8), 'POSITION', 'Position 2', v_a),
        (v_pos3, 'CWT_P3_' || left(v_pos3::TEXT, 8), 'POSITION', 'Position 3', v_a),
        (v_flow, 'CWT_CF_' || left(v_flow::TEXT, 8), 'CASH_FLOW', 'Cash flow', v_a);
    PERFORM pg_temp.link(v_pos1, v_fund_a, 'POSITION_FUND', DATE '2024-01-01', 0);
    PERFORM pg_temp.link(v_pos2, v_fund_b, 'POSITION_FUND', DATE '2024-01-01', 0);

    -- A rule scored on funds, summing a position attribute over the fund's positions.
    INSERT INTO compliance.rules (id, rule_code, rule_name, anchor_domain_code, client_id)
    VALUES (v_rule, 'CWT_RULE_' || left(v_rule::TEXT, 8), 'Watched rule', 'FUND', v_a);
    INSERT INTO compliance.rule_versions (id, rule_id, version_number, valid_from, rule_name, base_domain_code, base_rollup_path,
                                          numerator_attribute_code, limit_direction, hard_limit_value)
    VALUES (v_ver, v_rule, 1, DATE '2020-01-01', 'Watched rule', 'POSITION',
            '[{"relationship_code": "POSITION_FUND", "direction": "UP"}]', 'FUNDED_PAR_AMOUNT', 'MAX', 1000);
    INSERT INTO compliance.rule_evaluation_runs (id, rule_id, rule_version_id, as_of_date, run_status)
    VALUES (v_run, v_rule, v_ver, v_today, 'COMPLETED');
    FOR v_date IN SELECT unnest(ARRAY[DATE '2026-01-31', DATE '2026-03-31', DATE '2026-06-30']) LOOP
        INSERT INTO compliance.rule_evaluation_results (run_id, rule_id, rule_version_id, anchor_entity_id, as_of_date, knowledge_date, status)
        SELECT v_run, v_rule, v_ver, f, v_date, now(), 'PASS' FROM unnest(ARRAY[v_fund_a, v_fund_b]) AS f;
    END LOOP;

    -- What the rule reads comes from its own definition.
    PERFORM pg_temp.act_as_worker();
    v_out := public.job_run_compliance_watch();
    PERFORM pg_temp.expect('the first look indexed the rule',
        EXISTS (SELECT 1 FROM compliance.rule_read_index WHERE rule_id = v_rule AND attribute_code = 'FUNDED_PAR_AMOUNT'), v_out::TEXT);
    PERFORM pg_temp.expect('the first look marked nothing', (SELECT COUNT(*) FROM compliance.dirty_scopes WHERE client_id = v_a) = 0, v_out::TEXT);
    PERFORM pg_temp.expect('a rule''s hop is indexed',
        EXISTS (SELECT 1 FROM compliance.rule_hop_index WHERE rule_id = v_rule AND relationship_code = 'POSITION_FUND' AND prefix = '[]'::JSONB));
    PERFORM pg_temp.expect('cursors started for the client',
        (SELECT COUNT(*) FROM compliance.watch_cursors WHERE client_id = v_a) = 2);

    -- 1. An active change: a value dated May on position 1 reaches fund A only, for the dates it can
    -- affect (June, and today), not the earlier results.
    PERFORM pg_temp.step(v_a, 1);
    PERFORM pg_temp.put(v_pos1, 'FUNDED_PAR_AMOUNT', 100, DATE '2026-05-15', 1);
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('active: fund A June is dirty', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-06-30') = 1, v_out::TEXT);
    PERFORM pg_temp.expect('active: fund A today is dirty', pg_temp.dirty(v_rule, v_fund_a, v_today) = 1, v_out::TEXT);
    PERFORM pg_temp.expect('active: fund A March is not', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-03-31') = 0);
    PERFORM pg_temp.expect('active: fund A January is not', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-01-31') = 0);
    PERFORM pg_temp.expect('active: fund B is not', (SELECT COUNT(*) FROM compliance.dirty_scopes WHERE anchor_id = v_fund_b) = 0);

    -- The same change read twice marks nothing new.
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('a change is read once', (v_out -> 'detect' ->> 'changes') IS NULL AND (v_out ->> 'changes')::INT = 0, v_out::TEXT);

    -- 2. A run is queued for each date with the anchor; nothing is queued twice.
    v_out := compliance.drain_dirty(INTERVAL '0 seconds', INTERVAL '0 seconds');
    PERFORM pg_temp.expect('two runs queued', (v_out ->> 'queued')::INT = 2, v_out::TEXT);
    SELECT payload INTO v_payload FROM ops.job_runs
    WHERE job_type = 'compliance.evaluate' AND payload ->> 'asOfDate' = '2026-06-30' AND client_id = v_a;
    PERFORM pg_temp.expect('the run names the rule, the date and the fund',
        v_payload -> 'ruleCodes' ->> 0 = (SELECT rule_code FROM compliance.rules WHERE id = v_rule)
        AND v_payload -> 'targets' -> 0 ->> 'domainCode' = 'FUND'
        AND v_payload -> 'targets' -> 0 -> 'entityIds' ->> 0 = v_fund_a::TEXT
        AND jsonb_array_length(v_payload -> 'targets' -> 0 -> 'entityIds') = 1, v_payload::TEXT);
    v_out := compliance.drain_dirty(INTERVAL '0 seconds', INTERVAL '0 seconds');
    PERFORM pg_temp.expect('claimed rows are not queued again', (v_out ->> 'queued')::INT = 0, v_out::TEXT);

    -- A change that lands while the run is claimed stays after the run succeeds; the rest clears.
    UPDATE compliance.dirty_scopes SET last_dirtied_at = clock_timestamp()
    WHERE rule_id = v_rule AND anchor_id = v_fund_a AND as_of_date = DATE '2026-06-30';
    UPDATE ops.job_runs SET status = 'SUCCEEDED' WHERE job_type = 'compliance.evaluate' AND client_id = v_a;
    v_out := compliance.drain_dirty(INTERVAL '1 hour', INTERVAL '1 hour');
    PERFORM pg_temp.expect('the run cleared what it covered', (v_out ->> 'cleared')::INT = 1, v_out::TEXT);
    PERFORM pg_temp.expect('a later change is kept and waits', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-06-30') = 1
        AND (SELECT claimed_job_id FROM compliance.dirty_scopes WHERE rule_id = v_rule AND as_of_date = DATE '2026-06-30') IS NULL, v_out::TEXT);
    -- A failed run releases its rows and counts the attempt.
    v_out := compliance.drain_dirty(INTERVAL '0 seconds', INTERVAL '0 seconds');
    PERFORM pg_temp.expect('the kept change is queued again', (v_out ->> 'queued')::INT = 1, v_out::TEXT);
    UPDATE ops.job_runs SET status = 'FAILED' WHERE job_type = 'compliance.evaluate' AND status = 'QUEUED' AND client_id = v_a;
    v_out := compliance.drain_dirty(INTERVAL '1 hour', INTERVAL '1 hour');
    PERFORM pg_temp.expect('a failed run counts an attempt',
        (SELECT attempts FROM compliance.dirty_scopes WHERE rule_id = v_rule AND as_of_date = DATE '2026-06-30') = 1, v_out::TEXT);
    DELETE FROM compliance.dirty_scopes WHERE client_id = v_a;
    DELETE FROM ops.job_runs WHERE job_type = 'compliance.evaluate' AND client_id = v_a;

    -- 3. A retroactive change: a value dated February, with the source's next value in May, can affect
    -- March but not June (May's value takes over) and not today.
    PERFORM pg_temp.step(v_a, 2);
    PERFORM pg_temp.put(v_pos1, 'FUNDED_PAR_AMOUNT', 50, DATE '2026-02-15', 2);
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('retro: March is dirty', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-03-31') = 1, v_out::TEXT);
    PERFORM pg_temp.expect('retro: June is not', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-06-30') = 0);
    PERFORM pg_temp.expect('retro: today is not', pg_temp.dirty(v_rule, v_fund_a, v_today) = 0);
    PERFORM pg_temp.expect('retro: January is not', pg_temp.dirty(v_rule, v_fund_a, DATE '2026-01-31') = 0);
    DELETE FROM compliance.dirty_scopes WHERE client_id = v_a;

    -- 4. A value no rule reads: nothing.
    PERFORM pg_temp.step(v_a, 3);
    PERFORM pg_temp.put(v_flow, 'AMOUNT', 5, DATE '2026-05-15', 3);
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('an unread attribute marks nothing', (SELECT COUNT(*) FROM compliance.dirty_scopes WHERE client_id = v_a) = 0, v_out::TEXT);

    -- 5. A new link: a position joins fund B in April. Fund B is dirty, fund A is not.
    PERFORM pg_temp.step(v_a, 4);
    PERFORM pg_temp.link(v_pos3, v_fund_b, 'POSITION_FUND', DATE '2026-04-01', 4);
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('link: fund B June is dirty', pg_temp.dirty(v_rule, v_fund_b, DATE '2026-06-30') = 1, v_out::TEXT);
    PERFORM pg_temp.expect('link: fund B March is not', pg_temp.dirty(v_rule, v_fund_b, DATE '2026-03-31') = 0);
    PERFORM pg_temp.expect('link: fund A is not', (SELECT COUNT(*) FROM compliance.dirty_scopes WHERE anchor_id = v_fund_a) = 0);
    DELETE FROM compliance.dirty_scopes WHERE client_id = v_a;

    -- 6. A write still inside the settle window is not read yet, and is not skipped later.
    PERFORM pg_temp.step(v_a, 5);
    PERFORM golden_master.write_value(v_pos2, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'FUNDED_PAR_AMOUNT'),
        (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL'), DATE '2026-06-01',
        jsonb_build_object('golden_value', '7', 'golden_value_numeric', 7));
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('a fresh write waits for the settle window', (SELECT COUNT(*) FROM compliance.dirty_scopes WHERE client_id = v_a) = 0, v_out::TEXT);
    PERFORM pg_temp.expect('the cursor stays behind it',
        (SELECT cursor_at FROM compliance.watch_cursors WHERE client_id = v_a AND feed = 'VALUES') < now());

    -- 7. The rule itself changes: every result of it is stale, for every anchor.
    UPDATE compliance.rule_versions SET numerator_attribute_code = 'AMOUNT' WHERE id = v_ver;
    v_out := compliance.detect_changes();
    PERFORM pg_temp.expect('a changed rule is reported', (v_out ->> 'rulesChanged')::INT >= 1, v_out::TEXT);
    SELECT COUNT(*) INTO v_n FROM compliance.dirty_scopes WHERE rule_id = v_rule AND anchor_id IS NULL;
    PERFORM pg_temp.expect('every date of the rule is dirty for the whole rule', v_n = 4, v_n::TEXT);
    PERFORM pg_temp.expect('the index follows the new definition',
        EXISTS (SELECT 1 FROM compliance.rule_read_index WHERE rule_id = v_rule AND attribute_code = 'AMOUNT')
        AND NOT EXISTS (SELECT 1 FROM compliance.rule_read_index WHERE rule_id = v_rule AND attribute_code = 'FUNDED_PAR_AMOUNT'));
    v_out := compliance.drain_dirty(INTERVAL '0 seconds', INTERVAL '0 seconds');
    SELECT payload INTO v_payload FROM ops.job_runs
    WHERE job_type = 'compliance.evaluate' AND payload ->> 'asOfDate' = '2026-06-30' AND client_id = v_a;
    PERFORM pg_temp.expect('a whole-rule run names the type, not the records',
        v_payload -> 'targets' -> 0 ->> 'domainCode' = 'FUND' AND NOT (v_payload -> 'targets' -> 0 ? 'entityIds'), v_payload::TEXT);

    -- 8. What the compliance page reads.
    PERFORM pg_temp.expect('the page can read what is stale',
        (SELECT COUNT(*) FROM compliance.dirty_results(ARRAY[v_rule], v_a, ARRAY[DATE '2026-06-30'])) = 1);
    RAISE NOTICE 'compliance watch: every check passed';
END;
$$;
ROLLBACK;
