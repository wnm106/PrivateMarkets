/**
 * The shared accounting setup for the db tests: supabase/seed/accounting_standard.sql, after the
 * migrations it needs that this database does not have yet (so a test can run before they are applied;
 * everything is rolled back). Each test puts its own migrations first, then this.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from 'pg';

const root = join(__dirname, '..', '..');

/** The newest migrations the seed needs, each with a check that the database has it. */
const NEEDED: Array<{ file: string; probe: string }> = [
  { file: '20261213110000_accounting_as_known_runs.sql', probe: `SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'runs' AND column_name = 'knowledge_at'` },
  { file: '20261213120000_accounting_position_figures.sql', probe: `SELECT 1 FROM information_schema.tables WHERE table_schema = 'accounting' AND table_name = 'measures'` },
  { file: '20261213130000_accounting_watch.sql', probe: `SELECT 1 FROM information_schema.tables WHERE table_schema = 'accounting' AND table_name = 'watch_paths'` },
  { file: '20261213140000_accounting_elections.sql', probe: `SELECT 1 FROM information_schema.tables WHERE table_schema = 'accounting' AND table_name = 'policy_keys'` },
  // Not needed by the seed, but by the tests of the books as known then: the answer when there is nothing to show.
  // The cash rec pair's event type (effect CASH_SETTLED, amounts BANK, EXPECTED and DIFFERENCE).
  { file: '20270240100000_accounting_engine_switch.sql', probe: `SELECT 1 FROM information_schema.tables WHERE table_schema = 'accounting' AND table_name = 'engine_settings'` },
  // The seed marks the control accounts a position adjustment may post to (accounts.adjustable).
  { file: '20270270100000_accounting_journals.sql', probe: `SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'accounts' AND column_name = 'adjustable'` },
  // The seed's return of capital and units-change event types (effects RETURN_OF_CAPITAL and UNITS).
  { file: '20270510120000_accounting_equity_actions.sql', probe: `SELECT 1 FROM pg_constraint WHERE conname = 'event_types_effect_check' AND pg_get_constraintdef(oid) LIKE '%RETURN_OF_CAPITAL%'` },
  // The valuation policy the Luxembourg tax basis starts on: the setter takes it.
  { file: '20270510130000_accounting_valuation_policy.sql', probe: `SELECT 1 FROM pg_proc WHERE proname = 'accounting_set_policy' AND prosrc LIKE '%VALUATION%'` },
  { file: '20261213150000_accounting_known_run_none.sql', probe: `SELECT 1 FROM pg_proc WHERE proname = 'accounting_request_known_run' AND prosrc LIKE '%NONE%'` },
];

export async function accountingSeed(client: Client): Promise<{ sql: string; missing: string[] }> {
  const missing: string[] = [];
  for (const need of NEEDED) {
    const { rowCount } = await client.query(need.probe);
    if (!rowCount) missing.push(need.file);
  }
  const sql = [
    ...missing.map((file) => readFileSync(join(root, 'supabase/migrations', file), 'utf8')),
    readFileSync(join(root, 'supabase/seed/accounting_standard.sql'), 'utf8'),
  ].join(String.fromCharCode(10));
  return { sql, missing };
}
