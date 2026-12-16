-- CRM coverage, deals and fundraising (docs/CRM.md, "Coverage model").
--
-- What this adds to the CRM of 20270470100000:
--
--   Lenses            CRM_LENS (Sponsors, Deal sources, Investors, Lenders and capital
--                     markets). Which role puts a company under which lens is data: the
--                     `lens` key on each CRM_COMPANY_ROLE value. A role with no lens
--                     (borrower, adviser, law firm, prospect...) is reference data, never
--                     scored for cadence. COMPANY_LENSES adds a lens by hand.
--   New roles         DEAL_SOURCE (a broker, bank or adviser who sends us deals) and
--                     CAPITAL_MARKETS (a bank that finances us). Neither has a record of
--                     its own; they are set on a company's Roles.
--   Key seats         CRM_KEY_SEAT (Finance, Operations, Legal or compliance, Executive).
--                     Each seat names the contact roles that fill it (`roles`); a title
--                     matching one of those roles' synonyms fills it too.
--   Company           COMPANY_EXPOSURE (what we have at stake), COMPANY_LENSES, a parent
--                     company (COMPANY_PARENT_COMPANY), and the statuses Do not contact
--                     and Archived.
--   Affiliation       CRM_AFF_PRIMARY_CONTACT: the person we go to first at the company.
--   Deal              DEAL_NEXT_STEP and DEAL_NEXT_STEP_DUE. Deals stay the platform's DEAL
--                     records, with their own stages; the CRM reads them.
--   Fundraising       FUNDRAISE (a raise: target, hard cap, first close, status, the fund it
--                     raises for) and RAISE_INVESTOR (one investor company in one raise:
--                     stage, our ask, amount indicated or committed, note). Stage, ask and
--                     amount are time-varying values, so every change is kept with who made
--                     it and why, and the As Of and Knowledge dates read them as they stood.
--                     CRM_RAISE_STAGE holds each stage's probability for the weighted
--                     pipeline and whether it holds an amount.
--   Signals           CRM_SIGNAL_TYPE: events found in notes and emails by the words in each
--                     type's `phrases`. crm.signal_decisions keeps what someone did with one
--                     (a task made from it, or dismissed); the signal itself is worked out.
--   Activity          crm.interactions.team_member: who on our side a touch is credited to,
--                     or a task is assigned to (an email or name of one of our people).
--   Staged addresses  The status INTERNAL ("this is us"), and adding one of our domains
--                     marks the open addresses on it INTERNAL rather than dismissing them,
--                     so Undo (REOPEN) brings them back.
--   Setup             crm.excluded_records: role records (placeholders, test rows) kept out
--                     of company mapping. Re-imports do not bring them back.
--   Team              crm_team(): the client's members, our side of every relationship.

-- ============================================================
-- 1. Entity types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('FUNDRAISE', 'Fundraise', 'A capital raise for a fund: its target, hard cap, first close and the investors in it'),
    ('RAISE_INVESTOR', 'Raise investor', 'One investor company in one fundraise: its stage, our ask and the amount indicated or committed')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = NULLIF(v.parent_code, ''),
    is_core = FALSE,
    enabled_for_search = v.search,
    updated_at = NOW()
FROM (VALUES
    ('FUNDRAISE', 4, '', TRUE),
    ('RAISE_INVESTOR', 5, 'FUNDRAISE', FALSE)
) AS v(domain_code, display_order, parent_code, search)
JOIN metadata_register.domain_groups g ON g.group_code = 'RELATIONSHIPS'
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('CRM_LENS', 'Coverage lens', 'COMPANY', 'The relationships we cover and score for cadence. A company''s lenses come from its roles (each role''s lens) and from Lenses set by hand'),
    ('CRM_KEY_SEAT', 'Key seat', 'CONTACT_AFFILIATION', 'The seats at a company we want a contact in. Each names the contact roles that fill it'),
    ('CRM_RAISE_STAGE', 'Raise stage', 'RAISE_INVESTOR', 'Where an investor is in a fundraise. Each stage carries its probability for the weighted pipeline'),
    ('CRM_RAISE_STATUS', 'Raise status', 'FUNDRAISE', 'Whether a fundraise is open, past its first close, closed or stopped'),
    ('CRM_SIGNAL_TYPE', 'Signal type', 'COMPANY', 'Events worth acting on, found in notes and emails by the phrases each type lists')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms, metadata)
SELECT rl.id, v.code, v.label, v.ord, v.synonyms::jsonb, v.meta::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CRM_LENS', 'SPONSORS', 'Sponsors', 1, '[]', '{"story": "deals"}'),
    ('CRM_LENS', 'DEAL_SOURCES', 'Deal sources', 2, '["Brokers","Banks","Intermediaries"]', '{"story": "deals"}'),
    ('CRM_LENS', 'INVESTORS', 'Investors', 3, '["LPs"]', '{"story": "raises"}'),
    ('CRM_LENS', 'LENDERS', 'Lenders and capital markets', 4, '["Lenders","Capital markets"]', '{"story": "exposure"}'),
    ('CRM_COMPANY_ROLE', 'DEAL_SOURCE', 'Deal source', 12, '["Broker","Arranger","Intermediary","Deal source"]', '{"lens": "DEAL_SOURCES"}'),
    ('CRM_COMPANY_ROLE', 'CAPITAL_MARKETS', 'Capital markets bank', 13, '["Capital markets","Financing bank","Warehouse lender"]', '{"lens": "LENDERS"}'),
    ('CRM_COMPANY_STATUS', 'DO_NOT_CONTACT', 'Do not contact', 4, '["Opted out"]', '{"unscored": true}'),
    ('CRM_COMPANY_STATUS', 'ARCHIVED', 'Archived', 5, '["Closed"]', '{"unscored": true}'),
    -- A person fills a seat by their role, or by a title holding one of the seat's words.
    ('CRM_KEY_SEAT', 'FINANCE', 'Finance (CFO)', 1, '["CFO","Chief Financial Officer","Finance","Treasurer","Controller"]', '{"roles": ["FINANCE"]}'),
    ('CRM_KEY_SEAT', 'OPERATIONS', 'Operations', 2, '["COO","Chief Operating Officer","Operations","Administration"]', '{"roles": ["OPERATIONS"]}'),
    ('CRM_KEY_SEAT', 'LEGAL', 'Legal or compliance', 3, '["Legal","Compliance","General Counsel","Counsel","CCO"]', '{"roles": ["LEGAL"]}'),
    ('CRM_KEY_SEAT', 'EXECUTIVE', 'Executive', 4, '["CEO","Chief Executive","President","Managing Partner","Founder"]', '{"roles": ["EXECUTIVE", "PRINCIPAL"]}'),
    -- Probabilities are the spec's sample weights; a client changes them on the list.
    ('CRM_RAISE_STAGE', 'PROSPECT', 'Prospect', 1, '[]', '{"probability": 0}'),
    ('CRM_RAISE_STAGE', 'CONTACTED', 'Contacted', 2, '[]', '{"probability": 0.05}'),
    ('CRM_RAISE_STAGE', 'MEETING', 'Meeting', 3, '[]', '{"probability": 0.15}'),
    ('CRM_RAISE_STAGE', 'DDQ', 'DDQ', 4, '["Due diligence questionnaire","Diligence"]', '{"probability": 0.30}'),
    ('CRM_RAISE_STAGE', 'SOFT_CIRCLE', 'Soft circle', 5, '["Soft circled","Indicated"]', '{"probability": 0.60, "holds_amount": true}'),
    ('CRM_RAISE_STAGE', 'COMMITTED', 'Committed', 6, '["Hard circle"]', '{"probability": 0.90, "holds_amount": true, "committed": true}'),
    ('CRM_RAISE_STAGE', 'CLOSED', 'Closed', 7, '["Admitted"]', '{"probability": 1, "holds_amount": true, "committed": true}'),
    ('CRM_RAISE_STATUS', 'OPEN', 'Open', 1, '["Raising"]', '{}'),
    ('CRM_RAISE_STATUS', 'FIRST_CLOSE_HELD', 'First close held', 2, '[]', '{}'),
    ('CRM_RAISE_STATUS', 'CLOSED', 'Closed', 3, '["Final close"]', '{"done": true}'),
    ('CRM_RAISE_STATUS', 'STOPPED', 'Stopped', 4, '["Abandoned"]', '{"done": true}'),
    ('CRM_SIGNAL_TYPE', 'CFO_CHANGE', 'CFO change', 1, '[]', '{"chip": "Event", "phrases": ["new cfo", "cfo change", "change in cfo", "change of cfo", "cfo has left", "cfo left", "cfo is leaving", "appointed cfo", "new chief financial officer"]}'),
    ('CRM_SIGNAL_TYPE', 'LEADERSHIP_CHANGE', 'Leadership change', 2, '[]', '{"chip": "Event", "phrases": ["new ceo", "ceo change", "change in ceo", "new head of", "has left the firm", "is retiring", "new cio"]}'),
    ('CRM_SIGNAL_TYPE', 'TERM_SHEET', 'Term sheet comments', 3, '[]', '{"chip": "Deal", "phrases": ["term sheet", "termsheet", "mark-up", "markup of the terms"]}'),
    ('CRM_SIGNAL_TYPE', 'CLOSING_TIMELINE', 'Allocation and closing timeline', 4, '[]', '{"chip": "Deal", "phrases": ["allocation and closing", "closing timeline", "first close", "allocation timeline", "closing date"]}')
) AS v(list_code, code, label, ord, synonyms, meta) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- The lens each coverage role gives. Other roles give none: they are reference data.
UPDATE metadata_register.reference_list_values v
SET metadata = coalesce(v.metadata, '{}'::JSONB) || jsonb_build_object('lens', r.lens)
FROM metadata_register.reference_lists rl,
     (VALUES ('SPONSOR', 'SPONSORS'), ('INVESTOR', 'INVESTORS'), ('LENDER', 'LENDERS')) AS r(value_code, lens)
WHERE rl.list_code = 'CRM_COMPANY_ROLE'
  AND v.list_id = rl.id
  AND v.value_code = r.value_code
  AND NOT coalesce(v.metadata, '{}'::JSONB) ? 'lens';

-- An untiered company is never scored; this is only the gap shown beside it.
UPDATE metadata_register.reference_lists
SET description = 'How closely we cover the company. Each tier says how often it should be contacted (cadence_days). A company with no tier is awaiting one and is never scored as past cadence'
WHERE list_code = 'CRM_COVERAGE_TIER';

-- ============================================================
-- 3. Attributes
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, v.multi, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.tv, CASE WHEN v.tv THEN 'VALID_TIME' ELSE 'NONE' END
FROM (VALUES
    ('COMPANY_LENSES', 'Lenses', 'REFERENCE_LIST', 'Coverage lenses the company is under beyond those its roles give, such as a bank we also use for capital markets.', 'COMPANY', 'CRM_LENS', TRUE, 'Coverage', 12, FALSE),
    ('COMPANY_EXPOSURE', 'Exposure', 'CURRENCY', 'What we have at stake with the company: a facility, a commitment or a holding. Ranks it in Needs attention.', 'COMPANY', NULL, FALSE, 'Coverage', 13, TRUE),
    ('CRM_AFF_PRIMARY_CONTACT', 'Primary Contact', 'BOOLEAN', 'True for the person we go to first at the company.', 'CONTACT_AFFILIATION', NULL, FALSE, 'Affiliation', 6, TRUE),
    ('DEAL_NEXT_STEP', 'Next Step', 'STRING', 'What happens next on the deal, and who does it.', 'DEAL', NULL, FALSE, 'Pipeline', 40, TRUE),
    ('DEAL_NEXT_STEP_DUE', 'Next Step Due', 'DATE', 'When the next step is due.', 'DEAL', NULL, FALSE, 'Pipeline', 41, TRUE),
    ('RAISE_TARGET', 'Target', 'CURRENCY', 'How much the raise aims to take in.', 'FUNDRAISE', NULL, FALSE, 'Terms', 1, TRUE),
    ('RAISE_HARD_CAP', 'Hard Cap', 'CURRENCY', 'The most the raise will take in.', 'FUNDRAISE', NULL, FALSE, 'Terms', 2, TRUE),
    ('RAISE_FIRST_CLOSE', 'First Close', 'DATE', 'When the first close is planned.', 'FUNDRAISE', NULL, FALSE, 'Terms', 3, TRUE),
    ('RAISE_STATUS', 'Status', 'REFERENCE_LIST', 'Open, first close held, closed or stopped.', 'FUNDRAISE', 'CRM_RAISE_STATUS', FALSE, 'Terms', 4, TRUE),
    ('RAISE_OWNER', 'Owner', 'STRING', 'Who in our firm leads the raise.', 'FUNDRAISE', NULL, FALSE, 'Terms', 5, TRUE),
    ('RAISE_INV_STAGE', 'Stage', 'REFERENCE_LIST', 'Where the investor is in the raise.', 'RAISE_INVESTOR', 'CRM_RAISE_STAGE', FALSE, 'Pipeline', 1, TRUE),
    ('RAISE_INV_ASK', 'Our Ask', 'CURRENCY', 'How much we are asking the investor for.', 'RAISE_INVESTOR', NULL, FALSE, 'Pipeline', 2, TRUE),
    ('RAISE_INV_AMOUNT', 'Indicated or Committed', 'CURRENCY', 'What the investor has soft circled or committed. Zero before soft circle.', 'RAISE_INVESTOR', NULL, FALSE, 'Pipeline', 3, TRUE),
    ('RAISE_INV_NOTE', 'Note', 'STRING', 'Context on the investor in this raise, such as an existing LP.', 'RAISE_INVESTOR', NULL, FALSE, 'Pipeline', 4, TRUE)
) AS v(code, name, dtype, descr, dom, list, multi, section, grp, tv)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    is_multi_valued = EXCLUDED.is_multi_valued,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_time_varying = EXCLUDED.is_time_varying,
    time_dimension = EXCLUDED.time_dimension
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

UPDATE metadata_register.attribute_register
SET description = 'Who in our firm owns the relationship: the email (or name) of one of our people. An unowned scored company shows under No owner.'
WHERE attribute_code = 'COMPANY_COVERAGE_OWNER' AND client_id IS NULL;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('FUNDRAISE_STANDARD', 'Standard Fundraise', 'FUNDRAISE', 'A raise and its terms'),
    ('RAISE_INVESTOR_STANDARD', 'Standard Raise Investor', 'RAISE_INVESTOR', 'An investor in a raise')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = a.domain_code || '_STANDARD'
WHERE a.attribute_code IN ('COMPANY_LENSES', 'COMPANY_EXPOSURE', 'CRM_AFF_PRIMARY_CONTACT',
                           'RAISE_TARGET', 'RAISE_HARD_CAP', 'RAISE_FIRST_CLOSE', 'RAISE_STATUS', 'RAISE_OWNER',
                           'RAISE_INV_STAGE', 'RAISE_INV_ASK', 'RAISE_INV_AMOUNT', 'RAISE_INV_NOTE')
  AND a.client_id IS NULL
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- A deal's next step joins every deal template, as its other pipeline values do.
INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = 'DEAL'
WHERE a.attribute_code IN ('DEAL_NEXT_STEP', 'DEAL_NEXT_STEP_DUE')
  AND a.client_id IS NULL
ON CONFLICT (template_id, attribute_id) DO NOTHING;

INSERT INTO metadata_register.attribute_aliases (attribute_id, alias_label, alias_code, domain_code, match_kind, confidence)
SELECT a.id, v.label, upper(regexp_replace(btrim(v.label), '[^A-Za-z0-9]+', '_', 'g')), a.domain_code, 'semantic', 0.950
FROM (VALUES
    ('COMPANY_EXPOSURE', 'Exposure Amount'), ('COMPANY_EXPOSURE', 'Amount at Risk'),
    ('RAISE_INV_ASK', 'Ask'), ('RAISE_INV_ASK', 'Target Commitment'),
    ('RAISE_INV_AMOUNT', 'Soft Circle'), ('RAISE_INV_AMOUNT', 'Commitment Amount'), ('RAISE_INV_AMOUNT', 'Indicated Amount'),
    ('RAISE_FIRST_CLOSE', 'First Close Date'), ('DEAL_NEXT_STEP', 'Next Action')
) AS v(code, label)
JOIN metadata_register.attribute_register a ON a.attribute_code = v.code
WHERE NOT EXISTS (
    SELECT 1 FROM metadata_register.attribute_aliases x
    WHERE x.attribute_id = a.id AND lower(x.alias_label) = lower(v.label)
);

-- ============================================================
-- 5. Relationships. The record holding the link is the parent, as in 20270470100000.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side
) VALUES
    ('COMPANY_PARENT_COMPANY', 'Part of', 'COMPANY', 'COMPANY', 'The group a company belongs to, such as Ironbridge Holdings under Ironbridge Group', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('FUNDRAISE_FUND', 'Raises for', 'FUNDRAISE', 'FUND', 'The fund the raise takes commitments for', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('RAISE_INVESTOR_RAISE', 'Investor in raise', 'RAISE_INVESTOR', 'FUNDRAISE', 'The raise this investor is in', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('RAISE_INVESTOR_COMPANY', 'Investor company', 'RAISE_INVESTOR', 'COMPANY', 'The investor company', 'MANY_TO_ONE', TRUE, 'CHILD')
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required,
    coverage_from_side = EXCLUDED.coverage_from_side;

-- ============================================================
-- 6. Activity, signals, staged addresses, excluded records
-- ============================================================

ALTER TABLE crm.interactions ADD COLUMN IF NOT EXISTS team_member TEXT;
COMMENT ON COLUMN crm.interactions.team_member IS
    'Who on our side a touch is credited to, or a task is assigned to: the email or name of one of the client''s people. Null means whoever saved it.';

ALTER TABLE crm.staged_contacts DROP CONSTRAINT IF EXISTS staged_contacts_status_check;
ALTER TABLE crm.staged_contacts ADD CONSTRAINT staged_contacts_status_check
    CHECK (status IN ('OPEN', 'APPROVED', 'MERGED', 'DISMISSED', 'INTERNAL'));
-- Addresses on our own domains were dismissed before INTERNAL existed.
UPDATE crm.staged_contacts SET status = 'INTERNAL' WHERE status = 'DISMISSED' AND note = 'Our own domain';

CREATE TABLE IF NOT EXISTS crm.signal_decisions (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    interaction_id UUID NOT NULL REFERENCES crm.interactions(id) ON DELETE CASCADE,
    signal_type TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('TASK_CREATED', 'DISMISSED')),
    task_id UUID REFERENCES crm.interactions(id) ON DELETE SET NULL,
    decided_by UUID,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (interaction_id, signal_type)
);
COMMENT ON TABLE crm.signal_decisions IS
    'What someone did with a signal found in an interaction: made a task from it or dismissed it. The signal itself is worked out from the interaction''s words and CRM_SIGNAL_TYPE.';

CREATE TABLE IF NOT EXISTS crm.excluded_records (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    entity_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    reason TEXT,
    excluded_by UUID,
    excluded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, entity_id)
);
COMMENT ON TABLE crm.excluded_records IS
    'Role records (an Issuer, a Sponsor...) kept out of company mapping in CRM Setup, such as placeholders. Keyed by record, so a re-import does not bring them back.';

ALTER TABLE crm.signal_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.excluded_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS signal_decisions_read ON crm.signal_decisions;
CREATE POLICY signal_decisions_read ON crm.signal_decisions FOR SELECT TO authenticated
    USING (crm.interaction_visible(interaction_id));
DROP POLICY IF EXISTS excluded_records_read ON crm.excluded_records;
CREATE POLICY excluded_records_read ON crm.excluded_records FOR SELECT TO authenticated
    USING (tenancy.schema_row_visible(client_id));
GRANT SELECT ON crm.signal_decisions, crm.excluded_records TO authenticated;
GRANT ALL ON crm.signal_decisions, crm.excluded_records TO service_role;

-- ============================================================
-- 7. Writers
-- ============================================================

/*
 * Save an interaction, as in 20270470100000, with teamMember: who on our side it is
 * credited to (a touch) or assigned to (a task).
 */
CREATE OR REPLACE FUNCTION public.crm_save_interaction(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_id UUID := NULLIF(p->>'id', '')::UUID;
    v_existing crm.interactions;
    v_created BOOLEAN := FALSE;
    v_party JSONB;
    v_stage JSONB;
    v_address TEXT;
    v_kind TEXT := upper(coalesce(p->>'kind', 'NOTE'));
BEGIN
    IF v_kind NOT IN ('EMAIL', 'MEETING', 'CALL', 'NOTE', 'TASK') THEN
        RAISE EXCEPTION 'Unknown kind %', v_kind USING ERRCODE = '22023';
    END IF;
    IF v_id IS NULL AND NULLIF(p->>'externalId', '') IS NOT NULL THEN
        SELECT id INTO v_id FROM crm.interactions WHERE client_id = v_client AND external_id = p->>'externalId';
    END IF;
    IF v_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM crm.interactions WHERE id = v_id AND client_id = v_client;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'No such interaction' USING ERRCODE = 'P0002';
        END IF;
        IF v_existing.private_to IS NOT NULL AND v_existing.private_to <> auth.uid() AND NOT tenancy.is_backend_caller() THEN
            RAISE EXCEPTION 'That interaction is private to someone else' USING ERRCODE = '42501';
        END IF;
        UPDATE crm.interactions SET
            kind = v_kind,
            subject = coalesce(p->>'subject', subject),
            occurred_at = coalesce(NULLIF(p->>'occurredAt', '')::TIMESTAMPTZ, occurred_at),
            ends_at = CASE WHEN p ? 'endsAt' THEN NULLIF(p->>'endsAt', '')::TIMESTAMPTZ ELSE ends_at END,
            direction = CASE WHEN p ? 'direction' THEN NULLIF(upper(p->>'direction'), '') ELSE direction END,
            body_text = CASE WHEN p ? 'bodyText' THEN p->>'bodyText' ELSE body_text END,
            body_html = CASE WHEN p ? 'bodyHtml' THEN p->>'bodyHtml' ELSE body_html END,
            location = CASE WHEN p ? 'location' THEN NULLIF(p->>'location', '') ELSE location END,
            conversation_id = coalesce(NULLIF(p->>'conversationId', ''), conversation_id),
            private_to = CASE WHEN p ? 'private' THEN CASE WHEN (p->>'private')::BOOLEAN THEN auth.uid() END ELSE private_to END,
            due_on = CASE WHEN p ? 'dueOn' THEN NULLIF(p->>'dueOn', '')::DATE ELSE due_on END,
            done_at = CASE WHEN p ? 'done' THEN CASE WHEN (p->>'done')::BOOLEAN THEN coalesce(done_at, NOW()) END ELSE done_at END,
            team_member = CASE WHEN p ? 'teamMember' THEN NULLIF(btrim(coalesce(p->>'teamMember', '')), '') ELSE team_member END,
            removed_at = NULL, removed_by = NULL,
            updated_at = NOW()
        WHERE id = v_id;
    ELSE
        INSERT INTO crm.interactions (
            client_id, kind, subject, occurred_at, ends_at, direction, body_text, body_html, location,
            source, external_id, conversation_id, private_to, due_on, done_at, created_by, team_member
        ) VALUES (
            v_client, v_kind, coalesce(p->>'subject', ''),
            coalesce(NULLIF(p->>'occurredAt', '')::TIMESTAMPTZ, NOW()),
            NULLIF(p->>'endsAt', '')::TIMESTAMPTZ,
            NULLIF(upper(coalesce(p->>'direction', '')), ''),
            p->>'bodyText', p->>'bodyHtml', NULLIF(p->>'location', ''),
            coalesce(NULLIF(upper(p->>'source'), ''), 'MANUAL'),
            NULLIF(p->>'externalId', ''), NULLIF(p->>'conversationId', ''),
            CASE WHEN coalesce((p->>'private')::BOOLEAN, FALSE) THEN auth.uid() END,
            NULLIF(p->>'dueOn', '')::DATE,
            CASE WHEN coalesce((p->>'done')::BOOLEAN, FALSE) THEN NOW() END,
            auth.uid(),
            NULLIF(btrim(coalesce(p->>'teamMember', '')), '')
        )
        RETURNING id INTO v_id;
        v_created := TRUE;
    END IF;

    IF p ? 'parties' THEN
        DELETE FROM crm.interaction_parties WHERE interaction_id = v_id;
        FOR v_party IN SELECT * FROM jsonb_array_elements(coalesce(p->'parties', '[]'::JSONB)) LOOP
            v_address := NULLIF(lower(btrim(coalesce(v_party->>'address', ''))), '');
            IF NULLIF(v_party->>'entityId', '') IS NULL AND v_address IS NULL THEN CONTINUE; END IF;
            IF NULLIF(v_party->>'entityId', '') IS NOT NULL
               AND v_client IS DISTINCT FROM (SELECT c FROM entity_instances.record_client_id(ARRAY[(v_party->>'entityId')::UUID]) AS c LIMIT 1) THEN
                CONTINUE;
            END IF;
            INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, address, display_name, party_role, is_internal)
            VALUES (
                v_id, v_client, NULLIF(v_party->>'entityId', '')::UUID, v_address, NULLIF(btrim(coalesce(v_party->>'name', '')), ''),
                coalesce(NULLIF(upper(v_party->>'role'), ''), 'TAGGED'),
                coalesce((v_party->>'internal')::BOOLEAN, FALSE)
                  OR coalesce(crm.domain_of(v_address) IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client), FALSE)
            );
        END LOOP;
    END IF;

    FOR v_stage IN SELECT * FROM jsonb_array_elements(coalesce(p->'stage', '[]'::JSONB)) LOOP
        v_address := NULLIF(lower(btrim(coalesce(v_stage->>'address', ''))), '');
        IF v_address IS NULL OR position('@' IN v_address) = 0 THEN CONTINUE; END IF;
        IF crm.domain_of(v_address) IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client) THEN CONTINUE; END IF;
        INSERT INTO crm.staged_contacts AS s (client_id, address, display_name, first_name, last_name, domain, company_id, company_name, last_interaction_id)
        VALUES (
            v_client, v_address, NULLIF(btrim(coalesce(v_stage->>'name', '')), ''),
            NULLIF(btrim(coalesce(v_stage->>'firstName', '')), ''), NULLIF(btrim(coalesce(v_stage->>'lastName', '')), ''),
            crm.domain_of(v_address),
            CASE WHEN NULLIF(v_stage->>'companyId', '') IS NOT NULL
                  AND v_client = (SELECT c FROM entity_instances.record_client_id(ARRAY[(v_stage->>'companyId')::UUID]) AS c LIMIT 1)
                 THEN (v_stage->>'companyId')::UUID END,
            NULLIF(btrim(coalesce(v_stage->>'companyName', '')), ''),
            v_id
        )
        ON CONFLICT (client_id, address) DO UPDATE SET
            seen_count = s.seen_count + CASE WHEN s.last_interaction_id IS DISTINCT FROM v_id THEN 1 ELSE 0 END,
            last_seen_at = NOW(),
            last_interaction_id = v_id,
            display_name = coalesce(s.display_name, EXCLUDED.display_name),
            first_name = coalesce(s.first_name, EXCLUDED.first_name),
            last_name = coalesce(s.last_name, EXCLUDED.last_name),
            company_id = coalesce(s.company_id, EXCLUDED.company_id),
            company_name = coalesce(s.company_name, EXCLUDED.company_name);
    END LOOP;

    RETURN jsonb_build_object(
        'id', v_id,
        'created', v_created,
        'staged', (SELECT count(*) FROM crm.staged_contacts s WHERE s.client_id = v_client AND s.last_interaction_id = v_id AND s.status = 'OPEN')
    );
END;
$$;

/*
 * Decide a staged address.
 *   APPROVE   p_contact_id is the contact just made for it.
 *   MERGE     p_contact_id is an existing contact the address belongs to.
 *   DISMISS   never staged again; its parties stay unmatched.
 *   INTERNAL  one of our own people: never a contact, marked our side on its interactions.
 *   REOPEN    undo: back to open. An approved address keeps the contact made for it, and
 *             its interactions stay linked to that contact.
 */
CREATE OR REPLACE FUNCTION public.crm_decide_staged(p_id UUID, p_action TEXT, p_contact_id UUID DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_row crm.staged_contacts;
    v_action TEXT := upper(coalesce(p_action, ''));
    v_linked INTEGER := 0;
BEGIN
    SELECT * INTO v_row FROM crm.staged_contacts WHERE id = p_id AND client_id = v_client;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such staged contact' USING ERRCODE = 'P0002';
    END IF;
    IF v_action IN ('APPROVE', 'MERGE') THEN
        IF p_contact_id IS NULL
           OR v_client IS DISTINCT FROM (SELECT c FROM entity_instances.record_client_id(ARRAY[p_contact_id]) AS c LIMIT 1) THEN
            RAISE EXCEPTION 'Choose a contact of this client' USING ERRCODE = '22023';
        END IF;
        UPDATE crm.staged_contacts SET
            status = CASE v_action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'MERGED' END,
            contact_id = p_contact_id, decided_by = auth.uid(), decided_at = NOW(), note = p_note
        WHERE id = p_id;
        UPDATE crm.interaction_parties SET entity_id = p_contact_id
        WHERE client_id = v_client AND entity_id IS NULL AND lower(address) = v_row.address;
        GET DIAGNOSTICS v_linked = ROW_COUNT;
    ELSIF v_action = 'DISMISS' THEN
        UPDATE crm.staged_contacts SET status = 'DISMISSED', decided_by = auth.uid(), decided_at = NOW(), note = p_note WHERE id = p_id;
    ELSIF v_action = 'INTERNAL' THEN
        UPDATE crm.staged_contacts SET status = 'INTERNAL', decided_by = auth.uid(), decided_at = NOW(), note = coalesce(p_note, 'One of us') WHERE id = p_id;
        UPDATE crm.interaction_parties SET is_internal = TRUE
        WHERE client_id = v_client AND entity_id IS NULL AND lower(address) = v_row.address;
    ELSIF v_action = 'REOPEN' THEN
        IF v_row.status = 'INTERNAL' AND v_row.domain NOT IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client) THEN
            UPDATE crm.interaction_parties SET is_internal = FALSE
            WHERE client_id = v_client AND entity_id IS NULL AND lower(address) = v_row.address;
        END IF;
        UPDATE crm.staged_contacts SET status = 'OPEN', contact_id = NULL, decided_by = NULL, decided_at = NULL, note = p_note WHERE id = p_id;
    ELSE
        RAISE EXCEPTION 'Unknown decision %', p_action USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('id', p_id, 'status', (SELECT status FROM crm.staged_contacts WHERE id = p_id), 'interactionsLinked', v_linked);
END;
$$;

/*
 * The client's own email domains, replaced as given. Open staged addresses on them become
 * INTERNAL ("ours"); Undo on one reopens it.
 */
CREATE OR REPLACE FUNCTION public.crm_save_internal_domains(p_domains TEXT[])
RETURNS TEXT[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
BEGIN
    DELETE FROM crm.internal_domains WHERE client_id = v_client;
    INSERT INTO crm.internal_domains (client_id, domain)
    SELECT DISTINCT v_client, lower(btrim(regexp_replace(d, '^.*@', '')))
    FROM unnest(coalesce(p_domains, ARRAY[]::TEXT[])) AS d
    WHERE btrim(coalesce(d, '')) <> '';
    UPDATE crm.interaction_parties SET is_internal = TRUE
    WHERE client_id = v_client AND crm.domain_of(address) IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client);
    UPDATE crm.staged_contacts SET status = 'INTERNAL', decided_at = NOW(), decided_by = auth.uid(), note = 'Our own domain'
    WHERE client_id = v_client AND status = 'OPEN' AND domain IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client);
    RETURN ARRAY(SELECT domain FROM crm.internal_domains WHERE client_id = v_client ORDER BY domain);
END;
$$;

/*
 * Act on a signal found in an interaction: TASK_CREATED (p_task_id is the task made from it)
 * or DISMISSED. CLEAR takes the decision back, so the signal shows as new again.
 */
CREATE OR REPLACE FUNCTION public.crm_decide_signal(p_interaction_id UUID, p_signal_type TEXT, p_status TEXT, p_task_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_status TEXT := upper(coalesce(p_status, ''));
BEGIN
    IF NOT EXISTS (SELECT 1 FROM crm.interactions WHERE id = p_interaction_id AND client_id = v_client AND crm.interaction_visible(id)) THEN
        RAISE EXCEPTION 'No such interaction' USING ERRCODE = 'P0002';
    END IF;
    IF v_status = 'CLEAR' THEN
        DELETE FROM crm.signal_decisions WHERE interaction_id = p_interaction_id AND signal_type = p_signal_type;
        RETURN jsonb_build_object('interactionId', p_interaction_id, 'signalType', p_signal_type, 'status', 'NEW');
    END IF;
    IF v_status NOT IN ('TASK_CREATED', 'DISMISSED') THEN
        RAISE EXCEPTION 'Unknown signal decision %', p_status USING ERRCODE = '22023';
    END IF;
    IF p_task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM crm.interactions WHERE id = p_task_id AND client_id = v_client AND kind = 'TASK') THEN
        RAISE EXCEPTION 'No such task' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO crm.signal_decisions (client_id, interaction_id, signal_type, status, task_id, decided_by, decided_at)
    VALUES (v_client, p_interaction_id, p_signal_type, v_status, p_task_id, auth.uid(), NOW())
    ON CONFLICT (interaction_id, signal_type) DO UPDATE
    SET status = EXCLUDED.status, task_id = EXCLUDED.task_id, decided_by = EXCLUDED.decided_by, decided_at = EXCLUDED.decided_at;
    RETURN jsonb_build_object('interactionId', p_interaction_id, 'signalType', p_signal_type, 'status', v_status);
END;
$$;

/* Keep role records out of company mapping (p_exclude), or bring them back. Returns how many changed. */
CREATE OR REPLACE FUNCTION public.crm_exclude_records(p_ids UUID[], p_exclude BOOLEAN DEFAULT TRUE, p_reason TEXT DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_count INTEGER := 0;
BEGIN
    IF p_exclude THEN
        INSERT INTO crm.excluded_records (client_id, entity_id, reason, excluded_by)
        SELECT v_client, id, NULLIF(btrim(coalesce(p_reason, '')), ''), auth.uid()
        FROM unnest(coalesce(p_ids, ARRAY[]::UUID[])) AS id
        WHERE v_client = (SELECT c FROM entity_instances.record_client_id(ARRAY[id]) AS c LIMIT 1)
        ON CONFLICT (client_id, entity_id) DO NOTHING;
        GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
        DELETE FROM crm.excluded_records WHERE client_id = v_client AND entity_id = ANY (coalesce(p_ids, ARRAY[]::UUID[]));
        GET DIAGNOSTICS v_count = ROW_COUNT;
    END IF;
    RETURN v_count;
END;
$$;

-- ============================================================
-- 8. Readers. They run as the caller, so row security applies.
-- ============================================================

/* Interactions, as in 20270470100000, with the conversation they belong to and who on our side they are credited to. */
CREATE OR REPLACE FUNCTION public.crm_activity(
    p_from DATE, p_to DATE, p_known TIMESTAMPTZ DEFAULT NULL, p_entity_ids UUID[] DEFAULT NULL, p_limit INTEGER DEFAULT 2000
) RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    WITH known AS (SELECT coalesce(p_known, NOW()) AS at),
    picked AS (
        SELECT i.*
        FROM crm.interactions i, known k
        WHERE i.occurred_at >= p_from::TIMESTAMPTZ
          AND i.occurred_at < (p_to + 1)::TIMESTAMPTZ
          AND i.created_at <= k.at
          AND (i.removed_at IS NULL OR i.removed_at > k.at)
          AND (p_entity_ids IS NULL OR EXISTS (
              SELECT 1 FROM crm.interaction_parties p WHERE p.interaction_id = i.id AND p.entity_id = ANY (p_entity_ids)))
        ORDER BY i.occurred_at DESC
        LIMIT greatest(1, least(coalesce(p_limit, 2000), 5000))
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id, 'kind', i.kind, 'subject', i.subject, 'occurredAt', i.occurred_at, 'endsAt', i.ends_at,
        'direction', i.direction, 'source', i.source, 'location', i.location, 'private', i.private_to IS NOT NULL,
        'dueOn', i.due_on, 'doneAt', i.done_at, 'createdBy', i.created_by, 'createdAt', i.created_at,
        'hasBody', i.body_text IS NOT NULL AND i.body_text <> '', 'documentId', i.document_id,
        'snippet', left(regexp_replace(coalesce(i.body_text, ''), '\s+', ' ', 'g'), 220),
        'attachments', (SELECT count(*) FROM crm.interaction_attachments a WHERE a.interaction_id = i.id),
        'parties', crm.parties_json(i.id),
        'conversationId', i.conversation_id, 'teamMember', i.team_member
    ) ORDER BY i.occurred_at DESC), '[]'::JSONB)
    FROM picked i;
$$;

/* Signal decisions on interactions the caller can see. */
CREATE OR REPLACE FUNCTION public.crm_signal_decisions()
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'interactionId', d.interaction_id, 'signalType', d.signal_type, 'status', d.status,
        'taskId', d.task_id, 'decidedAt', d.decided_at
    ) ORDER BY d.decided_at DESC), '[]'::JSONB)
    FROM crm.signal_decisions d;
$$;

/* Role records kept out of company mapping. */
CREATE OR REPLACE FUNCTION public.crm_excluded_records()
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('entityId', e.entity_id, 'reason', e.reason, 'excludedAt', e.excluded_at)), '[]'::JSONB)
    FROM crm.excluded_records e;
$$;

/*
 * Our side: the people of the caller's client, with their name, email and initials. Owners
 * and touches name one of them by email (or name).
 */
CREATE OR REPLACE FUNCTION public.crm_team()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = crm, tenancy, auth, pg_temp
AS $$
    WITH mine AS (
        SELECT CASE WHEN tenancy.active_impersonation_client_id() IS NOT NULL
                    THEN ARRAY[tenancy.active_impersonation_client_id()]
                    ELSE ARRAY(SELECT tenancy.current_client_ids()) END AS ids
    ),
    members AS (
        SELECT DISTINCT ON (cu.user_id) cu.user_id, cu.is_active,
               coalesce(NULLIF(btrim(p.display_name), ''), split_part(u.email, '@', 1)) AS name,
               lower(u.email) AS email
        FROM tenancy.client_users cu
        JOIN mine m ON cu.client_id = ANY (m.ids)
        JOIN auth.users u ON u.id = cu.user_id
        LEFT JOIN tenancy.profiles p ON p.id = cu.user_id
        WHERE coalesce(array_length(m.ids, 1), 0) = 1
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'userId', user_id, 'name', name, 'email', email, 'active', is_active,
        'initials', upper(left(split_part(name, ' ', 1), 1) || coalesce(left(nullif(split_part(name, ' ', 2), ''), 1), ''))
    ) ORDER BY name), '[]'::JSONB)
    FROM members;
$$;

REVOKE ALL ON FUNCTION public.crm_save_interaction(JSONB), public.crm_decide_staged(UUID, TEXT, UUID, TEXT),
    public.crm_save_internal_domains(TEXT[]), public.crm_decide_signal(UUID, TEXT, TEXT, UUID),
    public.crm_exclude_records(UUID[], BOOLEAN, TEXT), public.crm_activity(DATE, DATE, TIMESTAMPTZ, UUID[], INTEGER),
    public.crm_signal_decisions(), public.crm_excluded_records(), public.crm_team() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_save_interaction(JSONB), public.crm_decide_staged(UUID, TEXT, UUID, TEXT),
    public.crm_save_internal_domains(TEXT[]), public.crm_decide_signal(UUID, TEXT, TEXT, UUID),
    public.crm_exclude_records(UUID[], BOOLEAN, TEXT), public.crm_activity(DATE, DATE, TIMESTAMPTZ, UUID[], INTEGER),
    public.crm_signal_decisions(), public.crm_excluded_records(), public.crm_team()
    TO authenticated, service_role;

-- ============================================================
-- 9. The CRM module covers the new record types
-- ============================================================

UPDATE tenancy.module_catalog
SET domain_codes = ARRAY(SELECT DISTINCT unnest(domain_codes || ARRAY['FUNDRAISE', 'RAISE_INVESTOR']) ORDER BY 1)
WHERE module_code = 'crm';

NOTIFY pgrst, 'reload schema';
