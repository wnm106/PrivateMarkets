/**
 * Reads each sample NAV pack the way the NAV reconciliation reads a filed report,
 * and prints what a load would write. Read-only: it reads the NAV chart's wording
 * from the database (DATABASE_URL in .env) and writes nothing.
 *
 *   npx tsx docs/samples/nav-packs/verify-nav-packs.mts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { extractPdfFragments, readFinancialReport } from '../../../packages/graphql/src/lib/import-intake';
import { chartFromAttributes, planNavReport } from '../../../packages/graphql/src/lib/nav-report-map';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const require = createRequire(join(root, 'package.json'));
require('dotenv').config({ path: join(root, '.env') });
const { Client } = require('pg');

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const { rows } = await db.query(
  `select attribute_code, attribute_name, display_group, validation_rules from metadata_register.attribute_register where domain_code = 'NAV_STATEMENT'`,
);
// The administrator's figures already on the fund's NAV statement, to say what a load would change.
const onFile = (await db.query(
  `select ar.attribute_code, eav.golden_value_numeric::float8 as value, eav.valid_from::text as valid_from, eav.valid_to::text as valid_to
     from golden_master.entity_attribute_values eav
     join entity_instances.master_entities me on me.id = eav.entity_id
     join metadata_register.attribute_register ar on ar.id = eav.attribute_id
     join entity_instances.source_registry sr on sr.id = eav.source_id
    where me.entity_code = 'HSCF2-STMT' and sr.source_code = 'FUND_ADMIN'
      and eav.system_to = '9999-12-31 23:59:59+00' and eav.golden_value_numeric is not null`,
)).rows as Array<{ attribute_code: string; value: number; valid_from: string; valid_to: string }>;
await db.end();
const heldAt = (code: string, date: string) => onFile.find((row) => row.attribute_code === code && row.valid_from <= date && date <= row.valid_to)?.value ?? null;
const chart = chartFromAttributes(rows);

let failed = 0;
for (const quarter of ['q2', 'q3']) {
  const file = join(here, `halyard-senior-credit-fund-ii-${quarter}-2026-nav-pack.pdf`);
  const pages = await extractPdfFragments(new Uint8Array(readFileSync(file)));
  const report = readFinancialReport(pages);
  console.log(`\n=== ${quarter.toUpperCase()} ${file}`);
  if (!report) { console.log('   not read as a filed report'); failed += 1; continue; }
  console.log(`   entity "${report.entityName}", period ${report.periodEnd}, compared with ${report.comparativeDate}, notes ${report.notes}`);
  console.log(`   statements: ${report.statements.map((s) => `${s.kind} (${s.columns.map((c) => `${c.date}${c.months ? `/${c.months}m` : ''}`).join(', ')})`).join('; ')}`);
  for (const schedule of report.schedules) {
    const investments = schedule.rows.filter((row) => row.kind === 'investment');
    console.log(`   schedule ${schedule.date}: ${investments.length} investments, scale ${schedule.scale}`);
    for (const row of investments) console.log(`      ${row.assetClass} | ${row.industry} | ${row.company} | ${row.reference} | ${row.rate} | ${row.maturity} | ${row.currency} | ${row.par} ${row.cost} ${row.fairValue}`);
  }
  const breaks = report.checks.filter((check) => check.result !== 'Ties');
  console.log(`   report checks: ${report.checks.length}, not tying: ${breaks.length}`);
  for (const check of breaks) console.log(`      ${check.result}: ${check.label} (${check.reported} vs ${check.computed})`);
  const plan = planNavReport(report, chart, { fundCode: 'HSCF2' });
  for (const statement of plan.statements) {
    console.log(`   ${statement.title}: ${statement.lines.length} lines mapped, ${statement.unmapped.length} unmapped, period column ${statement.periodColumn}, comparative ${statement.comparativeColumn}`);
    for (const line of statement.unmapped) console.log(`      unmapped: ${JSON.stringify(line)}`);
  }
  for (const row of plan.rows) {
    console.log(`   at ${row.asOf}: ${row.values.length} values`);
    for (const value of row.values) console.log(`      ${value.code} = ${value.value}`);
  }
  for (const row of plan.rows) {
    const changes = row.values.map((value) => ({ code: value.code, now: heldAt(value.code, row.asOf), next: value.value }))
      .filter((item) => item.now != null && Math.abs(item.now - item.next) > 0.5);
    const fresh = row.values.filter((value) => heldAt(value.code, row.asOf) == null).map((value) => value.code);
    console.log(`   against the administrator's figures on file at ${row.asOf}: ${changes.length} would change, ${fresh.length} new`);
    for (const item of changes) console.log(`      changes ${item.code}: ${item.now} -> ${item.next}`);
    if (fresh.length) console.log(`      new: ${fresh.join(', ')}`);
  }
  console.log(`   positions: ${plan.positions.length}`);
  for (const position of plan.positions) console.log(`      ${position.code} ${position.assetClass} ${position.fairValue} lien ${position.security.lien} spread ${position.security.spreadBps} coupon ${position.security.couponPct} pik ${position.security.pik}`);
  console.log(`   problems: ${plan.problems.length ? plan.problems.join(' | ') : 'none'}`);
  if (breaks.length || plan.problems.length || plan.statements.some((s) => s.unmapped.length)) failed += 1;
}
console.log(failed ? `\n${failed} pack(s) need attention.` : '\nBoth packs read, tie and map with no problems.');
process.exitCode = failed ? 1 : 0;
