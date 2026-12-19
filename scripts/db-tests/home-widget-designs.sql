-- Home widgets designed with the assistant: who reads and changes a design, the say-so for outside
-- sources, templates, and the ask to put a design on a home (docs/HOME_WIDGETS.md, "Widgets you design").
-- Run by scripts/db-tests/home-widget-designs.ts, which puts the migration in first when the database
-- does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270730100000_home_widget_designs.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
    PERFORM set_config('tenancy.identity', '', TRUE);
    PERFORM set_config('tenancy.scope', '', TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
BEGIN
    EXECUTE p_sql;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_acct UUID := gen_random_uuid();
    v_peer UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_admin_role UUID;
    v_acct_role UUID;
    v_json JSONB;
    v_mine UUID;
    v_site UUID;
    v_tpl UUID;
    v_spec JSONB := '{"version":1,"title":"Note","display":"note","accent":"slate","style":"plain","data":{"source":"note","text":"hi"}}';
    v_web JSONB := '{"version":1,"title":"News","display":"links","accent":"slate","style":"plain","data":{"source":"website","url":"https://news.example.com/feed"}}';
BEGIN
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'CLIENT_ADMIN';
    SELECT id INTO v_acct_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'FUND_ACCOUNTANT';
    IF v_admin_role IS NULL OR v_acct_role IS NULL THEN RAISE EXCEPTION 'the shared role profiles are missing'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'HWD_A', 'Designs A'), (v_b, 'HWD_B', 'Designs B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'hwd-admin@example.test'), (v_acct, 'hwd-acct@example.test'), (v_peer, 'hwd-peer@example.test'), (v_other, 'hwd-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_acct, 'Accountant', TRUE), (v_peer, 'Peer', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_a, v_acct, TRUE), (v_a, v_peer, TRUE), (v_b, v_other, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES
        (v_a, v_admin, v_admin_role), (v_a, v_acct, v_acct_role), (v_a, v_peer, v_acct_role), (v_b, v_other, v_admin_role);

    -- A person's own design: theirs alone, with an ask to put it on their home.
    PERFORM pg_temp.act_as(v_acct);
    v_json := public.home_widget_design_save(NULL, 'My note', NULL, v_spec, NULL, FALSE, 'S');
    v_mine := (v_json ->> 'id')::UUID;
    IF v_json ->> 'kind' <> 'MINE' OR v_json ->> 'home_size' <> 'S' OR NOT (v_json ->> 'can_edit')::BOOLEAN THEN RAISE EXCEPTION 'own design came back wrong: %', v_json; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE (d ->> 'id')::UUID = v_mine) THEN RAISE EXCEPTION 'the owner cannot read their design'; END IF;
    PERFORM pg_temp.act_as(v_peer);
    IF EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE (d ->> 'id')::UUID = v_mine) THEN RAISE EXCEPTION 'a colleague reads another person''s design'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_save(%L, %L, NULL, %L)', v_mine, 'Taken', v_spec)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a colleague changed another person''s design'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_delete(%L)', v_mine)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a colleague deleted another person''s design'; END IF;
    PERFORM pg_temp.act_as(v_other);
    IF EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE (d ->> 'id')::UUID = v_mine) THEN RAISE EXCEPTION 'another client reads the design'; END IF;

    -- Saving a home list that holds the design clears the ask; the list keeps the design key on custom only.
    PERFORM pg_temp.act_as(v_acct);
    v_json := public.home_widgets_save(jsonb_build_array(
        jsonb_build_object('id', 'custom', 'widget', 'custom', 'size', 'S', 'design', v_mine),
        jsonb_build_object('id', 'brief', 'widget', 'brief', 'size', 'L', 'design', v_mine)));
    IF v_json -> 'widgets' -> 0 ->> 'design' <> v_mine::TEXT OR v_json -> 'widgets' -> 1 -> 'design' <> 'null'::JSONB THEN RAISE EXCEPTION 'design key kept wrongly: %', v_json -> 'widgets'; END IF;
    IF (SELECT home_size FROM ops.home_widget_designs WHERE id = v_mine) IS NOT NULL THEN RAISE EXCEPTION 'the ask to add it was not cleared'; END IF;
    IF pg_temp.refused($q$SELECT public.home_widgets_save('[{"id": "custom", "widget": "custom", "size": "S"}]')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a designed widget with no design was kept'; END IF;
    IF pg_temp.refused($q$SELECT public.home_widgets_save('[{"id": "custom", "widget": "custom", "size": "S", "design": "x; drop"}]')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a bad design id was kept'; END IF;

    -- The say-so: recorded when sent, kept when not, cleaned when malformed.
    v_json := public.home_widget_design_save(NULL, 'News', NULL, v_web, '[{"kind":"website","host":"news.example.com"}]'::JSONB);
    v_site := (v_json ->> 'id')::UUID;
    IF v_json -> 'allowed_sources' <> '[{"kind":"website","host":"news.example.com"}]'::JSONB OR v_json ->> 'allowed_at' IS NULL THEN RAISE EXCEPTION 'say-so not recorded: %', v_json; END IF;
    v_json := public.home_widget_design_save(v_site, 'News again', NULL, v_web);
    IF jsonb_array_length(v_json -> 'allowed_sources') <> 1 THEN RAISE EXCEPTION 'say-so lost on a change that did not send one'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_save(%L, %L, NULL, %L, %L)', v_site, 'News', v_web, '[{"kind":"website","host":"bad host/"}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a malformed say-so was kept'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_save(NULL, %L, NULL, %L)', 'Bad', '[1]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a design that is not an object was kept'; END IF;

    -- Templates: only role.manage saves one; everyone in the client reads it; no one puts it on a home as is.
    IF pg_temp.refused(format('SELECT public.home_widget_design_save(NULL, %L, NULL, %L, NULL, TRUE)', 'Tpl', v_spec)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an accountant saved a template'; END IF;
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.home_widget_design_save(NULL, 'Firm note', NULL, v_spec, NULL, TRUE);
    v_tpl := (v_json ->> 'id')::UUID;
    IF v_json ->> 'kind' <> 'CLIENT_TEMPLATE' THEN RAISE EXCEPTION 'template came back as %', v_json ->> 'kind'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_save(%L, %L, NULL, %L, NULL, FALSE, %L)', v_tpl, 'Firm note', v_spec, 'M')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a template was asked onto a home'; END IF;
    PERFORM pg_temp.act_as(v_peer);
    IF NOT EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE (d ->> 'id')::UUID = v_tpl AND NOT (d ->> 'can_edit')::BOOLEAN) THEN RAISE EXCEPTION 'a colleague cannot read the template, or may change it'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_design_delete(%L)', v_tpl)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a colleague deleted the template'; END IF;
    PERFORM pg_temp.act_as(v_other);
    IF EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE (d ->> 'id')::UUID = v_tpl) THEN RAISE EXCEPTION 'another client reads the template'; END IF;

    -- Shared built-in templates are read by everyone and changed by no one.
    IF EXISTS (SELECT 1 FROM ops.home_widget_designs WHERE client_id IS NULL) THEN
        IF NOT EXISTS (SELECT 1 FROM public.home_widget_designs() d WHERE d ->> 'kind' = 'SHARED_TEMPLATE') THEN RAISE EXCEPTION 'shared templates are not listed'; END IF;
        IF pg_temp.refused(format('SELECT public.home_widget_design_save(%L, %L, NULL, %L)', (SELECT id FROM ops.home_widget_designs WHERE client_id IS NULL LIMIT 1), 'Mine now', v_spec)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a shared template was changed'; END IF;
    END IF;

    PERFORM pg_temp.act_as(v_acct);
    IF NOT public.home_widget_design_delete(v_mine) THEN RAISE EXCEPTION 'the owner could not delete'; END IF;
    RAISE NOTICE 'ok: home widget designs';
END $$;
ROLLBACK;
