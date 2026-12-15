-- Investor KYC, build step 5 (docs/INVESTOR_KYC_AML.md 3.8, 4.1 to 4.6).
--
-- 1. The hold. relationship_types.refused_while_on_hold marks the links that
--    move an investor's money or add to it: a call or distribution allocated to
--    its commitment, a bank movement to or from it, a new commitment. Which
--    links is data (seed investor_kyc_policy.sql). One trigger on
--    entity_relationships refuses a new such link while the investor it reaches
--    stands On hold at the link's valid date, so every write path is held to it.
-- 2. The case writers the workflows call: open a case, add its requirements
--    from the client's rules, set a requirement's status, assess the case's
--    risk, decide the case (the one writer of the investor's KYC status,
--    rating, approval date and next review), record an administrator's report
--    as a case, and decide an AML alert.
--
-- Every writer needs kyc.manage (a backend caller passes). Records only:
-- no client, rule or entity is named here. Reads are at clock_timestamp(), not
-- NOW(): a value written earlier in the same transaction (a case opened and its
-- requirements added in one call) is then read as the latest.

-- ============================================================
-- 1. The hold
-- ============================================================

ALTER TABLE metadata_register.relationship_types
    ADD COLUMN IF NOT EXISTS refused_while_on_hold BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN metadata_register.relationship_types.refused_while_on_hold IS
    'A new link of this type is refused while the investor it reaches is On hold for KYC at the link''s valid date (docs/INVESTOR_KYC_AML.md 3.8). The investor is the link''s child or parent when one is an investor, else the investor the child belongs to.';

-- The investor (and fund, when known) a link reaches: the child or parent when
-- it is an investor, else the investor and fund the child record belongs to,
-- by its own many-to-one links.
CREATE OR REPLACE FUNCTION kyc.link_investor(p_parent UUID, p_child UUID, p_code TEXT, p_on DATE)
RETURNS TABLE (investor_id UUID, fund_id UUID)
LANGUAGE plpgsql STABLE
SET search_path = kyc, metadata_register, pg_temp
AS $$
DECLARE
    v_type metadata_register.relationship_types;
    v_link RECORD;
    v_investor UUID;
    v_fund UUID;
BEGIN
    SELECT * INTO v_type FROM metadata_register.relationship_types WHERE relationship_code = p_code ORDER BY client_id NULLS LAST LIMIT 1;
    IF v_type.child_domain_code = 'INVESTOR' THEN
        v_investor := p_child;
    ELSIF v_type.parent_domain_code = 'INVESTOR' THEN
        v_investor := p_parent;
    ELSE
        FOR v_link IN SELECT rt.relationship_code, rt.child_domain_code FROM metadata_register.relationship_types rt
                      WHERE rt.parent_domain_code = v_type.child_domain_code AND rt.child_domain_code IN ('INVESTOR', 'FUND')
                        AND rt.cardinality = 'MANY_TO_ONE' AND rt.is_active LOOP
            IF v_link.child_domain_code = 'INVESTOR' AND v_investor IS NULL THEN
                v_investor := (kyc.linked(ARRAY[p_child], v_link.relationship_code, 'DOWN', p_on, clock_timestamp()))[1];
            ELSIF v_link.child_domain_code = 'FUND' AND v_fund IS NULL THEN
                v_fund := (kyc.linked(ARRAY[p_child], v_link.relationship_code, 'DOWN', p_on, clock_timestamp()))[1];
            END IF;
        END LOOP;
    END IF;
    IF v_investor IS NOT NULL THEN
        RETURN QUERY SELECT v_investor, v_fund;
    END IF;
END;
$$;

-- Refuses a new link of a held type while its investor is On hold. A revision
-- of an existing link (revise_relationship marks it) is not new. Runs with the
-- definer's rights so the standing reads every value, whoever writes the link.
CREATE OR REPLACE FUNCTION kyc.refuse_link_on_hold()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = kyc, metadata_register, pg_temp
AS $$
DECLARE
    v_on DATE := COALESCE(NEW.valid_from, CURRENT_DATE);
    v_target RECORD;
    v_standing JSONB;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM metadata_register.relationship_types
                   WHERE relationship_code = NEW.relationship_code AND refused_while_on_hold) THEN
        RETURN NEW;
    END IF;
    IF COALESCE(NEW.metadata, '{}'::jsonb) ? 'revised_from' OR NEW.system_to < '9999-12-31'::timestamptz THEN
        RETURN NEW;
    END IF;
    SELECT * INTO v_target FROM kyc.link_investor(NEW.parent_entity_id, NEW.child_entity_id, NEW.relationship_code, v_on);
    IF v_target.investor_id IS NULL THEN
        RETURN NEW;
    END IF;
    v_standing := kyc.investor_standing(v_target.investor_id, v_target.fund_id, v_on, clock_timestamp());
    IF v_standing ->> 'standing' = 'ON_HOLD' THEN
        RAISE EXCEPTION 'Refused: the investor is On hold for KYC on %: %. A call, distribution, payment or new commitment for it cannot be recorded until a decision lifts the hold.',
            to_char(v_on, 'DD Mon YYYY'),
            CASE v_standing ->> 'because' WHEN 'SANCTIONS_HIT' THEN 'a sanctions match on it or one of its parties is open or confirmed' ELSE 'its KYC standing' END
            USING ERRCODE = '42501', HINT = 'investor ' || v_target.investor_id::text;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS kyc_refuse_on_hold ON entity_instances.entity_relationships;
CREATE TRIGGER kyc_refuse_on_hold
    BEFORE INSERT ON entity_instances.entity_relationships
    FOR EACH ROW EXECUTE FUNCTION kyc.refuse_link_on_hold();

-- ============================================================
-- 2. Case writers
-- ============================================================

CREATE OR REPLACE FUNCTION kyc.manual_source()
RETURNS UUID
LANGUAGE sql STABLE
SET search_path = entity_instances, pg_temp
AS $$
    SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
$$;

CREATE OR REPLACE FUNCTION kyc.link(p_parent UUID, p_child UUID, p_code TEXT, p_from DATE)
RETURNS VOID
LANGUAGE sql
SET search_path = kyc, entity_instances, metadata_register, pg_temp
AS $$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to)
    SELECT p_parent, p_child, rt.relationship_name, rt.relationship_code, TRUE, p_from, DATE '9999-12-31'
    FROM metadata_register.relationship_types rt
    WHERE rt.relationship_code = p_code AND p_parent IS NOT NULL AND p_child IS NOT NULL
    ORDER BY rt.client_id NULLS LAST LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION kyc.words(p_code TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN p_code IS NULL THEN NULL ELSE upper(left(p_code, 1)) || lower(replace(substr(p_code, 2), '_', ' ')) END;
$$;

CREATE OR REPLACE FUNCTION kyc.case_investor(p_case UUID, p_on DATE)
RETURNS UUID
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT (kyc.linked(ARRAY[p_case], 'KYCCASE_INVESTOR', 'DOWN', p_on, clock_timestamp()))[1];
$$;

/**
 * Open a KYC case on an investor: type, trigger, due date from the policy's
 * days for the type, due diligence level from the investor's rating. An open
 * case of the same type (and fund) is returned rather than a second opened.
 */
CREATE OR REPLACE FUNCTION public.kyc_open_case(
    p_investor UUID, p_type TEXT, p_trigger TEXT DEFAULT NULL, p_fund UUID DEFAULT NULL, p_commitment UUID DEFAULT NULL,
    p_opened_on DATE DEFAULT CURRENT_DATE, p_run_id TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_investor);
    v_policy kyc.policies;
    v_type TEXT := upper(btrim(COALESCE(p_type, '')));
    v_rating TEXT;
    v_level TEXT;
    v_due DATE;
    v_case UUID;
    v_src UUID := kyc.manual_source();
BEGIN
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'No investor %', p_investor USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF v_type NOT IN ('ONBOARDING', 'PERIODIC_REFRESH', 'TRIGGER_EVENT', 'NEW_SUBSCRIPTION') THEN
        RAISE EXCEPTION 'A case is opened for onboarding, a periodic refresh, a trigger event or a new subscription, not %', p_type USING ERRCODE = '22023';
    END IF;
    IF v_type = 'TRIGGER_EVENT' AND p_trigger IS NULL THEN
        RAISE EXCEPTION 'Say what event opened the case' USING ERRCODE = '22023';
    END IF;

    SELECT c INTO v_case
    FROM unnest(kyc.linked(ARRAY[p_investor], 'KYCCASE_INVESTOR', 'UP', p_opened_on, clock_timestamp())) AS c
    WHERE kyc.value_of(c, 'KYCCASE_TYPE', p_opened_on, clock_timestamp()) = v_type
      AND kyc.value_of(c, 'KYCCASE_STATUS', p_opened_on, clock_timestamp()) IN ('OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL')
      AND (p_fund IS NULL OR p_fund = ANY (kyc.linked(ARRAY[c], 'KYCCASE_FUND', 'DOWN', p_opened_on, clock_timestamp())))
    LIMIT 1;
    IF v_case IS NOT NULL THEN
        RETURN jsonb_build_object('caseId', v_case, 'already', TRUE, 'investorId', p_investor,
            'level', kyc.value_of(v_case, 'KYCCASE_DUE_LEVEL', p_opened_on, clock_timestamp()),
            'dueOn', kyc.value_of(v_case, 'KYCCASE_DUE_ON', p_opened_on, clock_timestamp()));
    END IF;

    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
    v_rating := COALESCE(NULLIF(kyc.value_of(p_investor, 'INVESTOR_RISK_RATING', p_opened_on, clock_timestamp()), ''), 'LOW');
    v_level := COALESCE(v_policy.due_level_by_rating ->> v_rating, 'STANDARD');
    v_due := p_opened_on + COALESCE((v_policy.case_days ->> v_type)::int, 30);

    v_case := kyc.new_record('KYC_CASE', 'KYCCASE-', kyc.words(v_type) || ' case · ' || to_char(p_opened_on, 'DD Mon YYYY'),
                             v_client, 'KYCCASE_INVESTOR', p_investor, p_opened_on);
    PERFORM kyc.link(v_case, p_fund, 'KYCCASE_FUND', p_opened_on);
    PERFORM kyc.link(v_case, p_commitment, 'KYCCASE_COMMITMENT', p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_TYPE', v_type, v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_TRIGGER', upper(p_trigger), v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_STATUS', 'OPEN', v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_DUE_LEVEL', v_level, v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_OPENED_ON', p_opened_on::text, v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_DUE_ON', v_due::text, v_src, p_opened_on);
    PERFORM kyc.put(v_case, 'KYCCASE_RUN_ID', p_run_id, v_src, p_opened_on);
    RETURN jsonb_build_object('caseId', v_case, 'already', FALSE, 'investorId', p_investor, 'level', v_level, 'dueOn', v_due);
END;
$$;

/**
 * Add a case's requirements from the client's rules at the case's level. A rule
 * already on the case is not added again. Evidence verified or waived on an
 * earlier case of the investor, for the same rule and party and not expired,
 * carries: it is not asked for again (a refresh asks only for what is expired
 * or new).
 */
CREATE OR REPLACE FUNCTION public.kyc_add_requirements(p_case UUID, p_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_case);
    v_investor UUID := kyc.case_investor(p_case, p_on);
    v_level TEXT := COALESCE(kyc.value_of(p_case, 'KYCCASE_DUE_LEVEL', p_on, clock_timestamp()), 'STANDARD');
    v_src UUID := kyc.manual_source();
    v_rule RECORD;
    v_req UUID;
    v_added UUID[] := '{}';
    v_carried INTEGER := 0;
    v_on_case TEXT[];
    v_earlier TEXT[];
BEGIN
    IF v_investor IS NULL THEN
        RAISE EXCEPTION 'No KYC case %', p_case USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);

    -- What this case already asks for, and what earlier cases hold, as rule|party.
    SELECT COALESCE(array_agg(kyc.value_of(r, 'KYCREQ_RULE', p_on, clock_timestamp()) || '|' || COALESCE((kyc.linked(ARRAY[r], 'KYCREQ_PARTY', 'DOWN', p_on, clock_timestamp()))[1]::text, '')), '{}')
    INTO v_on_case FROM unnest(kyc.linked(ARRAY[p_case], 'KYCREQ_CASE', 'UP', p_on, clock_timestamp())) AS r;
    SELECT COALESCE(array_agg(kyc.value_of(r, 'KYCREQ_RULE', p_on, clock_timestamp()) || '|' || COALESCE((kyc.linked(ARRAY[r], 'KYCREQ_PARTY', 'DOWN', p_on, clock_timestamp()))[1]::text, '')), '{}')
    INTO v_earlier
    FROM unnest(kyc.linked(ARRAY[v_investor], 'KYCCASE_INVESTOR', 'UP', p_on, clock_timestamp())) AS c
    CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[c], 'KYCREQ_CASE', 'UP', p_on, clock_timestamp())) AS r
    WHERE c <> p_case
      AND kyc.value_of(r, 'KYCREQ_STATUS', p_on, clock_timestamp()) IN ('VERIFIED', 'WAIVED')
      AND COALESCE(NULLIF(kyc.value_of(r, 'KYCREQ_EXPIRES_ON', p_on, clock_timestamp()), '')::date, DATE '9999-12-31') > p_on;

    FOR v_rule IN SELECT * FROM kyc.requirements_for(v_investor, v_level, p_on, clock_timestamp()) LOOP
        CONTINUE WHEN (v_rule.rule_code || '|' || COALESCE(v_rule.party_id::text, '')) = ANY (v_on_case);
        IF (v_rule.rule_code || '|' || COALESCE(v_rule.party_id::text, '')) = ANY (v_earlier) THEN
            v_carried := v_carried + 1;
            CONTINUE;
        END IF;
        v_req := kyc.new_record('KYC_REQUIREMENT', 'KYCREQ-', kyc.words(v_rule.requirement_type), v_client, 'KYCREQ_CASE', p_case, p_on);
        PERFORM kyc.link(v_req, v_rule.party_id, 'KYCREQ_PARTY', p_on);
        PERFORM kyc.put(v_req, 'KYCREQ_TYPE', v_rule.requirement_type, v_src, p_on);
        PERFORM kyc.put(v_req, 'KYCREQ_STATUS', 'OUTSTANDING', v_src, p_on);
        PERFORM kyc.put(v_req, 'KYCREQ_REQUESTED_ON', p_on::text, v_src, p_on);
        PERFORM kyc.put(v_req, 'KYCREQ_RULE', v_rule.rule_code, v_src, p_on);
        v_added := v_added || v_req;
        v_on_case := v_on_case || (v_rule.rule_code || '|' || COALESCE(v_rule.party_id::text, ''));
    END LOOP;
    IF cardinality(v_added) > 0 AND kyc.value_of(p_case, 'KYCCASE_STATUS', p_on, clock_timestamp()) = 'OPEN' THEN
        PERFORM kyc.put(p_case, 'KYCCASE_STATUS', 'AWAITING_INVESTOR', v_src, p_on);
    END IF;
    RETURN jsonb_build_object('caseId', p_case, 'investorId', v_investor, 'level', v_level,
        'added', cardinality(v_added), 'requirementIds', to_jsonb(v_added), 'carried', v_carried,
        'onCase', cardinality(v_on_case));
END;
$$;

/** Set one requirement's status: received, verified (with expiry), waived (with reason), rejected or outstanding. */
CREATE OR REPLACE FUNCTION public.kyc_set_requirement(
    p_requirement UUID, p_status TEXT, p_note TEXT DEFAULT NULL, p_by TEXT DEFAULT NULL, p_expires_on DATE DEFAULT NULL, p_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_requirement);
    v_status TEXT := upper(btrim(COALESCE(p_status, '')));
    v_src UUID := kyc.manual_source();
    v_rule kyc.requirement_rules;
    v_expires DATE := p_expires_on;
    v_by TEXT := NULLIF(btrim(COALESCE(p_by, '')), '');
BEGIN
    IF v_client IS NULL OR kyc.value_of(p_requirement, 'KYCREQ_TYPE', p_on, clock_timestamp()) IS NULL THEN
        RAISE EXCEPTION 'No KYC requirement %', p_requirement USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF v_status NOT IN ('OUTSTANDING', 'RECEIVED', 'VERIFIED', 'WAIVED', 'REJECTED') THEN
        RAISE EXCEPTION 'A requirement is outstanding, received, verified, waived or rejected, not %', p_status USING ERRCODE = '22023';
    END IF;
    IF v_status IN ('WAIVED', 'REJECTED') AND NULLIF(btrim(COALESCE(p_note, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Say why the requirement is %', lower(v_status) USING ERRCODE = '22023';
    END IF;
    IF v_by IS NULL THEN
        SELECT display_name INTO v_by FROM tenancy.profiles WHERE id = auth.uid();
    END IF;
    PERFORM kyc.put(p_requirement, 'KYCREQ_STATUS', v_status, v_src, p_on);
    IF v_status IN ('RECEIVED', 'VERIFIED') AND kyc.value_of(p_requirement, 'KYCREQ_RECEIVED_ON', p_on, clock_timestamp()) IS NULL THEN
        PERFORM kyc.put(p_requirement, 'KYCREQ_RECEIVED_ON', p_on::text, v_src, p_on);
    END IF;
    IF v_status = 'VERIFIED' THEN
        IF v_expires IS NULL THEN
            SELECT * INTO v_rule FROM kyc.requirement_rules
            WHERE client_id = v_client AND rule_code = kyc.value_of(p_requirement, 'KYCREQ_RULE', p_on, clock_timestamp());
            IF v_rule.validity_months IS NOT NULL THEN
                v_expires := (COALESCE(NULLIF(kyc.value_of(p_requirement, 'KYCREQ_RECEIVED_ON', p_on, clock_timestamp()), '')::date, p_on)
                              + make_interval(months => v_rule.validity_months))::date;
            END IF;
        END IF;
        PERFORM kyc.put(p_requirement, 'KYCREQ_VERIFIED_ON', p_on::text, v_src, p_on);
        PERFORM kyc.put(p_requirement, 'KYCREQ_VERIFIED_BY', COALESCE(v_by, 'Workflow'), v_src, p_on);
        PERFORM kyc.put(p_requirement, 'KYCREQ_EXPIRES_ON', v_expires::text, v_src, p_on);
    END IF;
    IF v_status IN ('WAIVED', 'REJECTED') THEN
        PERFORM kyc.put(p_requirement, 'KYCREQ_WAIVER_REASON', btrim(p_note), v_src, p_on);
    END IF;
    RETURN jsonb_build_object('requirementId', p_requirement, 'status', v_status, 'expiresOn', v_expires);
END;
$$;

/** What still stops a case being approved: blocking requirements not met, and open or escalated sanctions matches. */
CREATE OR REPLACE FUNCTION kyc.case_blockers(p_case UUID, p_on DATE)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    WITH reqs AS (
        SELECT r, kyc.value_of(r, 'KYCREQ_STATUS', p_on, clock_timestamp()) AS status,
               NULLIF(kyc.value_of(r, 'KYCREQ_EXPIRES_ON', p_on, clock_timestamp()), '')::date AS expires,
               COALESCE((SELECT rr.blocks_approval FROM kyc.requirement_rules rr
                         WHERE rr.client_id = kyc.client_of(p_case) AND rr.rule_code = kyc.value_of(r, 'KYCREQ_RULE', p_on, clock_timestamp())), TRUE) AS blocks
        FROM unnest(kyc.linked(ARRAY[p_case], 'KYCREQ_CASE', 'UP', p_on, clock_timestamp())) AS r
    )
    SELECT jsonb_build_object(
        'requirements', (SELECT count(*) FROM reqs WHERE blocks AND (status NOT IN ('VERIFIED', 'WAIVED') OR (status = 'VERIFIED' AND expires < p_on))),
        'sanctionsHits', (SELECT count(*) FROM kyc.investor_hits(kyc.case_investor(p_case, p_on), p_on, clock_timestamp()) AS h
                          WHERE h.list_type = 'SANCTIONS' AND h.disposition IN ('OPEN', 'ESCALATED')),
        'openHits', (SELECT count(*) FROM kyc.investor_hits(kyc.case_investor(p_case, p_on), p_on, clock_timestamp()) AS h
                     WHERE h.disposition IN ('OPEN', 'ESCALATED')));
$$;

/**
 * Assess a case's risk with kyc.assess_risk and keep the score and the rating it
 * gives on the case. A rating that calls for a higher due diligence level raises
 * the case's level and adds the requirements that level brings. The case goes
 * for approval when nothing blocks it.
 */
CREATE OR REPLACE FUNCTION public.kyc_assess_case(p_case UUID, p_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_case);
    v_investor UUID := kyc.case_investor(p_case, p_on);
    v_policy kyc.policies;
    v_risk JSONB;
    v_rating TEXT;
    v_level TEXT;
    v_was TEXT;
    v_raised BOOLEAN := FALSE;
    v_blockers JSONB;
    v_ready BOOLEAN;
    v_src UUID := kyc.manual_source();
BEGIN
    IF v_investor IS NULL THEN
        RAISE EXCEPTION 'No KYC case %', p_case USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
    v_risk := kyc.assess_risk(v_investor, p_on, clock_timestamp());
    v_rating := v_risk ->> 'rating';
    v_level := COALESCE(v_policy.due_level_by_rating ->> v_rating, 'STANDARD');
    v_was := COALESCE(kyc.value_of(p_case, 'KYCCASE_DUE_LEVEL', p_on, clock_timestamp()), 'STANDARD');
    PERFORM kyc.put(p_case, 'KYCCASE_RISK_SCORE', (v_risk ->> 'score'), v_src, p_on);
    PERFORM kyc.put(p_case, 'KYCCASE_RISK_PROPOSED', v_rating, v_src, p_on);
    IF array_position(ARRAY['SIMPLIFIED', 'STANDARD', 'ENHANCED'], v_level) > array_position(ARRAY['SIMPLIFIED', 'STANDARD', 'ENHANCED'], v_was) THEN
        PERFORM kyc.put(p_case, 'KYCCASE_DUE_LEVEL', v_level, v_src, p_on);
        PERFORM public.kyc_add_requirements(p_case, p_on);
        v_raised := TRUE;
    ELSE
        v_level := v_was;
    END IF;
    v_blockers := kyc.case_blockers(p_case, p_on);
    v_ready := (v_blockers ->> 'requirements')::int = 0 AND (v_blockers ->> 'sanctionsHits')::int = 0 AND v_rating <> 'PROHIBITED';
    PERFORM kyc.put(p_case, 'KYCCASE_STATUS', CASE WHEN v_ready THEN 'AWAITING_APPROVAL' ELSE 'IN_REVIEW' END, v_src, p_on);
    RETURN jsonb_build_object(
        'caseId', p_case, 'investorId', v_investor, 'score', (v_risk ->> 'score')::numeric, 'rating', v_rating,
        'prohibitedBy', v_risk -> 'prohibitedBy', 'factors', v_risk -> 'factors',
        'level', v_level, 'levelRaised', v_raised,
        'approvalsNeeded', COALESCE((v_policy.approvals_by_rating ->> v_rating)::int, 1),
        'blockingRequirements', (v_blockers ->> 'requirements')::int, 'openSanctionsHits', (v_blockers ->> 'sanctionsHits')::int,
        'ready', v_ready);
END;
$$;

/**
 * Decide a case: Approved, Approved with conditions, Rejected or Withdrawn,
 * with the rationale. The one writer of the investor's KYC Status, AML Risk
 * Rating, Approved On and Next KYC Review (decision 3); an administrator's case
 * writes only itself, since the fund's standing is read from it. Approval needs
 * every blocking requirement met and no open sanctions match; a rating other
 * than the proposed one needs its reason.
 */
CREATE OR REPLACE FUNCTION public.kyc_decide_case(
    p_case UUID, p_outcome TEXT, p_rationale TEXT, p_rating TEXT DEFAULT NULL, p_override_reason TEXT DEFAULT NULL,
    p_conditions TEXT DEFAULT NULL, p_decided_by TEXT DEFAULT NULL, p_decided_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_case);
    v_investor UUID := kyc.case_investor(p_case, p_decided_on);
    v_outcome TEXT := upper(btrim(COALESCE(p_outcome, '')));
    v_rationale TEXT := NULLIF(btrim(COALESCE(p_rationale, '')), '');
    v_proposed TEXT := kyc.value_of(p_case, 'KYCCASE_RISK_PROPOSED', p_decided_on, clock_timestamp());
    v_rating TEXT := upper(NULLIF(btrim(COALESCE(p_rating, '')), ''));
    v_status TEXT := kyc.value_of(p_case, 'KYCCASE_STATUS', p_decided_on, clock_timestamp());
    v_admin BOOLEAN := kyc.value_of(p_case, 'KYCCASE_TYPE', p_decided_on, clock_timestamp()) = 'ADMINISTRATOR_REPORT';
    v_policy kyc.policies;
    v_blockers JSONB;
    v_by TEXT := NULLIF(btrim(COALESCE(p_decided_by, '')), '');
    v_next DATE;
    v_src UUID := kyc.manual_source();
BEGIN
    IF v_investor IS NULL THEN
        RAISE EXCEPTION 'No KYC case %', p_case USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF v_status NOT IN ('OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL') THEN
        RAISE EXCEPTION 'The case is already decided (%)', lower(replace(v_status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    IF v_outcome NOT IN ('APPROVED', 'APPROVED_WITH_CONDITIONS', 'REJECTED', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'A case is approved, approved with conditions, rejected or withdrawn, not %', p_outcome USING ERRCODE = '22023';
    END IF;
    IF v_rationale IS NULL THEN
        RAISE EXCEPTION 'Give the rationale for the decision' USING ERRCODE = '22023';
    END IF;
    IF v_outcome = 'APPROVED_WITH_CONDITIONS' AND NULLIF(btrim(COALESCE(p_conditions, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Say what the conditions are and by when' USING ERRCODE = '22023';
    END IF;
    IF v_outcome IN ('APPROVED', 'APPROVED_WITH_CONDITIONS') THEN
        v_rating := COALESCE(v_rating, v_proposed);
        IF v_rating IS NULL THEN
            RAISE EXCEPTION 'Assess the case''s risk before approving it' USING ERRCODE = '22023';
        END IF;
        IF v_rating = 'PROHIBITED' THEN
            RAISE EXCEPTION 'A prohibited investor cannot be approved' USING ERRCODE = '22023';
        END IF;
        IF v_rating IS DISTINCT FROM v_proposed AND NULLIF(btrim(COALESCE(p_override_reason, '')), '') IS NULL THEN
            RAISE EXCEPTION 'The rating differs from the proposed %: give the reason for the override', lower(COALESCE(v_proposed, 'none')) USING ERRCODE = '22023';
        END IF;
        IF NOT v_admin THEN
            v_blockers := kyc.case_blockers(p_case, p_decided_on);
            IF (v_blockers ->> 'requirements')::int > 0 THEN
                RAISE EXCEPTION '% requirement(s) that block approval are not met', v_blockers ->> 'requirements' USING ERRCODE = '22023';
            END IF;
            IF (v_blockers ->> 'sanctionsHits')::int > 0 THEN
                RAISE EXCEPTION 'A sanctions match on the investor or one of its parties is open: decide it first' USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;
    IF v_by IS NULL THEN
        SELECT display_name INTO v_by FROM tenancy.profiles WHERE id = auth.uid();
    END IF;

    PERFORM kyc.put(p_case, 'KYCCASE_STATUS', v_outcome, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_DECISION_NOTE', v_rationale, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_CONDITIONS', p_conditions, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_RISK_APPROVED', v_rating, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_OVERRIDE_REASON', CASE WHEN v_rating IS DISTINCT FROM v_proposed THEN p_override_reason END, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_DECIDED_ON', p_decided_on::text, v_src, p_decided_on);
    PERFORM kyc.put(p_case, 'KYCCASE_DECIDED_BY', COALESCE(v_by, 'Workflow'), v_src, p_decided_on);

    IF NOT v_admin AND v_outcome <> 'WITHDRAWN' THEN
        SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
        PERFORM kyc.put(v_investor, 'INVESTOR_KYC_STATUS', kyc.case_standing(v_outcome), v_src, p_decided_on);
        IF v_rating IS NOT NULL THEN
            v_next := (p_decided_on + make_interval(months => COALESCE((v_policy.refresh_months ->> v_rating)::int, 24)))::date;
            PERFORM kyc.put(v_investor, 'INVESTOR_RISK_RATING', v_rating, v_src, p_decided_on);
            PERFORM kyc.put(v_investor, 'INVESTOR_KYC_APPROVED_ON', p_decided_on::text, v_src, p_decided_on);
            PERFORM kyc.put(v_investor, 'INVESTOR_KYC_NEXT_REVIEW', v_next::text, v_src, p_decided_on);
        END IF;
    END IF;
    RETURN jsonb_build_object('caseId', p_case, 'investorId', v_investor, 'outcome', v_outcome, 'rating', v_rating,
        'nextReview', v_next, 'administrator', v_admin);
END;
$$;

/**
 * Record a fund administrator's KYC report line for one investor as an
 * Administrator report case on that fund, awaiting one person's acceptance
 * (4.6). A later report for the same investor and fund updates the case still
 * awaiting acceptance rather than opening another.
 *
 *   { investorId, fundId, status, rating, approvedOn, nextReview, reportRef, reportedOn, note }
 */
CREATE OR REPLACE FUNCTION public.kyc_record_admin_case(p_line JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
DECLARE
    v_investor UUID := NULLIF(p_line ->> 'investorId', '')::uuid;
    v_fund UUID := NULLIF(p_line ->> 'fundId', '')::uuid;
    v_on DATE := COALESCE(NULLIF(p_line ->> 'reportedOn', '')::date, CURRENT_DATE);
    v_client UUID := kyc.client_of(v_investor);
    v_case UUID;
    v_already BOOLEAN := TRUE;
    v_status TEXT := upper(NULLIF(btrim(COALESCE(p_line ->> 'status', '')), ''));
    v_rating TEXT := upper(NULLIF(btrim(COALESCE(p_line ->> 'rating', '')), ''));
    v_src UUID := kyc.manual_source();
BEGIN
    IF v_client IS NULL OR v_fund IS NULL THEN
        RAISE EXCEPTION 'An administrator report line names an investor and a fund' USING ERRCODE = '22023';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF kyc.value_of(v_fund, 'FUND_KYC_PERFORMED_BY', v_on, clock_timestamp()) IS DISTINCT FROM 'ADMINISTRATOR' THEN
        RAISE EXCEPTION 'The fund''s KYC is not run by its administrator' USING ERRCODE = '22023';
    END IF;
    SELECT c INTO v_case
    FROM unnest(kyc.linked(ARRAY[v_investor], 'KYCCASE_INVESTOR', 'UP', v_on, clock_timestamp())) AS c
    WHERE v_fund = ANY (kyc.linked(ARRAY[c], 'KYCCASE_FUND', 'DOWN', v_on, clock_timestamp()))
      AND kyc.value_of(c, 'KYCCASE_TYPE', v_on, clock_timestamp()) = 'ADMINISTRATOR_REPORT'
      AND kyc.value_of(c, 'KYCCASE_STATUS', v_on, clock_timestamp()) IN ('OPEN', 'IN_REVIEW', 'AWAITING_APPROVAL')
    LIMIT 1;
    IF v_case IS NULL THEN
        v_already := FALSE;
        v_case := kyc.new_record('KYC_CASE', 'KYCCASE-', 'Administrator report · ' || to_char(v_on, 'DD Mon YYYY'),
                                 v_client, 'KYCCASE_INVESTOR', v_investor, v_on);
        PERFORM kyc.link(v_case, v_fund, 'KYCCASE_FUND', v_on);
        PERFORM kyc.put(v_case, 'KYCCASE_TYPE', 'ADMINISTRATOR_REPORT', v_src, v_on);
        PERFORM kyc.put(v_case, 'KYCCASE_OPENED_ON', v_on::text, v_src, v_on);
    END IF;
    PERFORM kyc.put(v_case, 'KYCCASE_STATUS', 'AWAITING_APPROVAL', v_src, v_on);
    PERFORM kyc.put(v_case, 'KYCCASE_RISK_PROPOSED', v_rating, v_src, v_on);
    -- An administrator's case is due again on the administrator's next review date.
    PERFORM kyc.put(v_case, 'KYCCASE_DUE_ON', NULLIF(p_line ->> 'nextReview', ''), v_src, v_on);
    PERFORM kyc.put(v_case, 'KYCCASE_CONDITIONS', concat_ws('. ',
        'Administrator reports ' || COALESCE(lower(replace(v_status, '_', ' ')), 'no status')
            || COALESCE(', approved ' || NULLIF(p_line ->> 'approvedOn', ''), '')
            || COALESCE(', next review ' || NULLIF(p_line ->> 'nextReview', ''), ''),
        'Report ' || NULLIF(p_line ->> 'reportRef', ''),
        NULLIF(p_line ->> 'note', '')), v_src, v_on);
    RETURN jsonb_build_object('caseId', v_case, 'already', v_already, 'investorId', v_investor, 'fundId', v_fund,
        'reportedStatus', v_status, 'rating', v_rating);
END;
$$;

/**
 * Decide an AML alert: Cleared or Escalated with the reason; Reported records
 * the SAR date and reference, which only kyc.sar may write or read.
 */
CREATE OR REPLACE FUNCTION public.kyc_decide_aml_alert(
    p_alert UUID, p_status TEXT, p_reason TEXT, p_sar_filed_on DATE DEFAULT NULL, p_sar_ref TEXT DEFAULT NULL, p_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, tenancy, public, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_alert);
    v_status TEXT := upper(btrim(COALESCE(p_status, '')));
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_src UUID := kyc.manual_source();
BEGIN
    IF v_client IS NULL OR kyc.value_of(p_alert, 'AMLALERT_TYPE', p_on, clock_timestamp()) IS NULL THEN
        RAISE EXCEPTION 'No AML alert %', p_alert USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF v_status NOT IN ('CLEARED', 'ESCALATED', 'REPORTED') THEN
        RAISE EXCEPTION 'An alert is cleared, escalated or reported, not %', p_status USING ERRCODE = '22023';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the alert is %', lower(v_status) USING ERRCODE = '22023';
    END IF;
    IF v_status = 'REPORTED' THEN
        IF NOT (tenancy.is_backend_caller() OR tenancy.has_permission(v_client, 'kyc.sar')) THEN
            RAISE EXCEPTION 'Recording a suspicious activity report needs the SAR permission' USING ERRCODE = '42501';
        END IF;
        IF p_sar_filed_on IS NULL OR NULLIF(btrim(COALESCE(p_sar_ref, '')), '') IS NULL THEN
            RAISE EXCEPTION 'A reported alert has the date the SAR was filed and its reference' USING ERRCODE = '22023';
        END IF;
    END IF;
    PERFORM kyc.put(p_alert, 'AMLALERT_STATUS', v_status, v_src, p_on);
    PERFORM kyc.put(p_alert, 'AMLALERT_REASON', v_reason, v_src, p_on);
    IF v_status = 'REPORTED' THEN
        PERFORM kyc.put(p_alert, 'AMLALERT_SAR_FILED_ON', p_sar_filed_on::text, v_src, p_on);
        PERFORM kyc.put(p_alert, 'AMLALERT_SAR_REF', btrim(p_sar_ref), v_src, p_on);
    END IF;
    RETURN jsonb_build_object('alertId', p_alert, 'status', v_status);
END;
$$;

COMMENT ON FUNCTION public.kyc_open_case(UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT) IS 'Opens a KYC case on an investor (or returns the open one of that type). Needs kyc.manage. docs/INVESTOR_KYC_AML.md 4.1.';
COMMENT ON FUNCTION public.kyc_add_requirements(UUID, DATE) IS 'Adds a case''s requirements from the client''s rules; evidence still good on an earlier case carries. Needs kyc.manage.';
COMMENT ON FUNCTION public.kyc_set_requirement(UUID, TEXT, TEXT, TEXT, DATE, DATE) IS 'Sets a requirement''s status, with expiry when verified and a reason when waived or rejected. Needs kyc.manage.';
COMMENT ON FUNCTION public.kyc_assess_case(UUID, DATE) IS 'Scores a case with kyc.assess_risk, keeps the proposed rating, raises the due diligence level when the rating calls for it. Needs kyc.manage.';
COMMENT ON FUNCTION public.kyc_decide_case(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) IS 'The one writer of a case decision and of the investor''s KYC status, rating, approval date and next review. Needs kyc.manage. A workflow''s Apply step calls it once the review has the approvals the policy asks for.';
COMMENT ON FUNCTION public.kyc_record_admin_case(JSONB) IS 'Records a fund administrator''s KYC report line as an Administrator report case awaiting acceptance. Needs kyc.manage. docs/INVESTOR_KYC_AML.md 4.6.';
COMMENT ON FUNCTION public.kyc_decide_aml_alert(UUID, TEXT, TEXT, DATE, TEXT, DATE) IS 'Clears, escalates or reports an AML alert. Reporting needs kyc.sar. docs/INVESTOR_KYC_AML.md 4.5.';

REVOKE ALL ON FUNCTION kyc.link_investor(UUID, UUID, TEXT, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.refuse_link_on_hold() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.manual_source() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.link(UUID, UUID, TEXT, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.words(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.case_investor(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.case_blockers(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_open_case(UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_add_requirements(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_set_requirement(UUID, TEXT, TEXT, TEXT, DATE, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_assess_case(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_decide_case(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_record_admin_case(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_decide_aml_alert(UUID, TEXT, TEXT, DATE, TEXT, DATE) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION kyc.link_investor(UUID, UUID, TEXT, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.manual_source() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.link(UUID, UUID, TEXT, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.words(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.case_investor(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.case_blockers(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_open_case(UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_add_requirements(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_set_requirement(UUID, TEXT, TEXT, TEXT, DATE, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_assess_case(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_decide_case(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_record_admin_case(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_decide_aml_alert(UUID, TEXT, TEXT, DATE, TEXT, DATE) TO authenticated, service_role;

-- ============================================================
-- 3. Many investors' overviews in one read (the KYC register)
-- ============================================================

-- kyc_investor_overview for each investor named, keyed by investor id. Security
-- invoker, as the one-investor read.
CREATE OR REPLACE FUNCTION public.kyc_investor_overviews(p_investors UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(i::text, public.kyc_investor_overview(i, p_as_of, p_knowledge)), '{}'::jsonb)
    FROM (SELECT DISTINCT unnest(p_investors) AS i) AS ids
    WHERE i IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.kyc_investor_overviews(UUID[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kyc_investor_overviews(UUID[], DATE, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
