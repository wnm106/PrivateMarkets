-- tenancy.client_member_directory has failed with "structure of query does not
-- match function result type" (SQLSTATE 42804) whenever it was called: it
-- returns display_name as TEXT, but tenancy.profiles.display_name has been
-- VARCHAR(255) since 00026_tenancy_core. The Members & Roles tab on Admin,
-- Clients, Users & Roles reads it.
--
-- The body is the live definition (pg_get_functiondef on the hosted project,
-- 2026-11-25, the same as 00028_tenancy_functions) with one change: the cast
-- p.display_name::TEXT. The signature is unchanged, so CREATE OR REPLACE keeps
-- the function's grants; they are stated again so a fresh build matches.

CREATE OR REPLACE FUNCTION tenancy.client_member_directory(p_client_id UUID)
RETURNS TABLE (
    user_id UUID,
    email TEXT,
    display_name TEXT,
    is_active BOOLEAN,
    client_user_is_active BOOLEAN
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    IF NOT (tenancy.is_tenant_admin() OR p_client_id IN (SELECT * FROM tenancy.current_client_ids())) THEN
        RAISE EXCEPTION 'Not a member of this client' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
        SELECT u.id, u.email::TEXT, p.display_name::TEXT, p.is_active, cu.is_active
        FROM tenancy.client_users cu
        JOIN auth.users u ON u.id = cu.user_id
        LEFT JOIN tenancy.profiles p ON p.id = u.id
        WHERE cu.client_id = p_client_id;
END;
$$;
COMMENT ON FUNCTION tenancy.client_member_directory IS 'Lists a client''s members with email (from auth.users, never exposed directly via PostgREST). Caller must belong to the client (or be impersonating it) or be a tenant admin.';

REVOKE ALL ON FUNCTION tenancy.client_member_directory(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.client_member_directory(UUID) TO authenticated, service_role;
