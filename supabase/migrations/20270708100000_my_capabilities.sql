-- One capability read for connection surfaces (chat and MCP).
--
-- The assistant and the MCP server offer only the tools the signed-in caller
-- may use. They ask tenancy.has_permission through this function, so the rule
-- for what a person may do stays in one interpreter. A row is returned for
-- every right in the catalogue for each client the session may act in, with
-- allowed false when the caller does not hold it, so the caller can name a
-- missing right in plain words without reading another client's grants.
--
-- Not the authority: every tool still runs as the caller and row security and
-- the permission checks in each database function decide each read and write.
-- Record ACLs, domain scope and view scope are answered when a tool runs.

CREATE OR REPLACE FUNCTION tenancy.my_capabilities(p_client_id UUID DEFAULT NULL)
RETURNS TABLE (
    client_id UUID,
    permission_code TEXT,
    area TEXT,
    label TEXT,
    description TEXT,
    sort_order INTEGER,
    allowed BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT c.client_id,
           p.permission_code,
           p.area,
           p.label,
           p.description,
           p.sort_order,
           tenancy.has_permission(c.client_id, p.permission_code) AS allowed
    FROM (
        SELECT ids.client_id
        FROM tenancy.current_client_ids() AS ids(client_id)
        WHERE p_client_id IS NULL OR ids.client_id = p_client_id
    ) c
    CROSS JOIN tenancy.permissions p
    ORDER BY c.client_id, p.sort_order, p.permission_code
$$;

COMMENT ON FUNCTION tenancy.my_capabilities(UUID) IS
    'Every permission in the catalogue with whether the caller holds it in each client this session may act in (or the named client). Resolved through tenancy.has_permission; used to offer and explain tools, never as the authority for a tool call.';

REVOKE ALL ON FUNCTION tenancy.my_capabilities(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.my_capabilities(UUID) TO authenticated;
