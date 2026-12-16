-- The Outlook pane's context for an open email (docs/CRM.md, "Outlook add-in").
--
-- 1. public.crm_interaction_by_external: the email already published, found by its
--    message id, so the pane can show that it is synced and what it was tagged to.
-- 2. public.crm_tag_interaction: add or remove records an interaction is tagged to (a deal,
--    a fund, anyone not on the email), without saving it again. The people on it stay.
-- 3. `related` on CRM_COMPANY_ROLE values: the relationships that tie other records to a
--    company's role record (a deal to its issuer or sponsor). The pane lists those records
--    under the company. Which relationships count is data here, not code.

CREATE OR REPLACE FUNCTION public.crm_interaction_by_external(p_external_id TEXT)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT public.crm_interaction(i.id)
    FROM crm.interactions i
    WHERE i.external_id = p_external_id
      AND i.removed_at IS NULL
      AND i.client_id IN (SELECT tenancy.current_client_ids())
    ORDER BY i.created_at DESC
    LIMIT 1;
$$;

COMMENT ON FUNCTION public.crm_interaction_by_external(TEXT) IS
    'The live interaction saved from an email with this message id, in the caller''s client, as crm_interaction returns it; null when it was never published.';

REVOKE ALL ON FUNCTION public.crm_interaction_by_external(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_interaction_by_external(TEXT) TO authenticated, service_role;

/*
 * Tag an interaction to more records, or untag it, leaving its other parties as they are.
 * Only a record of the interaction's own client is tagged. Untagging removes only TAGGED
 * rows: someone on an email stays on it. Returns the interaction as crm_interaction does.
 */
CREATE OR REPLACE FUNCTION public.crm_tag_interaction(p_id UUID, p_add UUID[] DEFAULT NULL, p_remove UUID[] DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_existing crm.interactions;
    v_entity UUID;
BEGIN
    SELECT * INTO v_existing FROM crm.interactions WHERE id = p_id AND client_id = v_client AND removed_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such interaction' USING ERRCODE = 'P0002';
    END IF;
    IF v_existing.private_to IS NOT NULL AND v_existing.private_to <> auth.uid() AND NOT tenancy.is_backend_caller() THEN
        RAISE EXCEPTION 'That interaction is private to someone else' USING ERRCODE = '42501';
    END IF;
    DELETE FROM crm.interaction_parties
    WHERE interaction_id = p_id AND party_role = 'TAGGED' AND entity_id = ANY (coalesce(p_remove, ARRAY[]::UUID[]));
    FOREACH v_entity IN ARRAY coalesce(p_add, ARRAY[]::UUID[]) LOOP
        -- A record of another client is never tagged, and a record already on it is not added twice.
        CONTINUE WHEN v_client IS DISTINCT FROM (SELECT c FROM entity_instances.record_client_id(ARRAY[v_entity]) AS c LIMIT 1);
        CONTINUE WHEN EXISTS (SELECT 1 FROM crm.interaction_parties WHERE interaction_id = p_id AND entity_id = v_entity);
        INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, party_role)
        VALUES (p_id, v_client, v_entity, 'TAGGED');
    END LOOP;
    UPDATE crm.interactions SET updated_at = NOW() WHERE id = p_id;
    RETURN public.crm_interaction(p_id);
END;
$$;

REVOKE ALL ON FUNCTION public.crm_tag_interaction(UUID, UUID[], UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_tag_interaction(UUID, UUID[], UUID[]) TO authenticated, service_role;

UPDATE metadata_register.reference_list_values v
SET metadata = coalesce(v.metadata, '{}'::JSONB) || jsonb_build_object('related', r.related)
FROM metadata_register.reference_lists rl,
     (VALUES ('BORROWER', '["DEAL_ISSUER"]'::JSONB), ('SPONSOR', '["DEAL_SPONSOR"]'::JSONB)) AS r(value_code, related)
WHERE rl.list_code = 'CRM_COMPANY_ROLE'
  AND v.list_id = rl.id
  AND v.value_code = r.value_code;

NOTIFY pgrst, 'reload schema';
