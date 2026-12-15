-- Investor KYC screening (20270450130000_kyc_screening.sql): a provider's
-- result recorded once, a hit compared field by field without giving our
-- restricted values away, the approvals the policy asks for, and a decision
-- that sets the result's outcome and lifts or keeps the hold.
-- Run by scripts/db-tests/kyc-screening.ts. Everything is rolled back.
BEGIN;

DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_steward UUID := gen_random_uuid();
    v_src UUID := (SELECT id FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1);
    v_inv UUID;
    v_party UUID;
    v_role UUID;
    v_rec JSONB;
    v_again JSONB;
    v_hit UUID;
    v_cmp JSONB;
    v_all JSONB;
    v_out JSONB;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'KYC_SCREEN_TEST', 'KYC screening test');
    INSERT INTO kyc.policies (client_id) VALUES (v_client);

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('SCR-INV', 'INVESTOR', 'Northgate Family Trust', v_client, TRUE) RETURNING id INTO v_inv;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('SCR-PARTY', 'KYC_PARTY', 'Ivan Petrov', v_client, TRUE) RETURNING id INTO v_party;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('SCR-ROLE', 'KYC_PARTY_ROLE', 'Ivan Petrov · Controller', v_client, TRUE) RETURNING id INTO v_role;
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, system_from)
    SELECT p, c, rt.relationship_name, rt.relationship_code, TRUE, DATE '2020-01-01', DATE '9999-12-31', TIMESTAMPTZ '2020-01-01'
    FROM (VALUES (v_role, v_inv, 'KYCROLE_INVESTOR'), (v_role, v_party, 'KYCROLE_PARTY')) AS x(p, c, code)
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = x.code;
    PERFORM golden_master.write_value(v_role, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCROLE_TYPE'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', 'CONTROLLER'));
    PERFORM golden_master.write_value(v_party, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_LEGAL_NAME'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', 'Ivan Sergeyevich Petrov'));
    PERFORM golden_master.write_value(v_party, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_BIRTH_DATE'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', '1961-03-11', 'golden_value_date', DATE '1961-03-11'));
    PERFORM golden_master.write_value(v_party, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_NATIONALITY'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', 'RU'));
    PERFORM golden_master.write_value(v_party, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_RESIDENCE'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', 'CY'));

    -- A result comes in with two hits: sanctions and PEP.
    v_rec := public.kyc_record_screening(jsonb_build_object(
        'subjectId', v_party, 'subjectKind', 'PARTY', 'subjectName', 'Ivan Petrov', 'provider', 'world_check', 'providerRef', 'WC-1',
        'kind', 'monitoring', 'runAt', '2026-11-29T08:00:00Z', 'lists', jsonb_build_array('SANCTIONS', 'PEP'),
        'hits', jsonb_build_array(
            jsonb_build_object('matchedName', 'PETROV, Ivan Sergeyevich', 'listType', 'sanctions', 'listSource', 'OFAC SDN', 'score', 92,
                               'matchedOn', jsonb_build_array('Name', 'Date of birth'), 'born', '1961-03-11', 'nationalities', jsonb_build_array('RU'), 'residence', 'RU',
                               'otherNames', jsonb_build_array('Ivan Petroff'), 'programme', 'UKRAINE-EO13661'),
            jsonb_build_object('matchedName', 'Ivan Petrov', 'listType', 'PEP', 'listSource', 'World-Check PEP', 'score', 60, 'born', '1975'))));
    IF jsonb_array_length(v_rec -> 'hitIds') <> 2 OR (v_rec ->> 'already')::boolean THEN RAISE EXCEPTION 'expected two new hits, got %', v_rec; END IF;
    IF kyc.value_of((v_rec ->> 'resultId')::uuid, 'SCREEN_OUTCOME', CURRENT_DATE, NOW()) <> 'POTENTIAL_MATCH' THEN RAISE EXCEPTION 'a result with hits is a potential match'; END IF;
    RAISE NOTICE 'ok: a result with hits is recorded as a potential match';

    v_again := public.kyc_record_screening(jsonb_build_object('subjectId', v_party, 'subjectKind', 'PARTY', 'provider', 'WORLD_CHECK', 'providerRef', 'WC-1'));
    IF NOT (v_again ->> 'already')::boolean OR v_again ->> 'resultId' <> v_rec ->> 'resultId' THEN RAISE EXCEPTION 'the same reference was recorded twice: %', v_again; END IF;
    RAISE NOTICE 'ok: the same provider reference is the same result';

    v_hit := (v_rec -> 'hitIds' ->> 0)::uuid;
    v_cmp := kyc.hit_comparison(v_hit);
    IF (SELECT f ->> 'verdict' FROM jsonb_array_elements(v_cmp -> 'fields') f WHERE f ->> 'field' = 'NAME') <> 'AGREES' THEN RAISE EXCEPTION 'names in another order should agree: %', v_cmp; END IF;
    IF (SELECT f ->> 'verdict' FROM jsonb_array_elements(v_cmp -> 'fields') f WHERE f ->> 'field' = 'BORN') <> 'AGREES' THEN RAISE EXCEPTION 'the birth dates agree: %', v_cmp; END IF;
    IF (SELECT f ->> 'verdict' FROM jsonb_array_elements(v_cmp -> 'fields') f WHERE f ->> 'field' = 'RESIDENCE') <> 'DIFFERS' THEN RAISE EXCEPTION 'residence differs: %', v_cmp; END IF;
    IF v_cmp::text LIKE '%CY%' THEN RAISE EXCEPTION 'the comparison gave our residence away: %', v_cmp; END IF;
    IF (SELECT f ->> 'verdict' FROM jsonb_array_elements(kyc.hit_comparison((v_rec -> 'hitIds' ->> 1)::uuid) -> 'fields') f WHERE f ->> 'field' = 'BORN') <> 'DIFFERS' THEN
        RAISE EXCEPTION 'a year-only date of another year differs';
    END IF;
    RAISE NOTICE 'ok: hits are compared field by field, with the list''s values only';

    v_all := public.kyc_hit_comparisons(ARRAY[v_hit, (v_rec -> 'hitIds' ->> 1)::uuid]);
    IF (v_all -> 0 ->> 'approvals')::int <> 2 OR (v_all -> 1 ->> 'approvals')::int <> 1 THEN RAISE EXCEPTION 'sanctions need two approvals and PEP one: %', v_all; END IF;
    IF v_all -> 0 -> 'investorIds' ->> 0 <> v_inv::text THEN RAISE EXCEPTION 'the hit should name the investor behind the party'; END IF;
    RAISE NOTICE 'ok: approvals follow the policy, and each hit names its investors';

    IF (kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW()) ->> 'standing') <> 'ON_HOLD' THEN RAISE EXCEPTION 'an open sanctions hit puts the investor on hold'; END IF;
    v_all := public.kyc_review_queue(ARRAY[v_inv]);
    IF (v_all -> 'items' -> 0 ->> 'kind') <> 'HIT' OR (v_all -> 'items' -> 0 ->> 'detailCode') <> 'SANCTIONS' OR (v_all ->> 'onHold')::int <> 1
       OR (SELECT count(*) FROM jsonb_array_elements(v_all -> 'items') i WHERE i ->> 'kind' = 'HIT') <> 2 THEN
        RAISE EXCEPTION 'the queue should lead with the sanctions hit and hold both hits: %', v_all;
    END IF;
    RAISE NOTICE 'ok: the review queue leads with the open sanctions hit';

    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_hit(v_hit, 'FALSE_POSITIVE', '  ');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a disposition without a reason was taken'; END IF;
    RAISE NOTICE 'ok: a disposition needs its reason';

    v_out := public.kyc_decide_hit(v_hit, 'TRUE_MATCH', 'Name, date of birth and nationality agree.', 'Test approver');
    IF v_out ->> 'outcome' <> 'CONFIRMED_MATCH' OR NOT (v_out ->> 'holds')::boolean THEN RAISE EXCEPTION 'a sanctions true match confirms and holds: %', v_out; END IF;
    v_out := public.kyc_decide_hit((v_rec -> 'hitIds' ->> 1)::uuid, 'FALSE_POSITIVE', 'Born 1975.', 'Test approver');
    IF v_out ->> 'outcome' <> 'CONFIRMED_MATCH' THEN RAISE EXCEPTION 'a confirmed hit keeps the result confirmed'; END IF;
    RAISE NOTICE 'ok: decisions set the result''s outcome';

    -- Someone in the client without the KYC permissions.
    INSERT INTO auth.users (id, email) VALUES (v_steward, 'kyc-screen-steward@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_steward, 'Screen steward', TRUE) ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_steward, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, v_steward, ro.id FROM tenancy.roles ro WHERE ro.role_code = 'DATA_STEWARD' AND ro.client_id IS NULL;
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_failed := FALSE;
    BEGIN
        PERFORM kyc.hit_comparison(v_hit);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'someone without kyc.read compared a hit'; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_hit(v_hit, 'FALSE_POSITIVE', 'No.');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'someone without kyc.manage decided a hit'; END IF;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: comparing needs kyc.read and deciding kyc.manage';
END;
$$;

ROLLBACK;
