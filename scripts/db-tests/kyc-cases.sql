-- Investor KYC cases and the hold (20270450140000_kyc_cases_and_hold.sql): a
-- case opened once, its requirements from the client's rules, approval refused
-- while anything blocks it, a decision that writes the investor's status,
-- rating and next review, and the hold refusing new money links while a
-- sanctions match stands.
-- Run by scripts/db-tests/kyc-cases.ts. Everything is rolled back.
BEGIN;

DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_src UUID := (SELECT id FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1);
    v_inv UUID;
    v_party UUID;
    v_role UUID;
    v_commit UUID;
    v_act UUID;
    v_open JSONB;
    v_again JSONB;
    v_case UUID;
    v_reqs JSONB;
    v_assess JSONB;
    v_out JSONB;
    v_alert UUID;
    v_failed BOOLEAN;
    v_link UUID;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'KYC_CASE_TEST', 'KYC case test');
    INSERT INTO kyc.policies (client_id) VALUES (v_client);
    INSERT INTO kyc.requirement_rules (client_id, rule_code, requirement_type_code, applies_to, validity_months)
    VALUES (v_client, 'ID_OF_INVESTOR', 'CERT_OF_INCORPORATION', 'INVESTOR', NULL),
           (v_client, 'ID_OF_CONTROLLER', 'CERTIFIED_ID', 'PARTY', 60);
    UPDATE metadata_register.relationship_types SET refused_while_on_hold = TRUE
    WHERE relationship_code IN ('ACTIVITY_COMMITMENT', 'COMMITMENT_INVESTOR');

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('CASE-INV', 'INVESTOR', 'Lakeshore Endowment', v_client, TRUE) RETURNING id INTO v_inv;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('CASE-PARTY', 'KYC_PARTY', 'Maria Lindqvist', v_client, TRUE) RETURNING id INTO v_party;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('CASE-ROLE', 'KYC_PARTY_ROLE', 'Maria Lindqvist · Controller', v_client, TRUE) RETURNING id INTO v_role;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('CASE-COMMIT', 'INVESTOR_COMMITMENT', 'Lakeshore · Fund I', v_client, TRUE) RETURNING id INTO v_commit;
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, system_from)
    SELECT p, c, rt.relationship_name, rt.relationship_code, TRUE, DATE '2020-01-01', DATE '9999-12-31', TIMESTAMPTZ '2020-01-01'
    FROM (VALUES (v_role, v_inv, 'KYCROLE_INVESTOR'), (v_role, v_party, 'KYCROLE_PARTY'), (v_commit, v_inv, 'COMMITMENT_INVESTOR')) AS x(p, c, code)
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = x.code;
    PERFORM golden_master.write_value(v_role, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCROLE_TYPE'), v_src, DATE '2020-01-01', jsonb_build_object('golden_value', 'CONTROLLER'));

    -- Open once.
    v_open := public.kyc_open_case(v_inv, 'ONBOARDING');
    v_again := public.kyc_open_case(v_inv, 'ONBOARDING');
    v_case := (v_open ->> 'caseId')::uuid;
    IF (v_again ->> 'caseId')::uuid <> v_case OR NOT (v_again ->> 'already')::boolean THEN RAISE EXCEPTION 'an open case was opened twice: % %', v_open, v_again; END IF;
    IF v_open ->> 'dueOn' <> (CURRENT_DATE + 30)::text OR v_open ->> 'level' <> 'STANDARD' THEN RAISE EXCEPTION 'due date or level not from the policy: %', v_open; END IF;
    RAISE NOTICE 'ok: a case is opened once, due and level from the policy';

    -- Requirements from the rules: one on the investor, one on the controller; a second call adds none.
    v_reqs := public.kyc_add_requirements(v_case);
    IF (v_reqs ->> 'added')::int <> 2 THEN RAISE EXCEPTION 'expected two requirements, got %', v_reqs; END IF;
    IF (public.kyc_add_requirements(v_case) ->> 'added')::int <> 0 THEN RAISE EXCEPTION 'requirements were added twice'; END IF;
    IF kyc.value_of(v_case, 'KYCCASE_STATUS', CURRENT_DATE, clock_timestamp()) <> 'AWAITING_INVESTOR' THEN RAISE EXCEPTION 'the case should wait on the investor'; END IF;
    RAISE NOTICE 'ok: requirements come from the rules, once';

    -- Approval is refused while a blocking requirement is outstanding.
    v_assess := public.kyc_assess_case(v_case);
    IF (v_assess ->> 'ready')::boolean OR (v_assess ->> 'blockingRequirements')::int <> 2 THEN RAISE EXCEPTION 'nothing should be ready yet: %', v_assess; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_case(v_case, 'APPROVED', 'Looks fine.');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a case was approved with requirements outstanding'; END IF;
    RAISE NOTICE 'ok: approval waits on blocking requirements';

    -- Verify both; the controller''s ID expires from the rule''s validity.
    PERFORM public.kyc_set_requirement((r)::uuid, 'VERIFIED', NULL, 'Compliance')
    FROM jsonb_array_elements_text(v_reqs -> 'requirementIds') AS r;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_reqs -> 'requirementIds') r
                   WHERE kyc.value_of(r::uuid, 'KYCREQ_EXPIRES_ON', CURRENT_DATE, clock_timestamp()) = ((CURRENT_DATE + interval '60 months')::date)::text) THEN
        RAISE EXCEPTION 'a verified ID should expire after the rule''s validity';
    END IF;
    v_assess := public.kyc_assess_case(v_case);
    IF NOT (v_assess ->> 'ready')::boolean THEN RAISE EXCEPTION 'the case should be ready: %', v_assess; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_case(v_case, 'APPROVED', 'Fine.', 'HIGH');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a rating override without a reason was accepted'; END IF;
    v_out := public.kyc_decide_case(v_case, 'APPROVED', 'Documents verified, controller identified.', NULL, NULL, NULL, 'Compliance officer');
    IF kyc.investor_standing(v_inv, NULL, CURRENT_DATE, clock_timestamp()) ->> 'standing' <> 'CLEARED' THEN RAISE EXCEPTION 'the investor should be cleared: %', kyc.investor_standing(v_inv, NULL, CURRENT_DATE, clock_timestamp()); END IF;
    IF kyc.value_of(v_inv, 'INVESTOR_KYC_NEXT_REVIEW', CURRENT_DATE, clock_timestamp()) <> ((CURRENT_DATE + make_interval(months => 36))::date)::text THEN
        RAISE EXCEPTION 'next review should be 36 months on for Low: %', kyc.value_of(v_inv, 'INVESTOR_KYC_NEXT_REVIEW', CURRENT_DATE, clock_timestamp());
    END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_case(v_case, 'REJECTED', 'Changed my mind.');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a decided case was decided again'; END IF;
    RAISE NOTICE 'ok: the decision writes status, rating and next review, once';

    -- A refresh carries evidence still good: nothing to ask for.
    v_open := public.kyc_open_case(v_inv, 'PERIODIC_REFRESH');
    v_reqs := public.kyc_add_requirements((v_open ->> 'caseId')::uuid);
    IF (v_reqs ->> 'added')::int <> 0 OR (v_reqs ->> 'carried')::int <> 2 THEN RAISE EXCEPTION 'a refresh should carry good evidence: %', v_reqs; END IF;
    PERFORM public.kyc_decide_case((v_open ->> 'caseId')::uuid, 'WITHDRAWN', 'Opened to test carrying.');
    RAISE NOTICE 'ok: a refresh asks only for what is expired or new';

    -- The hold: an open sanctions match on the controller refuses new money links dated after it.
    PERFORM public.kyc_record_screening(jsonb_build_object(
        'subjectId', v_party, 'subjectKind', 'PARTY', 'subjectName', 'Maria Lindqvist', 'provider', 'SANDBOX', 'providerRef', 'SB-1',
        'kind', 'monitoring', 'runAt', (CURRENT_DATE - 1)::text || 'T08:00:00Z', 'lists', jsonb_build_array('SANCTIONS'),
        'hits', jsonb_build_array(jsonb_build_object('matchedName', 'LINDQVIST, Maria', 'listType', 'SANCTIONS', 'listSource', 'EU consolidated', 'score', 88))));
    IF kyc.investor_standing(v_inv, NULL, CURRENT_DATE, clock_timestamp()) ->> 'standing' <> 'ON_HOLD' THEN RAISE EXCEPTION 'the investor should be on hold'; END IF;
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES ('CASE-ACT', 'CAPITAL_ACTIVITY', 'Fund I · call 3', v_client, TRUE) RETURNING id INTO v_act;
    v_failed := FALSE;
    BEGIN
        PERFORM kyc.link(v_act, v_commit, 'ACTIVITY_COMMITMENT', CURRENT_DATE);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a call was allocated to an investor on hold'; END IF;
    -- Dated before the match, it is not in the hold.
    PERFORM kyc.link(v_act, v_commit, 'ACTIVITY_COMMITMENT', DATE '2024-03-31');
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_case((public.kyc_open_case(v_inv, 'TRIGGER_EVENT', 'SCREENING_MATCH') ->> 'caseId')::uuid, 'APPROVED', 'Fine.');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a case was approved with a sanctions match open'; END IF;
    RAISE NOTICE 'ok: the hold refuses new money links and approval while a sanctions match is open';

    -- AML alerts: a reason is required; a report needs its date and reference.
    v_alert := kyc.new_record('AML_ALERT', 'AML-', 'Third-party payment', v_client, 'AMLALERT_INVESTOR', v_inv, CURRENT_DATE);
    PERFORM kyc.put(v_alert, 'AMLALERT_TYPE', 'THIRD_PARTY_PAYMENT', v_src, CURRENT_DATE);
    v_failed := FALSE;
    BEGIN
        PERFORM public.kyc_decide_aml_alert(v_alert, 'REPORTED', 'Suspicious.');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a report without its date and reference was accepted'; END IF;
    PERFORM public.kyc_decide_aml_alert(v_alert, 'CLEARED', 'Paid by the trustee''s account on file.');
    IF kyc.value_of(v_alert, 'AMLALERT_STATUS', CURRENT_DATE, clock_timestamp()) <> 'CLEARED' THEN RAISE EXCEPTION 'the alert should be cleared'; END IF;
    RAISE NOTICE 'ok: AML alerts are decided with reasons';

    -- The register reads many overviews at once: one per investor, the same as the one-investor read.
    IF NOT (public.kyc_investor_overviews(ARRAY[v_inv, v_inv, NULL]) ? v_inv::text) THEN RAISE EXCEPTION 'the overviews should be keyed by investor'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(public.kyc_investor_overviews(ARRAY[v_inv, v_inv, NULL]))) <> 1 THEN RAISE EXCEPTION 'one overview per investor'; END IF;
    IF public.kyc_investor_overviews(ARRAY[v_inv]) -> v_inv::text -> 'standing' <> public.kyc_investor_overview(v_inv) -> 'standing' THEN
        RAISE EXCEPTION 'the overviews should match the one-investor read';
    END IF;
    RAISE NOTICE 'ok: overviews for the register match the one-investor read';
END;
$$;

ROLLBACK;
