-- Value rows carry their record's client, and the read policy decides by
-- client (20261124230000_value_client_id.sql, 20261124240000_value_client_id_required.sql).
--
-- The rule is tenancy.has_entity_access. For every user, the value rows the
-- policy shows must be exactly the rows has_entity_access lets that user read:
-- with no record grants, and again once a role grant closes a record.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('21_value_reads_by_client');

SELECT tests.owner();

-- The rows the rule lets the signed-in caller read: read past row security, judged by has_entity_access.
CREATE OR REPLACE FUNCTION tests.rule_value_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = golden_master, tenancy, pg_temp AS $$
    SELECT v.id FROM golden_master.entity_attribute_values v WHERE tenancy.has_entity_access(v.entity_id, 'READ')
$$;
GRANT EXECUTE ON FUNCTION tests.rule_value_ids() TO authenticated;

-- The policy shows the caller exactly the rows the rule allows: none more, none less.
CREATE OR REPLACE FUNCTION tests.value_parity(p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    v_extra bigint;
    v_missing bigint;
    v_seen bigint;
BEGIN
    SELECT count(*) INTO v_seen FROM golden_master.entity_attribute_values;
    SELECT count(*) INTO v_extra FROM (SELECT id FROM golden_master.entity_attribute_values EXCEPT SELECT tests.rule_value_ids()) x;
    SELECT count(*) INTO v_missing FROM (SELECT tests.rule_value_ids() EXCEPT SELECT id FROM golden_master.entity_attribute_values) x;
    PERFORM tests.check(p_label || ' (' || v_seen || ' rows)', v_extra = 0 AND v_missing = 0,
        format('%s shown that the rule refuses, %s refused that the rule allows', v_extra, v_missing));
END $$;
GRANT EXECUTE ON FUNCTION tests.value_parity(text) TO authenticated;

-- ---------------------------------------------------------------- every value has its record's client
SELECT tests.expect_rows('every value row has a client',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE client_id IS NULL$$, 0);
SELECT tests.expect_rows('every value row has its record''s client',
    $$SELECT 1 FROM golden_master.entity_attribute_values v JOIN entity_instances.master_entities m ON m.id = v.entity_id
      WHERE v.client_id IS DISTINCT FROM m.client_id$$, 0);

-- The value table is partitioned by client, so a writer names the record's client
-- (20261128110000_partition_values_by_client.sql). Another client is refused.
SELECT tests.expect_error('a value naming another client than its record''s is refused',
    $$INSERT INTO golden_master.entity_attribute_values (entity_id, attribute_id, source_id, golden_value, golden_value_numeric, valid_from, valid_to, precedence_rank, client_id)
      SELECT 'aaaaaaaa-0000-0000-0000-0000000000f2', (SELECT id FROM tests.ids WHERE name = 'NAV'), (SELECT id FROM tests.ids WHERE name = 'MANUAL'),
             '222', 222, DATE '2020-01-01', DATE '9999-12-31', 100, 'bbbbbbbb-0000-0000-0000-000000000001'$$);
INSERT INTO golden_master.entity_attribute_values (entity_id, attribute_id, source_id, golden_value, golden_value_numeric, valid_from, valid_to, precedence_rank, client_id)
SELECT 'aaaaaaaa-0000-0000-0000-0000000000f2', (SELECT id FROM tests.ids WHERE name = 'NAV'), (SELECT id FROM tests.ids WHERE name = 'MANUAL'),
       '222', 222, DATE '2020-01-01', DATE '9999-12-31', 100, 'aaaaaaaa-0000-0000-0000-000000000001';
SELECT tests.expect_value('a new value is stored under its record''s client',
    $$SELECT client_id::text FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f2'$$,
    'aaaaaaaa-0000-0000-0000-000000000001');

-- ---------------------------------------------------------------- no record grants: parity for every user
SELECT tests.login('a0000000-0000-0000-0000-00000000000a');
SELECT tests.value_parity('A analyst, no grants: shown exactly what has_entity_access allows');
SELECT tests.expect_rows('A analyst reads both A values and none of B',
    $$SELECT 1 FROM golden_master.entity_attribute_values$$, 2);
SELECT tests.login('a0000000-0000-0000-0000-00000000000b');
SELECT tests.value_parity('A steward, no grants');
SELECT tests.login('a0000000-0000-0000-0000-00000000000c');
SELECT tests.value_parity('A admin, no grants');
SELECT tests.login('b0000000-0000-0000-0000-00000000000a');
SELECT tests.value_parity('B analyst, no grants');
SELECT tests.expect_rows('B analyst reads no value of client A',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE client_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$, 0);
SELECT tests.login('c0000000-0000-0000-0000-00000000000c');
SELECT tests.value_parity('platform staff, not in support mode');
SELECT tests.login('c0000000-0000-0000-0000-00000000000d');
SELECT tests.value_parity('signed in, no client');
SELECT tests.expect_rows('signed in with no client reads no value',
    $$SELECT 1 FROM golden_master.entity_attribute_values$$, 0);

-- ---------------------------------------------------------------- a role grant closes A-FUND-1 to data stewards
SELECT tests.owner();
INSERT INTO tenancy.entity_grants (client_id, entity_id, grantee_type, role_id, access_level)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-0000000000f1', 'ROLE', r.id, 'READ'
FROM tenancy.roles r WHERE r.role_code = 'DATA_STEWARD' AND r.client_id IS NULL;

SELECT tests.login('a0000000-0000-0000-0000-00000000000a');
SELECT tests.value_parity('A analyst, A-FUND-1 closed to stewards');
SELECT tests.expect_rows('A analyst no longer reads the closed fund''s value',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f1'$$, 0);
SELECT tests.expect_rows('A analyst still reads the open fund''s value',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f2'$$, 1);
SELECT tests.login('a0000000-0000-0000-0000-00000000000b');
SELECT tests.value_parity('A steward, A-FUND-1 closed to stewards');
SELECT tests.expect_rows('A steward reads the closed fund''s value through the role grant',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f1'$$, 1);
SELECT tests.login('a0000000-0000-0000-0000-00000000000c');
SELECT tests.value_parity('A admin, A-FUND-1 closed to stewards');
-- Client B uses no grants: its readers are untouched by client A's.
SELECT tests.login('b0000000-0000-0000-0000-00000000000a');
SELECT tests.value_parity('B analyst, while client A uses a grant');
SELECT tests.expect_rows('B analyst still reads both B values',
    $$SELECT 1 FROM golden_master.entity_attribute_values$$, 2);

-- ---------------------------------------------------------------- a record moved to another client takes its values
SELECT tests.owner();
UPDATE entity_instances.master_entities SET client_id = 'bbbbbbbb-0000-0000-0000-000000000001' WHERE id = 'aaaaaaaa-0000-0000-0000-0000000000f2';
SELECT tests.expect_value('a moved record''s values move with it',
    $$SELECT client_id::text FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f2'$$,
    'bbbbbbbb-0000-0000-0000-000000000001');
SELECT tests.login('a0000000-0000-0000-0000-00000000000a');
SELECT tests.expect_rows('A analyst no longer reads the moved record''s value',
    $$SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = 'aaaaaaaa-0000-0000-0000-0000000000f2'$$, 0);
SELECT tests.value_parity('A analyst after the move');

SELECT tests.owner();
SELECT tests.done();
ROLLBACK;
