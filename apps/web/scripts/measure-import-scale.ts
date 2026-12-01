import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
import { resolve } from 'path';
import { createImportInstance, saveImportInstance, getImportRows, processImportInstance } from '../lib/feeds/import-instances';
import { promoteBatch, stageImportInstance } from '../lib/feeds/load-batches';
import { parseTabularFile } from '@tapestrai/mcp-server/src/feeds/parse-table';
import type { ColumnAssignment } from '@tapestrai/mcp-server/src/feeds/suggest';

/**
 * Measures the file import at volume, through the same steps a person takes:
 * upload and map, stage, promote; then the same file again with some values changed.
 * Every database call is counted and timed by table and method, per step.
 *
 * Writes synthetic records to a throwaway client (LOAD_TEST by default). Remove them by running
 * scripts/measure-import-scale-cleanup.sql until it reports none left (see that file).
 *
 *   npx tsx scripts/measure-import-scale.ts --sizes 1000,5000 --reload 1000,5000
 */

config({ path: resolve(__dirname, '../.env.local') });

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const CLIENT_CODE = arg('client', 'LOAD_TEST');
const SIZES = arg('sizes', '1000').split(',').map(Number).filter(Boolean);
const RELOAD = new Set(arg('reload', '').split(',').map(Number).filter(Boolean));

interface Call { count: number; ms: number }
const calls = new Map<string, Call>();
const countingFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method || 'GET').toUpperCase();
  const key = `${method} ${url.pathname.replace(/^\/rest\/v1\//, '')}`;
  const started = performance.now();
  try {
    const response = await fetch(input, init);
    if (!response.ok) {
      const body = await response.clone().text().catch(() => '');
      const ms = Math.round(performance.now() - started);
      console.log(`\n      FAILED ${response.status} after ${ms}ms: ${key}?${decodeURIComponent(url.search).slice(0, 400)}\n      ${body.slice(0, 300)}`);
    }
    return response;
  } finally {
    const entry = calls.get(key) || { count: 0, ms: 0 };
    entry.count += 1;
    entry.ms += performance.now() - started;
    calls.set(key, entry);
  }
};

const db: SupabaseClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: countingFetch },
});

interface StepReport { size: number; step: string; seconds: number; calls: number; callSeconds: number; top: string[]; note?: string }
const reports: StepReport[] = [];

async function step<T>(size: number, name: string, run: () => Promise<T>, note?: (value: T) => string): Promise<T> {
  calls.clear();
  const started = performance.now();
  process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${size} ${name} ... `);
  const value = await run();
  const seconds = (performance.now() - started) / 1000;
  const list = [...calls.entries()].sort((a, b) => b[1].ms - a[1].ms);
  const report: StepReport = {
    size,
    step: name,
    seconds: Math.round(seconds * 10) / 10,
    calls: list.reduce((sum, [, c]) => sum + c.count, 0),
    callSeconds: Math.round(list.reduce((sum, [, c]) => sum + c.ms, 0) / 100) / 10,
    top: list.slice(0, 6).map(([key, c]) => `${key} x${c.count} ${(c.ms / 1000).toFixed(1)}s`),
    note: note ? note(value) : undefined,
  };
  reports.push(report);
  console.log(`${report.seconds}s, ${report.calls} calls`);
  for (const line of report.top) console.log(`      ${line}`);
  if (report.note) console.log(`      ${report.note}`);
  return value;
}

const HEADERS = [
  'row type', 'valid from',
  'issuer code', 'issuer name', 'issuer country', 'issuer sector', 'issuer industry', 'issuer credit rating',
  'fund code', 'fund name', 'fund nav', 'fund nav currency', 'fund status', 'fund domicile',
  'security code', 'security name', 'security isin', 'security type', 'security currency', 'security price',
  'position', 'position type', 'quantity', 'position currency', 'cost basis', 'market value', 'unrealized gain loss', 'metric date',
];

/** A flat position file: one row per position, each naming its fund, security and issuer. */
function positionFile(size: number, asOf: string, bump: number): string {
  const funds = Math.max(5, Math.round(size / 100));
  const securities = Math.max(10, Math.round(size / 10));
  const issuers = Math.max(5, Math.round(size / 30));
  const quote = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const [y, m, d] = asOf.split('-');
  const usDate = `${Number(m)}/${Number(d)}/${y}`;
  // Each size and path has its own records, so a first load never finds records from another run.
  const LT = arg('prefix', `LT${size}${args.includes('--direct') ? 'D' : 'S'}`);
  const lines = [HEADERS.join(',')];
  for (let i = 0; i < size; i += 1) {
    const s = i % securities;
    const f = i % funds;
    const iss = s % issuers;
    const changed = bump > 0 && i % 10 === 0; // a reload moves one position in ten
    const qty = 1000 + (i % 977);
    const price = 100 + (s % 50) + (changed ? bump : 0);
    lines.push([
      'POSITION', usDate,
      `${LT}-ISS-${iss}`, `Load Test Issuer ${iss}`, 'US', 'Industrials', 'Machinery', 'BB',
      `${LT}-FND-${f}`, `Load Test Fund ${f}`, String(1_000_000 + f), 'USD', 'Active', 'US',
      `${LT}-SEC-${s}`, `Load Test Security ${s}`, `XS${String([...LT].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7)).padStart(3, '0')}${String(s).padStart(7, '0')}`, 'Term Loan', 'USD', String(price),
      `${LT}-POS-${i}`, 'Long', String(qty), 'USD', String(qty * 95), String(qty * price), String(qty * (price - 95)), usDate,
    ].map(quote).join(','));
  }
  return lines.join('\n');
}

function assignment(sourceColumn: string, role: ColumnAssignment['role'], domainCode: string | null, attributeCode: string | null = null, parentDomainCode: string | null = null): ColumnAssignment {
  return {
    sourceColumn, samples: [], role, domainCode, attributeCode, parentDomainCode,
    filterEquals: role === 'filter' ? 'POSITION' : null,
    transform: { kind: 'trim' },
    suggestion: { method: 'manual', confidence: 1, reason: 'load test' },
  };
}

/** The app's Position File map, as the column choices a person confirms on the Map screen. */
const MAPPINGS: ColumnAssignment[] = [
  assignment('row type', 'filter', null),
  assignment('valid from', 'as_of', null),
  assignment('issuer code', 'identity', 'ISSUER'),
  assignment('issuer name', 'name', 'ISSUER'),
  assignment('issuer country', 'attribute', 'ISSUER', 'COUNTRY'),
  assignment('issuer sector', 'attribute', 'ISSUER', 'SECTOR'),
  assignment('issuer industry', 'attribute', 'ISSUER', 'INDUSTRY'),
  assignment('issuer credit rating', 'attribute', 'ISSUER', 'CREDIT_RATING'),
  assignment('fund code', 'identity', 'FUND'),
  assignment('fund name', 'name', 'FUND'),
  assignment('fund nav', 'attribute', 'FUND', 'NAV'),
  assignment('fund nav currency', 'attribute', 'FUND', 'NAV_CURRENCY'),
  assignment('fund status', 'attribute', 'FUND', 'FUND_STATUS'),
  assignment('fund domicile', 'attribute', 'FUND', 'DOMICILE'),
  assignment('security code', 'identity', 'SECURITY'),
  assignment('security name', 'name', 'SECURITY'),
  assignment('security isin', 'attribute', 'SECURITY', 'ISIN'),
  assignment('security type', 'attribute', 'SECURITY', 'INSTRUMENT_TYPE'),
  assignment('security currency', 'attribute', 'SECURITY', 'CURRENCY'),
  assignment('security price', 'attribute', 'SECURITY', 'PRICE'),
  assignment('position', 'identity', 'POSITION'),
  assignment('position type', 'attribute', 'POSITION', 'POSITION_TYPE'),
  assignment('quantity', 'attribute', 'POSITION', 'SHARE_QUANTITY'),
  assignment('position currency', 'attribute', 'POSITION', 'POSITION_CURRENCY'),
  assignment('cost basis', 'attribute', 'POSITION', 'CARRYING_AMORTIZED_COST_AMOUNT'),
  assignment('market value', 'attribute', 'POSITION', 'TOTAL_FAIR_MARKET_VALUE_AMOUNT'),
  assignment('unrealized gain loss', 'attribute', 'POSITION', 'UNREALIZED_GAIN_LOSS'),
  assignment('metric date', 'attribute', 'POSITION', 'METRIC_DATE'),
];

async function testClient(): Promise<string> {
  const found = await db.schema('tenancy').from('clients').select('id').eq('client_code', CLIENT_CODE).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  if (found.data) return found.data.id as string;
  if (CLIENT_CODE !== 'LOAD_TEST') throw new Error(`Client ${CLIENT_CODE} not found; only LOAD_TEST is created by this script`);
  const made = await db.schema('tenancy').from('clients').insert({ client_code: CLIENT_CODE, client_name: 'Load test (synthetic, safe to delete)' }).select('id').single();
  if (made.error || !made.data) throw new Error(made.error?.message || 'Could not create the test client');
  return made.data.id as string;
}

async function importOnce(size: number, clientId: string, label: string, csv: string, asOf: string) {
  const bytes = Buffer.from(csv);
  console.log(`\n== ${size} rows, ${label} (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);
  const parsed = await step(size, `${label}: parse`, async () => parseTabularFile(`load-test-${size}.csv`, bytes), (t) => `${t.rows.length} rows`);
  if (parsed.rows.length !== size) throw new Error(`parsed ${parsed.rows.length} rows, expected ${size}`);
  const instance = await step(size, `${label}: upload and map`, () => createImportInstance(`load-test-${size}.csv`, 'text/csv', bytes, clientId, db));
  await step(size, `${label}: confirm map`, () => saveImportInstance(instance.id, MAPPINGS, asOf, clientId, db));
  await step(size, `${label}: page rows on screen`, () => getImportRows(instance.id, clientId, Math.floor(size / 2), 40, db));
  if (args.includes('--direct')) {
    // The worker's path for a scheduled feed: no staging or quality check, straight to live records.
    await step(size, `${label}: load directly`, () => processImportInstance(instance.id, clientId, MAPPINGS, asOf, db),
      (i) => `status ${i.status} ${JSON.stringify(i.runs?.[i.runs.length - 1] || {})}${i.errorMessage ? ` (${String(i.errorMessage).slice(0, 160)})` : ''}`);
    return;
  }
  const staged = await step(size, `${label}: stage`, () => stageImportInstance(instance.id, clientId, { columnMappings: MAPPINGS, asOfDate: asOf }, db),
    (o) => o.kind === 'staged' ? `records ${JSON.stringify(o.batch.records)} values ${JSON.stringify(o.batch.values)}` : `needs resolution: ${o.resolutions.length}`);
  if (staged.kind !== 'staged') throw new Error('staging asked for resolutions');
  const promoted = await step(size, `${label}: promote`, () => promoteBatch(staged.batch.id, clientId, { overrideReason: 'load test' }, db),
    (b) => `status ${b.status}${b.errorMessage ? ` (${b.errorMessage.slice(0, 160)})` : ''}`);
  if (promoted.status !== 'PROMOTED') console.log(`   promote did not succeed: ${promoted.status}`);
}

async function main() {
  const clientId = await testClient();
  const asOf = arg('as-of', '2026-09-30');
  for (const size of SIZES) {
    if (!args.includes('--reload-only')) await importOnce(size, clientId, 'first load', positionFile(size, asOf, 0), asOf);
    if (RELOAD.has(size)) await importOnce(size, clientId, 'reload', positionFile(size, asOf, Number(arg('bump', '3'))), asOf);
  }
  console.log('\nSUMMARY');
  for (const r of reports) console.log(JSON.stringify(r));
}

main().catch((error) => {
  console.error('\nFAILED:', error?.message || error);
  console.log('\nSUMMARY (partial)');
  for (const r of reports) console.log(JSON.stringify(r));
  process.exit(1);
});
