/**
 * Performance check against the hosted database. See docs/PERFORMANCE_TESTS.md.
 *
 *   npm run perf                  # compare with scripts/perf/baseline.json
 *   npm run perf -- --pending     # also apply this branch's unapplied migrations, measure before and after
 *   npm run perf -- --update      # write a new baseline (after an intended change)
 *   npm run perf -- --apply some.sql  # measure before and after a SQL file (a candidate change)
 *   --allow-locks                     # apply files that lock tables or views (blocks the app until the run ends)
 *   npm run perf -- --only entity_master_page,proforma_snapshot
 *   npm run perf -- --budgets     # also fail on every page over its load-time budget, not only new ones
 *
 * Reads DATABASE_URL from .env. Everything runs in one transaction that is
 * rolled back, so nothing is written, even with --pending.
 *
 * The measure is buffers touched (shared hit + read), not time. The hosted
 * database swings 5-10x in speed between runs; the buffers a query touches
 * depend on its plan and the data, not on load. Time is shown for reference.
 * A case fails when it touches more than the tolerance above its baseline.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Client } from 'pg';
import { PAGE_BUDGET, PAGES, measurePage, overBudget, type PageMeasure } from './pages';
import { CASES, currentKnowledge, fixturesStillValid, pickAccountingBook, pickAccountingPosition, pickFixtures, type Fixtures, type PerfCase } from './cases';

const ROOT = join(__dirname, '..', '..');
const BASELINE = join(__dirname, 'baseline.json');
const RUNS = 3;

interface Measure {
  blocks: number;
  temp: number;
  rows: number;
  ms: number;
  error?: string;
}

interface Baseline {
  recordedAt: string;
  fixtures: Fixtures;
  dataSize: { records: number; values: number; links: number };
  cases: Record<string, Measure>;
}

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const UPDATE = flag('update');
const PENDING = flag('pending');
const APPLY = option('apply');
const ALLOW_LOCKS = flag('allow-locks');
const STRICT_BUDGETS = flag('budgets');
/*
 * Statements that lock a table (or view) against the app's reads or writes
 * until the run's transaction ends. Replacing a function does not.
 */
const TABLE_LOCKS = /\b(CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX|ALTER\s+TABLE|DROP\s+TABLE|TRUNCATE|CLUSTER|CREATE\s+(OR\s+REPLACE\s+)?VIEW|DROP\s+VIEW|CREATE\s+POLICY|DROP\s+POLICY|ALTER\s+POLICY|CREATE\s+(OR\s+REPLACE\s+)?TRIGGER|DROP\s+TRIGGER)\b/i;
const ONLY = option('only')?.split(',').map((name) => name.trim());
// Fail above baseline x (1 + ratio), and only when the rise is more than SLACK blocks.
const RATIO = Number(option('tolerance') ?? 0.25);
const SLACK = 200;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function measure(db: Client, f: Fixtures, c: PerfCase): Promise<Measure> {
  await db.query('SAVEPOINT perf_case');
  try {
    if (c.signedIn) {
      const claims = JSON.stringify({ sub: f.userId, role: 'authenticated', aal: 'aal2' });
      await db.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [claims, f.userId]);
      await db.query('SET LOCAL ROLE authenticated');
    }
    if (c.asWorker) {
      await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.sub', '', true)`);
    }
    const params = c.params(f);
    // Warm the plan cache and the buffer cache once, then measure.
    await db.query(c.sql, params);
    const runs: Measure[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const { rows } = await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${c.sql}`, params);
      const out = rows[0]['QUERY PLAN'][0];
      const plan = out.Plan;
      runs.push({
        blocks: (plan['Shared Hit Blocks'] || 0) + (plan['Shared Read Blocks'] || 0),
        temp: (plan['Temp Read Blocks'] || 0) + (plan['Temp Written Blocks'] || 0),
        rows: plan['Actual Rows'] || 0,
        ms: out['Execution Time'] || 0,
      });
    }
    return {
      blocks: Math.min(...runs.map((run) => run.blocks)),
      temp: Math.min(...runs.map((run) => run.temp)),
      rows: runs[0].rows,
      ms: Math.round(median(runs.map((run) => run.ms))),
    };
  } catch (error) {
    return { blocks: 0, temp: 0, rows: 0, ms: 0, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await db.query('ROLLBACK TO SAVEPOINT perf_case');
    await db.query('RELEASE SAVEPOINT perf_case');
  }
}

/** Which accounting functions the database has, and whether their setup rows are seeded: checked each run, never saved. */
async function accountingPresence(db: Client): Promise<Pick<Fixtures, 'hasAccountingTransactions' | 'hasAccountingPeriods' | 'hasManualJournals' | 'hasFundBook' | 'hasStructure' | 'hasCapital' | 'hasFeesCarry' | 'hasOwnerAllocations' | 'hasCloseOrder' | 'hasConsolidation' | 'hasBookHoldings' | 'hasGlFeed' | 'hasAdminBalances' | 'hasPositionFigures' | 'hasAccountingWatch' | 'hasComplianceWatch' | 'hasKeptWarm' | 'hasLegsAlone' | 'hasListProperties' | 'hasCloMatrix' | 'hasDocumentAnalysis'>> {
  const { rows } = await db.query(`SELECT
      EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_transactions' AND pronamespace = 'public'::regnamespace) AS transactions,
      to_regprocedure('public.accounting_periods(uuid,text,integer)') IS NOT NULL AS periods,
      to_regprocedure('public.accounting_manual_journals(uuid,integer)') IS NOT NULL AS journals,
      to_regproc('public.accounting_admin_book') IS NOT NULL AS fundbook,
      to_regproc('public.accounting_structure') IS NOT NULL AS structure,
      to_regproc('public.accounting_capital') IS NOT NULL AS capital,
      to_regproc('public.accounting_fees_and_carry') IS NOT NULL AS feescarry,
      to_regproc('public.accounting_owner_allocations') IS NOT NULL AS ownerallocations,
      to_regprocedure('public.accounting_close_order(uuid,text,date)') IS NOT NULL AS closeorder,
      to_regproc('public.accounting_consolidation') IS NOT NULL AS consolidation,
      to_regprocedure('public.accounting_book_holdings()') IS NOT NULL AS bookholdings,
      to_regprocedure('public.accounting_gl_feed(uuid,text)') IS NOT NULL AS glfeed,
      to_regprocedure('public.accounting_admin_balances(uuid,date,text)') IS NOT NULL AS adminbalances,
      to_regclass('accounting.measures') IS NOT NULL AND COALESCE(to_regprocedure('accounting.write_position_figures(uuid,text,uuid[])'), to_regprocedure('accounting.write_position_figures(uuid,text)')) IS NOT NULL AS figures,
      to_regclass('accounting.watch_paths') IS NOT NULL AND to_regprocedure('public.job_run_accounting_watch()') IS NOT NULL AS watch,
      to_regclass('compliance.dirty_scopes') IS NOT NULL AND to_regprocedure('public.job_run_compliance_watch()') IS NOT NULL AS cwatch,
      to_regprocedure('public.job_run_kept_warm(integer,integer)') IS NOT NULL AS keptwarm,
      to_regproc('compliance.proforma_snapshot_alone') IS NOT NULL AS legsalone,
      to_regproc('metadata_register.list_property') IS NOT NULL AS listprops,
      to_regproc('compliance.clo_matrix') IS NOT NULL AS clomatrix,
      to_regprocedure('public.document_analysis_index(uuid,timestamptz)') IS NOT NULL AS docanalysis`);
  const has = rows[0] || {};
  // Seeded rows: without them the functions have nothing to do, which is not worth measuring.
  const seeded = async (table: string) => Boolean((await db.query(`SELECT EXISTS (SELECT 1 FROM ${table}) AS ok`)).rows[0]?.ok);
  return {
    hasAccountingTransactions: Boolean(has.transactions),
    hasAccountingPeriods: Boolean(has.periods),
    hasManualJournals: Boolean(has.journals),
    hasFundBook: Boolean(has.fundbook),
    hasStructure: Boolean(has.structure),
    hasCapital: Boolean(has.capital),
    hasFeesCarry: Boolean(has.feescarry),
    hasOwnerAllocations: Boolean(has.ownerallocations),
    hasCloseOrder: Boolean(has.closeorder),
    hasConsolidation: Boolean(has.consolidation),
    hasBookHoldings: Boolean(has.bookholdings),
    hasGlFeed: Boolean(has.glfeed),
    hasAdminBalances: Boolean(has.adminbalances),
    hasPositionFigures: Boolean(has.figures) && (await seeded('accounting.measures')),
    hasAccountingWatch: Boolean(has.watch) && (await seeded('accounting.watch_paths')),
    hasComplianceWatch: Boolean(has.cwatch),
    hasKeptWarm: Boolean(has.keptwarm),
    hasLegsAlone: Boolean(has.legsalone),
    hasListProperties: Boolean(has.listprops),
    hasCloMatrix: Boolean(has.clomatrix),
    hasDocumentAnalysis: Boolean(has.docanalysis),
  };
}

async function measureAll(db: Client, f: Fixtures, cases: PerfCase[], label: string): Promise<Record<string, Measure>> {
  const out: Record<string, Measure> = {};
  for (const c of cases) {
    if (c.needs && !c.needs(f)) continue;
    process.stdout.write(`  ${label} ${c.name} ...`);
    out[c.name] = await measure(db, f, c);
    process.stdout.write(out[c.name].error ? ` error\n` : ` ${out[c.name].blocks} blocks, ${out[c.name].ms} ms\n`);
  }
  return out;
}

/** Migrations this branch adds or changes that the hosted database has not recorded. */
async function pendingMigrations(db: Client): Promise<string[]> {
  let base = 'origin/master';
  try {
    base = execSync('git merge-base origin/master HEAD', { cwd: ROOT }).toString().trim();
  } catch {
    // no remote: compare with the working tree's master
  }
  const changed = execSync(`git diff --name-only --diff-filter=AM ${base} -- supabase/migrations`, { cwd: ROOT })
    .toString().split('\n').map((line) => line.trim()).filter((line) => line.endsWith('.sql'));
  const untracked = execSync('git ls-files --others --exclude-standard -- supabase/migrations', { cwd: ROOT })
    .toString().split('\n').map((line) => line.trim()).filter((line) => line.endsWith('.sql'));
  const files = [...new Set([...changed, ...untracked])].sort();
  if (!files.length) return [];
  const { rows } = await db.query(`SELECT version FROM supabase_migrations.schema_migrations`);
  const applied = new Set(rows.map((row) => String(row.version)));
  return files.filter((file) => !applied.has(file.split('/').pop()!.split('_')[0]));
}

function verdict(now: Measure, was: Measure | undefined): { failed: boolean; note: string } {
  if (now.error) return { failed: true, note: `error: ${now.error}` };
  if (!was || was.error) return { failed: false, note: 'new (no baseline)' };
  const limit = Math.max(was.blocks * (1 + RATIO), was.blocks + SLACK);
  const change = was.blocks ? Math.round(((now.blocks - was.blocks) / was.blocks) * 100) : 0;
  const rows = now.rows !== was.rows ? ` rows ${was.rows}->${now.rows}` : '';
  if (now.blocks > limit) return { failed: true, note: `SLOWER +${change}%${rows}` };
  if (now.temp > Math.max(was.temp * 2, 1000)) return { failed: true, note: `spills to disk (${was.temp}->${now.temp} temp blocks)` };
  return { failed: false, note: `${change >= 0 ? '+' : ''}${change}%${rows}` };
}

function table(rows: string[][]) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  for (const row of rows) console.log('  ' + row.map((cell, i) => (i === 0 || i === row.length - 1 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  '));
}

/**
 * Each page's first view, summed from its cases (pages.ts), against the budget.
 * A page that goes over its budget fails: over now and within it at the baseline,
 * or (with --pending or --apply) over after the branch's change and within it before.
 * A page already over at the baseline is listed, and fails only with --budgets.
 */
function pageBudgets(now: Record<string, Measure>, after: Record<string, Measure> | null, was: Record<string, Measure> | undefined): boolean {
  const pages = PAGES.filter((page) => page.cases.some((name) => now[name] || after?.[name]));
  if (!pages.length) return false;
  const fmt = (m: PageMeasure) => `${m.blocks}`;
  const rows: string[][] = [['page', 'baseline', 'now', ...(after ? ['after'] : []), 'ms', 'budget']];
  let failed = false;
  const over: string[] = [];
  for (const page of pages) {
    const m = measurePage(page, now);
    const a = after ? measurePage(page, { ...now, ...after }) : null;
    const b = was ? measurePage(page, was) : null;
    const shown = a ?? m;
    const out = overBudget(shown);
    let note = out.blocks ? `OVER (${Math.round(shown.blocks / 1000)}k blocks)` : out.ms ? `over on time only (${shown.ms} ms)` : 'within';
    if (out.blocks) {
      const before = a ? m : b;
      const newly = !before || before.missing.length > 0 ? false : !overBudget(before).blocks;
      if (newly) {
        failed = true;
        note += a ? ': the change takes it over' : ': newly over';
      } else if (STRICT_BUDGETS) {
        failed = true;
      }
      over.push(page.label);
    }
    if (shown.missing.length) note += `; not measured: ${shown.missing.join(', ')}`;
    rows.push([`${page.label} (${page.path})`, b ? fmt(b) : '-', fmt(m), ...(a ? [fmt(a)] : []), String(shown.ms), note]);
  }
  console.log(`\nPage budgets: the first view's calls together, at most ${PAGE_BUDGET.blocks} blocks and ${PAGE_BUDGET.ms} ms (scripts/perf/pages.ts).`);
  table(rows);
  if (over.length) console.log(`  ${over.length} page(s) over budget: ${over.join(', ')}.${STRICT_BUDGETS ? '' : ' Already over at the baseline, so not failed; --budgets fails them.'}`);
  return failed;
}

async function main() {
  config({ path: join(ROOT, '.env') });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (the repo .env has it).');
  const db = new Client({ connectionString: url, ssl: url.includes('localhost') ? undefined : { rejectUnauthorized: false } });
  await db.connect();
  const baseline: Baseline | null = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
  const cases = CASES.filter((c) => !ONLY || ONLY.includes(c.name));
  let failed = false;
  try {
    await db.query('BEGIN');
    await db.query(`SET LOCAL statement_timeout = '120s'`);
    // Applying a pending migration must not queue behind (or hold up) the app's writes for long.
    await db.query(`SET LOCAL lock_timeout = '3s'`);

    let fixtures = baseline?.fixtures;
    if (!fixtures || !fixtures.pageAttributeIds || !(await fixturesStillValid(db, fixtures)) || (UPDATE && flag('repick'))) {
      if (fixtures) console.log('Saved inputs no longer exist; picking new ones.');
      fixtures = await pickFixtures(db);
    } else if (fixtures.cloFundId === undefined) {
      // Saved before the CLO case existed: pick only that input.
      fixtures = { ...fixtures, cloFundId: (await pickFixtures(db)).cloFundId ?? null };
    }
    if (fixtures.accountingBook === undefined) {
      // Saved before the Accounting cases existed: pick only that input.
      fixtures = { ...fixtures, accountingBook: await pickAccountingBook(db, fixtures.clientId) };
    } else if (fixtures.accountingBook && fixtures.accountingBook.positionId === undefined) {
      // Saved before the position case existed: pick only that input.
      fixtures = { ...fixtures, accountingBook: { ...fixtures.accountingBook, positionId: await pickAccountingPosition(db, fixtures.accountingBook.id, fixtures.accountingBook.basis) } };
    }
    // The records are the saved picks; the Knowledge date is this run's.
    fixtures = { ...fixtures, knowledge: currentKnowledge() };
    fixtures = { ...fixtures, ...(await accountingPresence(db)) };
    const size = (await db.query(`SELECT
        (SELECT count(*) FROM entity_instances.master_entities WHERE client_id = $1::uuid)::int AS records,
        (SELECT count(*) FROM golden_master.entity_attribute_values)::int AS values,
        (SELECT count(*) FROM entity_instances.entity_relationships)::int AS links`, [fixtures.clientId])).rows[0];
    console.log(`Hosted database: ${size.records} records in the measured client, ${size.values} values, ${size.links} links.`);
    if (baseline) {
      const was = baseline.dataSize;
      console.log(`Baseline (${baseline.recordedAt.slice(0, 10)}): ${was.records} records, ${was.values} values, ${was.links} links.`);
    }

    const now = await measureAll(db, fixtures, cases, 'now');
    let after: Record<string, Measure> | null = null;
    if (PENDING || APPLY) {
      const files = [...(PENDING ? await pendingMigrations(db) : []), ...(APPLY ? [APPLY] : [])];
      const read = (file: string) => readFileSync(existsSync(file) ? file : join(ROOT, file), 'utf8');
      // Strip comments before looking, so a sentence about an index is not a lock.
      const locking = files.filter((file) => TABLE_LOCKS.test(read(file).replace(/--[^\n]*/g, '')));
      if (!files.length) {
        console.log('No unapplied migrations on this branch.');
      } else if (locking.length && !ALLOW_LOCKS) {
        console.log(`Not measuring before and after: these lock tables or views the app reads until the run ends:`);
        for (const file of locking) console.log(`  ${file}`);
        console.log('Measure them with --allow-locks and --only <the cases they touch>, at a quiet moment.');
      } else {
        console.log(`Applying ${files.length} file(s) inside the transaction (rolled back at the end):`);
        for (const file of files) {
          console.log(`  ${file}`);
          await db.query(read(file));
        }
        after = await measureAll(db, { ...fixtures, ...(await accountingPresence(db)) }, cases, 'after');
      }
    }

    console.log('');
    const rows: string[][] = [['case', 'baseline', 'now', ...(after ? ['after'] : []), 'ms', 'result']];
    for (const c of cases) {
      const m = now[c.name];
      if (!m) {
        const added = after?.[c.name];
        if (added) {
          // Only the branch's migrations give it something to measure: shown, judged against nothing.
          failed = failed || !!added.error;
          rows.push([c.name, '-', '-', String(added.blocks), String(added.ms), added.error ? `error: ${added.error}` : 'new with the migrations']);
          continue;
        }
        rows.push([c.name, '-', '-', ...(after ? ['-'] : []), '-', 'skipped: nothing to measure']);
        continue;
      }
      const was = UPDATE ? undefined : baseline?.cases[c.name];
      let { failed: bad, note } = verdict(m, was);
      if (after?.[c.name]) {
        // The branch's change, judged against this run's own figures: same data, same moment.
        const judged = verdict(after[c.name], m);
        bad = bad || judged.failed;
        note = `${note}; migration ${judged.note}`;
      }
      if (UPDATE && !m.error) {
        bad = false;
        note = 'recorded';
      }
      failed = failed || bad;
      rows.push([c.name, was ? String(was.blocks) : '-', String(m.blocks), ...(after ? [String(after[c.name]?.blocks ?? '-')] : []), String((after?.[c.name] ?? m).ms), note]);
    }
    table(rows);

    failed = pageBudgets(now, after, baseline?.cases) || failed;

    if (UPDATE) {
      const errors = Object.entries(now).filter(([, m]) => m.error);
      if (errors.length) {
        console.log(`\nNot recording a baseline: ${errors.map(([name]) => name).join(', ')} failed.`);
        failed = true;
      } else {
        const next: Baseline = {
          recordedAt: new Date().toISOString(),
          fixtures,
          dataSize: size,
          cases: { ...(baseline?.cases ?? {}), ...now },
        };
        writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
        console.log(`\nBaseline written to scripts/perf/baseline.json.`);
      }
    }
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
  if (failed) {
    console.log(`\nPerformance check FAILED (tolerance +${Math.round(RATIO * 100)}% buffers). If the rise is intended, run npm run perf -- --update and commit the baseline.`);
    process.exit(1);
  }
  console.log('\nPerformance check passed.');
}

main().catch((error) => {
  console.error(`Performance check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
