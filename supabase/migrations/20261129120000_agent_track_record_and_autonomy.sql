-- Agents that learn from their reviews and earn autonomy.
--
-- Until now every change an agent proposed waited for a person, however often
-- the same agent had been right about the same kind of change, and nothing a
-- reviewer decided ever reached the agent again. This adds three things, each
-- read from the reviews that already exist:
--
--   Track record   For one agent in one client, each proposed change and how it
--                  was decided: approved as proposed, approved after the
--                  reviewer edited it, or rejected. Counted per tool.
--                  (public.agent_track_record)
--
--   Precedents     The recent changes reviewers rejected or edited for an
--                  agent, with their note, records named in the run first. The
--                  worker gives them to the agent before it starts, so it does
--                  not propose again what a person already turned down.
--                  (public.workflow_worker_agent_precedents)
--
--   Autonomy       A grant, made by a person, that lets an agent's changes skip
--                  the queue when every one of them is a kind the agent has
--                  earned. A change qualifies only when:
--                    - its tool is one the grant names;
--                    - it does not delete;
--                    - the agent rated it HIGH, did not flag it for review,
--                      and left no question open;
--                    - over the grant's window the agent has at least
--                      min_decisions decided changes with that tool, and the
--                      share approved as proposed (no edit) is at least
--                      min_approval_rate. Changes approved by a grant do not
--                      count: autonomy is earned from people only.
--                  The review step must need one approval, and the review
--                  approved by a grant names the person who made the grant as
--                  its approver. That person must still hold workflow.review
--                  and entity.write, and when the step keeps the starter apart
--                  they must not have started the run. The apply step checks
--                  them again before it changes anything, as for any approver.
--                  When any change does not qualify, a person reviews them
--                  all, and each change carries the verdict and its reason.
--                  (public.workflow_worker_review_autonomy)
--
-- Which changes qualify is decided here only. The worker and the pages read
-- the verdicts; they do not work them out again.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ops.agent_autonomy_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    agent_code VARCHAR(60) NOT NULL,
    tool_names TEXT[] NOT NULL,
    min_decisions INTEGER NOT NULL DEFAULT 20 CHECK (min_decisions BETWEEN 5 AND 1000),
    min_approval_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.95 CHECK (min_approval_rate BETWEEN 0.5 AND 1),
    window_days INTEGER NOT NULL DEFAULT 90 CHECK (window_days BETWEEN 7 AND 730),
    max_changes INTEGER NOT NULL DEFAULT 25 CHECK (max_changes BETWEEN 1 AND 500),
    note TEXT,
    granted_by UUID NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_by UUID,
    revoked_at TIMESTAMPTZ,
    revoke_reason TEXT,
    CONSTRAINT agent_autonomy_tools CHECK (cardinality(tool_names) BETWEEN 1 AND 50)
);
-- One standing grant per agent and client. A change revokes the old grant and makes a new one, so the history stays.
CREATE UNIQUE INDEX IF NOT EXISTS agent_autonomy_grants_open
    ON ops.agent_autonomy_grants (client_id, agent_code) WHERE revoked_at IS NULL;
ALTER TABLE ops.agent_autonomy_grants ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE ops.agent_autonomy_grants IS
    'A person''s grant letting an agent''s changes skip review when the agent has earned them. Never updated except to revoke; see 20261129120000_agent_track_record_and_autonomy.sql.';

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Whether a person holds a permission in a client through one of their roles.
CREATE OR REPLACE FUNCTION ops.agent_user_holds(p_client_id UUID, p_user_id UUID, p_permission TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM tenancy.client_users AS cu
        JOIN tenancy.user_roles AS ur ON ur.client_id = cu.client_id AND ur.user_id = cu.user_id
        JOIN tenancy.role_permissions AS rp ON rp.role_id = ur.role_id
        JOIN tenancy.permissions AS p ON p.id = rp.permission_id
        JOIN tenancy.profiles AS pr ON pr.id = cu.user_id
        WHERE cu.client_id = p_client_id AND cu.user_id = p_user_id AND cu.is_active AND pr.is_active
          AND p.permission_code = p_permission
    );
$$;

-- Every change an agent proposed in a client and how it was decided, newest first.
-- outcome is APPROVED (as proposed), EDITED (approved after the reviewer changed
-- what it sets) or REJECTED. by_grant marks changes a grant approved.
CREATE OR REPLACE FUNCTION ops.agent_decided_changes(p_client_id UUID, p_agent_code TEXT, p_since TIMESTAMPTZ)
RETURNS TABLE (
    review_id UUID,
    run_id UUID,
    decided_at TIMESTAMPTZ,
    decided_by UUID,
    item_id TEXT,
    tool TEXT,
    action TEXT,
    confidence TEXT,
    entity_id TEXT,
    target_label TEXT,
    summary TEXT,
    outcome TEXT,
    note TEXT,
    by_grant BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT
        r.id,
        r.run_id,
        r.decided_at,
        r.decided_by,
        i.item ->> 'id',
        i.item ->> 'tool',
        upper(COALESCE(i.item ->> 'action', 'UPDATE')),
        upper(COALESCE(i.item ->> 'confidence', '')),
        i.item -> 'target' ->> 'entityId',
        COALESCE(i.item -> 'target' ->> 'label', ''),
        COALESCE(i.item ->> 'summary', ''),
        CASE
            WHEN r.status = 'REJECTED' OR (r.decision -> 'items' -> (i.item ->> 'id') ->> 'decision') IS DISTINCT FROM 'APPROVE' THEN 'REJECTED'
            WHEN (r.decision -> 'items' -> (i.item ->> 'id')) ? 'args'
                 AND (r.decision -> 'items' -> (i.item ->> 'id') -> 'args') IS DISTINCT FROM (i.item -> 'args') THEN 'EDITED'
            ELSE 'APPROVED'
        END,
        NULLIF(btrim(COALESCE(r.decision -> 'items' -> (i.item ->> 'id') ->> 'note', r.decision ->> 'note', '')), ''),
        COALESCE(jsonb_typeof(r.decision -> 'autonomy') = 'object', FALSE)
    FROM ops.workflow_reviews AS r
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(r.proposal -> 'items') = 'array' THEN r.proposal -> 'items' ELSE '[]'::jsonb END
    ) AS i(item)
    WHERE r.client_id = p_client_id
      AND r.status IN ('APPROVED', 'REJECTED')
      AND r.decided_at >= p_since
      AND upper(r.proposal -> 'agent' ->> 'code') = upper(btrim(COALESCE(p_agent_code, '')))
      AND COALESCE(i.item ->> 'tool', '') <> ''
    ORDER BY r.decided_at DESC, i.item ->> 'id';
$$;

-- The track record per tool, from people's decisions only.
CREATE OR REPLACE FUNCTION ops.agent_tool_record(p_client_id UUID, p_agent_code TEXT, p_since TIMESTAMPTZ)
RETURNS TABLE (tool TEXT, decided INTEGER, approved INTEGER, edited INTEGER, rejected INTEGER, by_grant INTEGER, approval_rate NUMERIC, last_rejected_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT
        c.tool,
        count(*) FILTER (WHERE NOT c.by_grant)::int,
        count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'APPROVED')::int,
        count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'EDITED')::int,
        count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'REJECTED')::int,
        count(*) FILTER (WHERE c.by_grant)::int,
        CASE WHEN count(*) FILTER (WHERE NOT c.by_grant) = 0 THEN NULL
             ELSE round((count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'APPROVED'))::numeric / count(*) FILTER (WHERE NOT c.by_grant), 4)
        END,
        max(c.decided_at) FILTER (WHERE NOT c.by_grant AND c.outcome = 'REJECTED')
    FROM ops.agent_decided_changes(p_client_id, p_agent_code, p_since) AS c
    GROUP BY c.tool
    ORDER BY count(*) DESC, c.tool;
$$;

-- The open grant for an agent in a client, or NULL.
CREATE OR REPLACE FUNCTION ops.agent_open_grant(p_client_id UUID, p_agent_code TEXT)
RETURNS ops.agent_autonomy_grants
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT g.* FROM ops.agent_autonomy_grants AS g
    WHERE g.client_id = p_client_id AND g.agent_code = upper(btrim(COALESCE(p_agent_code, ''))) AND g.revoked_at IS NULL
    LIMIT 1;
$$;

-- Why the grant's maker cannot stand behind its approvals now, or NULL when they can.
CREATE OR REPLACE FUNCTION ops.agent_grant_blocker(p_grant ops.agent_autonomy_grants)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT CASE
        WHEN NOT ops.agent_user_holds(p_grant.client_id, p_grant.granted_by, 'workflow.review')
            THEN 'The person who granted autonomy no longer holds workflow.review'
        WHEN NOT ops.agent_user_holds(p_grant.client_id, p_grant.granted_by, 'entity.write')
            THEN 'The person who granted autonomy no longer holds entity.write'
        ELSE NULL
    END;
$$;

-- The verdict on each change of a proposal: whether the grant covers it, and why.
-- The tool records are passed in so a proposal is counted once, not per change.
CREATE OR REPLACE FUNCTION ops.agent_autonomy_verdict(p_grant ops.agent_autonomy_grants, p_item JSONB, p_records JSONB)
RETURNS JSONB
LANGUAGE plpgsql STABLE
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_tool TEXT := COALESCE(p_item ->> 'tool', '');
    v_rec JSONB := p_records -> v_tool;
    v_decided INTEGER := COALESCE((v_rec ->> 'decided')::int, 0);
    v_rate NUMERIC := (v_rec ->> 'approvalRate')::numeric;
    v_basis JSONB;
BEGIN
    v_basis := jsonb_build_object('tool', v_tool, 'decided', v_decided, 'approvalRate', v_rate,
        'minDecisions', p_grant.min_decisions, 'minApprovalRate', p_grant.min_approval_rate, 'windowDays', p_grant.window_days);
    IF NOT (v_tool = ANY (p_grant.tool_names)) THEN
        RETURN jsonb_build_object('eligible', FALSE, 'reason', format('The grant does not cover %s', v_tool), 'basis', v_basis);
    END IF;
    IF upper(COALESCE(p_item ->> 'action', '')) = 'DELETE' THEN
        RETURN jsonb_build_object('eligible', FALSE, 'reason', 'A deletion always goes to a person', 'basis', v_basis);
    END IF;
    IF upper(COALESCE(p_item ->> 'confidence', '')) <> 'HIGH' THEN
        RETURN jsonb_build_object('eligible', FALSE, 'reason', 'The agent was not confident', 'basis', v_basis);
    END IF;
    IF COALESCE((p_item ->> 'needsReview')::boolean, FALSE) THEN
        RETURN jsonb_build_object('eligible', FALSE, 'reason', 'The agent asked for a closer look', 'basis', v_basis);
    END IF;
    IF jsonb_typeof(p_item -> 'missing') = 'array' AND jsonb_array_length(p_item -> 'missing') > 0 THEN
        RETURN jsonb_build_object('eligible', FALSE, 'reason', 'It leaves a question for the reviewer', 'basis', v_basis);
    END IF;
    IF v_decided < p_grant.min_decisions THEN
        RETURN jsonb_build_object('eligible', FALSE,
            'reason', format('Only %s decided %s changes in %s days; the grant needs %s', v_decided, v_tool, p_grant.window_days, p_grant.min_decisions),
            'basis', v_basis);
    END IF;
    IF v_rate IS NULL OR v_rate < p_grant.min_approval_rate THEN
        RETURN jsonb_build_object('eligible', FALSE,
            'reason', format('%s%% of its %s changes were approved as proposed; the grant needs %s%%',
                round(COALESCE(v_rate, 0) * 100, 1), v_tool, round(p_grant.min_approval_rate * 100, 1)),
            'basis', v_basis);
    END IF;
    RETURN jsonb_build_object('eligible', TRUE,
        'reason', format('%s of %s %s changes approved as proposed in %s days', round(v_rate * v_decided), v_decided, v_tool, p_grant.window_days),
        'basis', v_basis);
END;
$$;

-- The tool records of an agent as one object keyed by tool, for the verdicts.
CREATE OR REPLACE FUNCTION ops.agent_tool_records_json(p_client_id UUID, p_agent_code TEXT, p_days INTEGER)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(t.tool, jsonb_build_object(
        'decided', t.decided, 'approved', t.approved, 'edited', t.edited, 'rejected', t.rejected,
        'byGrant', t.by_grant, 'approvalRate', t.approval_rate, 'lastRejectedAt', t.last_rejected_at)), '{}'::jsonb)
    FROM ops.agent_tool_record(p_client_id, p_agent_code, NOW() - make_interval(days => p_days)) AS t;
$$;

CREATE OR REPLACE FUNCTION ops.agent_grant_view(p_grant ops.agent_autonomy_grants)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT CASE WHEN p_grant.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', p_grant.id,
        'clientId', p_grant.client_id,
        'agentCode', p_grant.agent_code,
        'toolNames', to_jsonb(p_grant.tool_names),
        'minDecisions', p_grant.min_decisions,
        'minApprovalRate', p_grant.min_approval_rate,
        'windowDays', p_grant.window_days,
        'maxChanges', p_grant.max_changes,
        'note', p_grant.note,
        'grantedBy', p_grant.granted_by,
        'grantedByName', (SELECT pr.display_name FROM tenancy.profiles AS pr WHERE pr.id = p_grant.granted_by),
        'grantedAt', p_grant.granted_at,
        'revokedAt', p_grant.revoked_at,
        'revokeReason', p_grant.revoke_reason,
        'blocker', ops.agent_grant_blocker(p_grant)
    ) END;
$$;

-- ---------------------------------------------------------------------------
-- Reads for people
-- ---------------------------------------------------------------------------

-- An agent's track record in a client: per tool, the open grant, and the most
-- recent changes people rejected or edited.
CREATE OR REPLACE FUNCTION public.agent_track_record(p_client_id UUID, p_agent_code TEXT, p_days INTEGER DEFAULT 90)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 90), 1), 730);
    v_code TEXT := upper(btrim(COALESCE(p_agent_code, '')));
    v_grant ops.agent_autonomy_grants;
    v_probe ops.agent_autonomy_grants;
    v_earn JSONB;
BEGIN
    IF p_client_id IS NULL OR NOT ops.workflow_can_see(p_client_id) THEN
        RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
    END IF;
    v_grant := ops.agent_open_grant(p_client_id, v_code);
    -- Earning is judged over the grant's own window, so the page and the worker agree.
    v_earn := ops.agent_tool_records_json(p_client_id, v_code, COALESCE(v_grant.window_days, 90));
    v_probe.client_id := p_client_id;
    v_probe.agent_code := v_code;
    v_probe.tool_names := ARRAY(SELECT jsonb_object_keys(v_earn));
    v_probe.min_decisions := COALESCE(v_grant.min_decisions, 20);
    v_probe.min_approval_rate := COALESCE(v_grant.min_approval_rate, 0.95);
    v_probe.window_days := COALESCE(v_grant.window_days, 90);
    RETURN jsonb_build_object(
        'clientId', p_client_id,
        'agentCode', v_code,
        'days', v_days,
        'tools', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'tool', t.tool, 'decided', t.decided, 'approved', t.approved, 'edited', t.edited, 'rejected', t.rejected,
                'byGrant', t.by_grant, 'approvalRate', t.approval_rate, 'lastRejectedAt', t.last_rejected_at,
                -- Whether a confident change with this tool would qualify under the standing grant's thresholds, or the defaults.
                'earned', (ops.agent_autonomy_verdict(v_probe, jsonb_build_object('tool', t.tool, 'action', 'UPDATE', 'confidence', 'HIGH'), v_earn) ->> 'eligible')::boolean,
                'earnedReason', ops.agent_autonomy_verdict(v_probe, jsonb_build_object('tool', t.tool, 'action', 'UPDATE', 'confidence', 'HIGH'), v_earn) ->> 'reason'
            ) ORDER BY t.decided DESC, t.tool)
            FROM ops.agent_tool_record(p_client_id, v_code, NOW() - make_interval(days => v_days)) AS t
        ), '[]'::jsonb),
        'totals', (
            SELECT jsonb_build_object(
                'decided', count(*) FILTER (WHERE NOT c.by_grant),
                'approved', count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'APPROVED'),
                'edited', count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'EDITED'),
                'rejected', count(*) FILTER (WHERE NOT c.by_grant AND c.outcome = 'REJECTED'),
                'byGrant', count(*) FILTER (WHERE c.by_grant),
                'reviews', count(DISTINCT c.review_id))
            FROM ops.agent_decided_changes(p_client_id, v_code, NOW() - make_interval(days => v_days)) AS c
        ),
        'recentCorrections', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'reviewId', c.review_id, 'runId', c.run_id, 'decidedAt', c.decided_at, 'tool', c.tool, 'target', c.target_label,
                'summary', c.summary, 'outcome', c.outcome, 'note', c.note,
                'decidedByName', (SELECT pr.display_name FROM tenancy.profiles AS pr WHERE pr.id = c.decided_by)))
            FROM (
                SELECT * FROM ops.agent_decided_changes(p_client_id, v_code, NOW() - make_interval(days => v_days)) AS d
                WHERE NOT d.by_grant AND d.outcome <> 'APPROVED'
                LIMIT 10
            ) AS c
        ), '[]'::jsonb),
        'grant', ops.agent_grant_view(v_grant),
        'canGrant', ops.agent_can_manage(p_client_id) AND ops.workflow_can(p_client_id, 'workflow.review')
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- Writes for people
-- ---------------------------------------------------------------------------

-- Grants an agent autonomy in a client, replacing any standing grant. The person
-- granting manages agents, reviews workflows and changes records there: the
-- reviews the grant approves are approved in their name.
CREATE OR REPLACE FUNCTION public.agent_autonomy_grant(
    p_client_id UUID,
    p_agent_code TEXT,
    p_tools TEXT[],
    p_min_decisions INTEGER DEFAULT 20,
    p_min_approval_rate NUMERIC DEFAULT 0.95,
    p_window_days INTEGER DEFAULT 90,
    p_max_changes INTEGER DEFAULT 25,
    p_note TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_code TEXT := upper(btrim(COALESCE(p_agent_code, '')));
    v_tools TEXT[];
    v_grant ops.agent_autonomy_grants;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to grant autonomy' USING ERRCODE = '42501';
    END IF;
    IF p_client_id IS NULL OR NOT ops.workflow_can_see(p_client_id) THEN
        RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT ops.agent_can_manage(p_client_id) THEN
        RAISE EXCEPTION 'You cannot manage this client''s agents' USING ERRCODE = '42501';
    END IF;
    IF NOT ops.agent_user_holds(p_client_id, auth.uid(), 'workflow.review') OR NOT ops.agent_user_holds(p_client_id, auth.uid(), 'entity.write') THEN
        RAISE EXCEPTION 'Granting autonomy approves changes in your name, so you must hold workflow.review and entity.write in this client' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ops.agents AS a WHERE a.agent_code = v_code AND (a.client_id IS NULL OR a.client_id = p_client_id)) THEN
        RAISE EXCEPTION 'There is no agent with the code %', v_code USING ERRCODE = 'P0002';
    END IF;
    SELECT array_agg(DISTINCT btrim(t) ORDER BY btrim(t)) INTO v_tools FROM unnest(COALESCE(p_tools, '{}')) AS t WHERE btrim(t) <> '';
    IF v_tools IS NULL THEN
        RAISE EXCEPTION 'Name at least one kind of change the agent may make on its own' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(v_tools) AS t WHERE t ~ '^delete_') THEN
        RAISE EXCEPTION 'A deletion always goes to a person' USING ERRCODE = '22023';
    END IF;

    UPDATE ops.agent_autonomy_grants
       SET revoked_at = NOW(), revoked_by = auth.uid(), revoke_reason = 'Replaced by a new grant'
     WHERE client_id = p_client_id AND agent_code = v_code AND revoked_at IS NULL;

    INSERT INTO ops.agent_autonomy_grants (client_id, agent_code, tool_names, min_decisions, min_approval_rate, window_days, max_changes, note, granted_by)
    VALUES (p_client_id, v_code, v_tools, COALESCE(p_min_decisions, 20), COALESCE(p_min_approval_rate, 0.95), COALESCE(p_window_days, 90),
            COALESCE(p_max_changes, 25), NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid())
    RETURNING * INTO v_grant;
    RETURN ops.agent_grant_view(v_grant);
END;
$$;

-- Ends an agent's autonomy in a client. Anyone who may review or manage agents
-- there can stop it: stopping never needs more trust than starting.
CREATE OR REPLACE FUNCTION public.agent_autonomy_revoke(p_client_id UUID, p_agent_code TEXT, p_reason TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_grant ops.agent_autonomy_grants;
BEGIN
    IF p_client_id IS NULL OR NOT ops.workflow_can_see(p_client_id) THEN
        RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT (ops.agent_can_manage(p_client_id) OR ops.workflow_can(p_client_id, 'workflow.review')) THEN
        RAISE EXCEPTION 'You cannot change this agent''s autonomy' USING ERRCODE = '42501';
    END IF;
    UPDATE ops.agent_autonomy_grants
       SET revoked_at = NOW(), revoked_by = auth.uid(), revoke_reason = COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Revoked')
     WHERE client_id = p_client_id AND agent_code = upper(btrim(COALESCE(p_agent_code, ''))) AND revoked_at IS NULL
    RETURNING * INTO v_grant;
    RETURN ops.agent_grant_view(v_grant);
END;
$$;

-- ---------------------------------------------------------------------------
-- Worker functions (service_role only)
-- ---------------------------------------------------------------------------

-- What reviewers rejected or edited for this agent recently, records the run
-- names first. Given to the agent before it starts.
CREATE OR REPLACE FUNCTION public.workflow_worker_agent_precedents(
    p_client_id UUID,
    p_agent_code TEXT,
    p_entity_ids TEXT[] DEFAULT '{}',
    p_limit INTEGER DEFAULT 12
) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'decidedAt', c.decided_at, 'tool', c.tool, 'action', c.action, 'target', c.target_label, 'entityId', c.entity_id,
        'summary', c.summary, 'outcome', c.outcome, 'note', c.note, 'sameRecord', c.same_record)), '[]'::jsonb)
    FROM (
        SELECT d.*, (d.entity_id IS NOT NULL AND d.entity_id = ANY (COALESCE(p_entity_ids, '{}'))) AS same_record
        FROM ops.agent_decided_changes(p_client_id, p_agent_code, NOW() - INTERVAL '180 days') AS d
        WHERE NOT d.by_grant AND d.outcome <> 'APPROVED'
        ORDER BY (d.entity_id IS NOT NULL AND d.entity_id = ANY (COALESCE(p_entity_ids, '{}'))) DESC, d.decided_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 12), 1), 50)
    ) AS c;
$$;

-- Before a review opens: the verdict on each change, and when the agent's grant
-- covers all of them, the review itself, approved in the grantor's name.
-- Returns {"review": <row>|null, "verdicts": {itemId: verdict}, "reason": text}.
CREATE OR REPLACE FUNCTION public.workflow_worker_review_autonomy(
    p_run_id UUID,
    p_node_id TEXT,
    p_title TEXT,
    p_instructions TEXT,
    p_summary TEXT,
    p_proposal JSONB,
    p_routing JSONB DEFAULT '{}'
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_run ops.workflow_runs;
    v_review ops.workflow_reviews;
    v_grant ops.agent_autonomy_grants;
    v_code TEXT := upper(btrim(COALESCE(p_proposal -> 'agent' ->> 'code', '')));
    v_routing JSONB := CASE WHEN jsonb_typeof(p_routing) = 'object' THEN p_routing ELSE '{}'::jsonb END;
    v_items JSONB := CASE WHEN jsonb_typeof(p_proposal -> 'items') = 'array' THEN p_proposal -> 'items' ELSE '[]'::jsonb END;
    v_records JSONB;
    v_verdicts JSONB := '{}'::jsonb;
    v_item JSONB;
    v_verdict JSONB;
    v_all BOOLEAN := TRUE;
    v_reason TEXT;
    v_blocker TEXT;
    v_decision JSONB := '{}'::jsonb;
BEGIN
    SELECT * INTO v_run FROM ops.workflow_runs WHERE id = p_run_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    -- A review already open or decided is never decided again here.
    IF EXISTS (SELECT 1 FROM ops.workflow_reviews WHERE run_id = p_run_id AND node_id = p_node_id) THEN
        RETURN jsonb_build_object('review', NULL, 'verdicts', '{}'::jsonb, 'reason', 'The review already exists');
    END IF;
    IF v_code = '' THEN
        RETURN jsonb_build_object('review', NULL, 'verdicts', '{}'::jsonb, 'reason', 'The proposal names no agent');
    END IF;
    v_grant := ops.agent_open_grant(v_run.client_id, v_code);
    IF v_grant.id IS NULL THEN
        RETURN jsonb_build_object('review', NULL, 'verdicts', '{}'::jsonb, 'reason', 'The agent has no autonomy here');
    END IF;

    v_records := ops.agent_tool_records_json(v_run.client_id, v_code, v_grant.window_days);
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
        v_verdict := ops.agent_autonomy_verdict(v_grant, v_item, v_records);
        v_verdicts := v_verdicts || jsonb_build_object(v_item ->> 'id', v_verdict);
        IF NOT COALESCE((v_verdict ->> 'eligible')::boolean, FALSE) THEN
            v_all := FALSE;
        END IF;
    END LOOP;

    v_blocker := ops.agent_grant_blocker(v_grant);
    v_reason := CASE
        WHEN jsonb_array_length(v_items) = 0 THEN 'There is nothing to approve'
        WHEN v_blocker IS NOT NULL THEN v_blocker
        WHEN COALESCE((v_routing ->> 'approvals')::int, 1) > 1 THEN 'This review needs more than one approval'
        WHEN COALESCE((v_routing ->> 'separateReviewer')::boolean, TRUE) AND v_grant.granted_by = v_run.started_by
            THEN 'The person who granted autonomy started this run, and this review keeps the starter apart'
        WHEN jsonb_array_length(v_items) > v_grant.max_changes
            THEN format('%s changes is more than the %s the grant allows in one review', jsonb_array_length(v_items), v_grant.max_changes)
        WHEN NOT v_all THEN 'Not every change is one the agent has earned'
        ELSE NULL
    END;
    IF v_reason IS NOT NULL THEN
        RETURN jsonb_build_object('review', NULL, 'verdicts', v_verdicts, 'reason', v_reason,
            'grant', jsonb_build_object('id', v_grant.id, 'agentCode', v_grant.agent_code));
    END IF;

    SELECT jsonb_object_agg(value ->> 'id', jsonb_build_object('decision', 'APPROVE')) INTO v_decision FROM jsonb_array_elements(v_items);
    v_decision := jsonb_build_object(
        'items', v_decision,
        'note', format('Approved under %s''s autonomy grant', v_code),
        'autonomy', jsonb_build_object('grantId', v_grant.id, 'agentCode', v_grant.agent_code, 'grantedBy', v_grant.granted_by, 'verdicts', v_verdicts));

    INSERT INTO ops.workflow_reviews (run_id, client_id, node_id, title, instructions, summary, proposal, status, decision, decided_by, decided_at,
                                      separate_reviewer, approvals_required, approvals, assignment_source)
    VALUES (p_run_id, v_run.client_id, p_node_id, COALESCE(NULLIF(btrim(p_title), ''), 'Review'), p_instructions, p_summary,
            p_proposal || jsonb_build_object('autonomy', v_verdicts), 'APPROVED', v_decision, v_grant.granted_by, NOW(),
            COALESCE((v_routing ->> 'separateReviewer')::boolean, TRUE), 1,
            jsonb_build_array(jsonb_build_object('by', v_grant.granted_by, 'at', NOW(), 'grantId', v_grant.id)), NULL)
    RETURNING * INTO v_review;

    PERFORM ops.workflow_log(p_run_id, p_node_id, 'review.autonomous', 'SYSTEM', NULL,
        format('Approved without waiting: every change is one %s has earned (grant by %s)', v_code,
            COALESCE((SELECT pr.display_name FROM tenancy.profiles AS pr WHERE pr.id = v_grant.granted_by), 'its grantor')),
        jsonb_build_object('reviewId', v_review.id, 'grantId', v_grant.id, 'grantedBy', v_grant.granted_by, 'verdicts', v_verdicts));
    RETURN jsonb_build_object('review', to_jsonb(v_review) || jsonb_build_object('unassignable', '[]'::jsonb), 'verdicts', v_verdicts, 'reason', NULL);
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION ops.agent_user_holds(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_decided_changes(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_tool_record(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_open_grant(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_grant_blocker(ops.agent_autonomy_grants) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_autonomy_verdict(ops.agent_autonomy_grants, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_tool_records_json(UUID, TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.agent_grant_view(ops.agent_autonomy_grants) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.agent_track_record(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agent_autonomy_grant(UUID, TEXT, TEXT[], INTEGER, NUMERIC, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agent_autonomy_revoke(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.workflow_worker_agent_precedents(UUID, TEXT, TEXT[], INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workflow_worker_review_autonomy(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.agent_track_record(UUID, TEXT, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agent_autonomy_grant(UUID, TEXT, TEXT[], INTEGER, NUMERIC, INTEGER, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.agent_autonomy_revoke(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_worker_agent_precedents(UUID, TEXT, TEXT[], INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.workflow_worker_review_autonomy(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) TO service_role;
