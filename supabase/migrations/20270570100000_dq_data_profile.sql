-- Data patterns: data quality review of data no rule measures yet.
--
-- The data quality reviewer used to see only values that fail an active rule
-- and required values that are missing. Most attributes (79% of attribute and
-- record-type pairs on hosted, 2026-12-17) have neither, so nothing looked at
-- them. A profile reads every attribute of every record type, as of a date and
-- as known at an instant, and keeps what looks wrong as findings: values far
-- outside their spread, a value off the shape or list nearly every other takes,
-- dates out of range, moves since the quarter before far larger than peers
-- made, fields that go together on records of one kind and not on these
-- (a fixed-rate security with a floating spread), and industry norms the data
-- breaks. The reviewer decides each finding as a group of its own (PATTERN):
-- it proposes a rule, proposes fixes, or proposes that the finding is normal
-- for this data. See docs/DATA_PATTERNS.md.
--
--   data_quality.profile_norms     industry norms for combinations and ranges,
--                                  written in the rule expression language
--                                  (TRUE for a record that breaks the norm).
--                                  Shared rows (client_id NULL) come from
--                                  supabase/seed/dq_profile_norms.sql; a client
--                                  may add its own. Evaluated by dq_rule_preview,
--                                  the same interpreter rules use.
--   data_quality.profile_runs      one row per profile: dates, how much it read,
--                                  how many findings.
--   data_quality.profile_findings  one row per finding per client, keyed by a
--                                  stable key, with the evidence, the records
--                                  involved (capped), a candidate rule
--                                  expression when one can be written, and its
--                                  status: OPEN, NORMAL (a person or an
--                                  approved review said it is normal, with the
--                                  reason) or GONE (a later profile no longer
--                                  finds it).
--
-- The profile itself runs on the job worker (job type dq.profile), as the
-- client's workflow service account, through the shared value reader. These
-- functions only queue it, store what it found and read it back.

CREATE TABLE IF NOT EXISTS data_quality.profile_norms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    norm_code TEXT NOT NULL,
    norm_name TEXT NOT NULL,
    domain_code VARCHAR(50) NOT NULL,
    -- What the norm is about, in a reader's words: "Floating-rate loans".
    applies_to TEXT,
    -- TRUE for a record that breaks the norm, in the rule expression language.
    expression TEXT NOT NULL,
    -- Why the industry expects it, for the reviewer and the reader.
    rationale TEXT NOT NULL,
    severity VARCHAR(20) NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS profile_norms_code ON data_quality.profile_norms (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), upper(norm_code));
ALTER TABLE data_quality.profile_norms ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.profile_norms IS
    'Industry norms a data profile checks: an expression in the rule expression language that is TRUE for a record breaking the norm. Shared rows have no client. Read through dq_profile_norms.';

CREATE TABLE IF NOT EXISTS data_quality.profile_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    as_of DATE NOT NULL,
    knowledge_at TIMESTAMPTZ NOT NULL,
    compare_to DATE,
    requested_by UUID,
    job_run_id UUID,
    record_types INTEGER NOT NULL DEFAULT 0,
    attributes INTEGER NOT NULL DEFAULT 0,
    records INTEGER NOT NULL DEFAULT 0,
    values_read INTEGER NOT NULL DEFAULT 0,
    findings INTEGER NOT NULL DEFAULT 0,
    -- Per record type: attributes with data, measured (a rule or a required flag), and findings.
    coverage JSONB NOT NULL DEFAULT '[]',
    notes JSONB NOT NULL DEFAULT '[]',
    finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS profile_runs_client ON data_quality.profile_runs (client_id, finished_at DESC);
ALTER TABLE data_quality.profile_runs ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.profile_runs IS
    'One data profile of a client: its As Of and Known dates, what it read, and coverage by record type. Written by dq_profile_save.';

CREATE TABLE IF NOT EXISTS data_quality.profile_findings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    finding_key TEXT NOT NULL,
    kind VARCHAR(30) NOT NULL,
    domain_code VARCHAR(50) NOT NULL,
    attribute_code VARCHAR(100),
    other_attribute_code VARCHAR(100),
    label TEXT NOT NULL,
    summary TEXT NOT NULL,
    -- The figures behind it: population, how many follow the pattern, fences, shares.
    evidence JSONB NOT NULL DEFAULT '{}',
    -- A rule expression that would catch it, when one can be written today.
    expression TEXT,
    records INTEGER NOT NULL DEFAULT 0,
    population INTEGER NOT NULL DEFAULT 0,
    strength NUMERIC(6, 2) NOT NULL DEFAULT 0,
    -- The records involved, capped: [{id, code, name, value}].
    members JSONB NOT NULL DEFAULT '[]',
    -- Changes when the records or values involved change, so a full pass sends it again.
    fingerprint TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'NORMAL', 'GONE')),
    decided_reason TEXT,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    -- A finding marked normal comes back only when it grows past this many records.
    normal_records INTEGER,
    first_run_id UUID REFERENCES data_quality.profile_runs(id) ON DELETE SET NULL,
    last_run_id UUID REFERENCES data_quality.profile_runs(id) ON DELETE SET NULL,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_id, finding_key)
);
CREATE INDEX IF NOT EXISTS profile_findings_open ON data_quality.profile_findings (client_id, status, strength DESC);
ALTER TABLE data_quality.profile_findings ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.profile_findings IS
    'What a data profile found that looks wrong in data no rule measures, one row per finding per client. Written by dq_profile_save, decided by dq_profile_set_status, read by dq_profile_findings.';

-- The one client a caller acts in, for the functions below.
CREATE OR REPLACE FUNCTION data_quality.profile_client(p_client_id UUID)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
DECLARE
    v_ids UUID[];
BEGIN
    IF p_client_id IS NOT NULL THEN
        IF NOT ops.workflow_can_see(p_client_id) THEN
            RAISE EXCEPTION 'You cannot see that client' USING ERRCODE = '42501';
        END IF;
        RETURN p_client_id;
    END IF;
    SELECT array_agg(DISTINCT c) INTO v_ids FROM tenancy.current_client_ids() AS c;
    IF v_ids IS NULL OR cardinality(v_ids) <> 1 THEN
        RAISE EXCEPTION 'Open one client first: a data profile is for one client' USING ERRCODE = '22023';
    END IF;
    RETURN v_ids[1];
END;
$$;

-- Queue a profile. Anyone in the client may ask: it reads what the client's data quality screen reads and changes no record.
CREATE OR REPLACE FUNCTION public.dq_profile_request(p_as_of DATE DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL, p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := data_quality.profile_client(p_client_id);
    v_key TEXT := 'dq-profile:' || v_client::text;
    v_job UUID;
BEGIN
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, run_after, dedupe_key, requested_by)
    VALUES (v_client, 'dq.profile',
            jsonb_build_object('asOf', COALESCE(p_as_of, CURRENT_DATE), 'knowledge', COALESCE(LEAST(p_knowledge, NOW()), NOW())),
            1, NOW(), v_key, auth.uid())
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
    RETURNING id INTO v_job;
    IF v_job IS NULL THEN
        SELECT id INTO v_job FROM ops.job_runs WHERE dedupe_key = v_key AND status IN ('QUEUED', 'RUNNING') ORDER BY created_at DESC LIMIT 1;
        RETURN jsonb_build_object('status', 'ALREADY_RUNNING', 'jobRunId', v_job);
    END IF;
    RETURN jsonb_build_object('status', 'QUEUED', 'jobRunId', v_job);
END;
$$;
COMMENT ON FUNCTION public.dq_profile_request(DATE, TIMESTAMPTZ, UUID) IS
    'Queues a data profile of the caller''s client (job dq.profile) as of a date and as known at an instant. One at a time per client: a second request while one runs returns it.';

-- The norms in force for a client: shared ones and its own.
CREATE OR REPLACE FUNCTION public.dq_profile_norms(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'code', n.norm_code, 'name', n.norm_name, 'domainCode', n.domain_code, 'appliesTo', n.applies_to,
               'expression', n.expression, 'rationale', n.rationale, 'severity', n.severity,
               'scope', CASE WHEN n.client_id IS NULL THEN 'SHARED' ELSE 'CLIENT' END)
             ORDER BY n.domain_code, n.norm_code), '[]'::jsonb)
    FROM data_quality.profile_norms AS n
    WHERE n.is_active
      AND (n.client_id IS NULL OR n.client_id = data_quality.profile_client(p_client_id));
$$;
COMMENT ON FUNCTION public.dq_profile_norms(UUID) IS
    'Industry norms a data profile checks for the client: [{code, name, domainCode, appliesTo, expression, rationale, severity, scope}].';

-- Store one profile: the run and every finding it made. A finding not made again is GONE; one marked NORMAL stays NORMAL unless it grew.
CREATE OR REPLACE FUNCTION public.dq_profile_save(p_client_id UUID, p_run JSONB, p_findings JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
SET statement_timeout = '60s'
AS $$
DECLARE
    v_client UUID := data_quality.profile_client(p_client_id);
    v_run UUID;
    v_open INTEGER;
    v_gone INTEGER;
BEGIN
    IF jsonb_typeof(p_findings) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Findings must be a list' USING ERRCODE = '22023';
    END IF;
    -- Only the profile job of this client writes a profile: it names its own running job.
    IF NOT ops.is_service_role() AND NOT EXISTS (
        SELECT 1 FROM ops.job_runs AS j
        WHERE j.id = NULLIF(p_run ->> 'jobRunId', '')::uuid AND j.client_id = v_client AND j.job_type = 'dq.profile' AND j.status = 'RUNNING'
    ) THEN
        RAISE EXCEPTION 'A data profile is stored only by its running profile job' USING ERRCODE = '42501';
    END IF;
    INSERT INTO data_quality.profile_runs (client_id, as_of, knowledge_at, compare_to, requested_by, job_run_id, record_types, attributes, records, values_read, findings, coverage, notes)
    VALUES (v_client, (p_run ->> 'asOf')::date, COALESCE((p_run ->> 'knowledge')::timestamptz, NOW()), NULLIF(p_run ->> 'compareTo', '')::date,
            NULLIF(p_run ->> 'requestedBy', '')::uuid, NULLIF(p_run ->> 'jobRunId', '')::uuid,
            COALESCE((p_run ->> 'recordTypes')::int, 0), COALESCE((p_run ->> 'attributes')::int, 0), COALESCE((p_run ->> 'records')::int, 0),
            COALESCE((p_run ->> 'valuesRead')::int, 0), jsonb_array_length(p_findings),
            COALESCE(p_run -> 'coverage', '[]'::jsonb), COALESCE(p_run -> 'notes', '[]'::jsonb))
    RETURNING id INTO v_run;

    INSERT INTO data_quality.profile_findings AS f (client_id, finding_key, kind, domain_code, attribute_code, other_attribute_code, label, summary, evidence, expression, records, population, strength, members, fingerprint, status, first_run_id, last_run_id, first_seen_at, last_seen_at)
    SELECT v_client, upper(x ->> 'key'), upper(x ->> 'kind'), upper(x ->> 'domainCode'), NULLIF(upper(x ->> 'attributeCode'), ''), NULLIF(upper(x ->> 'otherAttributeCode'), ''),
           left(x ->> 'label', 300), left(x ->> 'summary', 1000), COALESCE(x -> 'evidence', '{}'::jsonb), NULLIF(x ->> 'expression', ''),
           COALESCE((x ->> 'records')::int, 0), COALESCE((x ->> 'population')::int, 0), LEAST(GREATEST(COALESCE((x ->> 'strength')::numeric, 0), 0), 9999),
           COALESCE(x -> 'members', '[]'::jsonb), COALESCE(x ->> 'fingerprint', ''), 'OPEN', v_run, v_run, NOW(), NOW()
    FROM jsonb_array_elements(p_findings) AS x
    WHERE COALESCE(x ->> 'key', '') <> '' AND COALESCE(x ->> 'domainCode', '') <> ''
    ON CONFLICT (client_id, finding_key) DO UPDATE
       SET kind = EXCLUDED.kind, domain_code = EXCLUDED.domain_code, attribute_code = EXCLUDED.attribute_code, other_attribute_code = EXCLUDED.other_attribute_code,
           label = EXCLUDED.label, summary = EXCLUDED.summary, evidence = EXCLUDED.evidence, expression = EXCLUDED.expression,
           records = EXCLUDED.records, population = EXCLUDED.population, strength = EXCLUDED.strength, members = EXCLUDED.members,
           fingerprint = EXCLUDED.fingerprint, last_run_id = EXCLUDED.last_run_id, last_seen_at = EXCLUDED.last_seen_at,
           -- Normal stays normal until the finding grows; gone comes back open.
           status = CASE WHEN f.status = 'NORMAL' AND EXCLUDED.records <= COALESCE(f.normal_records, f.records) THEN 'NORMAL' ELSE 'OPEN' END;

    UPDATE data_quality.profile_findings
       SET status = 'GONE'
     WHERE client_id = v_client AND last_run_id IS DISTINCT FROM v_run AND status = 'OPEN';
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    SELECT count(*) INTO v_open FROM data_quality.profile_findings WHERE client_id = v_client AND status = 'OPEN';
    RETURN jsonb_build_object('runId', v_run, 'open', v_open, 'gone', v_gone);
END;
$$;
COMMENT ON FUNCTION public.dq_profile_save(UUID, JSONB, JSONB) IS
    'Stores one data profile of a client: the run and its findings. A finding not made again is marked GONE; one marked NORMAL stays so unless it now covers more records.';

-- The latest profile and its findings, for the Patterns tab, the reviewer and the assistant.
CREATE OR REPLACE FUNCTION public.dq_profile_findings(p_status TEXT DEFAULT 'OPEN', p_client_id UUID DEFAULT NULL, p_with_members BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
SET statement_timeout = '20s'
AS $$
DECLARE
    v_client UUID := data_quality.profile_client(p_client_id);
    v_status TEXT := upper(COALESCE(NULLIF(btrim(p_status), ''), 'OPEN'));
    v_run JSONB;
    v_job JSONB;
    v_findings JSONB;
BEGIN
    SELECT jsonb_build_object('id', r.id, 'asOf', r.as_of, 'knowledge', r.knowledge_at, 'compareTo', r.compare_to, 'finishedAt', r.finished_at,
                              'recordTypes', r.record_types, 'attributes', r.attributes, 'records', r.records, 'valuesRead', r.values_read,
                              'findings', r.findings, 'coverage', r.coverage, 'notes', r.notes)
      INTO v_run
      FROM data_quality.profile_runs AS r
     WHERE r.client_id = v_client
     ORDER BY r.finished_at DESC LIMIT 1;

    SELECT jsonb_build_object('id', j.id, 'status', j.status, 'createdAt', j.created_at, 'startedAt', j.started_at, 'finishedAt', j.finished_at, 'error', j.error_message)
      INTO v_job
      FROM ops.job_runs AS j
     WHERE j.dedupe_key = 'dq-profile:' || v_client::text
     ORDER BY j.created_at DESC LIMIT 1;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', f.id, 'key', f.finding_key, 'kind', f.kind, 'domainCode', f.domain_code, 'attributeCode', f.attribute_code,
               'otherAttributeCode', f.other_attribute_code, 'label', f.label, 'summary', f.summary, 'evidence', f.evidence,
               'expression', f.expression, 'records', f.records, 'population', f.population, 'strength', f.strength,
               'fingerprint', f.fingerprint, 'status', f.status, 'decidedReason', f.decided_reason, 'decidedAt', f.decided_at,
               'firstSeenAt', f.first_seen_at, 'lastSeenAt', f.last_seen_at,
               'members', CASE WHEN p_with_members THEN f.members ELSE (SELECT COALESCE(jsonb_agg(m), '[]'::jsonb) FROM (SELECT m FROM jsonb_array_elements(f.members) AS m LIMIT 8) AS s) END)
             ORDER BY f.strength DESC, f.records DESC, f.finding_key), '[]'::jsonb)
      INTO v_findings
      FROM data_quality.profile_findings AS f
     WHERE f.client_id = v_client AND (v_status = 'ALL' OR f.status = v_status);

    RETURN jsonb_build_object('run', v_run, 'job', v_job, 'findings', v_findings);
END;
$$;
COMMENT ON FUNCTION public.dq_profile_findings(TEXT, UUID, BOOLEAN) IS
    'The client''s latest data profile (run), the job that makes the next one (job), and its findings with status OPEN (default), NORMAL, GONE or ALL, strongest first. Members are cut to 8 unless p_with_members.';

-- A person, or an approved review, decides a finding: NORMAL with a reason, or OPEN again.
CREATE OR REPLACE FUNCTION public.dq_profile_set_status(p_finding_key TEXT, p_status TEXT, p_reason TEXT DEFAULT NULL, p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := data_quality.profile_client(p_client_id);
    v_status TEXT := upper(COALESCE(p_status, ''));
    v_row data_quality.profile_findings%ROWTYPE;
BEGIN
    IF v_status NOT IN ('NORMAL', 'OPEN') THEN
        RAISE EXCEPTION 'Status must be NORMAL or OPEN' USING ERRCODE = '22023';
    END IF;
    IF NOT (ops.is_service_role() OR tenancy.is_tenant_admin() OR tenancy.has_permission(v_client, 'dq.manage')) THEN
        RAISE EXCEPTION 'Deciding a data pattern needs data quality management in this client' USING ERRCODE = '42501';
    END IF;
    IF v_status = 'NORMAL' AND NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Say why it is normal for this data' USING ERRCODE = '22023';
    END IF;
    UPDATE data_quality.profile_findings
       SET status = v_status,
           decided_reason = CASE WHEN v_status = 'NORMAL' THEN left(btrim(p_reason), 500) ELSE NULL END,
           decided_by = auth.uid(), decided_at = NOW(),
           normal_records = CASE WHEN v_status = 'NORMAL' THEN records ELSE NULL END
     WHERE client_id = v_client AND finding_key = upper(p_finding_key)
     RETURNING * INTO v_row;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such data pattern' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object('key', v_row.finding_key, 'status', v_row.status, 'reason', v_row.decided_reason);
END;
$$;
COMMENT ON FUNCTION public.dq_profile_set_status(TEXT, TEXT, TEXT, UUID) IS
    'Marks a data pattern NORMAL for this data (with the reason; it comes back if it grows) or OPEN again. Needs dq.manage in the client.';

-- Nothing kept reads these: the profile is read whole, on demand.
SELECT kept.unwatched('data_quality.profile_norms', 'Industry norms for the data profile. No kept answer reads them.');
SELECT kept.unwatched('data_quality.profile_runs', 'Data profile runs. No kept answer reads them.');
SELECT kept.unwatched('data_quality.profile_findings', 'Data profile findings. No kept answer reads them.');

REVOKE ALL ON TABLE data_quality.profile_norms, data_quality.profile_runs, data_quality.profile_findings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION data_quality.profile_client(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dq_profile_request(DATE, TIMESTAMPTZ, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_profile_norms(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_profile_save(UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dq_profile_findings(TEXT, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_profile_set_status(TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_profile_request(DATE, TIMESTAMPTZ, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_profile_norms(UUID) TO authenticated, service_role;
-- Written by the job worker as the client's workflow service account, which is an authenticated user of that one client.
GRANT EXECUTE ON FUNCTION public.dq_profile_save(UUID, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_profile_findings(TEXT, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_profile_set_status(TEXT, TEXT, TEXT, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
