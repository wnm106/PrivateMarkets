-- The KYC register timed out (Dec 16: "canceling statement due to statement
-- timeout", 16.8 s for 18 investors as a signed-in user against the 8 s limit).
--
-- kyc_investor_overviews scored each investor's risk and standing one at a
-- time, and each of those read links and values one record at a time: every
-- risk factor re-read the investor's roles, and the hits re-read them again,
-- so one investor took about a hundred small reads. Each read of
-- entity_relationships as a signed-in user pays its row-level check once per
-- statement (about 10 ms here, rising with the number of records), so the cost
-- was reads x that check, per investor.
--
-- Now the facts the interpreters read (roles, hits, commitments, cases, values)
-- are read for every investor at once, a handful of statements in all, and
-- the interpreters work on those facts. The one-investor functions keep their
-- signatures and call the batch with one investor, so there is still one
-- interpreter for risk (kyc.assess_risk_from) and one for standing
-- (kyc.standing_from).

-- ============================================================
-- 1. Facts read in bulk
-- ============================================================

CREATE TYPE kyc.link_fact AS (from_id UUID, to_id UUID);
CREATE TYPE kyc.value_fact AS (entity_id UUID, attribute_code TEXT, value TEXT);
CREATE TYPE kyc.role_fact AS (investor_id UUID, role_id UUID, party_id UUID, through_id UUID, role_type TEXT, ownership_pct NUMERIC);
CREATE TYPE kyc.hit_fact AS (investor_id UUID, hit_id UUID, result_id UUID, list_type TEXT, disposition TEXT);

-- The links of one type from a set of records, one statement for all of them:
-- UP from the record a link points at to the records that point at it, DOWN
-- the other way. from_id is the record started from. Read through the
-- compliance walker's one-hop reader, which keeps where each hop began.
CREATE OR REPLACE FUNCTION kyc.links_of(p_ids UUID[], p_relationship_code TEXT, p_direction TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS SETOF kyc.link_fact
LANGUAGE sql STABLE
SET search_path = kyc, compliance, pg_temp
AS $$
    SELECT h.origin, h.subject
    FROM compliance.hop_each(p_ids, p_ids, p_relationship_code, p_direction = 'UP', p_as_of, p_knowledge) AS h;
$$;

-- The KYC readers run as the signed-in caller; the hop reads under the
-- caller's row security like any other read.
GRANT EXECUTE ON FUNCTION compliance.hop_each(UUID[], UUID[], VARCHAR, BOOLEAN, DATE, TIMESTAMPTZ) TO authenticated;

-- Many records' winning text values of many attributes, through the shared
-- reader in one call. Multi-valued attributes give their values comma-joined.
CREATE OR REPLACE FUNCTION kyc.values_of(p_ids UUID[], p_attribute_codes TEXT[], p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS SETOF kyc.value_fact
LANGUAGE sql STABLE
SET search_path = kyc, golden_master, metadata_register, pg_temp
AS $$
    SELECT w.entity_id, a.attribute_code,
           string_agg(COALESCE(w.golden_value, w.golden_value_numeric::text, w.golden_value_date::text), ',' ORDER BY w.golden_value)
    FROM golden_master.winning_attribute_values(
        p_ids,
        ARRAY(SELECT id FROM metadata_register.attribute_register WHERE attribute_code = ANY (p_attribute_codes)),
        p_as_of, p_knowledge, FALSE) AS w
    JOIN metadata_register.attribute_register AS a ON a.id = w.attribute_id
    GROUP BY w.entity_id, a.attribute_code;
$$;

-- A value out of facts already read.
CREATE OR REPLACE FUNCTION kyc.fact_value(p_values kyc.value_fact[], p_entity_id UUID, p_attribute_code TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT v.value FROM unnest(p_values) AS v
    WHERE v.entity_id = p_entity_id AND v.attribute_code = p_attribute_code
    LIMIT 1;
$$;

-- The readers the interpreters already used, now over the bulk readers.
CREATE OR REPLACE FUNCTION kyc.value_of(p_entity_id UUID, p_attribute_code TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT v.value FROM kyc.values_of(ARRAY[p_entity_id], ARRAY[p_attribute_code], p_as_of, p_knowledge) AS v;
$$;

CREATE OR REPLACE FUNCTION kyc.linked(p_ids UUID[], p_relationship_code TEXT, p_direction TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS UUID[]
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(array_agg(DISTINCT l.to_id), '{}')
    FROM kyc.links_of(p_ids, p_relationship_code, p_direction, p_as_of, p_knowledge) AS l;
$$;

-- Every party holding a role in each investor, with the role. An ended role
-- leaves the tree at its end date.
CREATE OR REPLACE FUNCTION kyc.roles_of(p_investors UUID[], p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS SETOF kyc.role_fact
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    WITH r AS MATERIALIZED (
        SELECT l.from_id AS investor_id, l.to_id AS role_id
        FROM kyc.links_of(p_investors, 'KYCROLE_INVESTOR', 'UP', p_as_of, p_knowledge) AS l
    ), ids AS MATERIALIZED (
        SELECT ARRAY(SELECT DISTINCT role_id FROM r) AS a
    ), party AS (
        SELECT l.from_id AS role_id, (array_agg(l.to_id))[1] AS party_id
        FROM kyc.links_of((SELECT a FROM ids), 'KYCROLE_PARTY', 'DOWN', p_as_of, p_knowledge) AS l
        GROUP BY l.from_id
    ), through AS (
        SELECT l.from_id AS role_id, (array_agg(l.to_id))[1] AS through_id
        FROM kyc.links_of((SELECT a FROM ids), 'KYCROLE_THROUGH', 'DOWN', p_as_of, p_knowledge) AS l
        GROUP BY l.from_id
    ), v AS (
        SELECT v.entity_id AS role_id,
               max(v.value) FILTER (WHERE v.attribute_code = 'KYCROLE_TYPE') AS role_type,
               max(v.value) FILTER (WHERE v.attribute_code = 'KYCROLE_OWNERSHIP_PCT') AS ownership_pct,
               max(v.value) FILTER (WHERE v.attribute_code = 'KYCROLE_END') AS ended
        FROM kyc.values_of((SELECT a FROM ids), ARRAY['KYCROLE_TYPE', 'KYCROLE_OWNERSHIP_PCT', 'KYCROLE_END'], p_as_of, p_knowledge) AS v
        GROUP BY v.entity_id
    )
    SELECT r.investor_id, r.role_id, party.party_id, through.through_id, v.role_type, NULLIF(v.ownership_pct, '')::numeric
    FROM r
    LEFT JOIN party ON party.role_id = r.role_id
    LEFT JOIN through ON through.role_id = r.role_id
    LEFT JOIN v ON v.role_id = r.role_id
    WHERE COALESCE(NULLIF(v.ended, '')::date, DATE '9999-12-31') >= p_as_of;
$$;

-- The hits on each investor's own screenings and its parties', with their
-- list type and disposition. p_roles: the investors' roles from kyc.roles_of.
CREATE OR REPLACE FUNCTION kyc.hits_of(p_investors UUID[], p_roles kyc.role_fact[], p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS SETOF kyc.hit_fact
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    WITH parties AS MATERIALIZED (
        SELECT DISTINCT r.investor_id, r.party_id FROM unnest(p_roles) AS r WHERE r.party_id IS NOT NULL
    ), results AS MATERIALIZED (
        SELECT l.from_id AS investor_id, l.to_id AS result_id
        FROM kyc.links_of(p_investors, 'SCREEN_SUBJECT_INVESTOR', 'UP', p_as_of, p_knowledge) AS l
        UNION
        SELECT p.investor_id, l.to_id
        FROM kyc.links_of(ARRAY(SELECT DISTINCT party_id FROM parties), 'SCREEN_SUBJECT_PARTY', 'UP', p_as_of, p_knowledge) AS l
        JOIN parties AS p ON p.party_id = l.from_id
    ), hits AS MATERIALIZED (
        SELECT l.from_id AS result_id, l.to_id AS hit_id
        FROM kyc.links_of(ARRAY(SELECT DISTINCT result_id FROM results), 'SCRHIT_RESULT', 'UP', p_as_of, p_knowledge) AS l
    ), v AS (
        SELECT v.entity_id AS hit_id,
               max(v.value) FILTER (WHERE v.attribute_code = 'SCRHIT_LIST_TYPE') AS list_type,
               max(v.value) FILTER (WHERE v.attribute_code = 'SCRHIT_DISPOSITION') AS disposition
        FROM kyc.values_of(ARRAY(SELECT DISTINCT hit_id FROM hits), ARRAY['SCRHIT_LIST_TYPE', 'SCRHIT_DISPOSITION'], p_as_of, p_knowledge) AS v
        GROUP BY v.entity_id
    )
    SELECT r.investor_id, h.hit_id, r.result_id, v.list_type, COALESCE(v.disposition, 'OPEN')
    FROM results AS r
    JOIN hits AS h ON h.result_id = r.result_id
    LEFT JOIN v ON v.hit_id = h.hit_id;
$$;

CREATE OR REPLACE FUNCTION kyc.investor_roles(p_investor UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (role_id UUID, party_id UUID, through_id UUID, role_type TEXT, ownership_pct NUMERIC)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT r.role_id, r.party_id, r.through_id, r.role_type, r.ownership_pct
    FROM kyc.roles_of(ARRAY[p_investor], p_as_of, p_knowledge) AS r;
$$;

CREATE OR REPLACE FUNCTION kyc.investor_hits(p_investor UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (hit_id UUID, result_id UUID, list_type TEXT, disposition TEXT)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT h.hit_id, h.result_id, h.list_type, h.disposition
    FROM kyc.hits_of(ARRAY[p_investor], ARRAY(SELECT r FROM kyc.roles_of(ARRAY[p_investor], p_as_of, p_knowledge) AS r), p_as_of, p_knowledge) AS h;
$$;

-- ============================================================
-- 2. The risk score: one interpreter, over facts
-- ============================================================

-- The attributes risk reads: of the investor (its domicile, and any attribute
-- a client's factor reads directly) and of its parties.
CREATE OR REPLACE FUNCTION kyc.risk_attribute_codes()
RETURNS TEXT[]
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT ARRAY['INVESTOR_DOMICILE', 'KYCPARTY_RESIDENCE', 'KYCPARTY_NATIONALITY', 'KYCPARTY_INCORPORATED_IN',
                 'KYCPARTY_PEP_CLASS', 'KYCPARTY_BEARER_SHARES']
        || ARRAY(SELECT DISTINCT f.reads FROM kyc.risk_factors AS f WHERE f.is_active AND f.reads IS NOT NULL);
$$;

-- A measure a risk factor reads, worked out for one investor from its facts:
-- its roles, its hits, and the values of it and its parties.
CREATE OR REPLACE FUNCTION kyc.risk_measure_from(
    p_investor UUID, p_reads TEXT, p_client UUID,
    p_roles kyc.role_fact[], p_hits kyc.hit_fact[], p_values kyc.value_fact[], p_as_of DATE)
RETURNS TABLE (value TEXT, numeric_value NUMERIC, read_from JSONB)
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_countries TEXT[];
    v_worst TEXT;
    v_n NUMERIC;
    v_parties UUID[];
BEGIN
    SELECT COALESCE(array_agg(DISTINCT r.party_id), '{}') INTO v_parties FROM unnest(p_roles) AS r WHERE r.party_id IS NOT NULL;

    IF p_reads = 'COUNTRY_RISK' THEN
        -- The worst AML country risk among the investor's domicile and every party's residence, nationality and incorporation.
        SELECT array_agg(DISTINCT c) INTO v_countries
        FROM (
            SELECT kyc.fact_value(p_values, p_investor, 'INVESTOR_DOMICILE') AS c
            UNION ALL
            SELECT unnest(string_to_array(kyc.fact_value(p_values, p, a), ','))
            FROM unnest(v_parties) AS p, unnest(ARRAY['KYCPARTY_RESIDENCE', 'KYCPARTY_NATIONALITY', 'KYCPARTY_INCORPORATED_IN']) AS a
        ) AS x WHERE c IS NOT NULL AND c <> '';
        SELECT r.rating INTO v_worst
        FROM unnest(COALESCE(v_countries, '{}')) AS c
        JOIN kyc.country_risk AS r ON r.client_id = p_client AND r.country_code = c AND p_as_of BETWEEN r.valid_from AND r.valid_to
        ORDER BY array_position(ARRAY['LOW', 'MEDIUM', 'HIGH', 'PROHIBITED'], r.rating) DESC
        LIMIT 1;
        RETURN QUERY SELECT COALESCE(v_worst, 'LOW'), NULL::numeric,
            jsonb_build_object('countries', COALESCE(to_jsonb(v_countries), '[]'::jsonb), 'parties', cardinality(v_parties));
    ELSIF p_reads = 'PEP_AMONG_PARTIES' THEN
        SELECT count(*) INTO v_n FROM unnest(v_parties) AS p
        WHERE COALESCE(kyc.fact_value(p_values, p, 'KYCPARTY_PEP_CLASS'), 'NOT_PEP') NOT IN ('NOT_PEP', '');
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('peps', v_n, 'parties', cardinality(v_parties));
    ELSIF p_reads = 'OWNERSHIP_LAYERS' THEN
        -- The longest chain from the investor to a natural person, through roles held through other parties.
        WITH RECURSIVE roles AS (
            SELECT * FROM unnest(p_roles) AS r WHERE r.role_type IN ('OWNER', 'CONTROLLER', 'GENERAL_PARTNER')
        ), chain AS (
            SELECT roles.party_id, 1 AS depth, ARRAY[roles.party_id] AS seen FROM roles WHERE roles.through_id IS NULL
            UNION ALL
            SELECT r.party_id, c.depth + 1, c.seen || r.party_id
            FROM chain AS c JOIN roles AS r ON r.through_id = c.party_id
            WHERE NOT r.party_id = ANY (c.seen) AND c.depth < 12
        )
        SELECT COALESCE(max(depth), 0) INTO v_n FROM chain;
        RETURN QUERY SELECT v_n::text, v_n, jsonb_build_object('layers', v_n);
    ELSIF p_reads = 'BEARER_SHARES' THEN
        SELECT count(*) INTO v_n FROM unnest(v_parties) AS p WHERE kyc.fact_value(p_values, p, 'KYCPARTY_BEARER_SHARES') IN ('true', 't', 'TRUE');
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('parties', v_n);
    ELSIF p_reads IN ('CONFIRMED_ADVERSE_MEDIA', 'CONFIRMED_SANCTIONS') THEN
        SELECT count(*) INTO v_n FROM unnest(p_hits) AS h
        WHERE h.disposition = 'TRUE_MATCH' AND h.list_type = CASE WHEN p_reads = 'CONFIRMED_SANCTIONS' THEN 'SANCTIONS' ELSE 'ADVERSE_MEDIA' END;
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('confirmedHits', v_n);
    ELSE
        -- An attribute of the investor.
        RETURN QUERY SELECT kyc.fact_value(p_values, p_investor, p_reads), NULL::numeric, jsonb_build_object('attribute', p_reads);
    END IF;
END;
$$;

-- An investor's AML risk on a date from its facts: each factor's value,
-- points and what it read; the score; and the rating its client's bands give,
-- or Prohibited when a factor's value prohibits. Nothing else scores risk.
CREATE OR REPLACE FUNCTION kyc.assess_risk_from(
    p_investor UUID, p_client UUID,
    p_roles kyc.role_fact[], p_hits kyc.hit_fact[], p_values kyc.value_fact[], p_as_of DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_policy kyc.policies;
    v_factor kyc.risk_factors;
    v_measure RECORD;
    v_points RECORD;
    v_factors JSONB := '[]'::jsonb;
    v_score NUMERIC := 0;
    v_prohibited TEXT[] := '{}';
    v_rating TEXT;
BEGIN
    IF p_client IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = p_client;
    FOR v_factor IN SELECT * FROM kyc.risk_factors WHERE client_id = p_client AND is_active ORDER BY display_order, factor_code LOOP
        SELECT * INTO v_measure FROM kyc.risk_measure_from(p_investor, v_factor.reads, p_client, p_roles, p_hits, p_values, p_as_of);
        SELECT * INTO v_points FROM kyc.band_points(v_factor.bands, v_measure.value);
        v_score := v_score + COALESCE(v_points.points, 0);
        IF upper(COALESCE(v_measure.value, '')) = ANY (ARRAY(SELECT upper(x) FROM unnest(v_factor.prohibits) AS x)) THEN
            v_prohibited := v_prohibited || v_factor.label;
        END IF;
        v_factors := v_factors || jsonb_build_object(
            'factor', v_factor.factor_code,
            'label', v_factor.label,
            'reads', v_factor.reads,
            'value', v_measure.value,
            'points', COALESCE(v_points.points, 0),
            'band', v_points.band,
            'readFrom', v_measure.read_from,
            'prohibits', upper(COALESCE(v_measure.value, '')) = ANY (ARRAY(SELECT upper(x) FROM unnest(v_factor.prohibits) AS x))
        );
    END LOOP;
    SELECT b ->> 'rating' INTO v_rating
    FROM jsonb_array_elements(COALESCE(v_policy.rating_bands, '[{"rating": "LOW", "from": 0}, {"rating": "MEDIUM", "from": 4}, {"rating": "HIGH", "from": 8}]'::jsonb)) AS b
    WHERE v_score >= COALESCE((b ->> 'from')::numeric, 0)
    ORDER BY COALESCE((b ->> 'from')::numeric, 0) DESC
    LIMIT 1;
    IF cardinality(v_prohibited) > 0 THEN
        v_rating := 'PROHIBITED';
    END IF;
    RETURN jsonb_build_object(
        'investorId', p_investor,
        'asOf', p_as_of,
        'factors', v_factors,
        'score', v_score,
        'rating', COALESCE(v_rating, 'LOW'),
        'prohibitedBy', to_jsonb(v_prohibited),
        'bands', COALESCE(v_policy.rating_bands, '[]'::jsonb),
        'hasPolicy', v_policy.id IS NOT NULL
    );
END;
$$;

-- Many investors' risk: their facts read once for all, then each scored.
CREATE OR REPLACE FUNCTION kyc.assess_risks(p_investors UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS TABLE (investor_id UUID, risk JSONB)
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_ids UUID[] := ARRAY(SELECT DISTINCT i FROM unnest(p_investors) AS i WHERE i IS NOT NULL);
    v_roles kyc.role_fact[];
    v_hits kyc.hit_fact[];
    v_values kyc.value_fact[];
BEGIN
    v_roles := ARRAY(SELECT r FROM kyc.roles_of(v_ids, p_as_of, p_knowledge) AS r);
    v_hits := ARRAY(SELECT h FROM kyc.hits_of(v_ids, v_roles, p_as_of, p_knowledge) AS h);
    v_values := ARRAY(SELECT v FROM kyc.values_of(
        v_ids || ARRAY(SELECT DISTINCT r.party_id FROM unnest(v_roles) AS r WHERE r.party_id IS NOT NULL),
        kyc.risk_attribute_codes(), p_as_of, p_knowledge) AS v);
    RETURN QUERY
    WITH ids AS (
        SELECT i FROM unnest(v_ids) AS i
    ), ro AS (
        SELECT r.investor_id, array_agg(r) AS roles FROM unnest(v_roles) AS r GROUP BY r.investor_id
    ), hi AS (
        SELECT h.investor_id, array_agg(h) AS hits FROM unnest(v_hits) AS h GROUP BY h.investor_id
    ), members AS (
        SELECT i AS investor_id, i AS entity_id FROM ids
        UNION
        SELECT r.investor_id, r.party_id FROM unnest(v_roles) AS r WHERE r.party_id IS NOT NULL
    ), va AS (
        SELECT m.investor_id, array_agg(v) AS vals
        FROM members AS m JOIN unnest(v_values) AS v ON v.entity_id = m.entity_id
        GROUP BY m.investor_id
    )
    SELECT ids.i, kyc.assess_risk_from(ids.i, kyc.client_of(ids.i),
                                       COALESCE(ro.roles, '{}'), COALESCE(hi.hits, '{}'), COALESCE(va.vals, '{}'), p_as_of)
    FROM ids
    LEFT JOIN ro ON ro.investor_id = ids.i
    LEFT JOIN hi ON hi.investor_id = ids.i
    LEFT JOIN va ON va.investor_id = ids.i;
END;
$$;

-- One investor's risk: the batch with one. The KYC tab, the register, the
-- case's approval step and the assistant all come here.
CREATE OR REPLACE FUNCTION kyc.assess_risk(p_investor UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT r.risk FROM kyc.assess_risks(ARRAY[p_investor], p_as_of, p_knowledge) AS r;
$$;

-- One measure for one investor, read fresh. Kept for callers outside the score.
CREATE OR REPLACE FUNCTION kyc.risk_measure(p_investor UUID, p_reads TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (value TEXT, numeric_value NUMERIC, read_from JSONB)
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_roles kyc.role_fact[] := ARRAY(SELECT r FROM kyc.roles_of(ARRAY[p_investor], p_as_of, p_knowledge) AS r);
    v_hits kyc.hit_fact[];
    v_values kyc.value_fact[];
BEGIN
    v_hits := ARRAY(SELECT h FROM kyc.hits_of(ARRAY[p_investor], v_roles, p_as_of, p_knowledge) AS h);
    v_values := ARRAY(SELECT v FROM kyc.values_of(
        p_investor || ARRAY(SELECT DISTINCT r.party_id FROM unnest(v_roles) AS r WHERE r.party_id IS NOT NULL),
        kyc.risk_attribute_codes() || p_reads, p_as_of, p_knowledge) AS v);
    RETURN QUERY SELECT * FROM kyc.risk_measure_from(p_investor, p_reads, kyc.client_of(p_investor), v_roles, v_hits, v_values, p_as_of);
END;
$$;

-- ============================================================
-- 3. Where an investor stands: one interpreter, over facts
-- ============================================================

-- One investor's standing from its facts. With a fund: in that fund, reading
-- the administrator's case for it when the fund's administrator runs KYC, else
-- the manager's. With no fund: the worst across the funds it has a commitment
-- to, and the manager's own.
--
--   p_hits        the investor's hits (kyc.hits_of)
--   p_funds       the funds it has a commitment to
--   p_cases       its KYC cases
--   p_case_funds  each case's fund (from_id case, to_id fund)
--   p_values      INVESTOR_KYC_STATUS / _NEXT_REVIEW of the investor, FUND_KYC_PERFORMED_BY of
--                 the funds, KYCCASE_OPENED_ON / _STATUS / _DUE_ON of the cases
CREATE OR REPLACE FUNCTION kyc.standing_from(
    p_investor UUID, p_fund UUID,
    p_hits kyc.hit_fact[], p_funds UUID[], p_cases UUID[], p_case_funds kyc.link_fact[], p_values kyc.value_fact[], p_as_of DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_stored TEXT;
    v_standing TEXT;
    v_because TEXT;
    v_next DATE;
    v_hold_hit UUID;
    v_admin_case UUID;
    v_case_status TEXT;
    v_fund UUID;
    v_each JSONB;
    v_worst JSONB;
BEGIN
    IF p_investor IS NULL THEN
        RETURN NULL;
    END IF;

    -- An open sanctions hit, or a confirmed sanctions match, holds the investor everywhere.
    SELECT h.hit_id INTO v_hold_hit
    FROM unnest(p_hits) AS h
    WHERE h.list_type = 'SANCTIONS' AND h.disposition IN ('OPEN', 'TRUE_MATCH', 'ESCALATED')
    ORDER BY (h.disposition = 'TRUE_MATCH') DESC
    LIMIT 1;

    IF p_fund IS NULL THEN
        -- Every fund the investor has a commitment to, read one at a time; the worst wins.
        v_worst := NULL;
        FOREACH v_fund IN ARRAY COALESCE(p_funds, '{}') LOOP
            IF kyc.fact_value(p_values, v_fund, 'FUND_KYC_PERFORMED_BY') = 'ADMINISTRATOR' THEN
                v_each := kyc.standing_from(p_investor, v_fund, p_hits, p_funds, p_cases, p_case_funds, p_values, p_as_of);
                IF v_worst IS NULL OR kyc.standing_rank(v_each ->> 'standing') < kyc.standing_rank(v_worst ->> 'standing') THEN
                    v_worst := v_each;
                END IF;
            END IF;
        END LOOP;
    END IF;

    IF p_fund IS NOT NULL AND kyc.fact_value(p_values, p_fund, 'FUND_KYC_PERFORMED_BY') = 'ADMINISTRATOR' THEN
        -- The administrator's latest case for this investor in this fund.
        SELECT c INTO v_admin_case
        FROM unnest(COALESCE(p_cases, '{}')) AS c
        WHERE EXISTS (SELECT 1 FROM unnest(p_case_funds) AS cf WHERE cf.from_id = c AND cf.to_id = p_fund)
        ORDER BY kyc.fact_value(p_values, c, 'KYCCASE_OPENED_ON') DESC NULLS LAST
        LIMIT 1;
        v_case_status := kyc.fact_value(p_values, v_admin_case, 'KYCCASE_STATUS');
        v_stored := COALESCE(kyc.case_standing(v_case_status), 'NOT_STARTED');
        v_next := NULLIF(kyc.fact_value(p_values, v_admin_case, 'KYCCASE_DUE_ON'), '')::date;
        IF v_stored = 'CLEARED' THEN
            v_next := NULL;
        END IF;
    ELSE
        v_stored := COALESCE(NULLIF(kyc.fact_value(p_values, p_investor, 'INVESTOR_KYC_STATUS'), ''), 'NOT_STARTED');
        v_next := NULLIF(kyc.fact_value(p_values, p_investor, 'INVESTOR_KYC_NEXT_REVIEW'), '')::date;
    END IF;

    v_standing := v_stored;
    IF v_hold_hit IS NOT NULL THEN
        v_standing := 'ON_HOLD';
        v_because := 'SANCTIONS_HIT';
    ELSIF v_stored = 'CLEARED' AND v_next IS NOT NULL AND v_next < p_as_of THEN
        v_standing := 'REFRESH_DUE';
        v_because := 'REVIEW_PAST';
    END IF;

    v_each := jsonb_build_object(
        'investorId', p_investor,
        'fundId', p_fund,
        'standing', v_standing,
        'stored', v_stored,
        'because', v_because,
        'nextReview', v_next,
        'holdHitId', v_hold_hit,
        'caseId', v_admin_case,
        'byAdministrator', v_admin_case IS NOT NULL OR (p_fund IS NOT NULL AND kyc.fact_value(p_values, p_fund, 'FUND_KYC_PERFORMED_BY') = 'ADMINISTRATOR')
    );
    IF v_worst IS NOT NULL AND kyc.standing_rank(v_worst ->> 'standing') < kyc.standing_rank(v_standing) THEN
        RETURN v_worst || jsonb_build_object('fundId', v_worst -> 'fundId', 'manager', v_each);
    END IF;
    RETURN v_each;
END;
$$;

-- Many investors' standing, in one fund or (p_fund NULL) across their funds:
-- their facts read once for all, then each worked out.
CREATE OR REPLACE FUNCTION kyc.standings_of(p_investors UUID[], p_fund UUID DEFAULT NULL, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS TABLE (investor_id UUID, standing JSONB)
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_ids UUID[] := ARRAY(SELECT DISTINCT i FROM unnest(p_investors) AS i WHERE i IS NOT NULL);
    v_roles kyc.role_fact[];
    v_hits kyc.hit_fact[];
    v_funds kyc.link_fact[];
    v_cases kyc.link_fact[];
    v_case_funds kyc.link_fact[];
    v_values kyc.value_fact[];
BEGIN
    v_roles := ARRAY(SELECT r FROM kyc.roles_of(v_ids, p_as_of, p_knowledge) AS r);
    v_hits := ARRAY(SELECT h FROM kyc.hits_of(v_ids, v_roles, p_as_of, p_knowledge) AS h);
    -- investor -> fund, through its commitments.
    v_funds := ARRAY(
        SELECT DISTINCT ROW(c.from_id, f.to_id)::kyc.link_fact
        FROM kyc.links_of(v_ids, 'COMMITMENT_INVESTOR', 'UP', p_as_of, p_knowledge) AS c
        JOIN kyc.links_of(ARRAY(SELECT l.to_id FROM kyc.links_of(v_ids, 'COMMITMENT_INVESTOR', 'UP', p_as_of, p_knowledge) AS l),
                          'COMMITMENT_FUND', 'DOWN', p_as_of, p_knowledge) AS f ON f.from_id = c.to_id);
    v_cases := ARRAY(SELECT l FROM kyc.links_of(v_ids, 'KYCCASE_INVESTOR', 'UP', p_as_of, p_knowledge) AS l);
    v_case_funds := ARRAY(SELECT l FROM kyc.links_of(ARRAY(SELECT c.to_id FROM unnest(v_cases) AS c), 'KYCCASE_FUND', 'DOWN', p_as_of, p_knowledge) AS l);
    v_values := ARRAY(SELECT v FROM kyc.values_of(
        v_ids
            || ARRAY(SELECT f.to_id FROM unnest(v_funds) AS f)
            || ARRAY(SELECT c.to_id FROM unnest(v_cases) AS c)
            || ARRAY(SELECT cf.to_id FROM unnest(v_case_funds) AS cf)
            || p_fund,
        ARRAY['INVESTOR_KYC_STATUS', 'INVESTOR_KYC_NEXT_REVIEW', 'FUND_KYC_PERFORMED_BY',
              'KYCCASE_OPENED_ON', 'KYCCASE_STATUS', 'KYCCASE_DUE_ON'],
        p_as_of, p_knowledge) AS v);
    RETURN QUERY
    WITH ids AS (
        SELECT i FROM unnest(v_ids) AS i
    ), hi AS (
        SELECT h.investor_id, array_agg(h) AS hits FROM unnest(v_hits) AS h GROUP BY h.investor_id
    ), fu AS (
        SELECT f.from_id AS investor_id, array_agg(f.to_id) AS funds FROM unnest(v_funds) AS f GROUP BY f.from_id
    ), ca AS (
        SELECT c.from_id AS investor_id, array_agg(c.to_id) AS cases FROM unnest(v_cases) AS c GROUP BY c.from_id
    ), cf AS (
        SELECT c.from_id AS investor_id, array_agg(l) AS case_funds
        FROM unnest(v_cases) AS c JOIN unnest(v_case_funds) AS l ON l.from_id = c.to_id
        GROUP BY c.from_id
    ), members AS (
        SELECT i AS investor_id, i AS entity_id FROM ids
        UNION SELECT i, p_fund FROM ids WHERE p_fund IS NOT NULL
        UNION SELECT f.from_id, f.to_id FROM unnest(v_funds) AS f
        UNION SELECT c.from_id, c.to_id FROM unnest(v_cases) AS c
        UNION SELECT c.from_id, l.to_id FROM unnest(v_cases) AS c JOIN unnest(v_case_funds) AS l ON l.from_id = c.to_id
    ), va AS (
        SELECT m.investor_id, array_agg(v) AS vals
        FROM members AS m JOIN unnest(v_values) AS v ON v.entity_id = m.entity_id
        GROUP BY m.investor_id
    )
    SELECT ids.i, kyc.standing_from(ids.i, p_fund, COALESCE(hi.hits, '{}'), COALESCE(fu.funds, '{}'), COALESCE(ca.cases, '{}'),
                                    COALESCE(cf.case_funds, '{}'), COALESCE(va.vals, '{}'), p_as_of)
    FROM ids
    LEFT JOIN hi ON hi.investor_id = ids.i
    LEFT JOIN fu ON fu.investor_id = ids.i
    LEFT JOIN ca ON ca.investor_id = ids.i
    LEFT JOIN cf ON cf.investor_id = ids.i
    LEFT JOIN va ON va.investor_id = ids.i;
END;
$$;

-- One investor's standing on a date, with why: the batch with one.
--
--   standing  CLEARED, IN_REVIEW, REFRESH_DUE, NOT_STARTED, REJECTED or ON_HOLD
--   stored    the status the last decision wrote (INVESTOR_KYC_STATUS) or the administrator's case's
--   because   what overrode it: a past review date, an open or confirmed sanctions hit
CREATE OR REPLACE FUNCTION kyc.investor_standing(p_investor UUID, p_fund UUID DEFAULT NULL, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT s.standing FROM kyc.standings_of(ARRAY[p_investor], p_fund, p_as_of, p_knowledge) AS s;
$$;

CREATE OR REPLACE FUNCTION kyc.investor_standings(p_investors UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS TABLE (investor_id UUID, standing JSONB)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT s.investor_id, s.standing FROM kyc.standings_of(p_investors, NULL, p_as_of, p_knowledge) AS s;
$$;

CREATE OR REPLACE FUNCTION public.kyc_investor_standings(p_investors UUID[], p_fund UUID DEFAULT NULL, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(s.standing ORDER BY o.n), '[]'::jsonb)
    FROM (SELECT i, min(n) AS n FROM unnest(p_investors[1:500]) WITH ORDINALITY AS t(i, n) GROUP BY i) AS o
    JOIN kyc.standings_of(p_investors[1:500], p_fund, p_as_of, p_knowledge) AS s ON s.investor_id = o.i;
$$;

-- ============================================================
-- 4. The register and the investor page's overview
-- ============================================================

CREATE OR REPLACE FUNCTION kyc.policy_json(p_client UUID)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT jsonb_build_object(
        'uboThresholdPct', p.ubo_threshold_pct,
        'highRiskUboThresholdPct', p.high_risk_ubo_threshold_pct,
        'reviewNoticeDays', p.review_notice_days,
        'refreshMonths', p.refresh_months,
        'approvalsByRating', p.approvals_by_rating,
        'approvalsByHitList', p.approvals_by_hit_list,
        'dueLevelByRating', p.due_level_by_rating,
        'defaultScreeningProvider', p.default_screening_provider)
    FROM kyc.policies AS p
    WHERE p.client_id = p_client;
$$;

-- kyc_investor_overview for each investor named, keyed by investor id: risk
-- and standing each read in one pass for all of them. Security invoker.
CREATE OR REPLACE FUNCTION public.kyc_investor_overviews(p_investors UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(r.investor_id::text, jsonb_build_object(
               'risk', r.risk,
               'standing', s.standing,
               'policy', kyc.policy_json(kyc.client_of(r.investor_id)))), '{}'::jsonb)
    FROM kyc.assess_risks(p_investors, p_as_of, p_knowledge) AS r
    LEFT JOIN kyc.standings_of(p_investors, NULL, p_as_of, p_knowledge) AS s ON s.investor_id = r.investor_id;
$$;

CREATE OR REPLACE FUNCTION public.kyc_investor_overview(p_investor UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(public.kyc_investor_overviews(ARRAY[p_investor], p_as_of, p_knowledge) -> p_investor::text,
                    jsonb_build_object('risk', NULL, 'standing', NULL, 'policy', NULL));
$$;

-- ============================================================
-- 5. The review queue, over the same bulk reads
-- ============================================================

-- What waits on a compliance decision across the investors given (as
-- 20270450130000 describes it), with each kind's links and values read once
-- for every investor rather than per investor and per item.
CREATE OR REPLACE FUNCTION public.kyc_review_queue(p_investor_ids UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
    WITH st AS MATERIALIZED (
        SELECT * FROM kyc.standings_of(p_investor_ids, NULL, p_as_of, p_knowledge)
    ), rt AS MATERIALIZED (
        SELECT * FROM kyc.values_of(p_investor_ids, ARRAY['INVESTOR_RISK_RATING'], p_as_of, p_knowledge)
    ), inv AS MATERIALIZED (
        SELECT i AS investor_id, st.standing, rt.value AS rating, p.review_notice_days, p.approvals_by_hit_list
        FROM (SELECT DISTINCT i FROM unnest(p_investor_ids) AS i WHERE i IS NOT NULL) AS ids
        LEFT JOIN st ON st.investor_id = ids.i
        LEFT JOIN rt ON rt.entity_id = ids.i
        LEFT JOIN kyc.policies AS p ON p.client_id = kyc.client_of(ids.i)
    ), open_hits AS MATERIALIZED (
        SELECT h.*
        FROM kyc.hits_of(p_investor_ids, ARRAY(SELECT r FROM kyc.roles_of(p_investor_ids, p_as_of, p_knowledge) AS r), p_as_of, p_knowledge) AS h
        WHERE h.disposition IN ('OPEN', 'ESCALATED')
    ), hv AS MATERIALIZED (
        SELECT ARRAY(SELECT v FROM kyc.values_of(
            ARRAY(SELECT hit_id FROM open_hits) || ARRAY(SELECT result_id FROM open_hits),
            ARRAY['SCRHIT_LIST_SOURCE', 'SCRHIT_SCORE', 'SCRHIT_MATCHED_NAME', 'SCREEN_RUN_AT'], p_as_of, p_knowledge) AS v) AS a
    ), hits AS (
        SELECT DISTINCT ON (h.hit_id)
               'HIT' AS kind, inv.investor_id, h.hit_id AS item_id, s.subject_id AS about_id,
               h.list_type AS detail_code,
               NULLIF(kyc.fact_value((SELECT a FROM hv), h.result_id, 'SCREEN_RUN_AT'), '')::timestamptz::date AS raised_on,
               NULL::date AS due_on, inv.rating,
               jsonb_build_object('disposition', h.disposition, 'list', kyc.fact_value((SELECT a FROM hv), h.hit_id, 'SCRHIT_LIST_SOURCE'),
                                  'score', NULLIF(kyc.fact_value((SELECT a FROM hv), h.hit_id, 'SCRHIT_SCORE'), '')::numeric,
                                  'matchedName', kyc.fact_value((SELECT a FROM hv), h.hit_id, 'SCRHIT_MATCHED_NAME'),
                                  'resultId', h.result_id,
                                  'approvals', COALESCE((inv.approvals_by_hit_list ->> h.list_type)::int, 1)) AS extra
        FROM inv
        JOIN open_hits AS h ON h.investor_id = inv.investor_id
        CROSS JOIN LATERAL kyc.result_subject(h.result_id, p_as_of, p_knowledge) AS s
        ORDER BY h.hit_id, inv.investor_id
    ), alert_links AS MATERIALIZED (
        SELECT * FROM kyc.links_of(p_investor_ids, 'AMLALERT_INVESTOR', 'UP', p_as_of, p_knowledge)
    ), av AS MATERIALIZED (
        SELECT ARRAY(SELECT v FROM kyc.values_of(
            ARRAY(SELECT to_id FROM alert_links),
            ARRAY['AMLALERT_TYPE', 'AMLALERT_RAISED_ON', 'AMLALERT_STATUS', 'AMLALERT_AMOUNT', 'AMLALERT_DETAIL'], p_as_of, p_knowledge) AS v) AS a
    ), alerts AS (
        SELECT 'AML' AS kind, inv.investor_id, l.to_id AS item_id, NULL::uuid AS about_id,
               kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_TYPE') AS detail_code,
               NULLIF(kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_RAISED_ON'), '')::date AS raised_on,
               NULL::date AS due_on, inv.rating,
               jsonb_build_object('status', kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_STATUS'),
                                  'amount', NULLIF(kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_AMOUNT'), '')::numeric,
                                  'seen', kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_DETAIL')) AS extra
        FROM inv
        JOIN alert_links AS l ON l.from_id = inv.investor_id
        WHERE COALESCE(kyc.fact_value((SELECT a FROM av), l.to_id, 'AMLALERT_STATUS'), 'OPEN') IN ('OPEN', 'ESCALATED')
    ), case_links AS MATERIALIZED (
        SELECT * FROM kyc.links_of(p_investor_ids, 'KYCCASE_INVESTOR', 'UP', p_as_of, p_knowledge)
    ), req_links AS MATERIALIZED (
        -- from_id the case, to_id the requirement.
        SELECT * FROM kyc.links_of(ARRAY(SELECT DISTINCT to_id FROM case_links), 'KYCREQ_CASE', 'UP', p_as_of, p_knowledge)
    ), req_party AS MATERIALIZED (
        SELECT l.from_id AS req_id, (array_agg(l.to_id))[1] AS party_id
        FROM kyc.links_of(ARRAY(SELECT DISTINCT to_id FROM req_links), 'KYCREQ_PARTY', 'DOWN', p_as_of, p_knowledge) AS l
        GROUP BY l.from_id
    ), cv AS MATERIALIZED (
        SELECT ARRAY(SELECT v FROM kyc.values_of(
            ARRAY(SELECT to_id FROM case_links) || ARRAY(SELECT to_id FROM req_links),
            ARRAY['KYCCASE_TYPE', 'KYCCASE_OPENED_ON', 'KYCCASE_DUE_ON', 'KYCCASE_STATUS', 'KYCREQ_STATUS', 'KYCREQ_TYPE', 'KYCREQ_EXPIRES_ON'],
            p_as_of, p_knowledge) AS v) AS a
    ), cases AS (
        SELECT 'CASE' AS kind, inv.investor_id, l.to_id AS item_id, NULL::uuid AS about_id,
               kyc.fact_value((SELECT a FROM cv), l.to_id, 'KYCCASE_TYPE') AS detail_code,
               NULLIF(kyc.fact_value((SELECT a FROM cv), l.to_id, 'KYCCASE_OPENED_ON'), '')::date AS raised_on,
               NULLIF(kyc.fact_value((SELECT a FROM cv), l.to_id, 'KYCCASE_DUE_ON'), '')::date AS due_on, inv.rating,
               jsonb_build_object('status', kyc.fact_value((SELECT a FROM cv), l.to_id, 'KYCCASE_STATUS'),
                                  'requirements', (SELECT count(*) FROM req_links AS r WHERE r.from_id = l.to_id),
                                  'met', (SELECT count(*) FROM req_links AS r WHERE r.from_id = l.to_id
                                          AND kyc.fact_value((SELECT a FROM cv), r.to_id, 'KYCREQ_STATUS') IN ('VERIFIED', 'WAIVED'))) AS extra
        FROM inv
        JOIN case_links AS l ON l.from_id = inv.investor_id
        WHERE kyc.fact_value((SELECT a FROM cv), l.to_id, 'KYCCASE_STATUS') IN ('OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL')
    ), refreshes AS (
        SELECT 'REFRESH' AS kind, inv.investor_id, inv.investor_id AS item_id, NULL::uuid AS about_id,
               inv.standing ->> 'standing' AS detail_code, NULL::date AS raised_on,
               (inv.standing ->> 'nextReview')::date AS due_on, inv.rating, '{}'::jsonb AS extra
        FROM inv
        WHERE inv.standing ->> 'nextReview' IS NOT NULL
          AND (inv.standing ->> 'nextReview')::date <= p_as_of + COALESCE(inv.review_notice_days, 60)
          AND inv.standing ->> 'standing' IN ('CLEARED', 'REFRESH_DUE')
          -- An open case is already the refresh.
          AND NOT EXISTS (SELECT 1 FROM cases WHERE cases.investor_id = inv.investor_id)
    ), evidence AS (
        -- One row per piece of evidence: the same document held on an earlier case counts once.
        SELECT DISTINCT ON (e.investor_id, e.about_id, e.detail_code) e.*
        FROM (
            SELECT 'EVIDENCE' AS kind, inv.investor_id, r.to_id AS item_id,
                   rp.party_id AS about_id,
                   kyc.fact_value((SELECT a FROM cv), r.to_id, 'KYCREQ_TYPE') AS detail_code, NULL::date AS raised_on,
                   NULLIF(kyc.fact_value((SELECT a FROM cv), r.to_id, 'KYCREQ_EXPIRES_ON'), '')::date AS due_on, inv.rating, '{}'::jsonb AS extra
            FROM inv
            JOIN case_links AS c ON c.from_id = inv.investor_id
            JOIN req_links AS r ON r.from_id = c.to_id
            LEFT JOIN req_party AS rp ON rp.req_id = r.to_id
            WHERE kyc.fact_value((SELECT a FROM cv), r.to_id, 'KYCREQ_STATUS') = 'VERIFIED'
              AND NULLIF(kyc.fact_value((SELECT a FROM cv), r.to_id, 'KYCREQ_EXPIRES_ON'), '')::date BETWEEN p_as_of AND p_as_of + 30
        ) AS e
        ORDER BY e.investor_id, e.about_id, e.detail_code, e.due_on, e.item_id
    ), items AS (
        SELECT * FROM hits UNION ALL SELECT * FROM alerts UNION ALL SELECT * FROM cases
        UNION ALL SELECT * FROM refreshes UNION ALL SELECT * FROM evidence
    )
    SELECT jsonb_build_object(
        'items', COALESCE(jsonb_agg(jsonb_build_object(
            'kind', kind, 'investorId', investor_id, 'itemId', item_id, 'aboutId', about_id, 'detailCode', detail_code,
            'raisedOn', raised_on, 'dueOn', due_on, 'rating', rating) || extra
            ORDER BY CASE WHEN kind = 'HIT' AND detail_code = 'SANCTIONS' THEN 0 WHEN kind IN ('HIT', 'AML') THEN 1 ELSE 2 END,
                     COALESCE(due_on, raised_on, p_as_of), kind), '[]'::jsonb),
        'onHold', (SELECT count(*) FROM inv WHERE inv.standing ->> 'standing' = 'ON_HOLD'),
        'investors', COALESCE(cardinality(p_investor_ids), 0))
    FROM items;
$$;

-- ============================================================
-- 6. Grants
-- ============================================================

REVOKE ALL ON FUNCTION kyc.links_of(UUID[], TEXT, TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.values_of(UUID[], TEXT[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.fact_value(kyc.value_fact[], UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.roles_of(UUID[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.hits_of(UUID[], kyc.role_fact[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.risk_attribute_codes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.risk_measure_from(UUID, TEXT, UUID, kyc.role_fact[], kyc.hit_fact[], kyc.value_fact[], DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.assess_risk_from(UUID, UUID, kyc.role_fact[], kyc.hit_fact[], kyc.value_fact[], DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.assess_risks(UUID[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.standing_from(UUID, UUID, kyc.hit_fact[], UUID[], UUID[], kyc.link_fact[], kyc.value_fact[], DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.standings_of(UUID[], UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.policy_json(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION kyc.links_of(UUID[], TEXT, TEXT, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.values_of(UUID[], TEXT[], DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.fact_value(kyc.value_fact[], UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.roles_of(UUID[], DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.hits_of(UUID[], kyc.role_fact[], DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.risk_attribute_codes() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.risk_measure_from(UUID, TEXT, UUID, kyc.role_fact[], kyc.hit_fact[], kyc.value_fact[], DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.assess_risk_from(UUID, UUID, kyc.role_fact[], kyc.hit_fact[], kyc.value_fact[], DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.assess_risks(UUID[], DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.standing_from(UUID, UUID, kyc.hit_fact[], UUID[], UUID[], kyc.link_fact[], kyc.value_fact[], DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.standings_of(UUID[], UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.policy_json(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
