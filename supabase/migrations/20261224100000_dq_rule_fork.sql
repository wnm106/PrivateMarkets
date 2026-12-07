-- A client makes its own copy of a shared data quality rule in one step.
--
-- A client could already switch a shared rule off for itself
-- (dq_rule_set_for_client) and make a rule of its own (dq_rule_save), but the
-- two were separate steps: the person retyped the shared rule, and nothing said
-- where the client's rule came from. Compliance rules get the same three levels
-- (docs/COMPLIANCE_CLIENT_RULES.md: opt out, fork, own rule), so data quality
-- now has the fork too:
--
--   * dq_rules.forked_from_rule_id and forked_at say which shared rule a
--     client's rule was copied from, and when;
--   * data_quality.fork_rule is the one place a copy is made: it takes the code
--     <CODE>_OWN (then _OWN_2, _OWN_3 when taken), copies the rule with any
--     changes given, and switches the shared rule off for the client with the
--     reason. public.dq_rule_fork calls it for a person with dq.manage, and
--     dq_rule_suggestion_decide calls it when a tenant admin accepts a change
--     for the suggesting client only;
--   * rule_view says, for a client's copy, which shared rule it came from and
--     whether that rule has changed since; for a shared rule, the client's copy
--     of it if there is one, and whether the caller may make one (can_fork).
--
-- A copy does not follow later changes to the shared rule. The rule list shows
-- "Shared rule changed" on the copy so the client can decide.
--
-- Nothing else changes: rule_applies_to_client still decides which rule checks
-- which record, and the copy is an ordinary client rule.
--
-- Safe to run again.

ALTER TABLE data_quality.dq_rules
    ADD COLUMN IF NOT EXISTS forked_from_rule_id UUID REFERENCES data_quality.dq_rules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS forked_at TIMESTAMPTZ;
COMMENT ON COLUMN data_quality.dq_rules.forked_from_rule_id IS 'For a client''s rule copied from a shared rule: the shared rule. See data_quality.fork_rule.';
COMMENT ON COLUMN data_quality.dq_rules.forked_at IS 'When the client''s copy was made. The shared rule changed since when its updated_at is later.';
CREATE UNIQUE INDEX IF NOT EXISTS dq_rules_one_fork_per_client
    ON data_quality.dq_rules (client_id, forked_from_rule_id) WHERE forked_from_rule_id IS NOT NULL;

-- How the caller sees one rule. Redefined from 20261129220000 with the copy fields added.
CREATE OR REPLACE FUNCTION data_quality.rule_view(p_rule data_quality.dq_rules, p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
    WITH source AS (
        SELECT s.rule_code, s.rule_name, s.updated_at FROM data_quality.dq_rules s WHERE s.id = p_rule.forked_from_rule_id
    ), own_copy AS (
        SELECT c.rule_code FROM data_quality.dq_rules c
        WHERE p_rule.client_id IS NULL AND p_client_id IS NOT NULL AND c.client_id = p_client_id AND c.forked_from_rule_id = p_rule.id
    ), access AS (
        SELECT p_rule.client_id IS NULL AND p_client_id IS NOT NULL
               AND (tenancy.has_permission(p_client_id, 'dq.manage') OR tenancy.is_tenant_admin()) AS can_switch
    )
    SELECT to_jsonb(p_rule) || jsonb_build_object(
        'scope', CASE WHEN p_rule.client_id IS NULL THEN 'SHARED' ELSE 'CLIENT' END,
        'attribute_code', (SELECT a.attribute_code FROM metadata_register.attribute_register a WHERE a.id = p_rule.attribute_id),
        'off_for_client', p_rule.client_id IS NULL AND p_client_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM data_quality.client_rule_settings s WHERE s.rule_id = p_rule.id AND s.client_id = p_client_id AND NOT s.is_active),
        'can_change', CASE WHEN p_rule.client_id IS NULL THEN tenancy.is_tenant_admin()
                           ELSE tenancy.is_tenant_admin() OR tenancy.has_permission(p_rule.client_id, 'dq.manage') END,
        'can_switch', (SELECT can_switch FROM access),
        'can_fork', (SELECT can_switch FROM access) AND NOT EXISTS (SELECT 1 FROM own_copy)
                    AND tenancy.client_domain_on(p_client_id, p_rule.domain_code),
        'off_reason', (SELECT s.reason FROM data_quality.client_rule_settings s WHERE s.rule_id = p_rule.id AND s.client_id = p_client_id AND NOT s.is_active),
        'own_copy_code', (SELECT rule_code FROM own_copy),
        'forked_from_code', (SELECT rule_code FROM source),
        'forked_from_name', (SELECT rule_name FROM source),
        'shared_changed_since_fork', COALESCE((SELECT updated_at > p_rule.forked_at FROM source), FALSE)
    );
$$;
REVOKE ALL ON FUNCTION data_quality.rule_view(data_quality.dq_rules, UUID) FROM PUBLIC, anon;

-- Makes a client's copy of a shared rule and switches the shared rule off for
-- that client, in one step. p_changes may hold rule_name, rule_type,
-- rule_severity, rule_expression and rule_description to differ from the
-- shared rule. Checks no permission: its callers do.
CREATE OR REPLACE FUNCTION data_quality.fork_rule(p_shared_id UUID, p_client_id UUID, p_reason TEXT, p_changes JSONB DEFAULT '{}'::jsonb)
RETURNS data_quality.dq_rules
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_shared data_quality.dq_rules;
    v_existing TEXT;
    v_base TEXT;
    v_code TEXT;
    v_n INTEGER := 1;
    v_rule data_quality.dq_rules;
    v_changes JSONB := COALESCE(p_changes, '{}'::jsonb);
BEGIN
    SELECT * INTO v_shared FROM data_quality.dq_rules WHERE id = p_shared_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rule was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_shared.client_id IS NOT NULL THEN
        RAISE EXCEPTION 'This is already the client''s own rule: change it directly' USING ERRCODE = '22023';
    END IF;
    IF p_client_id IS NULL THEN
        RAISE EXCEPTION 'Choose the client the copy is for' USING ERRCODE = '22023';
    END IF;
    IF btrim(COALESCE(p_reason, '')) = '' THEN
        RAISE EXCEPTION 'Say why the shared rule does not suit this client' USING ERRCODE = '22023';
    END IF;
    IF NOT tenancy.client_domain_on(p_client_id, v_shared.domain_code) THEN
        RAISE EXCEPTION 'The entity type % is off for this client', v_shared.domain_code USING ERRCODE = '22023';
    END IF;
    SELECT rule_code INTO v_existing FROM data_quality.dq_rules WHERE client_id = p_client_id AND forked_from_rule_id = v_shared.id;
    IF v_existing IS NOT NULL THEN
        RAISE EXCEPTION 'This client already has its own copy, %. Change that one.', v_existing USING ERRCODE = '23505';
    END IF;

    v_base := left(v_shared.rule_code, 90) || '_OWN';
    v_code := v_base;
    WHILE EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE rule_code = v_code AND (client_id = p_client_id OR client_id IS NULL)) LOOP
        v_n := v_n + 1;
        v_code := v_base || '_' || v_n;
    END LOOP;

    INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression,
                                       rule_description, threshold_value, is_active, auto_remediate, forked_from_rule_id, forked_at)
    VALUES (p_client_id, v_code,
            COALESCE(NULLIF(btrim(v_changes ->> 'rule_name'), ''), v_shared.rule_name),
            v_shared.domain_code, v_shared.attribute_id,
            COALESCE(upper(NULLIF(btrim(v_changes ->> 'rule_type'), '')), v_shared.rule_type),
            COALESCE(upper(NULLIF(btrim(v_changes ->> 'rule_severity'), '')), v_shared.rule_severity),
            COALESCE(NULLIF(btrim(v_changes ->> 'rule_expression'), ''), v_shared.rule_expression),
            COALESCE(NULLIF(btrim(v_changes ->> 'rule_description'), ''), v_shared.rule_description),
            v_shared.threshold_value, TRUE, v_shared.auto_remediate, v_shared.id, NOW())
    RETURNING * INTO v_rule;

    INSERT INTO data_quality.client_rule_settings (client_id, rule_id, is_active, reason, updated_by, updated_at)
    VALUES (p_client_id, v_shared.id, FALSE, btrim(p_reason), auth.uid(), NOW())
    ON CONFLICT (client_id, rule_id) DO UPDATE
        SET is_active = FALSE, reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    RETURN v_rule;
END;
$$;
REVOKE ALL ON FUNCTION data_quality.fork_rule(UUID, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- Make my own copy: a person with dq.manage in the client copies a shared rule
-- for the client and switches the shared one off there, with the reason.
CREATE OR REPLACE FUNCTION public.dq_rule_fork(p_rule_id UUID, p_reason TEXT, p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := data_quality.writing_client(p_client_id);
    v_rule data_quality.dq_rules;
BEGIN
    IF NOT (tenancy.has_permission(v_client, 'dq.manage') OR tenancy.is_tenant_admin()) THEN
        RAISE EXCEPTION 'Making this client''s own copy of a rule needs dq.manage' USING ERRCODE = '42501';
    END IF;
    v_rule := data_quality.fork_rule(p_rule_id, v_client, p_reason);
    RETURN data_quality.rule_view(v_rule, v_client);
END;
$$;
REVOKE ALL ON FUNCTION public.dq_rule_fork(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_fork(UUID, TEXT, UUID) TO authenticated;

-- Redefined from 20261129220000 as it was, except that accepting a change for
-- the suggesting client only makes the copy through data_quality.fork_rule.
CREATE OR REPLACE FUNCTION public.dq_rule_suggestion_decide(p_id UUID, p_outcome TEXT, p_note TEXT DEFAULT NULL, p_for TEXT DEFAULT 'SHARED')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_row data_quality.dq_rule_suggestions;
    v_outcome TEXT := upper(btrim(COALESCE(p_outcome, '')));
    v_for TEXT := upper(btrim(COALESCE(p_for, 'SHARED')));
    v_shared data_quality.dq_rules;
    v_attribute UUID;
    v_rule UUID;
    v_reason TEXT;
BEGIN
    IF NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'A suggestion is about a shared rule, so only a tenant admin decides it' USING ERRCODE = '42501';
    END IF;
    IF v_outcome NOT IN ('ACCEPTED', 'DECLINED') THEN
        RAISE EXCEPTION 'A suggestion is accepted or declined' USING ERRCODE = '22023';
    END IF;
    IF v_for NOT IN ('SHARED', 'CLIENT') THEN
        RAISE EXCEPTION 'Accept a suggestion for SHARED (every client) or CLIENT (the client that made it)' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_row FROM data_quality.dq_rule_suggestions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Suggestion was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.status <> 'OPEN' THEN
        RAISE EXCEPTION 'This suggestion has already been decided' USING ERRCODE = '22023';
    END IF;

    IF v_outcome = 'ACCEPTED' THEN
        IF v_row.attribute_code IS NOT NULL THEN
            SELECT id INTO v_attribute FROM metadata_register.attribute_register
            WHERE upper(attribute_code) = upper(v_row.attribute_code) AND (client_id IS NULL OR client_id = v_row.client_id)
            ORDER BY client_id NULLS LAST LIMIT 1;
        END IF;
        SELECT * INTO v_shared FROM data_quality.dq_rules WHERE rule_code = v_row.rule_code AND client_id IS NULL;
        IF v_row.kind <> 'NEW_RULE' AND v_shared.id IS NULL THEN
            RAISE EXCEPTION 'The rule % is no longer there', v_row.rule_code USING ERRCODE = 'P0002';
        END IF;
        v_reason := COALESCE(NULLIF(btrim(COALESCE(p_note, '')), ''), NULLIF(btrim(COALESCE(v_row.rationale, '')), ''), 'Accepted for this client only');

        IF v_row.kind = 'NEW_RULE' THEN
            INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression, rule_description)
            VALUES (CASE WHEN v_for = 'CLIENT' THEN v_row.client_id END, v_row.rule_code, v_row.rule_name, v_row.domain_code, v_attribute,
                    COALESCE(v_row.rule_type, 'VALIDITY'), COALESCE(v_row.severity, 'MEDIUM'), v_row.rule_expression, v_row.rule_description)
            RETURNING id INTO v_rule;
        ELSIF v_for = 'SHARED' AND v_row.kind = 'CHANGE_RULE' THEN
            UPDATE data_quality.dq_rules
               SET rule_name = COALESCE(v_row.rule_name, rule_name),
                   rule_severity = COALESCE(v_row.severity, rule_severity),
                   rule_type = COALESCE(v_row.rule_type, rule_type),
                   rule_expression = COALESCE(NULLIF(btrim(v_row.rule_expression), ''), rule_expression),
                   rule_description = COALESCE(v_row.rule_description, rule_description),
                   updated_at = NOW()
             WHERE id = v_shared.id
            RETURNING id INTO v_rule;
        ELSIF v_for = 'SHARED' THEN
            UPDATE data_quality.dq_rules SET is_active = FALSE, updated_at = NOW() WHERE id = v_shared.id RETURNING id INTO v_rule;
        ELSIF v_row.kind = 'CHANGE_RULE' THEN
            -- For the suggesting client only: a change becomes the client's own copy, and the shared rule is switched off there.
            v_rule := (data_quality.fork_rule(v_shared.id, v_row.client_id, v_reason, jsonb_build_object(
                'rule_name', v_row.rule_name, 'rule_type', v_row.rule_type, 'rule_severity', v_row.severity,
                'rule_expression', v_row.rule_expression, 'rule_description', v_row.rule_description))).id;
        ELSE
            -- Retiring for the suggesting client only: the shared rule stops checking its records.
            INSERT INTO data_quality.client_rule_settings (client_id, rule_id, is_active, reason, updated_by, updated_at)
            VALUES (v_row.client_id, v_shared.id, FALSE, v_reason, auth.uid(), NOW())
            ON CONFLICT (client_id, rule_id) DO UPDATE SET is_active = FALSE, reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
            v_rule := v_shared.id;
        END IF;
    END IF;

    UPDATE data_quality.dq_rule_suggestions
       SET status = v_outcome, decided_by = auth.uid(), decided_at = NOW(),
           decision_note = NULLIF(btrim(COALESCE(p_note, '') || CASE WHEN v_outcome = 'ACCEPTED' AND v_for = 'CLIENT' THEN ' (for this client only)' ELSE '' END), ''),
           rule_id = v_rule, updated_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN data_quality.dq_rule_suggestion_view(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT, TEXT) TO authenticated;
