-- Per-client onboarding steps (docs/ONBOARDING.md, "Per-client steps").
--
-- The New records flows (New security, deal, fund, investor) are shared. How one client's flow differs
-- is stored here, by client, not coded per client:
--   ADD     rows of new records of another type under a node of the flow, linked by a relationship type
--           (a client's allocation targets under a new fund)
--   FIELDS  more fields up front on a node, some of them needed
--   HIDE    leave out a node the flow can do without (an optional related record or a row node)
-- The app applies them in packages/graphql/src/lib/onboarding/flows.ts (flowWithSteps); a row that does
-- not fit the flow is skipped there.

CREATE TABLE IF NOT EXISTS metadata_register.client_onboarding_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  flow_key VARCHAR(20) NOT NULL,
  step_key VARCHAR(50) NOT NULL,
  action VARCHAR(10) NOT NULL DEFAULT 'ADD',
  under_key VARCHAR(50),
  label VARCHAR(100),
  help TEXT,
  domain_code VARCHAR(50) REFERENCES metadata_register.domain_types(domain_code) ON UPDATE CASCADE ON DELETE CASCADE,
  relationship_code VARCHAR(100),
  record_end VARCHAR(6),
  is_many BOOLEAN NOT NULL DEFAULT TRUE,
  is_optional BOOLEAN NOT NULL DEFAULT TRUE,
  fields TEXT[] NOT NULL DEFAULT '{}',
  needs TEXT[] NOT NULL DEFAULT '{}',
  default_name VARCHAR(200),
  display_order INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT client_onboarding_steps_flow CHECK (flow_key IN ('SECURITY', 'DEAL', 'FUND', 'INVESTOR')),
  CONSTRAINT client_onboarding_steps_action CHECK (action IN ('ADD', 'FIELDS', 'HIDE')),
  CONSTRAINT client_onboarding_steps_key CHECK (step_key ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT client_onboarding_steps_end CHECK (record_end IS NULL OR record_end IN ('PARENT', 'CHILD')),
  -- An added step says what it makes and how it links.
  CONSTRAINT client_onboarding_steps_add CHECK (
    action <> 'ADD' OR (btrim(coalesce(label, '')) <> '' AND domain_code IS NOT NULL AND relationship_code IS NOT NULL AND record_end IS NOT NULL)),
  CONSTRAINT client_onboarding_steps_unique UNIQUE (client_id, flow_key, step_key, action)
);

COMMENT ON TABLE metadata_register.client_onboarding_steps IS
  'How one client''s New records flow differs from the shared one: added rows of records, more fields up front, steps left out.';

CREATE INDEX IF NOT EXISTS idx_client_onboarding_steps_flow
  ON metadata_register.client_onboarding_steps (client_id, flow_key) WHERE is_active;

ALTER TABLE metadata_register.client_onboarding_steps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_onboarding_steps_select ON metadata_register.client_onboarding_steps;
DROP POLICY IF EXISTS client_onboarding_steps_insert ON metadata_register.client_onboarding_steps;
DROP POLICY IF EXISTS client_onboarding_steps_update ON metadata_register.client_onboarding_steps;
DROP POLICY IF EXISTS client_onboarding_steps_delete ON metadata_register.client_onboarding_steps;
CREATE POLICY client_onboarding_steps_select ON metadata_register.client_onboarding_steps
  FOR SELECT TO authenticated
  USING (tenancy.schema_row_visible(client_id));
CREATE POLICY client_onboarding_steps_insert ON metadata_register.client_onboarding_steps
  FOR INSERT TO authenticated
  WITH CHECK (tenancy.can_write_schema_row(client_id));
CREATE POLICY client_onboarding_steps_update ON metadata_register.client_onboarding_steps
  FOR UPDATE TO authenticated
  USING (tenancy.can_write_schema_row(client_id))
  WITH CHECK (tenancy.can_write_schema_row(client_id));
CREATE POLICY client_onboarding_steps_delete ON metadata_register.client_onboarding_steps
  FOR DELETE TO authenticated
  USING (tenancy.can_write_schema_row(client_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON metadata_register.client_onboarding_steps TO authenticated, service_role;
