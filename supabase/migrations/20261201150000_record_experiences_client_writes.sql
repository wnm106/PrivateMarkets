-- Record experiences become client data that is designed in the app.
--
-- Until now an experience was written by a migration, and only a tenant admin
-- could change one. Reads already follow the client
-- (20261120102000_compliance_tenant_scope.sql). Writes now follow the same rule
-- as entity types, attributes and templates (20261013145919_client_schema_scope.sql):
--   - a tenant admin who is not simulating a client writes any row, shared
--     (client_id NULL) included;
--   - anyone else writes only rows of a client they are working in and hold
--     entity.write on, and never a shared row.
-- A client experience may anchor on a shared entity type or one of its own
-- client's, never another client's. A shared experience anchors on shared types only.
-- Each client may mark one default per entity type, beside the one shared default.

DROP POLICY IF EXISTS "Record experiences writable by tenant admins" ON public.record_experiences;
DROP POLICY IF EXISTS record_experiences_insert_scoped ON public.record_experiences;
DROP POLICY IF EXISTS record_experiences_update_scoped ON public.record_experiences;
DROP POLICY IF EXISTS record_experiences_delete_scoped ON public.record_experiences;

CREATE POLICY record_experiences_insert_scoped ON public.record_experiences
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.can_write_schema_row(client_id));
CREATE POLICY record_experiences_update_scoped ON public.record_experiences
    FOR UPDATE TO authenticated
    USING (tenancy.can_write_schema_row(client_id))
    WITH CHECK (tenancy.can_write_schema_row(client_id));
CREATE POLICY record_experiences_delete_scoped ON public.record_experiences
    FOR DELETE TO authenticated
    USING (tenancy.can_write_schema_row(client_id));

CREATE OR REPLACE FUNCTION public.enforce_record_experience_client()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM metadata_register.assert_domain_visible_to_client(NEW.anchor_domain_code, NEW.client_id);
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.enforce_record_experience_client() IS
    'An experience anchors on a shared entity type or one of its own client''s, and records when it changed.';

DROP TRIGGER IF EXISTS record_experiences_client ON public.record_experiences;
CREATE TRIGGER record_experiences_client
    BEFORE INSERT OR UPDATE ON public.record_experiences
    FOR EACH ROW EXECUTE FUNCTION public.enforce_record_experience_client();

-- One default per entity type for each client, and one shared default.
DROP INDEX IF EXISTS public.idx_record_experiences_one_default;
CREATE UNIQUE INDEX IF NOT EXISTS idx_record_experiences_one_default
    ON public.record_experiences (anchor_domain_code, COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid))
    WHERE is_default AND is_active;

CREATE INDEX IF NOT EXISTS idx_record_experiences_client ON public.record_experiences (client_id);
