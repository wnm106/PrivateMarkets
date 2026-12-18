-- CLO hypos: the what-if trades typed on a CLO's Hypo tab, kept so they are there when you come back.
--
-- A CLO can have any number of hypos. Each is a name and its list of trades (what was typed, not what
-- was scored): the pro forma is worked out again by the compliance engine each time a hypo is opened,
-- at the As Of and Known dates then in force, so a kept hypo never shows old test results.
--   trades   [{"key", "query", "securityId", "par", "max", "price", "from"}]; par is signed (positive buys,
--            negative sells), max buys the most the tests allow, from is 'chat' or 'idea'.
--   summary  what the list shows without opening it: {"trades": n}.
-- Nothing here is booked. Rows belong to a client; anyone in the client can open, change and delete them.
-- Schema only.

CREATE TABLE IF NOT EXISTS public.clo_hypos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  fund_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trades JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT clo_hypos_name CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT clo_hypos_trades_array CHECK (jsonb_typeof(trades) = 'array' AND jsonb_array_length(trades) <= 100),
  CONSTRAINT clo_hypos_summary_object CHECK (jsonb_typeof(summary) = 'object')
);

COMMENT ON TABLE public.clo_hypos IS
  'A what-if set of buys and sells for one CLO, kept by name. Holds the trades as typed; the pro forma is scored again each time it is opened.';

-- A CLO's hypos, most recently changed first.
CREATE INDEX IF NOT EXISTS idx_clo_hypos_fund ON public.clo_hypos (fund_id, updated_at DESC);
-- A name is one hypo within a CLO.
CREATE UNIQUE INDEX IF NOT EXISTS uq_clo_hypos_name ON public.clo_hypos (fund_id, lower(btrim(name)));

ALTER TABLE public.clo_hypos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS clo_hypos_select ON public.clo_hypos;
DROP POLICY IF EXISTS clo_hypos_insert ON public.clo_hypos;
DROP POLICY IF EXISTS clo_hypos_update ON public.clo_hypos;
DROP POLICY IF EXISTS clo_hypos_delete ON public.clo_hypos;
CREATE POLICY clo_hypos_select ON public.clo_hypos
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT tenancy.current_client_ids()));
-- A hypo is made by the person signed in, in a client they are working in.
CREATE POLICY clo_hypos_insert ON public.clo_hypos
  FOR INSERT TO authenticated
  WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND created_by = auth.uid());
-- Anyone in the client may change it, and it stays in its client.
CREATE POLICY clo_hypos_update ON public.clo_hypos
  FOR UPDATE TO authenticated
  USING (client_id IN (SELECT tenancy.current_client_ids()))
  WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()));
-- A hypo is scratch work that books nothing, so it can be deleted outright.
CREATE POLICY clo_hypos_delete ON public.clo_hypos
  FOR DELETE TO authenticated
  USING (client_id IN (SELECT tenancy.current_client_ids()));

REVOKE ALL ON public.clo_hypos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.clo_hypos TO authenticated;
GRANT ALL ON public.clo_hypos TO service_role;

NOTIFY pgrst, 'reload schema';
