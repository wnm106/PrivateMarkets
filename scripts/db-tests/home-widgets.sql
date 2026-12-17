-- Home widgets: a person's own list, role profile templates and who may set them (docs/HOME_WIDGETS.md).
-- Run by scripts/db-tests/home-widgets.ts, which puts the migration in first when the database does
-- not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270556100000_home_widgets.sql.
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
    v_other UUID := gen_random_uuid();
    v_admin_role UUID;
    v_acct_role UUID;
    v_ctrl_role UUID;
    v_b_role UUID;
    v_json JSONB;
    v_list JSONB := '[{"id": "brief", "widget": "brief", "size": "L"}, {"id": "funds", "widget": "funds", "size": "S", "scope": "ALL", "extra": 1}]';
BEGIN
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'CLIENT_ADMIN';
    SELECT id INTO v_acct_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'FUND_ACCOUNTANT';
    SELECT id INTO v_ctrl_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'CONTROLLER';
    IF v_admin_role IS NULL OR v_acct_role IS NULL OR v_ctrl_role IS NULL THEN RAISE EXCEPTION 'the shared role profiles are missing'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'HW_A', 'Home widgets A'), (v_b, 'HW_B', 'Home widgets B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'hw-admin@example.test'), (v_acct, 'hw-acct@example.test'), (v_other, 'hw-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_acct, 'Accountant', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_a, v_acct, TRUE), (v_b, v_other, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES
        (v_a, v_admin, v_admin_role), (v_a, v_acct, v_acct_role), (v_a, v_acct, v_ctrl_role), (v_b, v_other, v_admin_role);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'HW_B_OWN', 'B only') RETURNING id INTO v_b_role;

    -- A person's own list is cleaned to the four keys and read back; NULL returns them to the default.
    PERFORM pg_temp.act_as(v_acct);
    v_json := public.home_widgets_save(v_list);
    IF jsonb_array_length(v_json -> 'widgets') <> 2 OR (v_json -> 'widgets' -> 1) ? 'extra' OR v_json -> 'widgets' -> 1 ->> 'scope' <> 'ALL' THEN
        RAISE EXCEPTION 'the saved list did not come back cleaned: %', v_json -> 'widgets';
    END IF;
    IF (v_json ->> 'can_edit_templates')::BOOLEAN THEN RAISE EXCEPTION 'an accountant may set templates'; END IF;
    v_json := public.home_widgets_save(NULL);
    IF v_json -> 'widgets' <> 'null'::JSONB THEN RAISE EXCEPTION 'reset did not clear the list'; END IF;
    RAISE NOTICE 'ok: a person saves and resets their own widgets';

    -- Bad lists are refused.
    IF pg_temp.refused($q$SELECT public.home_widgets_save('[{"id": "a", "widget": "brief", "size": "XL"}]')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a bad size was kept'; END IF;
    IF pg_temp.refused($q$SELECT public.home_widgets_save('[{"id": "a", "widget": "brief", "size": "L"}, {"id": "a", "widget": "funds", "size": "S"}]')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'two widgets with one id were kept'; END IF;
    IF pg_temp.refused($q$SELECT public.home_widgets_save('[{"id": "a", "widget": "funds", "size": "S", "scope": "x; drop"}]')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a bad scope was kept'; END IF;
    IF pg_temp.refused($q$SELECT public.home_widgets_save('{"id": "a"}')$q$) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a list that is not a list was kept'; END IF;
    RAISE NOTICE 'ok: a bad widget list is refused';

    -- Only role.manage may set or list templates.
    IF pg_temp.refused('SELECT count(*) FROM public.home_widget_templates()') IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an accountant listed templates'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_template_save(%L, %L)', v_acct_role, v_list)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an accountant set a template'; END IF;

    PERFORM pg_temp.act_as(v_admin);
    IF NOT (public.home_layout_get() ->> 'can_edit_templates')::BOOLEAN THEN RAISE EXCEPTION 'a client admin may not set templates'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.home_widget_templates() t WHERE (t ->> 'role_id')::UUID = v_acct_role) THEN RAISE EXCEPTION 'the shared profiles are not listed'; END IF;
    IF EXISTS (SELECT 1 FROM public.home_widget_templates() t WHERE (t ->> 'role_id')::UUID = v_b_role) THEN RAISE EXCEPTION 'another client''s role is listed'; END IF;
    IF pg_temp.refused(format('SELECT public.home_widget_template_save(%L, %L)', v_b_role, v_list)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a template was set for another client''s role'; END IF;
    PERFORM public.home_widget_template_save(v_acct_role, '[{"id": "funds", "widget": "funds", "size": "M"}]');
    PERFORM public.home_widget_template_save(v_ctrl_role, '[{"id": "compliance", "widget": "compliance", "size": "L"}]');
    RAISE NOTICE 'ok: only someone who manages roles sets templates, for this client''s profiles';

    -- A person with two profiles gets the template of the one listed first.
    PERFORM pg_temp.act_as(v_acct);
    v_json := public.home_layout_get();
    IF (v_json -> 'template' ->> 'role_id')::UUID IS DISTINCT FROM (
        SELECT r.id FROM tenancy.roles r WHERE r.id IN (v_acct_role, v_ctrl_role) ORDER BY r.sort_order, r.role_name, r.id LIMIT 1) THEN
        RAISE EXCEPTION 'the wrong profile''s template applied: %', v_json -> 'template';
    END IF;
    -- Their own list wins over it and the template stays beside it for a reset.
    v_json := public.home_widgets_save('[{"id": "brief", "widget": "brief", "size": "M"}]');
    IF v_json -> 'widgets' -> 0 ->> 'size' <> 'M' OR v_json -> 'template' IS NULL OR v_json -> 'template' = 'null'::JSONB THEN RAISE EXCEPTION 'own list or template lost: %', v_json; END IF;
    RAISE NOTICE 'ok: own list, then the first profile''s template';

    -- Removing a template leaves the profile on the default; another client sees none of A's.
    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.home_widget_template_save(v_acct_role, NULL);
    PERFORM public.home_widget_template_save(v_ctrl_role, NULL);
    PERFORM pg_temp.act_as(v_acct);
    IF public.home_layout_get() -> 'template' <> 'null'::JSONB THEN RAISE EXCEPTION 'a removed template still applies'; END IF;
    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.home_widget_template_save(v_admin_role, '[{"id": "funds", "widget": "funds", "size": "S"}]');
    PERFORM pg_temp.act_as(v_other);
    IF public.home_layout_get() -> 'template' <> 'null'::JSONB THEN RAISE EXCEPTION 'client B got client A''s template'; END IF;
    RAISE NOTICE 'ok: templates stay in their client';
END $$;
ROLLBACK;
