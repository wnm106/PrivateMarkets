-- Role profiles and the rights catalog (docs/ROLES.md). Run by scripts/db-tests/role-profiles.ts,
-- which puts the shared accounting setup in first, and the migration too when the database does not
-- have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270210100000_role_profiles.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
    PERFORM set_config('tenancy.identity', '', TRUE);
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
CREATE OR REPLACE FUNCTION pg_temp.holds(p_role TEXT, p_code TEXT) RETURNS BOOLEAN LANGUAGE sql AS $f$
    SELECT EXISTS (
        SELECT 1 FROM tenancy.roles r
        JOIN tenancy.role_permissions rp ON rp.role_id = r.id
        JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE r.client_id IS NULL AND r.role_code = p_role AND p.permission_code = p_code);
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_acct UUID := gen_random_uuid();
    v_acct2 UUID := gen_random_uuid();
    v_ctrl UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_good JSONB := '[{"account": "5000", "amount": 75}, {"account": "2100", "amount": -75}]'::JSONB;
    v_json JSONB;
    v_key TEXT;
    v_bad TEXT;
BEGIN
    -- The catalog: every right has an area and a label; every shared role has a kind; the rights checked
    -- in the database all exist.
    SELECT string_agg(permission_code, ', ') INTO v_bad FROM tenancy.permissions WHERE area IS NULL OR label IS NULL;
    IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'rights with no area or label: %', v_bad; END IF;
    SELECT string_agg(DISTINCT m[1], ', ') INTO v_bad
    FROM pg_proc p, regexp_matches(p.prosrc, 'has_permission\([^,]+,\s*''([a-z_.]+)''', 'g') m
    WHERE NOT EXISTS (SELECT 1 FROM tenancy.permissions x WHERE x.permission_code = m[1]);
    IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'functions check rights that do not exist: %', v_bad; END IF;
    SELECT string_agg(DISTINCT m[1], ', ') INTO v_bad
    FROM pg_policies p, regexp_matches(COALESCE(p.qual, '') || COALESCE(p.with_check, ''), 'has_permission\([^,]+,\s*''([a-z_.]+)''', 'g') m
    WHERE NOT EXISTS (SELECT 1 FROM tenancy.permissions x WHERE x.permission_code = m[1]);
    IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'policies check rights that do not exist: %', v_bad; END IF;
    IF (SELECT count(*) FROM tenancy.roles WHERE client_id IS NULL AND profile_kind = 'PROFILE') < 13 THEN RAISE EXCEPTION 'fewer than 13 shared profiles'; END IF;
    IF (SELECT profile_kind FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'WORKFLOW_SERVICE') <> 'SERVICE' THEN RAISE EXCEPTION 'the workflow service role is offered to people'; END IF;
    IF (SELECT profile_kind FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'WORKFLOW_APPROVER') <> 'ADD_ON' THEN RAISE EXCEPTION 'the workflow approver is not an add-on'; END IF;

    -- The profiles: Client Administrator keeps everything and gains the new rights; separation holds.
    IF NOT (pg_temp.holds('CLIENT_ADMIN', 'accounting.approve') AND pg_temp.holds('CLIENT_ADMIN', 'surface.manage') AND pg_temp.holds('CLIENT_ADMIN', 'accounting.manage')) THEN RAISE EXCEPTION 'Client Administrator is missing a right'; END IF;
    IF pg_temp.holds('CLIENT_ADMIN', 'kyc.sar') OR pg_temp.holds('CLIENT_ADMIN', 'kyc.pii.read') OR pg_temp.holds('CLIENT_ADMIN', 'client.manage') THEN RAISE EXCEPTION 'Client Administrator holds a right kept for compliance or staff'; END IF;
    IF pg_temp.holds('FUND_ACCOUNTANT', 'accounting.approve') OR NOT pg_temp.holds('CONTROLLER', 'accounting.approve') THEN RAISE EXCEPTION 'approval sits with the wrong accounting profile'; END IF;
    IF pg_temp.holds('DATA_STEWARD', 'compliance.manage') OR pg_temp.holds('DATA_STEWARD', 'kyc.manage') THEN RAISE EXCEPTION 'Data Steward still holds compliance or KYC rights'; END IF;
    IF NOT pg_temp.holds('COMPLIANCE', 'entity.read') OR NOT pg_temp.holds('MLRO', 'entity.read') THEN RAISE EXCEPTION 'Compliance or the MLRO cannot read records'; END IF;
    IF NOT pg_temp.holds('MLRO', 'kyc.sar') OR pg_temp.holds('COMPLIANCE', 'kyc.sar') THEN RAISE EXCEPTION 'SAR is not with the MLRO alone'; END IF;
    IF EXISTS (SELECT 1 FROM tenancy.role_permissions rp JOIN tenancy.roles r ON r.id = rp.role_id JOIN tenancy.permissions p ON p.id = rp.permission_id
               WHERE r.client_id IS NULL AND r.role_code IN ('AUDITOR', 'VIEWER') AND p.permission_code NOT IN ('entity.read', 'kyc.read')) THEN
        RAISE EXCEPTION 'a read-only profile can change something';
    END IF;

    -- A client's own role never takes a shared code; two clients may share their own codes.
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'RPF_A', 'Role profiles A'), (v_b, 'RPF_B', 'Role profiles B');
    IF pg_temp.refused(format($q$INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (%L, 'controller', 'Ours')$q$, v_a)) IS DISTINCT FROM '23505' THEN RAISE EXCEPTION 'a client role took a shared code'; END IF;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'RPF_PM', 'PM'), (v_b, 'RPF_PM', 'PM');
    IF pg_temp.refused($q$INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (NULL, 'RPF_PM', 'Shared')$q$) IS DISTINCT FROM '23505' THEN RAISE EXCEPTION 'a shared role took a client code'; END IF;
    IF pg_temp.refused(format($q$UPDATE tenancy.roles SET role_code = 'AUDITOR' WHERE client_id = %L AND role_code = 'RPF_PM'$q$, v_a)) IS DISTINCT FROM '23505' THEN RAISE EXCEPTION 'a client role was renamed to a shared code'; END IF;

    -- Maker-checker: two fund accountants and a controller. Only the controller is offered as an
    -- approver and may approve a journal.
    INSERT INTO auth.users (id, email) VALUES (v_acct, 'rpf-acct@example.test'), (v_acct2, 'rpf-acct2@example.test'), (v_ctrl, 'rpf-ctrl@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_acct, 'Accountant', TRUE), (v_acct2, 'Second accountant', TRUE), (v_ctrl, 'Controller', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_acct, TRUE), (v_a, v_acct2, TRUE), (v_a, v_ctrl, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, u.user_id, r.id FROM (VALUES (v_acct, 'FUND_ACCOUNTANT'), (v_acct2, 'FUND_ACCOUNTANT'), (v_ctrl, 'CONTROLLER')) AS u(user_id, role_code)
    JOIN tenancy.roles r ON r.role_code = u.role_code AND r.client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_book, 'RPF_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Role profiles fund', v_a);

    PERFORM pg_temp.act_as(v_acct);
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', CURRENT_DATE - 40);
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    v_json := public.accounting_workflow_approvers();
    IF NOT v_json @> jsonb_build_array(jsonb_build_object('userId', v_ctrl)) OR v_json @> jsonb_build_array(jsonb_build_object('userId', v_acct2)) THEN
        RAISE EXCEPTION 'approvers should be the controller only: %', v_json;
    END IF;
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 2, 'Accrue admin fee', v_good);
    v_key := v_json ->> 'key';
    IF v_json ->> 'status' <> 'PROPOSED' THEN RAISE EXCEPTION 'proposed: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_acct2);
    IF pg_temp.refused(format('SELECT public.accounting_decide_manual_journal(%L, %L, TRUE)', v_book, v_key)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a fund accountant approved a journal'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_close_period(%L, %L, %L, %L)', v_book, 'CASH', (date_trunc('month', CURRENT_DATE) - INTERVAL '1 day')::DATE, 'CLOSE')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a fund accountant closed a month'; END IF;
    PERFORM pg_temp.act_as(v_ctrl);
    v_json := public.accounting_decide_manual_journal(v_book, v_key, TRUE, 'Agreed to the invoice');
    IF v_json ->> 'status' <> 'ACTIVE' THEN RAISE EXCEPTION 'the controller could not approve: %', v_json; END IF;
END $$;
ROLLBACK;
