-- Reshaping a CLO's model portfolio from its Model tab (phase 3 of the CLO warehouse model
-- portfolio; records in 20270300100000_clo_model_portfolio).
--
-- public.clo_reshape_model applies a list of target changes from a date, with a reason, in one
-- call: resize, reprice, change the max price, drop or restore an existing target, or add a
-- security to the model as a new target. Each change is a new bi-temporal value written through
-- golden_master.write_value (source MANUAL), so the model as it stood before stays readable at an
-- earlier Known date, and a baseline still shows the plan as it was.
--
-- public.clo_save_model_baseline labels the model as known now: a CLO_MODEL_BASELINE record on
-- the model with BASELINE_KNOWN_AT = now().
--
-- Both run as the caller, so row security decides who may reshape. Records are found through the
-- shared walker (compliance.walk_relationship) and values through compliance.text_values.

CREATE OR REPLACE FUNCTION compliance.clo_live_model(p_fund_id UUID, p_as_of DATE)
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = compliance, pg_temp
AS $$
    WITH m AS (
        SELECT w.entity_id AS id
        FROM compliance.walk_relationship(ARRAY[p_fund_id], 'MODEL_FUND', 'UP', FALSE, p_as_of, now()) w
    ), s AS (
        SELECT t.entity_id, t.val FROM compliance.text_values(ARRAY(SELECT id FROM m), 'MODEL_STATUS', p_as_of, now(), NULL) t
    ), o AS (
        SELECT t.entity_id, t.val FROM compliance.text_values(ARRAY(SELECT id FROM m), 'MODEL_OPENED_DATE', p_as_of, now(), NULL) t
    )
    SELECT m.id FROM m
    LEFT JOIN s ON s.entity_id = m.id
    LEFT JOIN o ON o.entity_id = m.id
    ORDER BY (s.val = 'LIVE') DESC NULLS LAST, o.val DESC NULLS LAST, m.id
    LIMIT 1;
$$;

COMMENT ON FUNCTION compliance.clo_live_model(UUID, DATE) IS
    'The CLO fund''s model portfolio on a date (MODEL_FUND): the LIVE one, else the newest opened.';

CREATE OR REPLACE FUNCTION public.clo_reshape_model(
    p_fund_id UUID,
    p_changes JSONB,
    p_effective DATE,
    p_reason TEXT,
    p_reason_code TEXT DEFAULT 'OTHER'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = compliance, golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_code TEXT := upper(COALESCE(NULLIF(btrim(p_reason_code), ''), 'OTHER'));
    v_model UUID;
    v_targets UUID[];
    v_manual UUID;
    v_client UUID;
    v_change JSONB;
    v_target UUID;
    v_security UUID;
    v_status TEXT;
    v_template UUID;
    v_added INT := 0;
    v_changed INT := 0;
    v_out JSONB := '[]'::jsonb;
    v_field RECORD;
    v_par NUMERIC;
BEGIN
    IF p_effective IS NULL THEN
        RAISE EXCEPTION 'Say from which date the change applies' USING ERRCODE = '22023';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the model changes' USING ERRCODE = '22023';
    END IF;
    IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array' OR jsonb_array_length(p_changes) = 0 THEN
        RAISE EXCEPTION 'No change to make' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.reference_list_values v
                   JOIN metadata_register.reference_lists l ON l.id = v.list_id
                   WHERE l.list_code = 'CLO_TARGET_CHANGE_REASON' AND v.value_code = v_code) THEN
        RAISE EXCEPTION 'Unknown reason for a target change: %', v_code USING ERRCODE = '22023';
    END IF;

    v_model := compliance.clo_live_model(p_fund_id, p_effective);
    IF v_model IS NULL THEN
        RAISE EXCEPTION 'This CLO has no model portfolio on %', p_effective USING ERRCODE = 'P0002';
    END IF;
    v_targets := ARRAY(SELECT w.entity_id FROM compliance.walk_relationship(ARRAY[v_model], 'TARGET_MODEL', 'UP', FALSE, p_effective, now()) w);
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    v_client := entity_instances.record_client_id(p_fund_id);

    FOR v_change IN SELECT value FROM jsonb_array_elements(p_changes)
    LOOP
        v_target := NULLIF(v_change ->> 'targetId', '')::UUID;
        v_status := upper(NULLIF(v_change ->> 'status', ''));
        IF v_status IS NOT NULL AND v_status NOT IN ('ACTIVE', 'DROPPED') THEN
            RAISE EXCEPTION 'A target is ACTIVE or DROPPED, not %', v_status USING ERRCODE = '22023';
        END IF;
        v_par := NULLIF(v_change ->> 'par', '')::NUMERIC;
        IF v_par IS NOT NULL AND v_par <= 0 THEN
            RAISE EXCEPTION 'A target''s par is above zero; drop the target instead' USING ERRCODE = '22023';
        END IF;

        IF v_target IS NULL THEN
            -- A security added to the model: a new target record on the model.
            v_security := NULLIF(v_change ->> 'securityId', '')::UUID;
            IF v_security IS NULL OR v_par IS NULL THEN
                RAISE EXCEPTION 'A new target needs a security and a par' USING ERRCODE = '22023';
            END IF;
            -- One active target per security: a second would be a change to the first.
            IF EXISTS (
                SELECT 1 FROM unnest(v_targets) t(id)
                WHERE EXISTS (SELECT 1 FROM compliance.walk_relationship(ARRAY[t.id], 'TARGET_SECURITY', 'DOWN', FALSE, p_effective, now()) w
                              WHERE w.entity_id = v_security)
                  AND COALESCE((SELECT x.val FROM compliance.text_values(ARRAY[t.id], 'TARGET_STATUS', p_effective, now(), NULL) x), 'ACTIVE') = 'ACTIVE'
            ) THEN
                RAISE EXCEPTION 'That security already has an active target; change it instead' USING ERRCODE = '23505';
            END IF;
            SELECT id INTO v_template FROM metadata_register.domain_templates WHERE template_code = 'CLO_MODEL_TARGET_STANDARD';
            INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, client_id, is_active, metadata)
            VALUES ('CLO-TGT-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 12)), 'CLO_MODEL_TARGET', v_template,
                    left(COALESCE(NULLIF(btrim(v_change ->> 'name'), ''), 'Model target'), 200), v_client, TRUE,
                    jsonb_build_object('addedBy', 'clo_reshape_model'))
            RETURNING id INTO v_target;
            INSERT INTO entity_instances.entity_relationships (
                parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to)
            SELECT v_target, x.child, rt.relationship_name, rt.relationship_code, TRUE, p_effective, DATE '9999-12-31'
            FROM (VALUES ('TARGET_MODEL', v_model), ('TARGET_SECURITY', v_security)) AS x(code, child)
            JOIN metadata_register.relationship_types rt ON rt.relationship_code = x.code;
            v_targets := v_targets || v_target;
            v_status := COALESCE(v_status, 'ACTIVE');
            v_added := v_added + 1;
        ELSIF NOT (v_target = ANY (v_targets)) THEN
            RAISE EXCEPTION 'Target % is not on this CLO''s model', v_target USING ERRCODE = '22023';
        ELSE
            v_changed := v_changed + 1;
        END IF;

        FOR v_field IN
            SELECT ar.id, f.code, f.val
            FROM (VALUES
                ('TARGET_PAR', v_change ->> 'par'),
                ('TARGET_PRICE', v_change ->> 'price'),
                ('TARGET_MAX_PRICE', v_change ->> 'maxPrice'),
                ('TARGET_STATUS', v_status),
                ('TARGET_CHANGE_REASON', v_code),
                ('TARGET_NOTE', v_reason)
            ) AS f(code, val)
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = f.code
            WHERE NULLIF(f.val, '') IS NOT NULL
        LOOP
            PERFORM golden_master.write_value(
                v_target, v_field.id, v_manual, p_effective,
                jsonb_build_object(
                    'golden_value', v_field.val,
                    'golden_value_numeric', CASE WHEN v_field.code IN ('TARGET_PAR', 'TARGET_PRICE', 'TARGET_MAX_PRICE') THEN v_field.val::NUMERIC END,
                    'precedence_rank', 1,
                    'is_manual_override', TRUE,
                    'override_reason', v_reason),
                NULL);
        END LOOP;
        v_out := v_out || jsonb_build_array(jsonb_build_object('targetId', v_target, 'added', v_change ->> 'targetId' IS NULL));
    END LOOP;

    RETURN jsonb_build_object('modelId', v_model, 'effective', p_effective, 'reason', v_reason, 'reasonCode', v_code,
                              'changed', v_changed, 'added', v_added, 'targets', v_out);
END;
$$;

COMMENT ON FUNCTION public.clo_reshape_model(UUID, JSONB, DATE, TEXT, TEXT) IS
    'Reshapes a CLO fund''s model portfolio from a date with a reason: resizes, reprices, drops or restores targets and adds securities as new targets, as new bi-temporal values (source MANUAL). Runs as the caller.';

CREATE OR REPLACE FUNCTION public.clo_save_model_baseline(
    p_fund_id UUID,
    p_label TEXT,
    p_as_of DATE
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = compliance, golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_label TEXT := NULLIF(btrim(COALESCE(p_label, '')), '');
    v_model UUID;
    v_id UUID;
    v_manual UUID;
    v_now TIMESTAMPTZ := now();
    v_field RECORD;
BEGIN
    IF v_label IS NULL THEN
        RAISE EXCEPTION 'Name the baseline' USING ERRCODE = '22023';
    END IF;
    IF p_as_of IS NULL THEN
        RAISE EXCEPTION 'Say which As Of date the baseline is for' USING ERRCODE = '22023';
    END IF;
    v_model := compliance.clo_live_model(p_fund_id, p_as_of);
    IF v_model IS NULL THEN
        RAISE EXCEPTION 'This CLO has no model portfolio on %', p_as_of USING ERRCODE = 'P0002';
    END IF;
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, client_id, is_active, metadata)
    VALUES ('CLO-BASE-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 12)), 'CLO_MODEL_BASELINE',
            (SELECT id FROM metadata_register.domain_templates WHERE template_code = 'CLO_MODEL_BASELINE_STANDARD'),
            left(v_label, 200), entity_instances.record_client_id(p_fund_id), TRUE, jsonb_build_object('addedBy', 'clo_save_model_baseline'))
    RETURNING id INTO v_id;
    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to)
    SELECT v_id, v_model, rt.relationship_name, rt.relationship_code, TRUE, p_as_of, DATE '9999-12-31'
    FROM metadata_register.relationship_types rt WHERE rt.relationship_code = 'BASELINE_MODEL';
    FOR v_field IN
        SELECT ar.id, f.val, f.d
        FROM (VALUES ('BASELINE_LABEL', v_label, NULL::DATE), ('BASELINE_KNOWN_AT', v_now::TEXT, NULL), ('BASELINE_AS_OF', p_as_of::TEXT, p_as_of)) AS f(code, val, d)
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = f.code
    LOOP
        PERFORM golden_master.write_value(
            v_id, v_field.id, v_manual, p_as_of,
            jsonb_build_object('golden_value', v_field.val, 'golden_value_date', v_field.d, 'precedence_rank', 1),
            NULL);
    END LOOP;
    RETURN jsonb_build_object('baselineId', v_id, 'modelId', v_model, 'label', v_label, 'knownAt', v_now, 'asOf', p_as_of);
END;
$$;

COMMENT ON FUNCTION public.clo_save_model_baseline(UUID, TEXT, DATE) IS
    'Labels a CLO fund''s model portfolio as known now (a CLO_MODEL_BASELINE record), so its targets can be read later as they stood. Runs as the caller.';

REVOKE ALL ON FUNCTION compliance.clo_live_model(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clo_reshape_model(UUID, JSONB, DATE, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clo_save_model_baseline(UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.clo_live_model(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clo_reshape_model(UUID, JSONB, DATE, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clo_save_model_baseline(UUID, TEXT, DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
