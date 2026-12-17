-- Investor KYC: the risk score, where an investor stands, effective ownership
-- and the requirements a case asks for (20270450110000_investor_kyc_model.sql).
-- Run by scripts/db-tests/kyc-model.ts against a database built from
-- supabase/migrations. Everything is rolled back; any failed check raises.
BEGIN;

CREATE FUNCTION pg_temp.rec(p_client UUID, p_code TEXT, p_domain TEXT)
RETURNS UUID LANGUAGE sql AS $$
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, entity_name, client_id, is_active)
    VALUES (p_code, p_domain, p_code, p_client, TRUE)
    RETURNING id;
$$;

CREATE FUNCTION pg_temp.val(p_entity UUID, p_attr TEXT, p_value TEXT,
                            p_from TIMESTAMPTZ DEFAULT TIMESTAMPTZ '2020-01-01', p_to TIMESTAMPTZ DEFAULT TIMESTAMPTZ '9999-12-31 23:59:59+00')
RETURNS VOID LANGUAGE sql AS $$
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric, golden_value_date,
        valid_from, valid_to, precedence_rank, system_from, system_to)
    SELECT me.id, me.client_id, ar.id,
           (SELECT id FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1),
           p_value,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN p_value::numeric END,
           CASE WHEN ar.data_type = 'DATE' THEN p_value::date END,
           DATE '2020-01-01', DATE '9999-12-31', 100, p_from, p_to
    FROM entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE me.id = p_entity AND ar.attribute_code = p_attr;
$$;

CREATE FUNCTION pg_temp.link(p_parent UUID, p_child UUID, p_code TEXT)
RETURNS VOID LANGUAGE sql AS $$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, system_from)
    SELECT p_parent, p_child, rt.relationship_name, p_code, TRUE, DATE '2020-01-01', DATE '9999-12-31', TIMESTAMPTZ '2020-01-01'
    FROM metadata_register.relationship_types rt WHERE rt.relationship_code = p_code;
$$;

-- A role: party holds role_type in the investor, directly or through another party.
CREATE FUNCTION pg_temp.role(p_client UUID, p_investor UUID, p_party UUID, p_type TEXT, p_pct TEXT, p_through UUID DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_role UUID;
BEGIN
    v_role := pg_temp.rec(p_client, 'ROLE-' || gen_random_uuid(), 'KYC_PARTY_ROLE');
    PERFORM pg_temp.val(v_role, 'KYCROLE_TYPE', p_type);
    IF p_pct IS NOT NULL THEN PERFORM pg_temp.val(v_role, 'KYCROLE_OWNERSHIP_PCT', p_pct); END IF;
    PERFORM pg_temp.link(v_role, p_investor, 'KYCROLE_INVESTOR');
    PERFORM pg_temp.link(v_role, p_party, 'KYCROLE_PARTY');
    IF p_through IS NOT NULL THEN PERFORM pg_temp.link(v_role, p_through, 'KYCROLE_THROUGH'); END IF;
    RETURN v_role;
END;
$$;

DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_inv UUID;
    v_holdco UUID;
    v_anna UUID;
    v_ben UUID;
    v_cara UUID;
    v_fund UUID;
    v_admin_fund UUID;
    v_cmt UUID;
    v_cmt2 UUID;
    v_case UUID;
    v_screen UUID;
    v_hit UUID;
    v_risk JSONB;
    v_stand JSONB;
    v_reqs JSONB;
    v_role UUID;
    v_n NUMERIC;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'KYC_TEST', 'KYC test');

    -- The client's policy: bands 0-3 Low, 4-7 Medium, 8+ High.
    INSERT INTO kyc.policies (client_id) VALUES (v_client);
    INSERT INTO kyc.country_risk (client_id, country_code, rating, basis) VALUES
        (v_client, 'KY', 'MEDIUM', 'Internal'),
        (v_client, 'IR', 'PROHIBITED', 'FATF black list');
    INSERT INTO kyc.risk_factors (client_id, factor_code, label, reads, bands, prohibits, display_order) VALUES
        (v_client, 'TYPE', 'Investor type', 'INVESTOR_TYPE', '[{"value":"PENSION","points":0},{"value":"FAMILY_OFFICE","points":2},{"points":1}]', '{}', 1),
        (v_client, 'COUNTRY', 'Country risk', 'COUNTRY_RISK', '[{"value":"LOW","points":0},{"value":"MEDIUM","points":2},{"value":"HIGH","points":4}]', '{PROHIBITED}', 2),
        (v_client, 'PEP', 'PEP among parties', 'PEP_AMONG_PARTIES', '[{"value":"YES","points":4},{"points":0}]', '{}', 3),
        (v_client, 'LAYERS', 'Ownership layers', 'OWNERSHIP_LAYERS', '[{"from":3,"points":3},{"from":2,"points":1},{"points":0}]', '{}', 4),
        (v_client, 'SANCTIONS', 'Confirmed sanctions match', 'CONFIRMED_SANCTIONS', '[{"points":0}]', '{YES}', 5);
    INSERT INTO kyc.requirement_rules (client_id, rule_code, requirement_type_code, applies_to, party_roles, party_kind, from_due_level, display_order) VALUES
        (v_client, 'TAX_FORM', 'W9', 'INVESTOR', '{}', NULL, 'STANDARD', 1),
        (v_client, 'UBO_ID', 'CERTIFIED_ID', 'PARTY', '{}', 'NATURAL_PERSON', 'STANDARD', 2),
        (v_client, 'SIGNATORIES', 'SIGNATORY_LIST', 'PARTY', '{SIGNATORY}', NULL, 'STANDARD', 3),
        (v_client, 'WEALTH', 'SOURCE_OF_WEALTH', 'INVESTOR', '{}', NULL, 'ENHANCED', 4);

    -- A family office in the US, half owned by a Cayman holding company that
    -- Anna owns 60% of; Ben owns 20% directly; Cara is a controller and a PEP.
    v_inv := pg_temp.rec(v_client, 'INV-1', 'INVESTOR');
    PERFORM pg_temp.val(v_inv, 'INVESTOR_TYPE', 'FAMILY_OFFICE');
    PERFORM pg_temp.val(v_inv, 'INVESTOR_DOMICILE', 'US');
    v_holdco := pg_temp.rec(v_client, 'PARTY-HOLDCO', 'KYC_PARTY');
    PERFORM pg_temp.val(v_holdco, 'KYCPARTY_KIND', 'LEGAL_ENTITY');
    PERFORM pg_temp.val(v_holdco, 'KYCPARTY_INCORPORATED_IN', 'KY');
    v_anna := pg_temp.rec(v_client, 'PARTY-ANNA', 'KYC_PARTY');
    PERFORM pg_temp.val(v_anna, 'KYCPARTY_KIND', 'NATURAL_PERSON');
    PERFORM pg_temp.val(v_anna, 'KYCPARTY_RESIDENCE', 'GB');
    v_ben := pg_temp.rec(v_client, 'PARTY-BEN', 'KYC_PARTY');
    PERFORM pg_temp.val(v_ben, 'KYCPARTY_KIND', 'NATURAL_PERSON');
    v_cara := pg_temp.rec(v_client, 'PARTY-CARA', 'KYC_PARTY');
    PERFORM pg_temp.val(v_cara, 'KYCPARTY_KIND', 'NATURAL_PERSON');
    PERFORM pg_temp.val(v_cara, 'KYCPARTY_PEP_CLASS', 'FOREIGN');
    PERFORM pg_temp.role(v_client, v_inv, v_holdco, 'OWNER', '50');
    PERFORM pg_temp.role(v_client, v_inv, v_anna, 'OWNER', '60', v_holdco);
    PERFORM pg_temp.role(v_client, v_inv, v_ben, 'OWNER', '20');
    PERFORM pg_temp.role(v_client, v_inv, v_cara, 'CONTROLLER', NULL);
    PERFORM pg_temp.role(v_client, v_inv, v_ben, 'SIGNATORY', NULL);

    -- Effective ownership: Anna 50% x 60% = 30%; Ben 20%.
    v_n := kyc.effective_ownership(v_inv, v_anna, CURRENT_DATE, NOW());
    IF v_n <> 30 THEN RAISE EXCEPTION 'Anna owns % not 30', v_n; END IF;
    IF kyc.effective_ownership(v_inv, v_ben, CURRENT_DATE, NOW()) <> 20 THEN RAISE EXCEPTION 'Ben is not 20'; END IF;
    RAISE NOTICE 'ok: effective ownership multiplies down each chain';

    -- Risk: family office 2 + Cayman holdco (Medium) 2 + PEP 4 + two layers 1 = 9, High.
    v_risk := kyc.assess_risk(v_inv, CURRENT_DATE, NOW());
    IF (v_risk ->> 'score')::numeric <> 9 OR v_risk ->> 'rating' <> 'HIGH' THEN RAISE EXCEPTION 'risk %', v_risk; END IF;
    IF jsonb_array_length(v_risk -> 'factors') <> 5 THEN RAISE EXCEPTION 'factors %', v_risk -> 'factors'; END IF;
    IF NOT (v_risk -> 'factors' -> 1 -> 'readFrom' -> 'countries') ? 'KY' THEN RAISE EXCEPTION 'country read from %', v_risk -> 'factors' -> 1; END IF;
    RAISE NOTICE 'ok: the score adds each factor''s band and the bands give the rating';

    -- A party resident in a prohibited country makes the rating Prohibited whatever the score.
    PERFORM pg_temp.val(v_ben, 'KYCPARTY_RESIDENCE', 'IR');
    v_risk := kyc.assess_risk(v_inv, CURRENT_DATE, NOW());
    IF v_risk ->> 'rating' <> 'PROHIBITED' OR NOT (v_risk -> 'prohibitedBy') ? 'Country risk' THEN RAISE EXCEPTION 'not prohibited %', v_risk; END IF;
    UPDATE golden_master.entity_attribute_values SET system_to = NOW() - INTERVAL '1 second'
    WHERE entity_id = v_ben AND attribute_id = (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_RESIDENCE');
    IF kyc.assess_risk(v_inv, CURRENT_DATE, NOW()) ->> 'rating' <> 'HIGH' THEN RAISE EXCEPTION 'residence not removed'; END IF;
    RAISE NOTICE 'ok: a prohibiting value makes the rating Prohibited';

    -- Requirements at Standard: the tax form; IDs of the beneficial owners at 25% (Anna, not Ben) and
    -- the controller (Cara); the signatory list for Ben. Enhanced adds source of wealth.
    v_reqs := public.kyc_requirements_for(v_inv, 'STANDARD', CURRENT_DATE, NOW());
    IF jsonb_array_length(v_reqs) <> 4 THEN RAISE EXCEPTION 'standard requirements %', v_reqs; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reqs) r WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_anna)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_reqs) r WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_ben)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reqs) r WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_cara) THEN
        RAISE EXCEPTION 'beneficial owner IDs %', v_reqs;
    END IF;
    IF jsonb_array_length(public.kyc_requirements_for(v_inv, 'ENHANCED', CURRENT_DATE, NOW())) <> 5 THEN RAISE EXCEPTION 'enhanced did not add source of wealth'; END IF;
    -- A High rating lowers the threshold to 10%, so Ben's 20% counts.
    PERFORM pg_temp.val(v_inv, 'INVESTOR_RISK_RATING', 'HIGH');
    IF jsonb_array_length(public.kyc_requirements_for(v_inv, 'STANDARD', CURRENT_DATE, NOW())) <> 5 THEN RAISE EXCEPTION 'high-risk threshold not applied'; END IF;
    -- An investor with no owner at the threshold and no controller names its senior managing official.
    DECLARE v_pension UUID; v_cio UUID; v_lp UUID;
    BEGIN
        v_pension := pg_temp.rec(v_client, 'INV-2', 'INVESTOR');
        v_cio := pg_temp.rec(v_client, 'PARTY-CIO', 'KYC_PARTY');
        PERFORM pg_temp.val(v_cio, 'KYCPARTY_KIND', 'NATURAL_PERSON');
        v_lp := pg_temp.rec(v_client, 'PARTY-LP', 'KYC_PARTY');
        PERFORM pg_temp.val(v_lp, 'KYCPARTY_KIND', 'NATURAL_PERSON');
        PERFORM pg_temp.role(v_client, v_pension, v_cio, 'SENIOR_MANAGING_OFFICIAL', NULL);
        PERFORM pg_temp.role(v_client, v_pension, v_lp, 'OWNER', '5');
        v_reqs := public.kyc_requirements_for(v_pension, 'STANDARD', CURRENT_DATE, NOW());
        IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reqs) r WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_cio)
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_reqs) r WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_lp) THEN
            RAISE EXCEPTION 'senior managing official not named %', v_reqs;
        END IF;
        -- Where a beneficial owner exists, the official is not asked for.
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.kyc_requirements_for(v_inv, 'STANDARD', CURRENT_DATE, NOW())) r
                   WHERE r ->> 'rule' = 'UBO_ID' AND (r ->> 'partyId')::uuid = v_cio) THEN
            RAISE EXCEPTION 'official asked for beside owners';
        END IF;
    END;
    RAISE NOTICE 'ok: requirements follow the rules, the due level and the ownership threshold';

    -- Standing: the stored status, Refresh due once the review date passes.
    v_stand := kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW());
    IF v_stand ->> 'standing' <> 'NOT_STARTED' THEN RAISE EXCEPTION 'no status %', v_stand; END IF;
    PERFORM pg_temp.val(v_inv, 'INVESTOR_KYC_STATUS', 'CLEARED');
    PERFORM pg_temp.val(v_inv, 'INVESTOR_KYC_NEXT_REVIEW', (CURRENT_DATE + 30)::text);
    IF kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW()) ->> 'standing' <> 'CLEARED' THEN RAISE EXCEPTION 'not cleared'; END IF;
    v_stand := kyc.investor_standing(v_inv, NULL, CURRENT_DATE + 31, NOW());
    IF v_stand ->> 'standing' <> 'REFRESH_DUE' OR v_stand ->> 'because' <> 'REVIEW_PAST' THEN RAISE EXCEPTION 'refresh %', v_stand; END IF;
    RAISE NOTICE 'ok: a cleared investor is Refresh due once its review date passes';

    -- An open sanctions hit on a party holds the investor; decided False positive a day later, it lifts.
    v_screen := pg_temp.rec(v_client, 'SCREEN-1', 'SCREENING_RESULT');
    PERFORM pg_temp.val(v_screen, 'SCREEN_SUBJECT_IS_PARTY', 'true');
    PERFORM pg_temp.link(v_screen, v_cara, 'SCREEN_SUBJECT_PARTY');
    v_hit := pg_temp.rec(v_client, 'HIT-1', 'SCREENING_HIT');
    PERFORM pg_temp.link(v_hit, v_screen, 'SCRHIT_RESULT');
    PERFORM pg_temp.val(v_hit, 'SCRHIT_LIST_TYPE', 'SANCTIONS');
    PERFORM pg_temp.val(v_hit, 'SCRHIT_DISPOSITION', 'OPEN', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day');
    PERFORM pg_temp.val(v_hit, 'SCRHIT_DISPOSITION', 'FALSE_POSITIVE', NOW() - INTERVAL '1 day');
    v_stand := kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW() - INTERVAL '36 hours');
    IF v_stand ->> 'standing' <> 'ON_HOLD' OR (v_stand ->> 'holdHitId')::uuid <> v_hit THEN RAISE EXCEPTION 'not held %', v_stand; END IF;
    IF kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW()) ->> 'standing' <> 'CLEARED' THEN RAISE EXCEPTION 'hold not lifted'; END IF;
    RAISE NOTICE 'ok: an open sanctions hit holds the investor as it was known, and its decision lifts it';

    -- A fund whose administrator runs KYC reads the administrator's case; the worst fund wins.
    v_fund := pg_temp.rec(v_client, 'FUND-1', 'FUND');
    v_admin_fund := pg_temp.rec(v_client, 'FUND-2', 'FUND');
    PERFORM pg_temp.val(v_admin_fund, 'FUND_KYC_PERFORMED_BY', 'ADMINISTRATOR');
    v_cmt := pg_temp.rec(v_client, 'CMT-1', 'INVESTOR_COMMITMENT');
    PERFORM pg_temp.link(v_cmt, v_inv, 'COMMITMENT_INVESTOR');
    PERFORM pg_temp.link(v_cmt, v_fund, 'COMMITMENT_FUND');
    v_cmt2 := pg_temp.rec(v_client, 'CMT-2', 'INVESTOR_COMMITMENT');
    PERFORM pg_temp.link(v_cmt2, v_inv, 'COMMITMENT_INVESTOR');
    PERFORM pg_temp.link(v_cmt2, v_admin_fund, 'COMMITMENT_FUND');
    v_stand := kyc.investor_standing(v_inv, v_admin_fund, CURRENT_DATE, NOW());
    IF v_stand ->> 'standing' <> 'NOT_STARTED' OR NOT (v_stand ->> 'byAdministrator')::boolean THEN RAISE EXCEPTION 'admin fund with no case %', v_stand; END IF;
    v_stand := kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW());
    IF v_stand ->> 'standing' <> 'NOT_STARTED' OR (v_stand ->> 'fundId')::uuid <> v_admin_fund THEN RAISE EXCEPTION 'worst fund not taken %', v_stand; END IF;
    v_case := pg_temp.rec(v_client, 'CASE-1', 'KYC_CASE');
    PERFORM pg_temp.link(v_case, v_inv, 'KYCCASE_INVESTOR');
    PERFORM pg_temp.link(v_case, v_admin_fund, 'KYCCASE_FUND');
    PERFORM pg_temp.val(v_case, 'KYCCASE_TYPE', 'ADMINISTRATOR_REPORT');
    PERFORM pg_temp.val(v_case, 'KYCCASE_STATUS', 'APPROVED');
    PERFORM pg_temp.val(v_case, 'KYCCASE_OPENED_ON', (CURRENT_DATE - 10)::text);
    v_stand := kyc.investor_standing(v_inv, v_admin_fund, CURRENT_DATE, NOW());
    IF v_stand ->> 'standing' <> 'CLEARED' OR (v_stand ->> 'caseId')::uuid <> v_case THEN RAISE EXCEPTION 'admin case not read %', v_stand; END IF;
    IF kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW()) ->> 'standing' <> 'CLEARED' THEN RAISE EXCEPTION 'cleared everywhere not cleared'; END IF;
    IF jsonb_array_length(public.kyc_investor_standings(ARRAY[v_inv, v_holdco], NULL, CURRENT_DATE, NOW())) <> 2 THEN RAISE EXCEPTION 'standings list'; END IF;
    RAISE NOTICE 'ok: an administrator fund reads the administrator''s case, and the worst fund wins';

    -- Many investors read at once give each the answer it gets alone: no investor's roles, hits,
    -- funds or cases leak into another's (20270505100000).
    IF (SELECT r.risk FROM kyc.assess_risks(ARRAY[v_holdco, v_inv, v_inv], CURRENT_DATE, NOW()) AS r WHERE r.investor_id = v_inv)
       IS DISTINCT FROM kyc.assess_risk(v_inv, CURRENT_DATE, NOW())
       OR (SELECT r.risk FROM kyc.assess_risks(ARRAY[v_inv, v_holdco], CURRENT_DATE, NOW()) AS r WHERE r.investor_id = v_holdco)
       IS DISTINCT FROM kyc.assess_risk(v_holdco, CURRENT_DATE, NOW())
       OR (SELECT count(*) FROM kyc.assess_risks(ARRAY[v_holdco, v_inv, v_inv, NULL], CURRENT_DATE, NOW())) <> 2 THEN
        RAISE EXCEPTION 'risk read in a batch differs from risk read alone';
    END IF;
    IF (SELECT s.standing FROM kyc.standings_of(ARRAY[v_holdco, v_inv], NULL, CURRENT_DATE, NOW()) AS s WHERE s.investor_id = v_holdco)
       IS DISTINCT FROM kyc.investor_standing(v_holdco, NULL, CURRENT_DATE, NOW())
       OR (SELECT s.standing FROM kyc.standings_of(ARRAY[v_holdco, v_inv], NULL, CURRENT_DATE, NOW()) AS s WHERE s.investor_id = v_inv)
       IS DISTINCT FROM kyc.investor_standing(v_inv, NULL, CURRENT_DATE, NOW()) THEN
        RAISE EXCEPTION 'standing read in a batch differs from standing read alone';
    END IF;
    RAISE NOTICE 'ok: many investors read at once give each the answer it gets alone';

    -- The assistant may read values restricted to kyc.read, never identity fields.
    IF NOT (SELECT assistant_may_read FROM tenancy.permissions WHERE permission_code = 'kyc.read')
       OR (SELECT assistant_may_read FROM tenancy.permissions WHERE permission_code = 'kyc.pii.read')
       OR (SELECT assistant_may_read FROM tenancy.permissions WHERE permission_code = 'kyc.sar') THEN
        RAISE EXCEPTION 'assistant permissions wrong';
    END IF;
    IF (SELECT restricted_permission FROM metadata_register.attribute_register WHERE attribute_code = 'KYCPARTY_BIRTH_DATE') <> 'kyc.pii.read'
       OR (SELECT restricted_permission FROM metadata_register.attribute_register WHERE attribute_code = 'AMLALERT_SAR_REF') <> 'kyc.sar'
       OR (SELECT restricted_permission FROM metadata_register.attribute_register WHERE attribute_code = 'KYCCASE_STATUS') <> 'kyc.read' THEN
        RAISE EXCEPTION 'restricted permissions wrong';
    END IF;
    RAISE NOTICE 'ok: identity and SAR fields stay from the assistant, KYC standing does not';
END $$;

ROLLBACK;
