-- Certification rules: who may certify, and whether work may go on without a certification.
--
-- A certification (golden_master.certifications, docs/CERTIFICATION.md) already pins what was
-- certified, keeps every version and refuses changes while it is in force. Two controls were
-- missing, and both are a client's choice held as data for each process:
--
--   second_person        The person who made the last change to what is being certified cannot
--                        certify it. Someone else must.
--   required_to_proceed  The step that follows needs a certification in force. What that step is
--                        belongs to the process's own code, which asks golden_master.certification_rule
--                        (a deal's allocation: confirming it, which books it into its funds).
--
--   golden_master.certification_rules     the choice, per client and process. Append-only; the
--                                         latest row stands. No row means both are off.
--   golden_master.certification_changes   who last changed what a process certifies, with the key
--                                         figures as they were saved. Append-only. It is what the
--                                         second-person rule reads, and a log of every saved version
--                                         between certifications.
--
-- Nothing here names a process or a client: a process that wants the second-person rule records
-- its changes with golden_master.note_certified_change, and a process that never does is not held
-- to it.
--
-- Schema and functions only. Safe to run again.

-- ---------------------------------------------------------------------------
-- 1. The rule
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS golden_master.certification_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL,
    process_code VARCHAR(40) NOT NULL REFERENCES golden_master.certification_processes(code),
    second_person BOOLEAN NOT NULL DEFAULT FALSE,
    required_to_proceed BOOLEAN NOT NULL DEFAULT FALSE,
    set_by UUID,
    set_by_name TEXT,
    -- The moment of the write, not of its transaction, so two settings in one transaction keep their order.
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS certification_rules_latest
    ON golden_master.certification_rules (client_id, process_code, set_at DESC);
COMMENT ON TABLE golden_master.certification_rules IS
    'Per client and process: whether a second person must certify, and whether the step after needs a certification in force. Append-only; the latest row stands. See docs/CERTIFICATION.md.';

ALTER TABLE golden_master.certification_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON golden_master.certification_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON golden_master.certification_rules TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Who last changed what is certified
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS golden_master.certification_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    process_code VARCHAR(40) NOT NULL REFERENCES golden_master.certification_processes(code),
    subject_entity_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE RESTRICT,
    figures JSONB NOT NULL DEFAULT '{}'::jsonb,
    changed_by UUID,
    changed_by_name TEXT,
    -- The moment of the write, not of its transaction: the latest change is the one the rule reads.
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT certification_changes_figures_object CHECK (jsonb_typeof(figures) = 'object')
);
CREATE INDEX IF NOT EXISTS certification_changes_subject
    ON golden_master.certification_changes (subject_entity_id, process_code, changed_at DESC);
COMMENT ON TABLE golden_master.certification_changes IS
    'Each saved change to what a process certifies: who, when, and the key figures as saved ({ key: { label, value } }, as on a certification). Append-only.';

ALTER TABLE golden_master.certification_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON golden_master.certification_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON golden_master.certification_changes TO authenticated;
GRANT SELECT, INSERT ON golden_master.certification_changes TO service_role;

DROP POLICY IF EXISTS certification_changes_read ON golden_master.certification_changes;
CREATE POLICY certification_changes_read ON golden_master.certification_changes
    FOR SELECT TO authenticated
    USING (tenancy.has_entity_access(subject_entity_id, 'READ'));

CREATE OR REPLACE FUNCTION golden_master.guard_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = golden_master, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION '% rows are kept as written.', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION golden_master.guard_append_only() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS aa_guard_certification_rules ON golden_master.certification_rules;
CREATE TRIGGER aa_guard_certification_rules
    BEFORE UPDATE OR DELETE ON golden_master.certification_rules
    FOR EACH ROW EXECUTE FUNCTION golden_master.guard_append_only();
DROP TRIGGER IF EXISTS aa_guard_certification_changes ON golden_master.certification_changes;
CREATE TRIGGER aa_guard_certification_changes
    BEFORE UPDATE OR DELETE ON golden_master.certification_changes
    FOR EACH ROW EXECUTE FUNCTION golden_master.guard_append_only();
REVOKE TRUNCATE ON golden_master.certification_rules, golden_master.certification_changes FROM service_role;

-- ---------------------------------------------------------------------------
-- 3. Reading and setting the rule
-- ---------------------------------------------------------------------------

-- The rule for a process on a record, with who last changed what it certifies and whether the
-- caller may set the rule or is held back by it.
CREATE OR REPLACE FUNCTION golden_master.certification_rule(p_process TEXT, p_subject UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = golden_master, tenancy, entity_instances, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_rule golden_master.certification_rules;
    v_change golden_master.certification_changes;
BEGIN
    IF p_subject IS NULL OR (NOT ops.is_service_role() AND NOT tenancy.has_entity_access(p_subject, 'READ')) THEN
        RETURN NULL;
    END IF;
    SELECT c INTO v_client FROM entity_instances.record_client_id(ARRAY[p_subject]) c LIMIT 1;
    SELECT * INTO v_rule FROM golden_master.certification_rules r
    WHERE r.client_id = v_client AND r.process_code = p_process
    ORDER BY r.set_at DESC, r.id DESC LIMIT 1;
    SELECT * INTO v_change FROM golden_master.certification_changes c
    WHERE c.subject_entity_id = p_subject AND c.process_code = p_process
    ORDER BY c.changed_at DESC, c.id DESC LIMIT 1;
    RETURN jsonb_build_object(
        'processCode', p_process,
        'subjectEntityId', p_subject,
        'secondPerson', COALESCE(v_rule.second_person, FALSE),
        'requiredToProceed', COALESCE(v_rule.required_to_proceed, FALSE),
        'setBy', v_rule.set_by_name,
        'setAt', v_rule.set_at,
        'canSet', v_client IS NOT NULL AND (ops.is_service_role() OR tenancy.has_permission(v_client, 'compliance.manage')),
        'lastChangedBy', v_change.changed_by_name,
        'lastChangedAt', v_change.changed_at,
        'lastChangedByCaller', v_change.changed_by IS NOT NULL AND v_change.changed_by = auth.uid()
    );
END;
$$;
COMMENT ON FUNCTION golden_master.certification_rule(TEXT, UUID) IS
    'The certification rule in force for a process on a record (its client''s latest choice), who last changed what it certifies, and whether the caller may set the rule. NULL when the caller cannot read the record.';
REVOKE ALL ON FUNCTION golden_master.certification_rule(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.certification_rule(TEXT, UUID) TO authenticated, service_role;

-- Sets the rule for the record's client. Needs compliance.manage in that client.
CREATE OR REPLACE FUNCTION golden_master.set_certification_rule(
    p_process TEXT,
    p_subject UUID,
    p_second_person BOOLEAN,
    p_required_to_proceed BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, tenancy, entity_instances, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_name TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM golden_master.certification_processes WHERE code = p_process) THEN
        RAISE EXCEPTION '% is not a process that can be certified.', p_process USING ERRCODE = '22023';
    END IF;
    SELECT c INTO v_client FROM entity_instances.record_client_id(ARRAY[p_subject]) c LIMIT 1;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'This record belongs to no client, so it has no certification rule to set.' USING ERRCODE = '22023';
    END IF;
    IF NOT ops.is_service_role() AND NOT tenancy.has_permission(v_client, 'compliance.manage') THEN
        RAISE EXCEPTION 'You cannot change the certification rules.' USING ERRCODE = '42501';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    INSERT INTO golden_master.certification_rules (client_id, process_code, second_person, required_to_proceed, set_by, set_by_name)
    VALUES (v_client, p_process, COALESCE(p_second_person, FALSE), COALESCE(p_required_to_proceed, FALSE), auth.uid(), v_name);
    RETURN golden_master.certification_rule(p_process, p_subject);
END;
$$;
COMMENT ON FUNCTION golden_master.set_certification_rule(TEXT, UUID, BOOLEAN, BOOLEAN) IS
    'Sets, for the record''s client, whether a second person must certify the process and whether the step after needs a certification in force. Needs compliance.manage. Kept as a new row.';
REVOKE ALL ON FUNCTION golden_master.set_certification_rule(TEXT, UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.set_certification_rule(TEXT, UUID, BOOLEAN, BOOLEAN) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Recording a change, and holding the certifier to the rule
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION golden_master.note_certified_change(p_process TEXT, p_subject UUID, p_figures JSONB DEFAULT '{}'::jsonb)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, tenancy, pg_temp
AS $$
DECLARE
    v_figures JSONB := COALESCE(p_figures, '{}'::jsonb);
    v_name TEXT;
    v_id UUID;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM golden_master.certification_processes WHERE code = p_process) THEN
        RAISE EXCEPTION '% is not a process that can be certified.', p_process USING ERRCODE = '22023';
    END IF;
    IF p_subject IS NULL OR (NOT ops.is_service_role() AND NOT tenancy.has_entity_access(p_subject, 'WRITE')) THEN
        RAISE EXCEPTION 'You cannot change this record.' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(v_figures) <> 'object' THEN
        RAISE EXCEPTION 'Figures must be an object of { key: { label, value } }.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    INSERT INTO golden_master.certification_changes (process_code, subject_entity_id, figures, changed_by, changed_by_name)
    VALUES (p_process, p_subject, v_figures, auth.uid(), v_name)
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;
COMMENT ON FUNCTION golden_master.note_certified_change(TEXT, UUID, JSONB) IS
    'Records that the caller changed what a process certifies on a record, with the key figures as saved. The second-person rule reads the latest one.';
REVOKE ALL ON FUNCTION golden_master.note_certified_change(TEXT, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.note_certified_change(TEXT, UUID, JSONB) TO authenticated, service_role;

-- A person cannot certify their own last change while the client asks for a second person.
CREATE OR REPLACE FUNCTION golden_master.hold_certifier_to_rule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, entity_instances, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_second BOOLEAN;
    v_maker UUID;
    v_maker_name TEXT;
BEGIN
    IF NEW.certified_by IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT c INTO v_client FROM entity_instances.record_client_id(ARRAY[NEW.subject_entity_id]) c LIMIT 1;
    SELECT r.second_person INTO v_second FROM golden_master.certification_rules r
    WHERE r.client_id = v_client AND r.process_code = NEW.process_code
    ORDER BY r.set_at DESC, r.id DESC LIMIT 1;
    IF NOT COALESCE(v_second, FALSE) THEN
        RETURN NEW;
    END IF;
    SELECT c.changed_by, c.changed_by_name INTO v_maker, v_maker_name FROM golden_master.certification_changes c
    WHERE c.subject_entity_id = NEW.subject_entity_id AND c.process_code = NEW.process_code
    ORDER BY c.changed_at DESC, c.id DESC LIMIT 1;
    IF v_maker IS NOT NULL AND v_maker = NEW.certified_by THEN
        RAISE EXCEPTION 'A second person must certify this. You made the last change to it.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION golden_master.hold_certifier_to_rule() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ab_hold_certifier_to_rule ON golden_master.certifications;
CREATE TRIGGER ab_hold_certifier_to_rule
    BEFORE INSERT ON golden_master.certifications
    FOR EACH ROW EXECUTE FUNCTION golden_master.hold_certifier_to_rule();

-- Kept answers follow these tables' writes, as they follow golden_master.certifications.
SELECT kept.watch('golden_master.certification_rules');
SELECT kept.watch('golden_master.certification_changes', 'entity_instances.master_entities', 'subject_entity_id');
