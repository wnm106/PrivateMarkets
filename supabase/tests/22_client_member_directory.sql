-- The client member directory (20261125120000_client_member_directory_text):
-- a client admin lists their own client's members, with email and name, and
-- cannot list another client's. Before that migration every call failed with
-- 42804, because display_name is VARCHAR(255) and the result column is TEXT.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('22_client_member_directory');

-- ---------------------------------------------------------------- client A's admin
SELECT tests.login('a0000000-0000-0000-0000-00000000000c');
SELECT tests.expect_rows('A client admin lists their client''s three members',
    $$SELECT 1 FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001')$$, 3);
SELECT tests.expect_value('Each member comes with their email and name',
    $$SELECT string_agg(email || '=' || display_name, ',' ORDER BY email)
      FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001')$$,
    'a.admin@a.test=a.admin@a.test,a.analyst@a.test=a.analyst@a.test,a.steward@a.test=a.steward@a.test');
SELECT tests.expect_rows('No member of client B is listed',
    $$SELECT 1 FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001') WHERE email LIKE '%@b.test'$$, 0);
SELECT tests.expect_error('A client admin cannot list another client''s members',
    $$SELECT 1 FROM tenancy.client_member_directory('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');

-- ---------------------------------------------------------------- others
SELECT tests.login('b0000000-0000-0000-0000-00000000000c');
SELECT tests.expect_error('Client B''s admin cannot list client A''s members',
    $$SELECT 1 FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501');

SELECT tests.login('c0000000-0000-0000-0000-00000000000d');
SELECT tests.expect_error('Someone in no client cannot list any client''s members',
    $$SELECT 1 FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501');

-- Staff powers need a second factor (20261120100000_tenancy_hardening.sql).
SELECT tests.login('c0000000-0000-0000-0000-00000000000c');
SELECT tests.expect_error('Platform staff without a second factor cannot list a client''s members',
    $$SELECT 1 FROM tenancy.client_member_directory('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');

SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2');
SELECT tests.expect_rows('Platform staff list any client''s members',
    $$SELECT 1 FROM tenancy.client_member_directory('bbbbbbbb-0000-0000-0000-000000000001')$$, 3);

SELECT tests.anon();
SELECT tests.expect_error('A caller who is not signed in cannot call it',
    $$SELECT 1 FROM tenancy.client_member_directory('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501');

SELECT tests.done();
ROLLBACK;
