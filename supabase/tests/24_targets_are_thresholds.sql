-- Every target is a threshold row on the record (20261218100000_targets_are_thresholds_only).
-- A record with no row is not scored, whatever the rule's own numbers say; a
-- rule builder preview still scores it against them; a row names its record.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('24_targets_are_thresholds');

SELECT tests.owner();
CREATE TEMP TABLE nav_rule ON COMMIT DROP AS
SELECT id FROM compliance.rules WHERE rule_code = 'FUND_FAMILY_NAV_CAP';
SELECT tests.check('fixture has the shared NAV rule', (SELECT count(*) FROM nav_rule) = 1);

-- B-FUND-1 has its own row (hard 1000). A-FUND-2 has none.
SELECT tests.expect_value('A record''s own row is its limit',
    $$SELECT hard_limit::text || '/' || applies::text || '/' || source
      FROM compliance.resolve_threshold((SELECT id FROM nav_rule), 'bbbbbbbb-0000-0000-0000-0000000000f1', NULL, NULL, DATE '2026-09-30', 5, 10)$$,
    '1000/true/THRESHOLD');
SELECT tests.expect_value('A record with no row is not scored, and the rule''s numbers are not read',
    $$SELECT COALESCE(hard_limit::text, 'null') || '/' || applies::text || '/' || source
      FROM compliance.resolve_threshold((SELECT id FROM nav_rule), 'aaaaaaaa-0000-0000-0000-0000000000f2', NULL, NULL, DATE '2026-09-30', 5, 10)$$,
    '10/false/NONE');
SELECT set_config('compliance.rule_preview', 'on', TRUE);
SELECT tests.expect_value('A rule builder preview scores a record with no row against the preview limit',
    $$SELECT hard_limit::text || '/' || applies::text || '/' || source
      FROM compliance.resolve_threshold((SELECT id FROM nav_rule), 'aaaaaaaa-0000-0000-0000-0000000000f2', NULL, NULL, DATE '2026-09-30', 5, 10)$$,
    '10/true/PREVIEW');
SELECT set_config('compliance.rule_preview', '', TRUE);

-- Scoring the rule writes results only for records with a row, against that row.
CREATE TEMP TABLE nav_run ON COMMIT DROP AS
SELECT compliance.evaluate_rule('FUND_FAMILY_NAV_CAP', DATE '2026-09-30', now(), NULL, NULL, NULL, NULL) AS run_id;
SELECT tests.expect_rows('No result for a record without a row',
    $$SELECT 1 FROM compliance.rule_evaluation_results r
      WHERE r.run_id = (SELECT run_id FROM nav_run)
        AND NOT EXISTS (SELECT 1 FROM compliance.rule_thresholds t WHERE t.rule_id = r.rule_id AND t.entity_id = r.anchor_entity_id)$$, 0);
SELECT tests.expect_value('B-FUND-1 is scored against its own row',
    $$SELECT r.hard_limit_value::text || '/' || (r.detail ->> 'limit_source')
      FROM compliance.rule_evaluation_results r
      WHERE r.run_id = (SELECT run_id FROM nav_run) AND r.anchor_entity_id = 'bbbbbbbb-0000-0000-0000-0000000000f1'$$,
    '1000/THRESHOLD');

-- A target names its record: there is no rule-wide row.
SELECT tests.expect_error('A rule-wide row is refused',
    $$INSERT INTO compliance.rule_thresholds (rule_id, entity_id, hard_limit_value) VALUES ((SELECT id FROM nav_rule), NULL, 5)$$, '23514');

SELECT tests.done();
ROLLBACK;
