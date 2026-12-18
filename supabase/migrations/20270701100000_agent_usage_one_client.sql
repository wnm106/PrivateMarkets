-- Agent usage reads inside the session's one client.
--
-- Before, ops.agent_call_visible returned TRUE for every client whenever the
-- caller was a tenant admin who was not simulating a client, so the Agent usage
-- page (and the chat-steps read policy) added model calls across clients. Every
-- signed-in page runs in exactly one client (tenancy.current_client_ids, the
-- client the session entered or the one a tenant admin is simulating), so agent
-- usage reads the same way: the service role reads every client, everyone else
-- reads only the client their session is in.

CREATE OR REPLACE FUNCTION ops.agent_call_visible(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN ops.is_service_role() THEN TRUE
        WHEN p_client_id IS NULL THEN FALSE
        ELSE p_client_id IN (SELECT tenancy.current_client_ids())
    END;
$$;

COMMENT ON FUNCTION ops.agent_call_visible(UUID) IS
    'TRUE when this session may read model-call rows for the client: the service role reads every client, and a signed-in session reads only the client it entered (or the one a tenant admin is simulating).';
