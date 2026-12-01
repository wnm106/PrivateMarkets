-- One surface, tool, workflow or entity type switched on or off for a curated
-- client (20261201100000_client_feature_switches). Only staff switch; a full-catalog
-- client has nothing to switch; a choice survives the client's modules being saved
-- again, and going back to the full catalog clears it.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('23_client_feature_switches');

-- ---------------------------------------------------------------- who may switch
SELECT tests.login('a0000000-0000-0000-0000-00000000000c');
SELECT tests.expect_error('A client admin cannot switch a feature',
    $$SELECT tenancy.set_client_feature('aaaaaaaa-0000-0000-0000-000000000001', 'tool', '/quality', TRUE)$$, '42501');
SELECT tests.expect_error('A client admin cannot read another client''s features',
    $$SELECT tenancy.client_features('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');
SELECT tests.expect_value('A client admin reads their own client''s features, and may not change them',
    $$SELECT (f ->> 'curated') || '/' || (f ->> 'can_edit') FROM tenancy.client_features('aaaaaaaa-0000-0000-0000-000000000001') f$$, 'false/false');

SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2');
SELECT tests.expect_error('A full-catalog client has nothing to switch',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'tool', '/quality', TRUE)$$, '22023');
SELECT tests.expect_error('An unknown kind is refused',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'page', '/quality', TRUE)$$, '22023');

-- ---------------------------------------------------------------- switches on a curated client
SELECT tests.expect_ok('Staff make client B curated with the Documents module',
    $$SELECT tenancy.set_client_modules('bbbbbbbb-0000-0000-0000-000000000001', TRUE, ARRAY['documents'])$$);
SELECT tests.expect_ok('Staff switch on a surface no module carries',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'surface', 'clo', TRUE)$$);
SELECT tests.expect_ok('Staff switch on Data Quality',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'tool', '/quality', TRUE)$$);
SELECT tests.expect_ok('Staff switch off a tool its module gives it',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'tool', '/documents', FALSE)$$);
SELECT tests.expect_value('The grants are the module, plus what was switched on, less what was switched off',
    $$SELECT string_agg(kind || ':' || code, ',' ORDER BY kind, code) FROM tenancy.client_module_grants
      WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 'surface:clo,tool:/quality');

SELECT tests.expect_ok('Staff save client B''s modules again, adding the Assistant',
    $$SELECT tenancy.set_client_modules('bbbbbbbb-0000-0000-0000-000000000001', TRUE, ARRAY['documents', 'assistant'])$$);
SELECT tests.expect_value('Saving modules keeps each single choice',
    $$SELECT string_agg(kind || ':' || code, ',' ORDER BY kind, code) FROM tenancy.client_module_grants
      WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 'surface:clo,tool:/assistant,tool:/quality');
SELECT tests.expect_value('The switches read the client as curated, with three choices',
    $$SELECT (f ->> 'curated') || '/' || jsonb_array_length(f -> 'choices') || '/' || (f ->> 'can_edit')
      FROM tenancy.client_features('bbbbbbbb-0000-0000-0000-000000000001') f$$, 'true/3/true');

SELECT tests.expect_ok('Staff switch the tool back on',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'tool', '/documents', TRUE)$$);
SELECT tests.expect_rows('A tool switched back on is granted again',
    $$SELECT 1 FROM tenancy.client_module_grants
      WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001' AND kind = 'tool' AND code = '/documents'$$, 1);

SELECT tests.expect_ok('Staff put client B back on the full catalog',
    $$SELECT tenancy.set_client_modules('bbbbbbbb-0000-0000-0000-000000000001', FALSE, ARRAY[]::text[])$$);
SELECT tests.expect_rows('The full catalog clears every single choice',
    $$SELECT 1 FROM tenancy.client_feature_choices WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 0);
SELECT tests.expect_rows('and every grant',
    $$SELECT 1 FROM tenancy.client_module_grants WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 0);

SELECT tests.anon();
SELECT tests.expect_denied('A signed-out caller switches nothing',
    $$SELECT tenancy.set_client_feature('bbbbbbbb-0000-0000-0000-000000000001', 'tool', '/quality', TRUE)$$);

SELECT tests.done();
ROLLBACK;
