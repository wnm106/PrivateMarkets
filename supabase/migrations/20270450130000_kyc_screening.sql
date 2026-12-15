-- Investor KYC step 4: screening results in, hits compared and decided
-- (docs/INVESTOR_KYC_AML.md 4.2, 5.7, 5.8).
--
--   * Five attributes on a hit for the list record's own profile (born,
--     nationality, residence, other names, programme), so the comparison and
--     the drawer read fields, not free text.
--   * kyc.hit_comparison: our record against the list record, field by field,
--     answering only whether each agrees. It reads restricted identity values
--     (a date of birth) to compare them, so it runs as definer, and never
--     returns them: the caller sees "agrees" or "differs", not the date.
--   * public.kyc_record_screening: a provider's result (already put in one
--     shape by the feed map) becomes a SCREENING_RESULT and its hits. The same
--     provider reference twice is the same result.
--   * public.kyc_decide_hit: the one writer of a hit's disposition, its reason,
--     who and when, and of the result's outcome. A workflow's Apply step calls
--     it after the approvals the policy asks for.
--
-- No records here: the sample hits gain their profile in investor_kyc_sample.sql.

-- ============================================================
-- 1. The list record's profile on a hit
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, 'SCREENING_HIT',
       v.list, v.multi, FALSE, 100,
       'List record', v.grp, TRUE, TRUE,
       FALSE, 'NONE', 'NONE'
FROM (VALUES
    ('SCRHIT_LIST_BORN', 'Born (List)', 'STRING', 'The date of birth on the list record, YYYY-MM-DD, or the year alone when the list gives only that.', NULL, FALSE, 11),
    ('SCRHIT_LIST_NATIONALITY', 'Nationality (List)', 'REFERENCE_LIST', 'The nationalities on the list record.', 'COUNTRY', TRUE, 12),
    ('SCRHIT_LIST_RESIDENCE', 'Residence (List)', 'REFERENCE_LIST', 'The country of residence on the list record.', 'COUNTRY', FALSE, 13),
    ('SCRHIT_LIST_OTHER_NAMES', 'Other Names (List)', 'STRING', 'Aliases and spellings on the list record.', NULL, TRUE, 14),
    ('SCRHIT_PROGRAMME', 'Programme', 'STRING', 'The sanctions programme, PEP position or article the list record comes from.', NULL, FALSE, 15)
) AS v(code, name, dtype, descr, list, multi, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    is_multi_valued = EXCLUDED.is_multi_valued,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

UPDATE metadata_register.attribute_register
SET restricted_permission = 'kyc.read', updated_at = NOW()
WHERE attribute_code IN ('SCRHIT_LIST_BORN', 'SCRHIT_LIST_NATIONALITY', 'SCRHIT_LIST_RESIDENCE', 'SCRHIT_LIST_OTHER_NAMES', 'SCRHIT_PROGRAMME');

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.template_code = 'SCREENING_HIT_STANDARD'
WHERE a.attribute_code IN ('SCRHIT_LIST_BORN', 'SCRHIT_LIST_NATIONALITY', 'SCRHIT_LIST_RESIDENCE', 'SCRHIT_LIST_OTHER_NAMES', 'SCRHIT_PROGRAMME')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 2. Comparing our record with the list record
-- ============================================================

-- A name as a sorted set of words: upper case, letters and digits only, so
-- "PETROV, Ivan" and "Ivan Petrov" are the same name.
CREATE OR REPLACE FUNCTION kyc.name_words(p_name TEXT)
RETURNS TEXT[]
LANGUAGE sql IMMUTABLE
AS $$
    SELECT COALESCE(array_agg(DISTINCT w ORDER BY w), '{}')
    FROM regexp_split_to_table(upper(regexp_replace(COALESCE(p_name, ''), '[^[:alnum:][:space:]]', ' ', 'g')), '\s+') AS w
    WHERE length(w) > 1;
$$;

-- How two sets of names agree: AGREES when one name of each has the same
-- words, PARTLY when the best pair share at least half their words, DIFFERS
-- otherwise, UNKNOWN when a side has no name.
CREATE OR REPLACE FUNCTION kyc.names_verdict(p_ours TEXT[], p_theirs TEXT[])
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    WITH pairs AS (
        SELECT kyc.name_words(o) AS a, kyc.name_words(t) AS b
        FROM unnest(p_ours) AS o, unnest(p_theirs) AS t
        WHERE btrim(COALESCE(o, '')) <> '' AND btrim(COALESCE(t, '')) <> ''
    ), scored AS (
        SELECT a = b AS same,
               cardinality(ARRAY(SELECT unnest(a) INTERSECT SELECT unnest(b)))::numeric
                 / NULLIF(LEAST(cardinality(a), cardinality(b)), 0) AS share
        FROM pairs
    )
    SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM pairs) THEN 'UNKNOWN'
        WHEN bool_or(same) THEN 'AGREES'
        WHEN max(share) >= 0.5 THEN 'PARTLY'
        ELSE 'DIFFERS'
    END
    FROM scored;
$$;

-- Two lists of codes: AGREES when they share one, DIFFERS when both are given
-- and share none, UNKNOWN when either is empty.
CREATE OR REPLACE FUNCTION kyc.codes_verdict(p_ours TEXT[], p_theirs TEXT[])
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN COALESCE(cardinality(array_remove(p_ours, '')), 0) = 0 OR COALESCE(cardinality(array_remove(p_theirs, '')), 0) = 0 THEN 'UNKNOWN'
        WHEN p_ours && p_theirs THEN 'AGREES'
        ELSE 'DIFFERS'
    END;
$$;

-- The record a screening result was about, and whether that is a party.
CREATE OR REPLACE FUNCTION kyc.result_subject(p_result UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (subject_id UUID, is_party BOOLEAN)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE((kyc.linked(ARRAY[p_result], 'SCREEN_SUBJECT_PARTY', 'DOWN', p_as_of, p_knowledge))[1],
                    (kyc.linked(ARRAY[p_result], 'SCREEN_SUBJECT_INVESTOR', 'DOWN', p_as_of, p_knowledge))[1]),
           (kyc.linked(ARRAY[p_result], 'SCREEN_SUBJECT_PARTY', 'DOWN', p_as_of, p_knowledge))[1] IS NOT NULL;
$$;

-- The investors a party stands behind (through any role), or the investor itself.
CREATE OR REPLACE FUNCTION kyc.subject_investors(p_subject UUID, p_is_party BOOLEAN, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS UUID[]
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT CASE WHEN p_is_party
        THEN kyc.linked(kyc.linked(ARRAY[p_subject], 'KYCROLE_PARTY', 'UP', p_as_of, p_knowledge), 'KYCROLE_INVESTOR', 'DOWN', p_as_of, p_knowledge)
        ELSE ARRAY[p_subject]
    END;
$$;

/**
 * One hit compared with our record of the name screened, field by field:
 * name (with other names), born, nationality and residence. Each field says
 * AGREES, PARTLY (names only), DIFFERS or UNKNOWN, with the list's value and
 * nothing of ours: our date of birth is restricted, and a reader who may see
 * it reads it from the party's own record. Year-only dates agree on the year.
 */
CREATE OR REPLACE FUNCTION kyc.hit_comparison(p_hit UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = kyc, tenancy, pg_temp
AS $$
DECLARE
    v_result UUID := (kyc.linked(ARRAY[p_hit], 'SCRHIT_RESULT', 'DOWN', p_as_of, p_knowledge))[1];
    v_subject UUID;
    v_party BOOLEAN;
    v_client UUID := kyc.client_of(p_hit);
    v_ours_names TEXT[];
    v_list_names TEXT[];
    v_born_ours TEXT;
    v_born_list TEXT;
    v_born TEXT;
    v_nat_ours TEXT[];
    v_nat_list TEXT[];
    v_res_ours TEXT[];
    v_res_list TEXT[];
    v_fields JSONB;
BEGIN
    IF NOT (tenancy.is_backend_caller() OR tenancy.has_permission(v_client, 'kyc.read')) THEN
        RAISE EXCEPTION 'Reading a screening hit needs the permission to read KYC' USING ERRCODE = '42501';
    END IF;
    IF v_result IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT s.subject_id, s.is_party INTO v_subject, v_party FROM kyc.result_subject(v_result, p_as_of, p_knowledge) AS s;

    v_list_names := array_remove(ARRAY[kyc.value_of(p_hit, 'SCRHIT_MATCHED_NAME', p_as_of, p_knowledge)]
        || string_to_array(COALESCE(kyc.value_of(p_hit, 'SCRHIT_LIST_OTHER_NAMES', p_as_of, p_knowledge), ''), ','), '');
    v_born_list := NULLIF(kyc.value_of(p_hit, 'SCRHIT_LIST_BORN', p_as_of, p_knowledge), '');
    v_nat_list := array_remove(string_to_array(COALESCE(kyc.value_of(p_hit, 'SCRHIT_LIST_NATIONALITY', p_as_of, p_knowledge), ''), ','), '');
    v_res_list := array_remove(string_to_array(COALESCE(kyc.value_of(p_hit, 'SCRHIT_LIST_RESIDENCE', p_as_of, p_knowledge), ''), ','), '');

    IF v_party THEN
        v_ours_names := array_remove(ARRAY[kyc.value_of(v_subject, 'KYCPARTY_LEGAL_NAME', p_as_of, p_knowledge)]
            || string_to_array(COALESCE(kyc.value_of(v_subject, 'KYCPARTY_OTHER_NAMES', p_as_of, p_knowledge), ''), ','), '');
        v_born_ours := NULLIF(kyc.value_of(v_subject, 'KYCPARTY_BIRTH_DATE', p_as_of, p_knowledge), '');
        v_nat_ours := array_remove(string_to_array(COALESCE(kyc.value_of(v_subject, 'KYCPARTY_NATIONALITY', p_as_of, p_knowledge), ''), ','), '')
            || array_remove(string_to_array(COALESCE(kyc.value_of(v_subject, 'KYCPARTY_INCORPORATED_IN', p_as_of, p_knowledge), ''), ','), '');
        v_res_ours := array_remove(string_to_array(COALESCE(kyc.value_of(v_subject, 'KYCPARTY_RESIDENCE', p_as_of, p_knowledge), ''), ','), '');
    ELSE
        -- An investor is compared by the name it was screened under.
        v_ours_names := '{}';
        v_nat_ours := array_remove(ARRAY[kyc.value_of(v_subject, 'INVESTOR_DOMICILE', p_as_of, p_knowledge)], NULL);
        v_res_ours := v_nat_ours;
    END IF;
    -- A record with no legal name is compared by the name it is screened under.
    IF COALESCE(cardinality(v_ours_names), 0) = 0 THEN
        v_ours_names := array_remove(ARRAY[kyc.value_of(v_result, 'SCREEN_NAME_USED', p_as_of, p_knowledge)], NULL);
    END IF;

    v_born := CASE
        WHEN v_born_ours IS NULL OR v_born_list IS NULL THEN 'UNKNOWN'
        WHEN length(v_born_list) = 4 THEN CASE WHEN left(v_born_ours, 4) = v_born_list THEN 'AGREES' ELSE 'DIFFERS' END
        WHEN left(v_born_ours, 10) = left(v_born_list, 10) THEN 'AGREES'
        ELSE 'DIFFERS'
    END;

    v_fields := jsonb_build_array(
        jsonb_build_object('field', 'NAME', 'label', 'Name', 'verdict', kyc.names_verdict(v_ours_names, v_list_names),
                           'list', kyc.value_of(p_hit, 'SCRHIT_MATCHED_NAME', p_as_of, p_knowledge),
                           'listOther', to_jsonb(array_remove(v_list_names[2:], NULL))),
        jsonb_build_object('field', 'BORN', 'label', CASE WHEN v_party THEN 'Born' ELSE 'Formed' END, 'verdict', CASE WHEN v_party THEN v_born ELSE 'UNKNOWN' END,
                           'list', v_born_list, 'yearOnly', length(COALESCE(v_born_list, '')) = 4),
        jsonb_build_object('field', 'NATIONALITY', 'label', CASE WHEN v_party THEN 'Nationality' ELSE 'Domicile' END, 'verdict', kyc.codes_verdict(v_nat_ours, v_nat_list),
                           'list', to_jsonb(v_nat_list)),
        jsonb_build_object('field', 'RESIDENCE', 'label', 'Residence', 'verdict', kyc.codes_verdict(v_res_ours, v_res_list),
                           'list', to_jsonb(v_res_list))
    );
    RETURN jsonb_build_object(
        'hitId', p_hit, 'resultId', v_result, 'subjectId', v_subject, 'subjectIsParty', v_party,
        'fields', v_fields,
        'agrees', (SELECT count(*) FROM jsonb_array_elements(v_fields) f WHERE f ->> 'verdict' = 'AGREES'),
        'differs', (SELECT count(*) FROM jsonb_array_elements(v_fields) f WHERE f ->> 'verdict' = 'DIFFERS'));
END;
$$;

COMMENT ON FUNCTION kyc.hit_comparison(UUID, DATE, TIMESTAMPTZ) IS
    'A screening hit against our record of the name screened, field by field (name, born, nationality, residence): AGREES, PARTLY, DIFFERS or UNKNOWN, with the list''s values only. Reads restricted identity values to compare them and never returns them. Needs kyc.read.';

-- Several hits at once, and the approvals each needs under the client's policy.
CREATE OR REPLACE FUNCTION public.kyc_hit_comparisons(p_hit_ids UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(c || jsonb_build_object(
               'investorIds', to_jsonb(kyc.subject_investors((c ->> 'subjectId')::uuid, (c ->> 'subjectIsParty')::boolean, p_as_of, p_knowledge)),
               'approvals', COALESCE((p.approvals_by_hit_list ->> kyc.value_of(h, 'SCRHIT_LIST_TYPE', p_as_of, p_knowledge))::int, 1))
           ORDER BY ord), '[]'::jsonb)
    FROM unnest(p_hit_ids) WITH ORDINALITY AS x(h, ord)
    CROSS JOIN LATERAL (SELECT kyc.hit_comparison(x.h, p_as_of, p_knowledge) AS c) AS cmp
    LEFT JOIN kyc.policies AS p ON p.client_id = kyc.client_of(x.h)
    WHERE c IS NOT NULL;
$$;

COMMENT ON FUNCTION public.kyc_hit_comparisons(UUID[], DATE, TIMESTAMPTZ) IS
    'kyc.hit_comparison for each hit, with the investors behind its subject and the approvals the client''s policy asks for on its list type.';

-- ============================================================
-- 3. A provider's result comes in
-- ============================================================

-- Who may write KYC records: the backend, or someone holding kyc.manage in the client.
CREATE OR REPLACE FUNCTION kyc.assert_manage(p_client UUID)
RETURNS VOID
LANGUAGE plpgsql STABLE
SET search_path = kyc, tenancy, pg_temp
AS $$
BEGIN
    IF NOT (tenancy.is_backend_caller() OR tenancy.has_permission(p_client, 'kyc.manage')) THEN
        RAISE EXCEPTION 'This needs the permission to manage KYC' USING ERRCODE = '42501';
    END IF;
END;
$$;

-- One value written by the screening writers: from the date given, as the source given.
CREATE OR REPLACE FUNCTION kyc.put(p_entity UUID, p_code TEXT, p_value TEXT, p_source UUID, p_from DATE)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = kyc, golden_master, metadata_register, pg_temp
AS $$
DECLARE
    v_attr metadata_register.attribute_register;
BEGIN
    IF p_value IS NULL OR btrim(p_value) = '' THEN
        RETURN;
    END IF;
    SELECT * INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = p_code;
    IF v_attr.id IS NULL THEN
        RAISE EXCEPTION 'No attribute %', p_code USING ERRCODE = '22023';
    END IF;
    PERFORM golden_master.write_value(
        p_entity, v_attr.id, p_source, p_from,
        jsonb_build_object(
            'golden_value', p_value,
            'golden_value_numeric', CASE WHEN v_attr.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND p_value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN p_value::numeric END,
            'golden_value_date', CASE WHEN v_attr.data_type = 'DATE' AND p_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN p_value::date END,
            'golden_value_boolean', CASE WHEN v_attr.data_type = 'BOOLEAN' THEN p_value::boolean END,
            'precedence_rank', 1),
        NULL);
END;
$$;

-- A new KYC record of a type, linked to another by a link type (parent: the new record).
CREATE OR REPLACE FUNCTION kyc.new_record(p_domain TEXT, p_prefix TEXT, p_name TEXT, p_client UUID, p_link TEXT, p_to UUID, p_from DATE)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = kyc, entity_instances, metadata_register, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, client_id, is_active, metadata)
    VALUES (p_prefix || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), p_domain,
            (SELECT id FROM metadata_register.domain_templates WHERE template_code = p_domain || '_STANDARD'),
            left(p_name, 200), p_client, TRUE, jsonb_build_object('addedBy', 'kyc_record_screening'))
    RETURNING id INTO v_id;
    IF p_link IS NOT NULL AND p_to IS NOT NULL THEN
        INSERT INTO entity_instances.entity_relationships (
            parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to)
        SELECT v_id, p_to, rt.relationship_name, rt.relationship_code, TRUE, p_from, DATE '9999-12-31'
        FROM metadata_register.relationship_types rt WHERE rt.relationship_code = p_link;
    END IF;
    RETURN v_id;
END;
$$;

/**
 * Records one screening of one name, from the shape every feed map gives:
 *   { subjectId, subjectKind (INVESTOR or PARTY), subjectName, caseId?, provider,
 *     providerRef?, kind, runAt, nameUsed?, lists[],
 *     hits: [{ matchedName, listType, listSource, score, matchedOn[], details,
 *              born, nationalities[], residence, otherNames[], programme }] }
 * A result the provider already sent (same provider and reference on the same
 * subject) is answered again rather than recorded twice. Hits come in Open.
 */
CREATE OR REPLACE FUNCTION public.kyc_record_screening(p_result JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, entity_instances, metadata_register, public, pg_temp
AS $$
DECLARE
    v_subject UUID := NULLIF(p_result ->> 'subjectId', '')::uuid;
    v_domain TEXT := CASE upper(COALESCE(p_result ->> 'subjectKind', '')) WHEN 'PARTY' THEN 'KYC_PARTY' WHEN 'INVESTOR' THEN 'INVESTOR' END;
    v_name TEXT := NULLIF(btrim(COALESCE(p_result ->> 'subjectName', '')), '');
    v_case UUID := NULLIF(p_result ->> 'caseId', '')::uuid;
    v_provider TEXT := upper(NULLIF(btrim(p_result ->> 'provider'), ''));
    v_ref TEXT := NULLIF(btrim(p_result ->> 'providerRef'), '');
    v_kind TEXT := upper(COALESCE(NULLIF(btrim(p_result ->> 'kind'), ''), 'INITIAL'));
    v_run_at TIMESTAMPTZ := COALESCE(NULLIF(p_result ->> 'runAt', '')::timestamptz, NOW());
    v_day DATE := v_run_at::date;
    v_client UUID;
    v_source UUID;
    v_result UUID;
    v_hit UUID;
    v_hits UUID[] := '{}';
    h JSONB;
    x TEXT;
BEGIN
    IF v_subject IS NULL THEN
        RAISE EXCEPTION 'Say whose name was screened (subjectId)' USING ERRCODE = '22023';
    END IF;
    IF v_provider IS NULL THEN
        RAISE EXCEPTION 'Say which provider screened the name' USING ERRCODE = '22023';
    END IF;
    v_client := kyc.client_of(v_subject);
    PERFORM kyc.assert_manage(v_client);
    IF v_domain IS NULL THEN
        RAISE EXCEPTION 'Say whether the name screened is an investor or a party (subjectKind)' USING ERRCODE = '22023';
    END IF;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'No record %', v_subject USING ERRCODE = 'P0002';
    END IF;
    v_name := COALESCE(v_name, NULLIF(btrim(COALESCE(p_result ->> 'nameUsed', '')), ''), 'Screening');

    -- The same result again.
    IF v_ref IS NOT NULL THEN
        SELECT r INTO v_result
        FROM unnest(kyc.linked(ARRAY[v_subject], CASE WHEN v_domain = 'KYC_PARTY' THEN 'SCREEN_SUBJECT_PARTY' ELSE 'SCREEN_SUBJECT_INVESTOR' END, 'UP', CURRENT_DATE, NOW())) AS r
        WHERE kyc.value_of(r, 'SCREEN_PROVIDER_REF', CURRENT_DATE, NOW()) = v_ref
          AND kyc.value_of(r, 'SCREEN_PROVIDER', CURRENT_DATE, NOW()) = v_provider
        LIMIT 1;
        IF v_result IS NOT NULL THEN
            RETURN jsonb_build_object('resultId', v_result, 'already', TRUE,
                'hitIds', to_jsonb(kyc.linked(ARRAY[v_result], 'SCRHIT_RESULT', 'UP', CURRENT_DATE, NOW())));
        END IF;
    END IF;

    v_source := COALESCE((SELECT id FROM entity_instances.source_registry WHERE source_code = v_provider),
                         (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL'));

    v_result := kyc.new_record('SCREENING_RESULT', 'KYC-SCR-', v_name || ' screening ' || to_char(v_day, 'YYYY-MM-DD'), v_client,
                               CASE WHEN v_domain = 'KYC_PARTY' THEN 'SCREEN_SUBJECT_PARTY' ELSE 'SCREEN_SUBJECT_INVESTOR' END, v_subject, v_day);
    IF v_case IS NOT NULL THEN
        INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to)
        SELECT v_result, v_case, rt.relationship_name, rt.relationship_code, TRUE, v_day, DATE '9999-12-31'
        FROM metadata_register.relationship_types rt WHERE rt.relationship_code = 'SCREEN_CASE';
    END IF;
    PERFORM kyc.put(v_result, 'SCREEN_PROVIDER', v_provider, v_source, v_day);
    PERFORM kyc.put(v_result, 'SCREEN_PROVIDER_REF', v_ref, v_source, v_day);
    PERFORM kyc.put(v_result, 'SCREEN_KIND', v_kind, v_source, v_day);
    PERFORM kyc.put(v_result, 'SCREEN_RUN_AT', v_run_at::text, v_source, v_day);
    PERFORM kyc.put(v_result, 'SCREEN_NAME_USED', COALESCE(NULLIF(p_result ->> 'nameUsed', ''), v_name), v_source, v_day);
    PERFORM kyc.put(v_result, 'SCREEN_SUBJECT_IS_PARTY', (v_domain = 'KYC_PARTY')::text, v_source, v_day);
    FOR x IN SELECT DISTINCT upper(value) FROM jsonb_array_elements_text(COALESCE(p_result -> 'lists', '[]')) LOOP
        PERFORM kyc.put(v_result, 'SCREEN_LISTS', x, v_source, v_day);
    END LOOP;
    PERFORM kyc.put(v_result, 'SCREEN_HIT_COUNT', jsonb_array_length(COALESCE(p_result -> 'hits', '[]'))::text, v_source, v_day);

    FOR h IN SELECT value FROM jsonb_array_elements(COALESCE(p_result -> 'hits', '[]')) LOOP
        v_hit := kyc.new_record('SCREENING_HIT', 'KYC-HIT-', COALESCE(NULLIF(h ->> 'matchedName', ''), 'Potential match') || ' · ' || COALESCE(NULLIF(h ->> 'listSource', ''), upper(h ->> 'listType')),
                                v_client, 'SCRHIT_RESULT', v_result, v_day);
        v_hits := v_hits || v_hit;
        PERFORM kyc.put(v_hit, 'SCRHIT_MATCHED_NAME', h ->> 'matchedName', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_LIST_TYPE', upper(h ->> 'listType'), v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_LIST_SOURCE', h ->> 'listSource', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_SCORE', h ->> 'score', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_DETAILS', h ->> 'details', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_LIST_BORN', h ->> 'born', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_LIST_RESIDENCE', upper(h ->> 'residence'), v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_PROGRAMME', h ->> 'programme', v_source, v_day);
        PERFORM kyc.put(v_hit, 'SCRHIT_DISPOSITION', 'OPEN', v_source, v_day);
        FOR x IN SELECT DISTINCT value FROM jsonb_array_elements_text(COALESCE(h -> 'matchedOn', '[]')) LOOP
            PERFORM kyc.put(v_hit, 'SCRHIT_MATCHED_ON', x, v_source, v_day);
        END LOOP;
        FOR x IN SELECT DISTINCT upper(value) FROM jsonb_array_elements_text(COALESCE(h -> 'nationalities', '[]')) LOOP
            PERFORM kyc.put(v_hit, 'SCRHIT_LIST_NATIONALITY', x, v_source, v_day);
        END LOOP;
        FOR x IN SELECT DISTINCT value FROM jsonb_array_elements_text(COALESCE(h -> 'otherNames', '[]')) LOOP
            PERFORM kyc.put(v_hit, 'SCRHIT_LIST_OTHER_NAMES', x, v_source, v_day);
        END LOOP;
    END LOOP;
    PERFORM kyc.put(v_result, 'SCREEN_OUTCOME', CASE WHEN cardinality(v_hits) > 0 THEN 'POTENTIAL_MATCH' ELSE 'CLEAR' END, v_source, v_day);

    RETURN jsonb_build_object('resultId', v_result, 'already', FALSE, 'hitIds', to_jsonb(v_hits), 'subjectId', v_subject, 'clientId', v_client);
END;
$$;

COMMENT ON FUNCTION public.kyc_record_screening(JSONB) IS
    'Records one provider screening of one investor or party, from the feed map''s shape, as a SCREENING_RESULT with its hits (Open). The same provider reference on the same subject is answered, not recorded again. Needs kyc.manage.';

-- ============================================================
-- 4. Deciding a hit
-- ============================================================

/**
 * Writes a hit's disposition, reason, who decided it and when, then its
 * result's outcome: Confirmed match when any hit is a true match, Potential
 * match while any is open or escalated, else Clear. A reason is required for
 * every disposition. Called by the Apply step after the review's approvals.
 */
CREATE OR REPLACE FUNCTION public.kyc_decide_hit(p_hit UUID, p_disposition TEXT, p_reason TEXT, p_decided_by TEXT DEFAULT NULL, p_decided_on DATE DEFAULT CURRENT_DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = kyc, entity_instances, public, pg_temp
AS $$
DECLARE
    v_disposition TEXT := upper(btrim(COALESCE(p_disposition, '')));
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_client UUID := kyc.client_of(p_hit);
    v_result UUID := (kyc.linked(ARRAY[p_hit], 'SCRHIT_RESULT', 'DOWN', p_decided_on, NOW()))[1];
    v_source UUID := (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL');
    v_outcome TEXT;
    v_list TEXT;
    v_by TEXT := NULLIF(btrim(COALESCE(p_decided_by, '')), '');
BEGIN
    -- A hit always hangs off its result.
    IF v_result IS NULL THEN
        RAISE EXCEPTION 'No screening hit %', p_hit USING ERRCODE = 'P0002';
    END IF;
    PERFORM kyc.assert_manage(v_client);
    IF v_disposition NOT IN ('FALSE_POSITIVE', 'TRUE_MATCH', 'ESCALATED') THEN
        RAISE EXCEPTION 'A hit is decided False positive, True match or Escalated, not %', p_disposition USING ERRCODE = '22023';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the hit is decided as it is' USING ERRCODE = '22023';
    END IF;
    IF v_by IS NULL THEN
        SELECT display_name INTO v_by FROM tenancy.profiles WHERE id = auth.uid();
    END IF;

    PERFORM kyc.put(p_hit, 'SCRHIT_DISPOSITION', v_disposition, v_source, p_decided_on);
    PERFORM kyc.put(p_hit, 'SCRHIT_REASON', v_reason, v_source, p_decided_on);
    PERFORM kyc.put(p_hit, 'SCRHIT_DECIDED_BY', COALESCE(v_by, 'Workflow'), v_source, p_decided_on);
    PERFORM kyc.put(p_hit, 'SCRHIT_DECIDED_ON', p_decided_on::text, v_source, p_decided_on);

    SELECT CASE
             WHEN bool_or(d = 'TRUE_MATCH') THEN 'CONFIRMED_MATCH'
             WHEN bool_or(d IN ('OPEN', 'ESCALATED')) THEN 'POTENTIAL_MATCH'
             ELSE 'CLEAR'
           END INTO v_outcome
    FROM (
        -- This hit as just decided (a value written now is read from the next moment on), the others as they stand.
        SELECT CASE WHEN h = p_hit THEN v_disposition ELSE COALESCE(kyc.value_of(h, 'SCRHIT_DISPOSITION', p_decided_on, NOW()), 'OPEN') END AS d
        FROM unnest(kyc.linked(ARRAY[v_result], 'SCRHIT_RESULT', 'UP', p_decided_on, NOW())) AS h
    ) AS x;
    IF v_result IS NOT NULL THEN
        PERFORM kyc.put(v_result, 'SCREEN_OUTCOME', COALESCE(v_outcome, 'CLEAR'), v_source, p_decided_on);
    END IF;
    v_list := kyc.value_of(p_hit, 'SCRHIT_LIST_TYPE', p_decided_on, NOW());
    RETURN jsonb_build_object('hitId', p_hit, 'disposition', v_disposition, 'resultId', v_result, 'outcome', v_outcome,
        -- A true match on a sanctions list keeps the investor On hold until a case decides it.
        'holds', v_disposition = 'TRUE_MATCH' AND v_list = 'SANCTIONS');
END;
$$;

COMMENT ON FUNCTION public.kyc_decide_hit(UUID, TEXT, TEXT, TEXT, DATE) IS
    'The one writer of a screening hit''s disposition (False positive, True match, Escalated), its reason, who and when, and of its result''s outcome. Needs kyc.manage. A workflow''s Apply step calls it once the review has the approvals the policy asks for.';

-- ============================================================
-- 5. The review queue (docs/INVESTOR_KYC_AML.md 5.3)
-- ============================================================

/**
 * Everything across the investors given that waits on a compliance decision,
 * one row per item: open screening hits, open AML alerts, open cases, reviews
 * coming due within the policy's notice days (or past), and verified evidence
 * that expires within 30 days. Ids only: the caller names them. Nothing about
 * a SAR. The caller passes the investors it can see.
 */
CREATE OR REPLACE FUNCTION public.kyc_review_queue(p_investor_ids UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SECURITY INVOKER
SET search_path = kyc, public, pg_temp
AS $$
    WITH inv AS (
        SELECT i AS investor_id,
               kyc.investor_standing(i, NULL, p_as_of, p_knowledge) AS standing,
               kyc.value_of(i, 'INVESTOR_RISK_RATING', p_as_of, p_knowledge) AS rating,
               p.review_notice_days, p.approvals_by_hit_list
        FROM unnest(p_investor_ids) AS i
        LEFT JOIN kyc.policies AS p ON p.client_id = kyc.client_of(i)
    ), hits AS (
        SELECT DISTINCT ON (h.hit_id)
               'HIT' AS kind, inv.investor_id, h.hit_id AS item_id, s.subject_id AS about_id,
               h.list_type AS detail_code,
               NULLIF(kyc.value_of(h.result_id, 'SCREEN_RUN_AT', p_as_of, p_knowledge), '')::timestamptz::date AS raised_on,
               NULL::date AS due_on, inv.rating,
               jsonb_build_object('disposition', h.disposition, 'list', kyc.value_of(h.hit_id, 'SCRHIT_LIST_SOURCE', p_as_of, p_knowledge),
                                  'score', NULLIF(kyc.value_of(h.hit_id, 'SCRHIT_SCORE', p_as_of, p_knowledge), '')::numeric,
                                  'matchedName', kyc.value_of(h.hit_id, 'SCRHIT_MATCHED_NAME', p_as_of, p_knowledge),
                                  'resultId', h.result_id,
                                  'approvals', COALESCE((inv.approvals_by_hit_list ->> h.list_type)::int, 1)) AS extra
        FROM inv
        CROSS JOIN LATERAL kyc.investor_hits(inv.investor_id, p_as_of, p_knowledge) AS h
        CROSS JOIN LATERAL kyc.result_subject(h.result_id, p_as_of, p_knowledge) AS s
        WHERE h.disposition IN ('OPEN', 'ESCALATED')
        ORDER BY h.hit_id, inv.investor_id
    ), alerts AS (
        SELECT 'AML' AS kind, inv.investor_id, a AS item_id, NULL::uuid AS about_id,
               kyc.value_of(a, 'AMLALERT_TYPE', p_as_of, p_knowledge) AS detail_code,
               NULLIF(kyc.value_of(a, 'AMLALERT_RAISED_ON', p_as_of, p_knowledge), '')::date AS raised_on,
               NULL::date AS due_on, inv.rating,
               jsonb_build_object('status', kyc.value_of(a, 'AMLALERT_STATUS', p_as_of, p_knowledge),
                                  'amount', NULLIF(kyc.value_of(a, 'AMLALERT_AMOUNT', p_as_of, p_knowledge), '')::numeric,
                                  'seen', kyc.value_of(a, 'AMLALERT_DETAIL', p_as_of, p_knowledge)) AS extra
        FROM inv
        CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[inv.investor_id], 'AMLALERT_INVESTOR', 'UP', p_as_of, p_knowledge)) AS a
        WHERE COALESCE(kyc.value_of(a, 'AMLALERT_STATUS', p_as_of, p_knowledge), 'OPEN') IN ('OPEN', 'ESCALATED')
    ), cases AS (
        SELECT 'CASE' AS kind, inv.investor_id, c AS item_id, NULL::uuid AS about_id,
               kyc.value_of(c, 'KYCCASE_TYPE', p_as_of, p_knowledge) AS detail_code,
               NULLIF(kyc.value_of(c, 'KYCCASE_OPENED_ON', p_as_of, p_knowledge), '')::date AS raised_on,
               NULLIF(kyc.value_of(c, 'KYCCASE_DUE_ON', p_as_of, p_knowledge), '')::date AS due_on, inv.rating,
               jsonb_build_object('status', kyc.value_of(c, 'KYCCASE_STATUS', p_as_of, p_knowledge),
                                  'requirements', cardinality(kyc.linked(ARRAY[c], 'KYCREQ_CASE', 'UP', p_as_of, p_knowledge)),
                                  'met', (SELECT count(*) FROM unnest(kyc.linked(ARRAY[c], 'KYCREQ_CASE', 'UP', p_as_of, p_knowledge)) AS r
                                          WHERE kyc.value_of(r, 'KYCREQ_STATUS', p_as_of, p_knowledge) IN ('VERIFIED', 'WAIVED'))) AS extra
        FROM inv
        CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[inv.investor_id], 'KYCCASE_INVESTOR', 'UP', p_as_of, p_knowledge)) AS c
        WHERE kyc.value_of(c, 'KYCCASE_STATUS', p_as_of, p_knowledge) IN ('OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL')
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
            SELECT 'EVIDENCE' AS kind, inv.investor_id, r AS item_id,
                   (kyc.linked(ARRAY[r], 'KYCREQ_PARTY', 'DOWN', p_as_of, p_knowledge))[1] AS about_id,
                   kyc.value_of(r, 'KYCREQ_TYPE', p_as_of, p_knowledge) AS detail_code, NULL::date AS raised_on,
                   NULLIF(kyc.value_of(r, 'KYCREQ_EXPIRES_ON', p_as_of, p_knowledge), '')::date AS due_on, inv.rating, '{}'::jsonb AS extra
            FROM inv
            CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[inv.investor_id], 'KYCCASE_INVESTOR', 'UP', p_as_of, p_knowledge)) AS c
            CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[c], 'KYCREQ_CASE', 'UP', p_as_of, p_knowledge)) AS r
            WHERE kyc.value_of(r, 'KYCREQ_STATUS', p_as_of, p_knowledge) = 'VERIFIED'
              AND NULLIF(kyc.value_of(r, 'KYCREQ_EXPIRES_ON', p_as_of, p_knowledge), '')::date BETWEEN p_as_of AND p_as_of + 30
        ) AS e
        ORDER BY e.investor_id, e.about_id, e.detail_code, e.due_on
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

COMMENT ON FUNCTION public.kyc_review_queue(UUID[], DATE, TIMESTAMPTZ) IS
    'What waits on a compliance decision across the investors given: open screening hits, open AML alerts, open cases, reviews due within the policy''s notice days, and verified evidence expiring within 30 days. Ids only, soonest first; nothing about a SAR.';

-- ============================================================
-- 6. Grants
-- ============================================================

REVOKE ALL ON FUNCTION kyc.name_words(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.names_verdict(TEXT[], TEXT[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.codes_verdict(TEXT[], TEXT[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.result_subject(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.subject_investors(UUID, BOOLEAN, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.hit_comparison(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.assert_manage(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.put(UUID, TEXT, TEXT, UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION kyc.new_record(TEXT, TEXT, TEXT, UUID, TEXT, UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_hit_comparisons(UUID[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_record_screening(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_decide_hit(UUID, TEXT, TEXT, TEXT, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_review_queue(UUID[], DATE, TIMESTAMPTZ) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION kyc.name_words(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.names_verdict(TEXT[], TEXT[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.codes_verdict(TEXT[], TEXT[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.result_subject(UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.subject_investors(UUID, BOOLEAN, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.hit_comparison(UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.assert_manage(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.put(UUID, TEXT, TEXT, UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kyc.new_record(TEXT, TEXT, TEXT, UUID, TEXT, UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_hit_comparisons(UUID[], DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_record_screening(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_decide_hit(UUID, TEXT, TEXT, TEXT, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_review_queue(UUID[], DATE, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
