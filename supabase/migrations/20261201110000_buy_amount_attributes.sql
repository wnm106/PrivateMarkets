-- Attributes that hold a buy's amount.
--
-- A pro forma leg (a hypothetical buy or sell, and the probe capacity adds to a
-- fund's book) writes its par to FUNDED_PAR_AMOUNT (or UNFUNDED_COMMITMENT_AMOUNT)
-- and MARKET_VALUE. A rule that sums another position attribute saw the buy as
-- zero: Harbor Lite's OCIO rules sum the commitment amount, so securityCapacity
-- and the deal page's capacity found no rule that limits a buy and returned
-- every fund uncapped with no lines. The 1940 Act voting rules sum SHARES_HELD
-- and missed every buy the same way.
--
-- Such attributes are now marked in data: attribute_register.metadata
-- proforma_amount on a POSITION attribute shared by every client or owned by the
-- fund's client.
--   true                          the leg's par is written to it
--   {"divide_by": "<attribute>"}  the par divided by that attribute of the leg's
--                                 security, as of the pro forma's dates: a count
--                                 of units, such as shares from a price per
--                                 share. Nothing is written when the security
--                                 has no value or a zero.
-- A value the leg's own attributes set is kept (the OCIO surface passes the
-- commitment amount itself). Nothing else in the function changes; it is copied
-- from 20261123190000_proforma_for_signed_in_users, which matched the hosted
-- definition on 2026-11-30.
--
-- npm run guard:db (scripts/guard/proforma-coverage.sql) fails when a scored
-- position rule measures an attribute a buy does not fill.

CREATE OR REPLACE FUNCTION compliance.materialize_proforma_legs(p_anchor_entity_id uuid, p_legs jsonb, p_scenario_code character varying, p_as_of_date date, p_knowledge_date timestamp with time zone)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_ids UUID[] := '{}'::UUID[];
    v_client UUID;
    v_source UUID;
    v_template UUID;
    v_fund_rel TEXT;
    v_sec_rel TEXT;
    v_tranche_rel TEXT;
    v_leg JSONB;
    v_security UUID;
    v_security_code TEXT;
    v_tranche UUID;
    v_unfunded BOOLEAN;
    v_domain TEXT;
    v_par NUMERIC;
    v_position UUID;
    v_code TEXT;
    v_attr JSONB;
    v_key TEXT;
    v_text TEXT;
    v_amount_code TEXT;
    v_divide_by TEXT;
    v_unit NUMERIC;
BEGIN
    IF p_legs IS NULL OR jsonb_typeof(p_legs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_legs) = 0 THEN
        RETURN v_ids;
    END IF;

    SELECT client_id INTO v_client
    FROM entity_instances.master_entities
    WHERE id = p_anchor_entity_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown anchor %', p_anchor_entity_id;
    END IF;

    SELECT id INTO v_source
    FROM entity_instances.source_registry
    WHERE source_code = 'INTERNAL'
    ORDER BY precedence_rank
    LIMIT 1;
    IF v_source IS NULL THEN
        SELECT id INTO v_source
        FROM entity_instances.source_registry
        WHERE source_code = 'MANUAL'
        LIMIT 1;
    END IF;
    IF v_source IS NULL THEN
        RAISE EXCEPTION 'No INTERNAL or MANUAL source is registered';
    END IF;

    SELECT id INTO v_template
    FROM metadata_register.domain_templates
    WHERE template_code = 'POSITION_STANDARD'
    LIMIT 1;

    SELECT relationship_name INTO v_fund_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_FUND';
    SELECT relationship_name INTO v_sec_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_SECURITY';
    SELECT relationship_name INTO v_tranche_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_TRANCHE';
    IF v_fund_rel IS NULL OR v_sec_rel IS NULL THEN
        RAISE EXCEPTION 'POSITION_FUND and POSITION_SECURITY relationship types are required';
    END IF;

    -- A hypothetical position is known as of the pro forma's Knowledge date, so
    -- the evaluation at that date sees it. The row guards stamp a signed-in
    -- write as known now, which is later than that date; this function is a
    -- trusted writer for the inserts below and clears the mark when it is done.
    PERFORM set_config('golden_master.trusted_writer', 'on', TRUE);
    BEGIN
        FOR v_leg IN SELECT value FROM jsonb_array_elements(p_legs) LOOP
            v_par := NULLIF(COALESCE(v_leg->>'par', v_leg->>'amount'), '')::NUMERIC;
            IF v_par IS NULL OR v_par = 0 THEN
                RAISE EXCEPTION 'Each proforma leg needs a non-zero par. Positive par is a buy and negative par is a sell.';
            END IF;
            v_unfunded := lower(COALESCE(v_leg->>'unfunded', 'false')) IN ('true', 't', '1', 'yes');

            v_security := NULL;
            v_security_code := NULLIF(COALESCE(v_leg->>'security_code', v_leg->>'securityCode'), '');
            IF NULLIF(COALESCE(v_leg->>'security_id', v_leg->>'securityId'), '') IS NOT NULL THEN
                v_security := NULLIF(COALESCE(v_leg->>'security_id', v_leg->>'securityId'), '')::UUID;
                -- Only the fund's own client's securities: an id from another client is unknown here.
                SELECT entity_code, domain_code INTO v_security_code, v_domain
                FROM entity_instances.master_entities
                WHERE id = v_security AND client_id = v_client;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Unknown security %', v_security;
                END IF;
            ELSIF v_security_code IS NOT NULL THEN
                -- A code names a record within one client. Read it in the fund's client.
                SELECT id, domain_code INTO v_security, v_domain
                FROM entity_instances.master_entities
                WHERE entity_code = v_security_code AND client_id = v_client;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Unknown security %', v_security_code;
                END IF;
            ELSE
                RAISE EXCEPTION 'Each proforma leg needs a security id or security code';
            END IF;
            IF v_domain IS DISTINCT FROM 'SECURITY' THEN
                RAISE EXCEPTION 'Proforma legs reference a security. % is a %', COALESCE(v_security_code, v_security::TEXT), v_domain;
            END IF;

            v_tranche := NULLIF(COALESCE(v_leg->>'tranche_id', v_leg->>'trancheId'), '')::UUID;
            IF v_tranche IS NOT NULL AND v_tranche_rel IS NULL THEN
                RAISE EXCEPTION 'A leg names a tranche, but the POSITION_TRANCHE relationship type is not registered';
            END IF;

            v_code := 'PF-' || replace(gen_random_uuid()::TEXT, '-', '');
            INSERT INTO entity_instances.master_entities (
                entity_code, domain_code, template_id, entity_name, description, client_id, metadata
            ) VALUES (
                v_code, 'POSITION', v_template,
                CASE WHEN v_par > 0 THEN 'Proforma buy ' ELSE 'Proforma sell ' END || COALESCE(v_security_code, v_code),
                'Ephemeral proforma position',
                v_client,
                jsonb_build_object('proforma', TRUE, 'scenario_code', p_scenario_code)
            ) RETURNING id INTO v_position;
            v_ids := v_ids || v_position;

            INSERT INTO entity_instances.entity_relationships (
                parent_entity_id, child_entity_id, relationship_type, relationship_code,
                is_primary, valid_from, valid_to, system_from, system_to, metadata
            ) VALUES
                (v_position, p_anchor_entity_id, v_fund_rel, 'POSITION_FUND', TRUE,
                 p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                 TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB),
                (v_position, v_security, v_sec_rel, 'POSITION_SECURITY', TRUE,
                 p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                 TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB);
            IF v_tranche IS NOT NULL THEN
                INSERT INTO entity_instances.entity_relationships (
                    parent_entity_id, child_entity_id, relationship_type, relationship_code,
                    is_primary, valid_from, valid_to, system_from, system_to, metadata
                ) VALUES
                    (v_position, v_tranche, v_tranche_rel, 'POSITION_TRANCHE', TRUE,
                     p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                     TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB);
            END IF;

            v_attr := v_leg->'attributes';
            IF v_attr IS NOT NULL AND jsonb_typeof(v_attr) = 'object' THEN
                FOR v_key, v_text IN
                    SELECT key, CASE jsonb_typeof(value)
                        WHEN 'string' THEN value #>> '{}'
                        WHEN 'number' THEN value #>> '{}'
                        WHEN 'boolean' THEN value #>> '{}'
                        ELSE NULL
                    END
                    FROM jsonb_each(v_attr)
                LOOP
                    IF v_text IS NULL THEN
                        CONTINUE;
                    END IF;
                    IF v_key IN (
                        'POSITION_IS_HYPOTHETICAL', 'POSITION_SCENARIO_CODE', 'FUNDED_PAR_AMOUNT',
                        'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE', 'POSITION_ALLOCATION_ROLE'
                    ) THEN
                        CONTINUE;
                    END IF;
                    IF NOT compliance.write_proforma_value(
                        v_position, v_key, v_text, p_as_of_date, p_knowledge_date, v_source) THEN
                        RAISE EXCEPTION 'Attribute % is not registered', v_key;
                    END IF;
                END LOOP;
            END IF;

            IF NOT compliance.write_proforma_value(v_position, 'POSITION_IS_HYPOTHETICAL', 'true', p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute POSITION_IS_HYPOTHETICAL is not registered';
            END IF;
            IF NOT compliance.write_proforma_value(v_position, 'POSITION_SCENARIO_CODE', p_scenario_code, p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute POSITION_SCENARIO_CODE is not registered';
            END IF;
            -- An unfunded commitment is exposure (market value) but not funded par,
            -- the same split the allocation writes for a revolver or delayed draw.
            IF v_unfunded THEN
                IF NOT compliance.write_proforma_value(v_position, 'UNFUNDED_COMMITMENT_AMOUNT', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source) THEN
                    RAISE EXCEPTION 'Attribute UNFUNDED_COMMITMENT_AMOUNT is not registered';
                END IF;
            ELSIF NOT compliance.write_proforma_value(v_position, 'FUNDED_PAR_AMOUNT', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute FUNDED_PAR_AMOUNT is not registered';
            END IF;
            PERFORM compliance.write_proforma_value(v_position, 'MARKET_VALUE', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source);
            -- The position attributes marked as holding a buy's amount
            -- (attribute_register.metadata.proforma_amount) take the leg's par,
            -- or the par in units of the security's divide_by attribute, so a
            -- rule that sums one of them sees the buy. A value the leg gave the
            -- attribute is kept.
            FOR v_amount_code, v_divide_by IN
                SELECT ar.attribute_code,
                       CASE WHEN jsonb_typeof(ar.metadata->'proforma_amount') = 'object'
                            THEN NULLIF(ar.metadata->'proforma_amount'->>'divide_by', '') END
                FROM metadata_register.attribute_register ar
                WHERE ar.domain_code = 'POSITION'
                  AND (ar.metadata->>'proforma_amount' = 'true' OR jsonb_typeof(ar.metadata->'proforma_amount') = 'object')
                  AND (ar.client_id IS NULL OR ar.client_id = v_client)
                  AND ar.attribute_code NOT IN ('FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE')
                  AND NULLIF(v_attr ->> ar.attribute_code, '') IS NULL
            LOOP
                IF v_divide_by IS NULL THEN
                    PERFORM compliance.write_proforma_value(v_position, v_amount_code, v_par::TEXT, p_as_of_date, p_knowledge_date, v_source);
                ELSE
                    SELECT g.val INTO v_unit
                    FROM compliance.get_numeric_values(ARRAY[v_security], v_divide_by, p_as_of_date, p_knowledge_date, 'GOLDEN') g
                    LIMIT 1;
                    IF COALESCE(v_unit, 0) <> 0 THEN
                        PERFORM compliance.write_proforma_value(v_position, v_amount_code, (v_par / v_unit)::TEXT, p_as_of_date, p_knowledge_date, v_source);
                    END IF;
                END IF;
            END LOOP;
            PERFORM compliance.write_proforma_value(v_position, 'POSITION_ALLOCATION_ROLE', 'PROPOSAL', p_as_of_date, p_knowledge_date, v_source);
        END LOOP;
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('golden_master.trusted_writer', '', TRUE);
        PERFORM compliance.cleanup_proforma(v_ids, NULL);
        RAISE;
    END;

    PERFORM set_config('golden_master.trusted_writer', '', TRUE);
    RETURN v_ids;
END;
$function$;

-- Shares held is a count of shares: a buy holds its amount over the security's
-- price per share. The attribute is shared by every client (20261105132320).
UPDATE metadata_register.attribute_register
SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"proforma_amount": {"divide_by": "PRICE"}}'::jsonb,
    updated_at = now()
WHERE attribute_code = 'SHARES_HELD' AND domain_code = 'POSITION' AND client_id IS NULL;
