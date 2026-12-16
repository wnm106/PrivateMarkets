-- CRM: companies, the people at them, and every interaction with either
-- (surfaces/crm, mounted at /s/crm; docs/CRM.md).
--
-- Records (the entity attribute model, so they have sources, history, the
-- As Of and Knowledge dates, data quality and the record page like any other):
--
--   COMPANY              One record per firm. Its roles (borrower, sponsor,
--                        investor, lender...) come from the role records linked
--                        to it (an Issuer, Sponsor, Investor... record points at
--                        it with ISSUER_COMPANY, SPONSOR_COMPANY...) and from
--                        COMPANY_ROLES for a role with no record of its own
--                        (adviser, law firm, prospect). Which link gives which
--                        role is data: the role's `link` in CRM_COMPANY_ROLE.
--   CONTACT              One record per person.
--   CONTACT_AFFILIATION  A person at a company: their role, title, whether it is
--                        their main affiliation, and from and to dates. A person
--                        who moves firm keeps the old affiliation with an end date.
--
-- Activity (the crm schema: what happened, not a fact about a record):
--
--   crm.interactions        An email, meeting, call, note or task. An email
--                           published from Outlook keeps its body; it is known
--                           from when it was saved (Knowledge date).
--   crm.interaction_parties Who it involved or is tagged to: any number of
--                           contacts, companies or other records, with their
--                           address and part (from, to, cc, attendee, tagged).
--   crm.interaction_attachments  Files kept with an email, in the crm-mail bucket.
--   crm.staged_contacts     An address an email involved that matches no contact.
--                           Held for review: approve (a new contact), merge into
--                           an existing one, or dismiss (never staged again).
--   crm.internal_domains    The client's own email domains, never staged.
--
-- Staleness is a cadence: a company's Contact Every (days), else its coverage
-- tier's cadence (the tier's `cadence_days` in CRM_COVERAGE_TIER). The surface
-- works out last touch, staleness and the KPIs from the activity it reads.
--
-- Writes go through the crm_* functions below, which check entity.write in the
-- caller's client. Reads go through the crm_* readers as the caller, so row
-- security decides what each person sees, a private email included.

-- ============================================================
-- 1. Entity types
-- ============================================================

INSERT INTO metadata_register.domain_groups (group_code, group_name, description, color, display_order)
SELECT 'RELATIONSHIPS', 'Relationships', 'Companies, contacts and their affiliations', '#5b6bbf', 40
WHERE NOT EXISTS (SELECT 1 FROM metadata_register.domain_groups WHERE group_code = 'RELATIONSHIPS');

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('COMPANY', 'Company', 'A firm: borrower, sponsor, investor, lender, adviser or prospect. One record per firm; its roles come from the role records linked to it'),
    ('CONTACT', 'Contact', 'A person we deal with'),
    ('CONTACT_AFFILIATION', 'Affiliation', 'A person at a company: their role, title and dates')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = NULLIF(v.parent_code, ''),
    is_core = FALSE,
    enabled_for_search = v.search,
    updated_at = NOW()
FROM (VALUES
    ('COMPANY', 1, '', TRUE),
    ('CONTACT', 2, '', TRUE),
    ('CONTACT_AFFILIATION', 3, 'CONTACT', FALSE)
) AS v(domain_code, display_order, parent_code, search)
JOIN metadata_register.domain_groups g ON g.group_code = 'RELATIONSHIPS'
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('CRM_COMPANY_ROLE', 'Company role', 'COMPANY', 'What a company is to us. A role with a link comes from the role record linked to the company'),
    ('CRM_COMPANY_STATUS', 'Company status', 'COMPANY', 'Active, prospect or inactive'),
    ('CRM_COVERAGE_TIER', 'Coverage tier', 'COMPANY', 'How closely we cover the company. Each tier says how often it should be contacted'),
    ('CRM_CONTACT_STATUS', 'Contact status', 'CONTACT', 'Active, left the firm, or do not contact'),
    ('CRM_CONTACT_ROLE', 'Contact role', 'CONTACT_AFFILIATION', 'What the person does at the company')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms, metadata)
SELECT rl.id, v.code, v.label, v.ord, v.synonyms::jsonb, v.meta::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CRM_COMPANY_ROLE', 'BORROWER', 'Borrower', 1, '["Issuer","Portfolio company","Obligor"]', '{"link": "ISSUER_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'SPONSOR', 'Sponsor', 2, '["Private equity sponsor","PE firm","Owner"]', '{"link": "SPONSOR_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'INVESTOR', 'Investor', 3, '["LP","Limited partner","Client"]', '{"link": "INVESTOR_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'LENDER', 'Lender', 4, '["Bank","Co-lender","Agent"]', '{"link": "LENDER_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'COUNTERPARTY', 'Counterparty', 5, '["Dealer","Broker"]', '{"link": "COUNTERPARTY_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'CUSTODIAN', 'Custodian', 6, '["Trustee","Administrator"]', '{"link": "CUSTODIAN_COMPANY"}'),
    ('CRM_COMPANY_ROLE', 'ADVISER', 'Adviser', 7, '["Financial adviser","Placement agent","Investment bank"]', '{}'),
    ('CRM_COMPANY_ROLE', 'LAW_FIRM', 'Law firm', 8, '["Counsel","Legal"]', '{}'),
    ('CRM_COMPANY_ROLE', 'CONSULTANT', 'Consultant', 9, '["Investment consultant","Gatekeeper"]', '{}'),
    ('CRM_COMPANY_ROLE', 'SERVICE_PROVIDER', 'Service provider', 10, '["Vendor","Auditor","Fund administrator"]', '{}'),
    ('CRM_COMPANY_ROLE', 'PROSPECT', 'Prospect', 11, '["Target","Lead"]', '{}'),
    ('CRM_COMPANY_STATUS', 'ACTIVE', 'Active', 1, '[]', '{}'),
    ('CRM_COMPANY_STATUS', 'PROSPECT', 'Prospect', 2, '[]', '{}'),
    ('CRM_COMPANY_STATUS', 'INACTIVE', 'Inactive', 3, '["Dormant"]', '{}'),
    ('CRM_COVERAGE_TIER', 'TIER_1', 'Tier 1', 1, '["Core","Key"]', '{"cadence_days": 30}'),
    ('CRM_COVERAGE_TIER', 'TIER_2', 'Tier 2', 2, '["Active"]', '{"cadence_days": 60}'),
    ('CRM_COVERAGE_TIER', 'TIER_3', 'Tier 3', 3, '["Maintain"]', '{"cadence_days": 120}'),
    ('CRM_COVERAGE_TIER', 'WATCH', 'Watch only', 4, '["Monitor"]', '{"cadence_days": 365}'),
    ('CRM_CONTACT_STATUS', 'ACTIVE', 'Active', 1, '[]', '{}'),
    ('CRM_CONTACT_STATUS', 'LEFT', 'Left the firm', 2, '["Departed"]', '{}'),
    ('CRM_CONTACT_STATUS', 'DO_NOT_CONTACT', 'Do not contact', 3, '["Opted out"]', '{}'),
    ('CRM_CONTACT_ROLE', 'EXECUTIVE', 'Executive (CEO, President)', 1, '["CEO","President","Managing Director","Founder"]', '{}'),
    ('CRM_CONTACT_ROLE', 'FINANCE', 'Finance (CFO, Treasurer)', 2, '["CFO","Treasurer","Controller","Finance Director"]', '{}'),
    ('CRM_CONTACT_ROLE', 'PRINCIPAL', 'Principal or partner', 3, '["Partner","Principal","Managing Partner"]', '{}'),
    ('CRM_CONTACT_ROLE', 'DEAL_LEAD', 'Deal lead', 4, '["Deal team","Vice President","VP"]', '{}'),
    ('CRM_CONTACT_ROLE', 'ANALYST', 'Analyst or associate', 5, '["Associate","Analyst"]', '{}'),
    ('CRM_CONTACT_ROLE', 'INVESTOR_RELATIONS', 'Investor relations', 6, '["IR"]', '{}'),
    ('CRM_CONTACT_ROLE', 'INVESTMENT_OFFICER', 'Investment officer', 7, '["CIO","Portfolio manager","Allocator"]', '{}'),
    ('CRM_CONTACT_ROLE', 'OPERATIONS', 'Operations or administration', 8, '["COO","Operations","Back office"]', '{}'),
    ('CRM_CONTACT_ROLE', 'LEGAL', 'Legal or compliance', 9, '["General Counsel","GC","Compliance"]', '{}'),
    ('CRM_CONTACT_ROLE', 'ADVISER', 'Adviser', 10, '["Banker","Counsel"]', '{}'),
    ('CRM_CONTACT_ROLE', 'BOARD', 'Board member', 11, '["Director","Board"]', '{}'),
    ('CRM_CONTACT_ROLE', 'ASSISTANT', 'Assistant', 12, '["EA","Executive assistant"]', '{}'),
    ('CRM_CONTACT_ROLE', 'OTHER', 'Other', 13, '[]', '{}')
) AS v(list_code, code, label, ord, synonyms, meta) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO UPDATE SET metadata = EXCLUDED.metadata;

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
    -- Company
    ('COMPANY_ROLES', 'Roles', 'REFERENCE_LIST', 'Roles the company has that no linked role record gives: adviser, law firm, consultant, prospect. A linked Issuer, Sponsor or Investor record gives its own role.', 'COMPANY', 'CRM_COMPANY_ROLE', TRUE, 'Profile', 1, FALSE),
    ('COMPANY_STATUS', 'Status', 'REFERENCE_LIST', 'Active, prospect or inactive.', 'COMPANY', 'CRM_COMPANY_STATUS', FALSE, 'Profile', 2, TRUE),
    ('COMPANY_WEBSITE', 'Website', 'STRING', 'The company''s web address.', 'COMPANY', NULL, FALSE, 'Profile', 3, FALSE),
    ('COMPANY_EMAIL_DOMAINS', 'Email Domains', 'STRING', 'The domains the company''s people write from, comma separated (example.com). An email from an unknown person at one of them is staged with this company as its guess.', 'COMPANY', NULL, FALSE, 'Profile', 4, FALSE),
    ('COMPANY_PHONE', 'Main Phone', 'STRING', 'The company''s main number.', 'COMPANY', NULL, FALSE, 'Address', 5, FALSE),
    ('COMPANY_ADDRESS', 'Address', 'STRING', 'Street address of the head office.', 'COMPANY', NULL, FALSE, 'Address', 6, TRUE),
    ('COMPANY_CITY', 'City', 'STRING', 'City of the head office.', 'COMPANY', NULL, FALSE, 'Address', 7, TRUE),
    ('COMPANY_COUNTRY', 'Country', 'REFERENCE_LIST', 'Country of the head office.', 'COMPANY', 'COUNTRY', FALSE, 'Address', 8, TRUE),
    ('COMPANY_COVERAGE_TIER', 'Coverage Tier', 'REFERENCE_LIST', 'How closely we cover the company. The tier sets how often it should be contacted unless Contact Every is set.', 'COMPANY', 'CRM_COVERAGE_TIER', FALSE, 'Coverage', 9, TRUE),
    ('COMPANY_CONTACT_CADENCE_DAYS', 'Contact Every (days)', 'INTEGER', 'Days between contacts before the company is stale. Overrides its coverage tier''s cadence.', 'COMPANY', NULL, FALSE, 'Coverage', 10, TRUE),
    ('COMPANY_COVERAGE_OWNER', 'Coverage Owner', 'STRING', 'Who in our firm owns the relationship.', 'COMPANY', NULL, FALSE, 'Coverage', 11, TRUE),
    -- Contact
    ('CONTACT_FIRST_NAME', 'First Name', 'STRING', 'Given name.', 'CONTACT', NULL, FALSE, 'Person', 1, FALSE),
    ('CONTACT_LAST_NAME', 'Last Name', 'STRING', 'Family name.', 'CONTACT', NULL, FALSE, 'Person', 2, FALSE),
    ('CONTACT_EMAIL', 'Email', 'STRING', 'The address the person writes from. Emails are matched to the person by it.', 'CONTACT', NULL, FALSE, 'Reach', 3, TRUE),
    ('CONTACT_OTHER_EMAILS', 'Other Emails', 'STRING', 'Further addresses, comma separated. Emails from these are matched to the person too.', 'CONTACT', NULL, FALSE, 'Reach', 4, TRUE),
    ('CONTACT_PHONE_WORK', 'Work Phone', 'STRING', 'Direct line.', 'CONTACT', NULL, FALSE, 'Reach', 5, TRUE),
    ('CONTACT_PHONE_MOBILE', 'Mobile', 'STRING', 'Mobile number.', 'CONTACT', NULL, FALSE, 'Reach', 6, TRUE),
    ('CONTACT_ADDRESS', 'Address', 'STRING', 'Where the person works or is reached by post.', 'CONTACT', NULL, FALSE, 'Reach', 7, TRUE),
    ('CONTACT_CITY', 'City', 'STRING', 'City.', 'CONTACT', NULL, FALSE, 'Reach', 8, TRUE),
    ('CONTACT_COUNTRY', 'Country', 'REFERENCE_LIST', 'Country.', 'CONTACT', 'COUNTRY', FALSE, 'Reach', 9, TRUE),
    ('CONTACT_LINKEDIN', 'LinkedIn', 'STRING', 'Profile address.', 'CONTACT', NULL, FALSE, 'Reach', 10, FALSE),
    ('CONTACT_STATUS', 'Status', 'REFERENCE_LIST', 'Active, left the firm, or do not contact.', 'CONTACT', 'CRM_CONTACT_STATUS', FALSE, 'Person', 11, TRUE),
    ('CONTACT_COVERAGE_OWNER', 'Coverage Owner', 'STRING', 'Who in our firm owns the relationship with the person.', 'CONTACT', NULL, FALSE, 'Person', 12, TRUE),
    -- Affiliation
    ('CRM_AFF_ROLE', 'Role', 'REFERENCE_LIST', 'What the person does at the company.', 'CONTACT_AFFILIATION', 'CRM_CONTACT_ROLE', FALSE, 'Affiliation', 1, TRUE),
    ('CRM_AFF_TITLE', 'Title', 'STRING', 'Their job title as the company gives it.', 'CONTACT_AFFILIATION', NULL, FALSE, 'Affiliation', 2, TRUE),
    ('CRM_AFF_IS_PRIMARY', 'Main Affiliation', 'BOOLEAN', 'True for the company the person mainly works for.', 'CONTACT_AFFILIATION', NULL, FALSE, 'Affiliation', 3, TRUE),
    ('CRM_AFF_START', 'From', 'DATE', 'When the person joined the company, or started this role.', 'CONTACT_AFFILIATION', NULL, FALSE, 'Affiliation', 4, FALSE),
    ('CRM_AFF_END', 'To', 'DATE', 'When the person left. Blank while they are there.', 'CONTACT_AFFILIATION', NULL, FALSE, 'Affiliation', 5, FALSE)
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

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('COMPANY_STANDARD', 'Standard Company', 'COMPANY', 'A firm and how we cover it'),
    ('CONTACT_STANDARD', 'Standard Contact', 'CONTACT', 'A person and how to reach them'),
    ('CONTACT_AFFILIATION_STANDARD', 'Standard Affiliation', 'CONTACT_AFFILIATION', 'A person at a company')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = a.domain_code || '_STANDARD'
WHERE a.domain_code IN ('COMPANY', 'CONTACT', 'CONTACT_AFFILIATION')
  AND a.client_id IS NULL
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- Column headings a contact list or a CRM export uses.
INSERT INTO metadata_register.attribute_aliases (attribute_id, alias_label, alias_code, domain_code, match_kind, confidence)
SELECT a.id, v.label, upper(regexp_replace(btrim(v.label), '[^A-Za-z0-9]+', '_', 'g')), a.domain_code, 'semantic', 0.950
FROM (VALUES
    ('CONTACT_EMAIL', 'Email Address'), ('CONTACT_EMAIL', 'E-mail'), ('CONTACT_EMAIL', 'Business Email'),
    ('CONTACT_PHONE_WORK', 'Business Phone'), ('CONTACT_PHONE_WORK', 'Office Phone'), ('CONTACT_PHONE_WORK', 'Direct Dial'),
    ('CONTACT_PHONE_MOBILE', 'Mobile Phone'), ('CONTACT_PHONE_MOBILE', 'Cell'),
    ('CONTACT_FIRST_NAME', 'Given Name'), ('CONTACT_LAST_NAME', 'Surname'), ('CONTACT_LAST_NAME', 'Family Name'),
    ('CRM_AFF_TITLE', 'Job Title'), ('CRM_AFF_TITLE', 'Position'),
    ('COMPANY_WEBSITE', 'Web Site'), ('COMPANY_WEBSITE', 'URL'),
    ('COMPANY_COVERAGE_OWNER', 'Relationship Owner'), ('COMPANY_COVERAGE_OWNER', 'Coverage Banker'),
    ('COMPANY_COVERAGE_TIER', 'Tier')
) AS v(code, label)
JOIN metadata_register.attribute_register a ON a.attribute_code = v.code
WHERE NOT EXISTS (
    SELECT 1 FROM metadata_register.attribute_aliases x
    WHERE x.attribute_id = a.id AND lower(x.alias_label) = lower(v.label)
);

-- ============================================================
-- 5. Relationships
--
-- The parent points at the other record, as POSITION_FUND does. An
-- affiliation needs both its person and its company. A role record (an
-- Issuer, a Sponsor...) points at the company it is a role of.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side
) VALUES
    ('AFFILIATION_CONTACT', 'Affiliation of', 'CONTACT_AFFILIATION', 'CONTACT', 'The person the affiliation is for', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('AFFILIATION_COMPANY', 'Affiliated with', 'CONTACT_AFFILIATION', 'COMPANY', 'The company the person is at', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('ISSUER_COMPANY', 'Borrower role of', 'ISSUER', 'COMPANY', 'The company this issuer or borrower record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('SPONSOR_COMPANY', 'Sponsor role of', 'SPONSOR', 'COMPANY', 'The company this sponsor record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('INVESTOR_COMPANY', 'Investor role of', 'INVESTOR', 'COMPANY', 'The company this investor record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('LENDER_COMPANY', 'Lender role of', 'LENDER', 'COMPANY', 'The company this lender record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('COUNTERPARTY_COMPANY', 'Counterparty role of', 'COUNTERPARTY', 'COMPANY', 'The company this counterparty record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('CUSTODIAN_COMPANY', 'Custodian role of', 'CUSTODIAN', 'COMPANY', 'The company this custodian record is a role of', 'MANY_TO_ONE', FALSE, 'CHILD')
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required,
    coverage_from_side = EXCLUDED.coverage_from_side;

-- ============================================================
-- 6. Activity
-- ============================================================

CREATE SCHEMA IF NOT EXISTS crm;
GRANT USAGE ON SCHEMA crm TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS crm.interactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('EMAIL', 'MEETING', 'CALL', 'NOTE', 'TASK')),
    subject TEXT NOT NULL DEFAULT '',
    occurred_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ,
    direction TEXT CHECK (direction IN ('INBOUND', 'OUTBOUND', 'INTERNAL')),
    body_text TEXT,
    body_html TEXT,
    location TEXT,
    source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'OUTLOOK', 'ASSISTANT', 'IMPORT')),
    external_id TEXT,
    conversation_id TEXT,
    private_to UUID,
    document_id UUID,
    due_on DATE,
    done_at TIMESTAMPTZ,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    removed_at TIMESTAMPTZ,
    removed_by UUID,
    search_text TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(subject, '') || ' ' || left(coalesce(body_text, ''), 100000))
    ) STORED
);
COMMENT ON TABLE crm.interactions IS
    'An email, meeting, call, note or task with contacts and companies. Known from created_at; a removed one is known gone from removed_at. docs/CRM.md.';
COMMENT ON COLUMN crm.interactions.private_to IS
    'Set to the person who saved it when only they may read it. Others see nothing of it, not even that it exists.';
COMMENT ON COLUMN crm.interactions.external_id IS
    'The email''s Internet message id. Publishing the same email again updates this row instead of adding another.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_interactions_external
    ON crm.interactions (client_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_interactions_client_when
    ON crm.interactions (client_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_interactions_search
    ON crm.interactions USING GIN (search_text);

CREATE TABLE IF NOT EXISTS crm.interaction_parties (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    interaction_id UUID NOT NULL REFERENCES crm.interactions(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    entity_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE SET NULL,
    address TEXT,
    display_name TEXT,
    party_role TEXT NOT NULL CHECK (party_role IN ('FROM', 'TO', 'CC', 'BCC', 'ATTENDEE', 'ORGANIZER', 'TAGGED')),
    is_internal BOOLEAN NOT NULL DEFAULT FALSE
);
COMMENT ON TABLE crm.interaction_parties IS
    'Who an interaction involved or is tagged to: a contact, a company or any other record, or an address no contact holds yet. One interaction has any number.';
CREATE INDEX IF NOT EXISTS idx_crm_parties_interaction ON crm.interaction_parties (interaction_id);
CREATE INDEX IF NOT EXISTS idx_crm_parties_entity ON crm.interaction_parties (client_id, entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_parties_address ON crm.interaction_parties (client_id, lower(address)) WHERE address IS NOT NULL;

CREATE TABLE IF NOT EXISTS crm.interaction_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    interaction_id UUID NOT NULL REFERENCES crm.interactions(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    media_type TEXT,
    size_bytes BIGINT,
    sha256 TEXT,
    storage_path TEXT NOT NULL,
    document_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE crm.interaction_attachments IS
    'A file kept with an email, in the crm-mail bucket at <client id>/<interaction id>/<file>. document_id is set when it was also filed as a document.';
CREATE INDEX IF NOT EXISTS idx_crm_attachments_interaction ON crm.interaction_attachments (interaction_id);

CREATE TABLE IF NOT EXISTS crm.staged_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    display_name TEXT,
    first_name TEXT,
    last_name TEXT,
    domain TEXT,
    company_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE SET NULL,
    company_name TEXT,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPROVED', 'MERGED', 'DISMISSED')),
    contact_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE SET NULL,
    seen_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_interaction_id UUID REFERENCES crm.interactions(id) ON DELETE SET NULL,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    note TEXT,
    UNIQUE (client_id, address)
);
COMMENT ON TABLE crm.staged_contacts IS
    'An address an interaction involved that no contact holds. Open until someone approves it as a new contact, merges it into one, or dismisses it. A dismissed address is never staged again.';
CREATE INDEX IF NOT EXISTS idx_crm_staged_open ON crm.staged_contacts (client_id, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS crm.internal_domains (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, domain)
);
COMMENT ON TABLE crm.internal_domains IS
    'The client''s own email domains. People writing from them are our side: marked internal and never staged as contacts.';

-- An interaction a person may read: their client's, and not someone else's private one.
CREATE OR REPLACE FUNCTION crm.interaction_visible(p_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM crm.interactions i
        WHERE i.id = p_id
          AND tenancy.schema_row_visible(i.client_id)
          AND (i.private_to IS NULL OR i.private_to = auth.uid() OR tenancy.is_backend_caller())
    );
$$;
REVOKE ALL ON FUNCTION crm.interaction_visible(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION crm.interaction_visible(UUID) TO authenticated, service_role;

ALTER TABLE crm.interactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.interaction_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.interaction_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.staged_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.internal_domains ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS interactions_read ON crm.interactions;
CREATE POLICY interactions_read ON crm.interactions FOR SELECT TO authenticated
    USING (tenancy.schema_row_visible(client_id) AND (private_to IS NULL OR private_to = auth.uid()));
DROP POLICY IF EXISTS interaction_parties_read ON crm.interaction_parties;
CREATE POLICY interaction_parties_read ON crm.interaction_parties FOR SELECT TO authenticated
    USING (crm.interaction_visible(interaction_id));
DROP POLICY IF EXISTS interaction_attachments_read ON crm.interaction_attachments;
CREATE POLICY interaction_attachments_read ON crm.interaction_attachments FOR SELECT TO authenticated
    USING (crm.interaction_visible(interaction_id));
DROP POLICY IF EXISTS staged_contacts_read ON crm.staged_contacts;
CREATE POLICY staged_contacts_read ON crm.staged_contacts FOR SELECT TO authenticated
    USING (tenancy.schema_row_visible(client_id));
DROP POLICY IF EXISTS internal_domains_read ON crm.internal_domains;
CREATE POLICY internal_domains_read ON crm.internal_domains FOR SELECT TO authenticated
    USING (tenancy.schema_row_visible(client_id));

GRANT SELECT ON crm.interactions, crm.interaction_parties, crm.interaction_attachments,
    crm.staged_contacts, crm.internal_domains TO authenticated;
GRANT ALL ON crm.interactions, crm.interaction_parties, crm.interaction_attachments,
    crm.staged_contacts, crm.internal_domains TO service_role;

-- ============================================================
-- 7. Writers. Each checks entity.write in the caller's one client.
-- ============================================================

-- The client a CRM write is for: the caller's only client, where they may edit records.
CREATE OR REPLACE FUNCTION crm.write_client()
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_ids UUID[];
BEGIN
    SELECT array_agg(id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF tenancy.active_impersonation_client_id() IS NOT NULL THEN
        v_ids := ARRAY[tenancy.active_impersonation_client_id()];
    END IF;
    IF coalesce(array_length(v_ids, 1), 0) = 0 THEN
        RAISE EXCEPTION 'Choose a client first' USING ERRCODE = '42501';
    END IF;
    IF array_length(v_ids, 1) > 1 THEN
        RAISE EXCEPTION 'You work in more than one client: choose one first' USING ERRCODE = '42501';
    END IF;
    IF NOT tenancy.can_write_schema_row(v_ids[1]) THEN
        RAISE EXCEPTION 'You cannot change CRM records in this client' USING ERRCODE = '42501';
    END IF;
    RETURN v_ids[1];
END;
$$;
REVOKE ALL ON FUNCTION crm.write_client() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION crm.write_client() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION crm.domain_of(p_address TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT NULLIF(lower(split_part(btrim(coalesce(p_address, '')), '@', 2)), '');
$$;

/*
 * Save an interaction: a new one, a change to one, or an email published again
 * (matched by its message id). Parties are replaced as given. Each `stage` entry
 * is an address no contact holds (the caller matched the rest); it is staged
 * unless it is ours or was dismissed.
 *
 * p: {id, kind, subject, occurredAt, endsAt, direction, bodyText, bodyHtml, location,
 *     source, externalId, conversationId, private, dueOn, done,
 *     parties: [{entityId, address, name, role, internal}],
 *     stage: [{address, name, firstName, lastName, companyId, companyName}]}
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
    v_staged INTEGER := 0;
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
            removed_at = NULL, removed_by = NULL,
            updated_at = NOW()
        WHERE id = v_id;
    ELSE
        INSERT INTO crm.interactions (
            client_id, kind, subject, occurred_at, ends_at, direction, body_text, body_html, location,
            source, external_id, conversation_id, private_to, due_on, done_at, created_by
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
            auth.uid()
        )
        RETURNING id INTO v_id;
        v_created := TRUE;
    END IF;

    IF p ? 'parties' THEN
        DELETE FROM crm.interaction_parties WHERE interaction_id = v_id;
        FOR v_party IN SELECT * FROM jsonb_array_elements(coalesce(p->'parties', '[]'::JSONB)) LOOP
            v_address := NULLIF(lower(btrim(coalesce(v_party->>'address', ''))), '');
            IF NULLIF(v_party->>'entityId', '') IS NULL AND v_address IS NULL THEN CONTINUE; END IF;
            -- A record of another client is never tagged.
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
        IF FOUND THEN v_staged := v_staged + 1; END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'id', v_id,
        'created', v_created,
        'staged', (SELECT count(*) FROM crm.staged_contacts s WHERE s.client_id = v_client AND s.last_interaction_id = v_id AND s.status = 'OPEN')
    );
END;
$$;

/* A file stored at crm-mail/<client>/<interaction>/<file> joins its interaction. */
CREATE OR REPLACE FUNCTION public.crm_add_attachment(
    p_interaction_id UUID, p_file_name TEXT, p_media_type TEXT, p_size_bytes BIGINT,
    p_sha256 TEXT, p_storage_path TEXT, p_document_id UUID DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
    v_id UUID;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM crm.interactions WHERE id = p_interaction_id AND client_id = v_client) THEN
        RAISE EXCEPTION 'No such interaction' USING ERRCODE = 'P0002';
    END IF;
    IF split_part(p_storage_path, '/', 1) <> v_client::TEXT OR split_part(p_storage_path, '/', 2) <> p_interaction_id::TEXT THEN
        RAISE EXCEPTION 'The file is not in this interaction''s folder' USING ERRCODE = '22023';
    END IF;
    DELETE FROM crm.interaction_attachments WHERE interaction_id = p_interaction_id AND storage_path = p_storage_path;
    INSERT INTO crm.interaction_attachments (interaction_id, client_id, file_name, media_type, size_bytes, sha256, storage_path, document_id)
    VALUES (p_interaction_id, v_client, p_file_name, p_media_type, p_size_bytes, p_sha256, p_storage_path, p_document_id)
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

/* The email itself filed as a document, so it is searched by meaning and shows on each tagged record's Documents tab. */
CREATE OR REPLACE FUNCTION public.crm_set_interaction_document(p_id UUID, p_document_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
BEGIN
    UPDATE crm.interactions SET document_id = p_document_id, updated_at = NOW()
    WHERE id = p_id AND client_id = crm.write_client();
END;
$$;

/* Take an interaction off the record. It stays known as it was before now. */
CREATE OR REPLACE FUNCTION public.crm_remove_interaction(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := crm.write_client();
BEGIN
    UPDATE crm.interactions SET removed_at = NOW(), removed_by = auth.uid(), updated_at = NOW()
    WHERE id = p_id AND client_id = v_client AND removed_at IS NULL
      AND (private_to IS NULL OR private_to = auth.uid());
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such interaction' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

/*
 * Decide a staged address.
 *   APPROVE  p_contact_id is the contact just made for it.
 *   MERGE    p_contact_id is an existing contact the address belongs to.
 *   DISMISS  never staged again; its parties stay unmatched.
 *   REOPEN   back to open.
 * Approving or merging points every interaction party with that address at the contact.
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
        -- The caller checked it is a contact; here it must be this client's.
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
    ELSIF v_action = 'REOPEN' THEN
        UPDATE crm.staged_contacts SET status = 'OPEN', contact_id = NULL, decided_by = NULL, decided_at = NULL, note = p_note WHERE id = p_id;
    ELSE
        RAISE EXCEPTION 'Unknown decision %', p_action USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('id', p_id, 'status', (SELECT status FROM crm.staged_contacts WHERE id = p_id), 'interactionsLinked', v_linked);
END;
$$;

/* The client's own email domains, replaced as given. */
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
    UPDATE crm.staged_contacts SET status = 'DISMISSED', decided_at = NOW(), decided_by = auth.uid(), note = 'Our own domain'
    WHERE client_id = v_client AND status = 'OPEN' AND domain IN (SELECT domain FROM crm.internal_domains WHERE client_id = v_client);
    RETURN ARRAY(SELECT domain FROM crm.internal_domains WHERE client_id = v_client ORDER BY domain);
END;
$$;

-- ============================================================
-- 8. Readers. They run as the caller, so row security applies.
-- ============================================================

/* The parties of interactions, as JSON. */
CREATE OR REPLACE FUNCTION crm.parties_json(p_interaction_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'entityId', p.entity_id, 'address', p.address, 'name', p.display_name, 'role', p.party_role, 'internal', p.is_internal
    ) ORDER BY p.party_role, p.display_name, p.address), '[]'::JSONB)
    FROM crm.interaction_parties p
    WHERE p.interaction_id = p_interaction_id;
$$;

/*
 * Interactions that happened from p_from to p_to (inclusive days) and were known at p_known,
 * newest first, without bodies. p_entity_ids keeps those with one of the records as a party.
 */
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
        'parties', crm.parties_json(i.id)
    ) ORDER BY i.occurred_at DESC), '[]'::JSONB)
    FROM picked i;
$$;

/* The last interaction with each record on or before p_to, known at p_known, over all time: staleness does not stop at a window. */
CREATE OR REPLACE FUNCTION public.crm_last_touches(p_to DATE, p_known TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    WITH known AS (SELECT coalesce(p_known, NOW()) AS at),
    touches AS (
        SELECT DISTINCT ON (p.entity_id) p.entity_id, i.occurred_at, i.kind, i.id
        FROM crm.interaction_parties p
        JOIN crm.interactions i ON i.id = p.interaction_id, known k
        WHERE p.entity_id IS NOT NULL
          AND i.occurred_at < (p_to + 1)::TIMESTAMPTZ
          AND i.kind <> 'TASK'
          AND i.created_at <= k.at
          AND (i.removed_at IS NULL OR i.removed_at > k.at)
        ORDER BY p.entity_id, i.occurred_at DESC
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('entityId', entity_id, 'at', occurred_at, 'kind', kind, 'interactionId', id)), '[]'::JSONB)
    FROM touches;
$$;

/* One interaction in full: body, parties and files. */
CREATE OR REPLACE FUNCTION public.crm_interaction(p_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', i.id, 'kind', i.kind, 'subject', i.subject, 'occurredAt', i.occurred_at, 'endsAt', i.ends_at,
        'direction', i.direction, 'source', i.source, 'location', i.location, 'private', i.private_to IS NOT NULL,
        'dueOn', i.due_on, 'doneAt', i.done_at, 'createdBy', i.created_by, 'createdAt', i.created_at,
        'updatedAt', i.updated_at, 'removedAt', i.removed_at, 'externalId', i.external_id, 'conversationId', i.conversation_id,
        'bodyText', i.body_text, 'bodyHtml', i.body_html, 'documentId', i.document_id,
        'parties', crm.parties_json(i.id),
        'attachments', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', a.id, 'fileName', a.file_name, 'mediaType', a.media_type,
                'sizeBytes', a.size_bytes, 'storagePath', a.storage_path, 'documentId', a.document_id) ORDER BY a.file_name)
            FROM crm.interaction_attachments a WHERE a.interaction_id = i.id), '[]'::JSONB)
    )
    FROM crm.interactions i
    WHERE i.id = p_id;
$$;

/* Interactions whose subject or body has the words, newest first. */
CREATE OR REPLACE FUNCTION public.crm_search(p_query TEXT, p_limit INTEGER DEFAULT 50)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    WITH q AS (SELECT websearch_to_tsquery('english', coalesce(p_query, '')) AS query),
    hits AS (
        SELECT i.id, i.kind, i.subject, i.occurred_at,
               ts_headline('english', left(coalesce(i.body_text, i.subject, ''), 20000), q.query, 'MaxWords=30, MinWords=12') AS headline,
               ts_rank(i.search_text, q.query) AS rank
        FROM crm.interactions i, q
        WHERE i.removed_at IS NULL AND i.search_text @@ q.query
        ORDER BY i.occurred_at DESC
        LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'subject', subject, 'occurredAt', occurred_at,
        'headline', headline, 'parties', crm.parties_json(id)) ORDER BY occurred_at DESC), '[]'::JSONB)
    FROM hits;
$$;

/* Staged addresses: open ones first, then the latest decisions. */
CREATE OR REPLACE FUNCTION public.crm_staged(p_include_decided BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'address', s.address, 'name', s.display_name, 'firstName', s.first_name, 'lastName', s.last_name,
        'domain', s.domain, 'companyId', s.company_id, 'companyName', s.company_name, 'status', s.status,
        'contactId', s.contact_id, 'seen', s.seen_count, 'firstSeenAt', s.first_seen_at, 'lastSeenAt', s.last_seen_at,
        'lastInteractionId', s.last_interaction_id,
        'lastSubject', (SELECT i.subject FROM crm.interactions i WHERE i.id = s.last_interaction_id),
        'decidedAt', s.decided_at, 'note', s.note
    ) ORDER BY (s.status = 'OPEN') DESC, s.last_seen_at DESC), '[]'::JSONB)
    FROM (
        SELECT * FROM crm.staged_contacts
        WHERE status = 'OPEN' OR (p_include_decided AND decided_at > NOW() - INTERVAL '90 days')
        ORDER BY last_seen_at DESC
        LIMIT 500
    ) s;
$$;

/* The client's own domains. */
CREATE OR REPLACE FUNCTION public.crm_internal_domains()
RETURNS TEXT[]
LANGUAGE sql STABLE
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT coalesce(array_agg(domain ORDER BY domain), ARRAY[]::TEXT[]) FROM crm.internal_domains;
$$;

REVOKE ALL ON FUNCTION public.crm_save_interaction(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_add_attachment(UUID, TEXT, TEXT, BIGINT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_set_interaction_document(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_remove_interaction(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_decide_staged(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_save_internal_domains(TEXT[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_activity(DATE, DATE, TIMESTAMPTZ, UUID[], INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_last_touches(DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_interaction(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_search(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_staged(BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_internal_domains() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_save_interaction(JSONB), public.crm_add_attachment(UUID, TEXT, TEXT, BIGINT, TEXT, TEXT, UUID),
    public.crm_set_interaction_document(UUID, UUID), public.crm_remove_interaction(UUID),
    public.crm_decide_staged(UUID, TEXT, UUID, TEXT), public.crm_save_internal_domains(TEXT[]),
    public.crm_activity(DATE, DATE, TIMESTAMPTZ, UUID[], INTEGER), public.crm_last_touches(DATE, TIMESTAMPTZ),
    public.crm_interaction(UUID), public.crm_search(TEXT, INTEGER), public.crm_staged(BOOLEAN), public.crm_internal_domains()
    TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION crm.parties_json(UUID), crm.domain_of(TEXT) TO authenticated, service_role;

-- ============================================================
-- 9. Files: crm-mail/<client id>/<interaction id>/<file>
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('crm-mail', 'crm-mail', FALSE, 26214400)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.crm_can_read_file(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT split_part(p_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND EXISTS (
           SELECT 1 FROM crm.interactions i
           WHERE i.id = split_part(p_name, '/', 2)::UUID
             AND i.client_id::TEXT = split_part(p_name, '/', 1)
             AND crm.interaction_visible(i.id)
       );
$$;

CREATE OR REPLACE FUNCTION public.crm_can_write_file(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = crm, tenancy, pg_temp
AS $$
    SELECT public.crm_can_read_file(p_name)
       AND tenancy.can_write_schema_row(split_part(p_name, '/', 1)::UUID);
$$;
REVOKE ALL ON FUNCTION public.crm_can_read_file(TEXT), public.crm_can_write_file(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_can_read_file(TEXT), public.crm_can_write_file(TEXT) TO authenticated;

DROP POLICY IF EXISTS "CRM mail read by who sees the interaction" ON storage.objects;
CREATE POLICY "CRM mail read by who sees the interaction" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'crm-mail' AND public.crm_can_read_file(name));
DROP POLICY IF EXISTS "CRM mail added by who may edit records" ON storage.objects;
CREATE POLICY "CRM mail added by who may edit records" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'crm-mail' AND public.crm_can_write_file(name));

-- ============================================================
-- 10. An email kept as a document
-- ============================================================

INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, 'EMAIL', 'Email', 'An email published to the CRM, with the people and companies it is tagged to.'
WHERE NOT EXISTS (SELECT 1 FROM docs.document_types WHERE client_id IS NULL AND type_code = 'EMAIL');

-- ============================================================
-- 11. The CRM module
-- ============================================================

INSERT INTO tenancy.module_catalog (module_code, module_name, description, display_order, domain_codes, surface_codes, workflow_codes, tool_hrefs)
SELECT 'crm', 'CRM', 'Companies, contacts, their roles and affiliations, every email, meeting, call and note with them, and how well each company is covered.',
       60, ARRAY['COMPANY', 'CONTACT', 'CONTACT_AFFILIATION'], ARRAY['crm'], ARRAY[]::TEXT[], ARRAY['/s/crm']
WHERE NOT EXISTS (SELECT 1 FROM tenancy.module_catalog WHERE module_code = 'crm');

NOTIFY pgrst, 'reload schema';
