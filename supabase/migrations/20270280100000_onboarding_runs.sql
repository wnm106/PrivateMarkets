-- Onboarding runs: save a New records flow and finish it later (docs/ONBOARDING.md, "Save and finish later").
--
-- A run keeps one flow (New security, deal, fund or investor) so it can be picked up again:
--   DRAFT      saved before anything was created; input is what was filled in
--   OPEN       records created with gaps (required fields, related records or links not given yet);
--              input holds each record it made by id, so the same flow reopens on those records
--   DONE       created, or finished, with nothing left
--   DISCARDED  a draft let go (a run that made records is never discarded: they are on file)
-- gaps and gap_count are what was left at the last save. The app works them out again from the records
-- each time a run is read, at the user's As Of and Known, so a gap closed on the record's page counts.
--
-- Rows belong to a client; anyone in the client can read and continue them. Schema only.

CREATE TABLE IF NOT EXISTS public.onboarding_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  flow_key VARCHAR(20) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
  title TEXT NOT NULL,
  -- What was filled in ({"root": {...}, "valuesFrom", "books"}); on an open run each record made carries "id".
  input JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- The records it made: [{"ref", "id", "domain", "code", "name", "label"}].
  records JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- What was left at the last save: [{"ref", "record", "text", "count"}].
  gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  gap_count INTEGER NOT NULL DEFAULT 0,
  root_entity_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT onboarding_runs_flow CHECK (flow_key IN ('SECURITY', 'DEAL', 'FUND', 'INVESTOR')),
  CONSTRAINT onboarding_runs_status CHECK (status IN ('DRAFT', 'OPEN', 'DONE', 'DISCARDED')),
  CONSTRAINT onboarding_runs_records_array CHECK (jsonb_typeof(records) = 'array'),
  CONSTRAINT onboarding_runs_gaps_array CHECK (jsonb_typeof(gaps) = 'array')
);

COMMENT ON TABLE public.onboarding_runs IS
  'A New records flow kept to finish later: a draft, or the records it made with what is left to fill in.';

-- The Unfinished list: a client's drafts and open runs.
CREATE INDEX IF NOT EXISTS idx_onboarding_runs_unfinished
  ON public.onboarding_runs (client_id, updated_at DESC) WHERE status IN ('DRAFT', 'OPEN');
-- Finish onboarding on a record's page: the open runs that made it.
CREATE INDEX IF NOT EXISTS idx_onboarding_runs_records
  ON public.onboarding_runs USING GIN (records jsonb_path_ops) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_onboarding_runs_root
  ON public.onboarding_runs (root_entity_id) WHERE root_entity_id IS NOT NULL;

ALTER TABLE public.onboarding_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS onboarding_runs_select ON public.onboarding_runs;
DROP POLICY IF EXISTS onboarding_runs_insert ON public.onboarding_runs;
DROP POLICY IF EXISTS onboarding_runs_update ON public.onboarding_runs;
CREATE POLICY onboarding_runs_select ON public.onboarding_runs
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT tenancy.current_client_ids()));
-- A run is started by the person signed in, in a client they are working in.
CREATE POLICY onboarding_runs_insert ON public.onboarding_runs
  FOR INSERT TO authenticated
  WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND created_by = auth.uid());
-- Anyone in the client may continue it; it stays in its client.
CREATE POLICY onboarding_runs_update ON public.onboarding_runs
  FOR UPDATE TO authenticated
  USING (client_id IN (SELECT tenancy.current_client_ids()))
  WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()));

-- No delete: a draft is discarded by its status, and a run that made records stays as their history.
REVOKE ALL ON public.onboarding_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.onboarding_runs TO authenticated;
GRANT ALL ON public.onboarding_runs TO service_role;
