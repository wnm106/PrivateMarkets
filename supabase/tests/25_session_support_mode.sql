-- Support mode for one sign-in (20261229100000_excel_support_mode): platform
-- staff choose any active client for a sign-in (the Excel sign-in, the remote
-- MCP endpoint). That starts a support session bound to the sign-in, which ends
-- after 8 hours and never reaches the staff member's other sign-ins. Support mode
-- on the web, in turn, never reaches a sign-in that chose a client.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('25_session_support_mode');

-- Staff with a password only is offered nothing and may choose nothing.
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal1', '{"session_id":"5e552000-0000-0000-0000-000000000001"}');
SELECT tests.expect_rows('Staff with a password only is offered no client',
    $$SELECT 1 FROM tenancy.session_client_choices()$$, 0);
SELECT tests.expect_error('Staff with a password only cannot choose a client',
    $$SELECT tenancy.choose_session_client('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');

-- ---------------------------------------------------------------- the Excel sign-in
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000002"}');
SELECT tests.expect_value('Staff is offered every active client, in support mode',
    $$SELECT string_agg(client_code || ':' || is_support::text, ',' ORDER BY client_code)
      FROM tenancy.session_client_choices() WHERE client_code IN ('CLIENT_A', 'CLIENT_B')$$,
    'CLIENT_A:true,CLIENT_B:true');
SELECT tests.expect_value('Staff chooses client B',
    $$SELECT tenancy.choose_session_client('bbbbbbbb-0000-0000-0000-000000000001')$$, 'bbbbbbbb-0000-0000-0000-000000000001');
SELECT tests.expect_value('The sign-in works in client B only',
    $$SELECT string_agg(c::text, ',') FROM tenancy.current_client_ids() c$$, 'bbbbbbbb-0000-0000-0000-000000000001');
SELECT tests.expect_rows('It reads client B records',
    $$SELECT 1 FROM entity_instances.master_entities WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 3);
SELECT tests.expect_rows('It reads no client A record',
    $$SELECT 1 FROM entity_instances.master_entities WHERE client_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$, 0);
SELECT tests.expect_value('It is offered the chosen client only, with when support mode ends',
    $$SELECT string_agg(client_code || ':' || is_chosen::text || ':' || (support_expires_at > now() + interval '7 hours')::text, ',')
      FROM tenancy.session_client_choices()$$,
    'CLIENT_B:true:true');
SELECT tests.expect_error('It cannot move to client A',
    $$SELECT tenancy.choose_session_client('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501');

-- ---------------------------------------------------------------- the same staff member on the web
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000003"}');
SELECT tests.expect_value('The web sign-in is not in support mode',
    $$SELECT tenancy.active_impersonation_client_id()$$, NULL);
SELECT tests.expect_ok('The web sign-in starts support mode for client A',
    $$SELECT tenancy.start_impersonation('aaaaaaaa-0000-0000-0000-000000000001', 'ticket')$$);
SELECT tests.expect_value('The web sign-in works in client A',
    $$SELECT string_agg(c::text, ',') FROM tenancy.current_client_ids() c$$, 'aaaaaaaa-0000-0000-0000-000000000001');

SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000002"}');
SELECT tests.expect_value('The Excel sign-in still works in client B',
    $$SELECT string_agg(c::text, ',') FROM tenancy.current_client_ids() c$$, 'bbbbbbbb-0000-0000-0000-000000000001');

SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000003"}');
SELECT tests.expect_ok('The web sign-in leaves support mode',
    $$SELECT tenancy.stop_impersonation()$$);
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000002"}');
SELECT tests.expect_value('Leaving it on the web does not end the Excel sign-in''s support session',
    $$SELECT string_agg(c::text, ',') FROM tenancy.current_client_ids() c$$, 'bbbbbbbb-0000-0000-0000-000000000001');

-- ---------------------------------------------------------------- it ends
SELECT tests.owner();
UPDATE tenancy.impersonation_sessions SET expires_at = now() - interval '1 minute'
WHERE session_id = '5e552000-0000-0000-0000-000000000002';
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000002"}');
SELECT tests.expect_rows('After 8 hours the Excel sign-in reaches no client',
    $$SELECT 1 FROM tenancy.current_client_ids()$$, 0);
SELECT tests.expect_rows('and reads no client B record',
    $$SELECT 1 FROM entity_instances.master_entities WHERE client_id = 'bbbbbbbb-0000-0000-0000-000000000001'$$, 0);

-- ---------------------------------------------------------------- members are not in support mode
SELECT tests.login('a0000000-0000-0000-0000-00000000000a', 'aal2', '{"session_id":"5e552000-0000-0000-0000-000000000004"}');
SELECT tests.expect_value('A member is offered their own client only',
    $$SELECT string_agg(client_code || ':' || is_support::text, ',') FROM tenancy.session_client_choices()$$, 'CLIENT_A:false');
SELECT tests.expect_error('A member cannot choose another client',
    $$SELECT tenancy.choose_session_client('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');

SELECT tests.owner();
SELECT tests.check('A support session was recorded for the Excel sign-in',
    (SELECT count(*) FROM tenancy.impersonation_sessions WHERE session_id = '5e552000-0000-0000-0000-000000000002') = 1);
SELECT tests.check('Starting it was audited',
    EXISTS (SELECT 1 FROM tenancy.audit_log WHERE table_name = 'impersonation_sessions' AND operation = 'INSERT'));
SELECT tests.done();
ROLLBACK;
