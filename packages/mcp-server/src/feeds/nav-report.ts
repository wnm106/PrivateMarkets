/**
 * A filed report (a 10-Q, a 10-K, an annual report) onto a fund's NAV statement.
 *
 * Load data stores the report as tables, one per statement and schedule
 * (financial-report.ts). This reads them back, maps them onto the NAV chart and
 * the fund's positions (nav-report-map.ts), and loads them through the same
 * loader as any file: the statement as of the period end and the comparative
 * date, the flows for the span between them, the date it compares with and the
 * report's checks of itself on the statement, and one position per investment
 * in the schedule, dated with the schedule. Everything is the administrator's
 * figure (FUND_ADMIN) and the whole load is one batch, so it can be reverted.
 *
 * The fund is the one the run was given, or else the fund whose name or alias
 * is the reporting entity's name, exactly. It is never guessed: no match, or
 * more than one, is a hold for a person. So are a report that does not add up,
 * a line with nowhere to go, a trial load that refuses records, and a report
 * that would change figures already on file. A held report loads only once a
 * person has confirmed it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  extractPdfFragments,
  readFinancialReport,
  reportFromTables,
  reportTables,
  REPORT_SCHEDULE_TABLE,
  REPORT_TABLE,
  type FinancialReport,
} from '@tapestrai/graphql/src/lib/import-intake';
import { chartFromAttributes, planNavReport, type NavReportPlan } from '@tapestrai/graphql/src/lib/nav-report-map';
import { assertLocalSupabase, executeParsedFeed, localSupabase, type LoadRecorder } from './feed-loader';
import type { MatchRule } from '@tapestrai/graphql/src/lib/entity-resolution/match';
import { describeSuggestion, resolveRecord, rulesForDomain, type MatchSuggestion, type RecordCandidate } from '@tapestrai/graphql/src/lib/entity-resolution/resolve';
import { loadMatchRules } from './match-rules';
import { finishDirectBatch, openDirectBatch, resultDigest, writeJournal, type JournalEntry } from './load-batch-store';
import type { CellLocation, FeedLoadResult, FeedMap, PageSize, ParsedTable } from './types';
import { STORED_FILE_COLUMNS, importFileBytes, saveImportRows } from './import-file-store';
import {
  investorKey, mergeReading, partsRead, readNavPack, READ_PARTS,
  type PackFigure, type PackReading,
} from '@tapestrai/graphql/src/lib/nav-pack-reader';
import { PACK_COMPONENTS, type PackComponentKey } from '@tapestrai/graphql/src/lib/nav-pack';
import { DOCUMENT_BUCKET } from '@tapestrai/graphql/src/lib/document-content';

export const ADMIN_SOURCE = 'FUND_ADMIN';
const STATEMENT_DOMAIN = 'NAV_STATEMENT';

interface StoredTable {
  id: string;
  name: string;
  headers: string[];
  rows: Record<string, string>[];
  locations?: (CellLocation | null)[][];
  pages?: PageSize[];
}

interface InstanceRow {
  id: string;
  file_name: string;
  status: string;
  tables: StoredTable[] | null;
  file_path: string | null;
  rows_stored: boolean | null;
  intake_method: string | null;
  runs: unknown[] | null;
}

interface FundRow {
  id: string;
  entity_code: string;
  entity_name: string;
}

function db(client?: SupabaseClient): SupabaseClient {
  const found = client || localSupabase();
  assertLocalSupabase(found);
  return found;
}

async function instanceOf(database: SupabaseClient, id: string, clientId: string): Promise<InstanceRow> {
  const row = await database
    .schema('entity_instances')
    .from('import_instances')
    .select(`id, file_name, status, tables, intake_method, runs, ${STORED_FILE_COLUMNS}`)
    .eq('id', id)
    .eq('client_id', clientId)
    .single();
  if (row.error || !row.data) throw new Error(row.error?.message || 'That file is not stored for this client.');
  return row.data as InstanceRow;
}

/**
 * The report in a stored file. A file stored before the report reader existed
 * is read again from its bytes, and its tables are saved so Load data shows them.
 */
export async function reportOfFile(database: SupabaseClient, instance: InstanceRow, clientId: string, save = false): Promise<FinancialReport> {
  const stored = Array.isArray(instance.tables) ? instance.tables : [];
  const fromTables = stored.length ? reportFromTables(stored) : null;
  if (fromTables) return fromTables;
  const bytes = await importFileBytes(database, instance);
  if (!bytes) throw new Error(`${instance.file_name} has no stored bytes to read again.`);
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error(`${instance.file_name} is not a PDF, so it cannot be read as a filed report.`);
  const pages = await extractPdfFragments(new Uint8Array(bytes));
  const report = readFinancialReport(pages);
  if (!report) {
    throw new Error(`${instance.file_name} was not read as a financial report: no balance sheet and second primary statement were found by their titles. A scan needs a text layer first.`);
  }
  if (!save) return report;
  const tables = reportTables(report, pages.map((page) => ({ page: page.page, width: page.width, height: page.height })));
  const selected = tables.find((table) => table.id.startsWith(REPORT_SCHEDULE_TABLE)) ?? tables[0];
  await saveImportRows(database, clientId, instance.id, selected.rows);
  const saved = await database.schema('entity_instances').from('import_instances').update({
    tables,
    table_id: selected.id,
    headers: selected.headers,
    row_count: selected.rows.length,
    intake_method: 'financial_report',
  }).eq('id', instance.id).eq('client_id', clientId);
  if (saved.error) throw new Error(saved.error.message);
  return report;
}

export interface FundChoice {
  id: string;
  code: string;
  name: string;
}

export interface FundResolution {
  fund: FundRow | null;
  /** How the fund was found: given to the run or chosen by a person, the run's selection, or the report's own name. */
  matchedBy: 'chosen' | 'selection' | 'report' | null;
  /** When found from the report's name: by the name, an alias, or a scored name, and how close (0 to 100). */
  nameMatch?: { by: 'name' | 'alias' | 'fuzzy'; confidence: number; matchedOn: string } | null;
  note: string;
  /** The client's funds, closest to the report's name first, for a person to choose from. */
  choices: FundChoice[];
  /** Funds whose name is close to the report's, with how close. Accepting one adds the report's name as its alias. */
  suggestions?: MatchSuggestion[];
}

/** A name as it is compared: lower case, "&" as "and", no punctuation. */
export function comparableName(text: string): string {
  return text.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function overlap(left: string, right: string): number {
  const a = new Set(comparableName(left).split(' ').filter(Boolean));
  const b = new Set(comparableName(right).split(' ').filter(Boolean));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

/**
 * The fund a report is for. A fund given to the run wins, then the run's
 * selection, then a fund whose name or alias is the report's entity name
 * (legal suffixes such as "L.P." ignored), then a close name scored by the
 * match rules that list funds: matched on its own at the rule's auto score,
 * otherwise offered first among the choices with how close it is.
 */
export async function resolveFund(
  database: SupabaseClient,
  clientId: string,
  input: { fundId?: string | null; entityIds?: string[] | null },
  report: FinancialReport,
): Promise<FundResolution> {
  const { data, error } = await database
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name')
    .eq('client_id', clientId)
    .eq('domain_code', 'FUND')
    .eq('is_active', true);
  if (error) throw new Error(error.message);
  const funds = (data || []) as FundRow[];
  const name = report.entityName || '';
  const choices = [...funds]
    .sort((left, right) => overlap(right.entity_name, name) - overlap(left.entity_name, name) || left.entity_name.localeCompare(right.entity_name))
    .slice(0, 25)
    .map((fund) => ({ id: fund.id, code: fund.entity_code, name: fund.entity_name }));
  const given = String(input.fundId || '').trim();
  if (given) {
    return { fund: await fundOf(database, clientId, given), matchedBy: 'chosen', note: 'The fund was given to the run.', choices };
  }
  const selected = (input.entityIds || []).map((id) => funds.find((fund) => fund.id === id)).find(Boolean);
  if (selected) return { fund: selected, matchedBy: 'selection', note: 'The fund the run was started on.', choices };
  if (!name) return { fund: null, matchedBy: null, note: 'The report does not name the entity it is for, so a person chooses the fund.', choices };
  const aliases = funds.length
    ? await database.schema('entity_instances').from('entity_aliases').select('entity_id, alias_label').eq('is_active', true).in('entity_id', funds.map((fund) => fund.id))
    : { data: [], error: null };
  if (aliases.error) throw new Error(aliases.error.message);
  const aliasesOf = new Map<string, string[]>();
  for (const row of aliases.data || []) {
    const label = String(row.alias_label || '').trim();
    if (label) aliasesOf.set(row.entity_id as string, [...(aliasesOf.get(row.entity_id as string) || []), label]);
  }
  const candidates: RecordCandidate[] = funds.map((fund) => ({ id: fund.id, code: fund.entity_code, name: fund.entity_name, aliases: aliasesOf.get(fund.id) || [] }));
  const rules = rulesForDomain(await loadMatchRules(database), 'FUND');
  // The report names the fund; it is not its code or id, so only names, aliases and scored names count.
  const result = resolveRecord({ text: name }, candidates.map((candidate) => ({ ...candidate, code: null })), rules);
  const fundById = new Map(funds.map((fund) => [fund.id, fund]));
  if (result.kind === 'match' && (result.matchedBy === 'name' || result.matchedBy === 'alias' || result.matchedBy === 'fuzzy')) {
    const fund = fundById.get(result.id)!;
    const how = result.matchedBy === 'name' ? '' : result.matchedBy === 'alias' ? ` by its alias "${result.matchedOn}"` : ` by a close name (${Math.round(result.confidence)}% to "${result.matchedOn}")`;
    return {
      fund, matchedBy: 'report', nameMatch: { by: result.matchedBy, confidence: result.confidence, matchedOn: result.matchedOn },
      note: `The report is for ${name}, which is ${fund.entity_name} (${fund.entity_code})${how}.`, choices,
    };
  }
  if (result.kind === 'ambiguous') {
    const matches = result.ids.map((id) => fundById.get(id)!).filter(Boolean);
    return { fund: null, matchedBy: null, note: `${matches.length} funds are named ${name}: ${matches.map((fund) => fund.entity_code).join(', ')}. A person chooses which.`, choices: [...matches.map((fund) => ({ id: fund.id, code: fund.entity_code, name: fund.entity_name })), ...choices.filter((choice) => !matches.some((fund) => fund.id === choice.id))] };
  }
  if (result.kind === 'suggest') {
    const near = result.suggestions.map((suggestion) => fundById.get(suggestion.id)).filter((fund): fund is FundRow => Boolean(fund));
    return {
      fund: null, matchedBy: null, suggestions: result.suggestions,
      note: `No fund is named ${name}. Closest: ${result.suggestions.map(describeSuggestion).join('; ')}. A person chooses the fund; accepting one adds the report's name as its alias, so the next report finds it.`,
      choices: [...near.map((fund) => ({ id: fund.id, code: fund.entity_code, name: fund.entity_name })), ...choices.filter((choice) => !near.some((fund) => fund.id === choice.id))],
    };
  }
  return { fund: null, matchedBy: null, note: `No fund is named ${name}. A person chooses the fund, or adds the name as an alias of it so the next report finds it.`, choices };
}

/** A link known now and in force at the date. */
function linkOpen(row: { valid_to?: string | null; system_to?: string | null }, date: string | null): boolean {
  if (row.system_to && !String(row.system_to).startsWith('9999')) return false;
  if (!date || !row.valid_to) return true;
  return String(row.valid_to).slice(0, 10) >= date;
}

/** A schedule row and the fund's position it was matched to, or the positions it is close to. */
export interface SchedulePositionMatch {
  row: number;
  company: string;
  /** The code the load writes the row to: the matched position's, or a new one. */
  code: string;
  matched: { id: string; code: string; name: string; by: 'name' | 'alias' | 'fuzzy'; confidence: number; matchedOn: string } | null;
  /** Positions it is close to, for a person to accept. Accepting one adds the company's wording as an alias of that position. */
  suggestions: MatchSuggestion[];
  /** Why it was not matched though something holds its name: two of the fund's positions, or two rows, share it. */
  note: string | null;
}

/**
 * Each schedule row against the fund's positions already on file, so a report updates the positions it shows
 * rather than adding them again under new codes. A row's company is compared with each position's name, its
 * security's and its issuer's names, and their aliases: exactly, then scored by the match rules that list
 * issuers. A row takes a position only when that position is the only one of the fund's to match it and no other
 * row takes it too; tranches of one company are left as new positions and say so. The matched position keeps
 * its own code, name, security and issuer.
 */
export async function matchSchedulePositions(database: SupabaseClient, clientId: string, fund: FundRow, plan: NavReportPlan, rules: MatchRule[]): Promise<SchedulePositionMatch[]> {
  if (!plan.positions.length) return [];
  const linked = async (code: string, ids: string[], from: 'parent' | 'child') => {
    const out: Array<{ from: string; to: string }> = [];
    for (let offset = 0; offset < ids.length; offset += 150) {
      const column = from === 'parent' ? 'parent_entity_id' : 'child_entity_id';
      const other = from === 'parent' ? 'child_entity_id' : 'parent_entity_id';
      const found = await database.schema('entity_instances').from('entity_relationships')
        .select('parent_entity_id, child_entity_id, valid_to, system_to').eq('relationship_code', code).in(column, ids.slice(offset, offset + 150));
      if (found.error) throw new Error(found.error.message);
      for (const row of (found.data || []).filter((item) => linkOpen(item, plan.periodEnd))) out.push({ from: row[column] as string, to: row[other] as string });
    }
    return out;
  };
  // Links can run either way round (a fund as parent or as child of POSITION_FUND), so both are read.
  const both = async (code: string, ids: string[]) => [...await linked(code, ids, 'parent'), ...await linked(code, ids, 'child')];
  const records = async (ids: string[]) => {
    const out = new Map<string, { id: string; code: string; name: string; domain: string }>();
    for (let offset = 0; offset < ids.length; offset += 150) {
      const found = await database.schema('entity_instances').from('master_entities')
        .select('id, entity_code, entity_name, domain_code, is_active').eq('client_id', clientId).in('id', ids.slice(offset, offset + 150));
      if (found.error) throw new Error(found.error.message);
      for (const row of found.data || []) if (row.is_active !== false) out.set(row.id, { id: row.id, code: row.entity_code, name: row.entity_name || '', domain: row.domain_code });
    }
    return out;
  };
  const positionIds = [...new Set((await both('POSITION_FUND', [fund.id])).map((link) => link.to))];
  const positions = [...(await records(positionIds)).values()].filter((row) => row.domain === 'POSITION');
  if (!positions.length) return plan.positions.map((position, row) => ({ row, company: position.company, code: position.code, matched: null, suggestions: [], note: null }));
  const securityOf = new Map((await both('POSITION_SECURITY', positions.map((row) => row.id))).map((link) => [link.from, link.to]));
  const securities = await records([...new Set(securityOf.values())]);
  const issuerOf = new Map((await both('SECURITY_ISSUER', [...securities.keys()])).map((link) => [link.from, link.to]));
  const issuers = await records([...new Set(issuerOf.values())]);
  const aliasIds = [...positions.map((row) => row.id), ...securities.keys(), ...issuers.keys()];
  const aliasesOf = new Map<string, string[]>();
  for (let offset = 0; offset < aliasIds.length; offset += 150) {
    const found = await database.schema('entity_instances').from('entity_aliases').select('entity_id, alias_label').eq('is_active', true).in('entity_id', aliasIds.slice(offset, offset + 150));
    if (found.error) throw new Error(found.error.message);
    for (const row of found.data || []) aliasesOf.set(row.entity_id, [...(aliasesOf.get(row.entity_id) || []), String(row.alias_label || '')].filter(Boolean));
  }
  const candidates: RecordCandidate[] = positions.map((position) => {
    const security = securities.get(securityOf.get(position.id) || '');
    const issuer = security ? issuers.get(issuerOf.get(security.id) || '') : undefined;
    const names = [security?.name, issuer?.name, ...(aliasesOf.get(position.id) || []), ...(security ? aliasesOf.get(security.id) || [] : []), ...(issuer ? aliasesOf.get(issuer.id) || [] : [])];
    return { id: position.id, code: null, name: position.name, aliases: names.filter((name): name is string => Boolean(name)) };
  });
  const issuerRules = rulesForDomain(rules, 'ISSUER');
  const results = plan.positions.map((position) => resolveRecord({ text: position.company }, candidates, issuerRules));
  // A position two rows would take is taken by neither: the rows are tranches the fund's book holds as one.
  const takers = new Map<string, number>();
  for (const result of results) if (result.kind === 'match') takers.set(result.id, (takers.get(result.id) || 0) + 1);
  const byId = new Map(positions.map((position) => [position.id, position]));
  return plan.positions.map((position, row) => {
    const result = results[row];
    const base = { row, company: position.company, code: position.code, matched: null, suggestions: [] as MatchSuggestion[], note: null as string | null };
    if (result.kind === 'ambiguous') return { ...base, note: `${result.ids.length} of the fund's positions are ${position.company} (${result.ids.map((id) => byId.get(id)?.code).filter(Boolean).join(', ')}), so the row loads as a new position.` };
    if (result.kind === 'suggest') return { ...base, suggestions: result.suggestions };
    if (result.kind !== 'match' || !['name', 'alias', 'fuzzy'].includes(result.matchedBy)) return base;
    const held = byId.get(result.id)!;
    if ((takers.get(result.id) || 0) > 1) return { ...base, note: `More than one row of the schedule is ${position.company}, and the fund holds it as one position (${held.code}), so each row loads as a new position.` };
    return { ...base, code: held.code, matched: { id: held.id, code: held.code, name: held.name, by: result.matchedBy as 'name' | 'alias' | 'fuzzy', confidence: result.confidence, matchedOn: result.matchedOn } };
  });
}

/** Points each matched row of the plan at the position on file: its code, name, security and issuer. */
async function applyScheduleMatches(database: SupabaseClient, clientId: string, plan: NavReportPlan, matches: SchedulePositionMatch[]): Promise<void> {
  const matched = matches.filter((match) => match.matched);
  if (!matched.length) return;
  for (const match of matched) {
    const position = plan.positions[match.row];
    position.code = match.matched!.code;
    position.name = match.matched!.name;
  }
  // The matched position's security and issuer, so the load does not relink it to new ones.
  const ids = matched.map((match) => match.matched!.id);
  const pick = async (code: string, from: string[]) => {
    const out = new Map<string, string>();
    for (const [column, other] of [['parent_entity_id', 'child_entity_id'], ['child_entity_id', 'parent_entity_id']] as const) {
      const found = await database.schema('entity_instances').from('entity_relationships').select('parent_entity_id, child_entity_id, valid_to, system_to')
        .eq('relationship_code', code).in(column, from);
      if (found.error) throw new Error(found.error.message);
      for (const row of (found.data || []).filter((item) => linkOpen(item, plan.periodEnd))) if (!out.has(row[column])) out.set(row[column], row[other]);
    }
    return out;
  };
  const securityOf = await pick('POSITION_SECURITY', ids);
  const issuerOf = securityOf.size ? await pick('SECURITY_ISSUER', [...securityOf.values()]) : new Map<string, string>();
  const wanted = [...new Set([...securityOf.values(), ...issuerOf.values()])];
  const found = wanted.length
    ? await database.schema('entity_instances').from('master_entities').select('id, entity_code, entity_name').eq('client_id', clientId).in('id', wanted)
    : { data: [], error: null };
  if (found.error) throw new Error(found.error.message);
  const record = new Map((found.data || []).map((row) => [row.id as string, row as { id: string; entity_code: string; entity_name: string }]));
  for (const match of matched) {
    const position = plan.positions[match.row];
    const security = record.get(securityOf.get(match.matched!.id) || '');
    const issuer = security ? record.get(issuerOf.get(security.id) || '') : undefined;
    if (security) position.security = { ...position.security, code: security.entity_code, name: security.entity_name };
    if (issuer) position.security = { ...position.security, issuerCode: issuer.entity_code, issuerName: issuer.entity_name };
  }
}

async function fundOf(database: SupabaseClient, clientId: string, ref: string): Promise<FundRow> {
  const value = ref.trim();
  if (!value) throw new Error('Choose the fund the report is for.');
  const lookup = /^[0-9a-f-]{36}$/i.test(value) ? 'id' : 'entity_code';
  const { data, error } = await database
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code, client_id')
    .eq(lookup, value)
    .eq('client_id', clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.domain_code !== 'FUND') throw new Error(`${value} is not a fund of this client.`);
  return data as FundRow;
}

/** The fund's NAV statement record, or the code and name a new one gets. */
async function statementOf(database: SupabaseClient, fund: FundRow): Promise<{ code: string; name: string; exists: boolean }> {
  const rels = await database
    .schema('entity_instances')
    .from('entity_relationships')
    .select('parent_entity_id')
    .eq('relationship_code', 'STATEMENT_FUND')
    .eq('child_entity_id', fund.id);
  if (rels.error) throw new Error(rels.error.message);
  const ids = (rels.data || []).map((row) => row.parent_entity_id as string);
  if (ids.length) {
    const found = await database
      .schema('entity_instances')
      .from('master_entities')
      .select('entity_code, entity_name, domain_code, is_active')
      .in('id', ids);
    if (found.error) throw new Error(found.error.message);
    const statement = (found.data || []).find((row) => row.domain_code === STATEMENT_DOMAIN && row.is_active !== false);
    if (statement) return { code: statement.entity_code, name: statement.entity_name, exists: true };
  }
  return { code: `${fund.entity_code}-STMT`, name: `${fund.entity_name} NAV statement`, exists: false };
}

async function chartOf(database: SupabaseClient) {
  const { data, error } = await database
    .schema('metadata_register')
    .from('attribute_register')
    .select('attribute_code, attribute_name, display_group, validation_rules')
    .eq('domain_code', STATEMENT_DOMAIN);
  if (error) throw new Error(error.message);
  const chart = chartFromAttributes(data || []);
  if (!chart.some((line) => line.rules.length > 0)) {
    throw new Error('The NAV chart has no report wording on it yet. Apply supabase/migrations/20261122100000_nav_report_chart.sql.');
  }
  return chart;
}

/* ----------------------------------------------------------------- tables */

const COL = {
  statementCode: 'Statement code',
  statementName: 'Statement name',
  fund: 'Fund code',
  asOf: 'As of',
  periodEnd: 'Period end',
  comparative: 'Comparative date',
  received: 'Received',
  label: 'Period label',
  checks: 'Report checks',
  notes: 'Notes included',
  packParts: 'Pack parts read',
  feeCalculated: 'Fee worked out',
  feeAdjustment: 'Fee adjustment',
  feeAdjustmentLabel: 'Fee adjustment wording',
  feeDayCount: 'Fee day count',
  feeDays: 'Fee days',
  gpCarry: 'GP carry on the waterfall',
  subsequentCall: 'Call after the period',
  subsequentDistribution: 'Distribution after the period',
  positionCode: 'Position code',
  positionName: 'Position name',
  assetClass: 'Asset class',
  par: 'Par amount',
  cost: 'Cost',
  fairValue: 'Fair value',
  coupon: 'Coupon',
  currency: 'Currency',
  snapshot: 'Schedule date',
  issuerCode: 'Issuer code',
  issuerName: 'Issuer',
  securityCode: 'Security code',
  securityName: 'Security',
  lien: 'Lien',
  spread: 'Spread (bps)',
  rate: 'Interest rate (%)',
  floating: 'Fixed rate',
  pik: 'Pays in kind',
  maturity: 'Maturity',
  industry: 'Industry',
} as const;

/** The checks kept on the statement: every one that does not tie, and the headline totals. */
export function sourceChecksJson(report: FinancialReport): string {
  const headline = /(:balance$|:total:fv$|^class:sum:)/;
  const kept = report.checks.filter((check) => check.result !== 'Ties' || headline.test(check.id));
  return JSON.stringify({
    total: report.checks.length,
    ties: report.checks.filter((check) => check.result === 'Ties').length,
    checks: kept.slice(0, 60).map((check) => ({
      label: check.label, where: check.where, reported: check.reported, computed: check.computed, difference: check.difference, result: check.result,
    })),
  });
}

function periodLabel(report: FinancialReport, plan: NavReportPlan): string {
  const form = report.form ? `${report.form} ` : '';
  return `${form}${plan.months ? `${plan.months} months ` : ''}to ${plan.periodEnd}${report.entityName ? `, ${report.entityName}` : ''}`.slice(0, 200);
}

/** The pack figures kept on the statement at the period end, by column, with the box each was read from. */
const PACK_STATEMENT_COLUMNS = [
  [COL.packParts, 'STATEMENT_PACK_PARTS'], [COL.feeCalculated, 'STATEMENT_FEE_CALCULATED'], [COL.feeAdjustment, 'STATEMENT_FEE_ADJUSTMENT'],
  [COL.feeAdjustmentLabel, 'STATEMENT_FEE_ADJUSTMENT_LABEL'], [COL.feeDayCount, 'STATEMENT_FEE_DAY_COUNT'], [COL.feeDays, 'STATEMENT_FEE_DAYS'],
  [COL.gpCarry, 'STATEMENT_GP_CARRY'], [COL.subsequentCall, 'STATEMENT_SUBSEQUENT_CALL'], [COL.subsequentDistribution, 'STATEMENT_SUBSEQUENT_DISTRIBUTION'],
] as const;

function packStatementCells(pack: PackReading | null): Map<string, { value: string; box: PackFigure['box'] }> {
  const out = new Map<string, { value: string; box: PackFigure['box'] }>();
  if (!pack) return out;
  const figure = (column: string, value: PackFigure | null | undefined) => { if (value) out.set(column, { value: String(value.value), box: value.box }); };
  const parts = partsRead(pack);
  if (parts.length) out.set(COL.packParts, { value: parts.join(','), box: null });
  const fee = pack.fee;
  if (fee) {
    figure(COL.feeCalculated, fee.calculated);
    if (fee.adjustments.length) {
      out.set(COL.feeAdjustment, { value: String(Math.round(fee.adjustments.reduce((total, item) => total + item.amount.value, 0) * 100) / 100), box: fee.adjustments.length === 1 ? fee.adjustments[0].amount.box : null });
      out.set(COL.feeAdjustmentLabel, { value: fee.adjustments.map((item) => item.label).join('; ').slice(0, 200), box: null });
    }
    if (fee.dayCount) out.set(COL.feeDayCount, { value: fee.dayCount, box: null });
    if (fee.days != null) out.set(COL.feeDays, { value: String(fee.days), box: null });
  }
  figure(COL.gpCarry, pack.waterfall?.gpCarry ?? null);
  figure(COL.subsequentCall, pack.subsequentEvents?.call ?? null);
  figure(COL.subsequentDistribution, pack.subsequentEvents?.distribution ?? null);
  return out;
}

const located = (box: PackFigure['box'] | undefined): CellLocation | null => (box ? { ...box, precision: 'cell' } : null);

function statementTable(plan: NavReportPlan, report: FinancialReport, statement: { code: string; name: string }, fund: FundRow, receivedDate: string, pages: PageSize[], pack: PackReading | null = null): { table: ParsedTable; map: FeedMap } {
  const codes = [...new Set(plan.rows.flatMap((row) => row.values.map((value) => value.code)))];
  const packCells = packStatementCells(pack);
  const packColumns = PACK_STATEMENT_COLUMNS.filter(([column]) => packCells.has(column));
  const headers = [COL.statementCode, COL.statementName, COL.fund, COL.asOf, COL.periodEnd, COL.comparative, COL.received, COL.label, COL.checks, COL.notes, ...packColumns.map(([column]) => column), ...codes];
  const rows: Record<string, string>[] = [];
  const locations: (CellLocation | null)[][] = [];
  for (const planned of plan.rows) {
    const current = planned.asOf === plan.periodEnd;
    const byCode = new Map(planned.values.map((value) => [value.code, value]));
    rows.push({
      [COL.statementCode]: statement.code,
      [COL.statementName]: statement.name,
      [COL.fund]: fund.entity_code,
      [COL.asOf]: planned.asOf,
      [COL.periodEnd]: planned.asOf,
      [COL.comparative]: current && plan.comparativeDate ? plan.comparativeDate : '',
      [COL.received]: current ? receivedDate : '',
      [COL.label]: current ? periodLabel(report, plan) : '',
      [COL.checks]: current ? sourceChecksJson(report) : '',
      [COL.notes]: current && report.notes ? 'true' : '',
      ...Object.fromEntries(packColumns.map(([column]) => [column, current ? packCells.get(column)!.value : ''])),
      ...Object.fromEntries(codes.map((code) => [code, byCode.has(code) ? String(byCode.get(code)!.value) : ''])),
    });
    locations.push(headers.map((header) => {
      if (current && packCells.has(header)) return located(packCells.get(header)!.box);
      const cell = byCode.get(header)?.cell;
      return cell ? { ...cell, precision: 'cell' as const } : null;
    }));
  }
  const map: FeedMap = {
    mapCode: 'NAV_REPORT_STATEMENT',
    sourceCode: ADMIN_SOURCE,
    name: 'Filed report: NAV statement',
    description: 'The primary statements of a filed report on the NAV chart, as the report reader and the NAV report mapper read them.',
    asOfHintColumn: COL.asOf,
    domains: [{
      domainCode: STATEMENT_DOMAIN,
      templateCode: 'NAV_STATEMENT_STANDARD',
      identityColumn: COL.statementCode,
      nameColumn: COL.statementName,
      attributes: [
        { column: COL.periodEnd, attributeCode: 'STATEMENT_PERIOD_END' },
        { column: COL.comparative, attributeCode: 'STATEMENT_COMPARATIVE_DATE' },
        { column: COL.received, attributeCode: 'STATEMENT_RECEIVED_DATE' },
        { column: COL.label, attributeCode: 'STATEMENT_PERIOD_LABEL' },
        { column: COL.checks, attributeCode: 'STATEMENT_SOURCE_CHECKS' },
        { column: COL.notes, attributeCode: 'STATEMENT_NOTES_INCLUDED' },
        ...packColumns.map(([column, attributeCode]) => ({ column, attributeCode })),
        ...codes.map((code) => ({ column: code, attributeCode: code })),
      ],
      parents: [{ column: COL.fund, parentDomainCode: 'FUND', existing: true }],
    }],
  };
  return { table: { headers, rows, locations, pages }, map };
}

/**
 * The schedule of investments as three record types loaded in one pass: each company as an issuer, each
 * instrument as a security of its issuer, and each holding as a position of the fund in that security.
 * A position needs both its fund and its security, and a security its issuer, so all three are loaded
 * together and every link is written with the record. The issuer's industry is the report's wording matched
 * onto the Moody's industry list (by label or synonym); wording that is on no list is refused, never stored as typed.
 */
export function positionTable(plan: NavReportPlan, fund: Pick<FundRow, 'entity_code'>, pages: PageSize[]): { table: ParsedTable; map: FeedMap } {
  const headers = [
    COL.positionCode, COL.positionName, COL.fund, COL.assetClass, COL.par, COL.cost, COL.fairValue, COL.coupon, COL.currency, COL.snapshot,
    COL.issuerCode, COL.issuerName, COL.securityCode, COL.securityName, COL.lien, COL.spread, COL.rate, COL.floating, COL.pik, COL.maturity,
    COL.industry,
  ];
  const text = (value: number | null) => (value == null ? '' : String(value));
  const yesNo = (value: boolean | null) => (value == null ? '' : value ? 'true' : 'false');
  const rows = plan.positions.map((position) => {
    const security = position.security;
    // A floating loan names its reference rate; only then does the row say whether it pays in kind.
    const stated = security.floating === true;
    return {
      [COL.positionCode]: position.code,
      [COL.positionName]: position.name,
      [COL.fund]: fund.entity_code,
      [COL.assetClass]: position.assetClass,
      [COL.par]: text(position.par),
      [COL.cost]: text(position.cost),
      [COL.fairValue]: text(position.fairValue),
      [COL.coupon]: position.coupon,
      [COL.currency]: position.currency,
      [COL.snapshot]: plan.periodEnd,
      [COL.issuerCode]: security.issuerCode,
      [COL.issuerName]: security.issuerName,
      [COL.securityCode]: security.code,
      [COL.securityName]: security.name,
      [COL.lien]: security.lien ?? '',
      [COL.spread]: text(security.spreadBps),
      [COL.rate]: text(security.couponPct),
      [COL.floating]: stated ? 'false' : '',
      [COL.pik]: stated || security.pik ? yesNo(security.pik) : '',
      [COL.maturity]: security.maturity ?? '',
      [COL.industry]: position.industry,
    };
  });
  const cell = (value: { page: number; x: number; y: number; w: number; h: number } | null) => (value ? { ...value, precision: 'cell' as const } : null);
  const locations = plan.positions.map((position) => headers.map((header) => {
    if (header === COL.positionName || header === COL.issuerName) return cell(position.cells.company);
    if (header === COL.par) return cell(position.cells.par);
    if (header === COL.cost) return cell(position.cells.cost);
    if (header === COL.fairValue) return cell(position.cells.fairValue);
    return null;
  }));
  const map: FeedMap = {
    mapCode: 'NAV_REPORT_POSITIONS',
    sourceCode: ADMIN_SOURCE,
    name: 'Filed report: schedule of investments',
    description: 'One position per investment in a filed schedule of investments, dated with the schedule, held in a security of its issuer.',
    domains: [
      {
        domainCode: 'ISSUER',
        templateCode: 'ISSUER_STANDARD',
        identityColumn: COL.issuerCode,
        nameColumn: COL.issuerName,
        // A borrower's industry is its Moody's industry, the platform's registered classification.
        attributes: [{ column: COL.industry, attributeCode: 'MOODYS_INDUSTRY_CODE', onlyListed: true }],
        parents: [],
      },
      {
        domainCode: 'SECURITY',
        templateCode: 'SECURITY_STANDARD',
        identityColumn: COL.securityCode,
        nameColumn: COL.securityName,
        attributes: [
          { column: COL.lien, attributeCode: 'LIEN_PRIORITY' },
          { column: COL.spread, attributeCode: 'SPREAD_BPS' },
          { column: COL.rate, attributeCode: 'COUPON_RATE' },
          { column: COL.floating, attributeCode: 'IS_FIXED_RATE' },
          { column: COL.pik, attributeCode: 'IS_DEFERRING_INTEREST' },
          { column: COL.maturity, attributeCode: 'MATURITY_DATE' },
        ],
        parents: [{ column: COL.issuerCode, parentDomainCode: 'ISSUER', relationshipCode: 'SECURITY_ISSUER' }],
      },
      {
        domainCode: 'POSITION',
        templateCode: 'POSITION_STANDARD',
        identityColumn: COL.positionCode,
        nameColumn: COL.positionName,
        attributes: [
          { column: COL.assetClass, attributeCode: 'POSITION_TYPE' },
          { column: COL.par, attributeCode: 'FUNDED_PAR_AMOUNT' },
          { column: COL.cost, attributeCode: 'COST_BASIS' },
          { column: COL.fairValue, attributeCode: 'MARKET_VALUE' },
          { column: COL.coupon, attributeCode: 'POSITION_COUPON' },
          { column: COL.currency, attributeCode: 'POSITION_CURRENCY' },
          { column: COL.snapshot, attributeCode: 'METRIC_DATE' },
        ],
        parents: [
          { column: COL.fund, parentDomainCode: 'FUND', existing: true, relationshipCode: 'POSITION_FUND' },
          { column: COL.securityCode, parentDomainCode: 'SECURITY', relationshipCode: 'POSITION_SECURITY' },
        ],
      },
    ],
  };
  return { table: { headers, rows, locations, pages }, map };
}

/* ------------------------------------------------------------------- pack */

/**
 * The supporting parts of the NAV pack, read from the report (nav-pack-reader.ts) and, for a part the report does
 * not hold, from the fund's other documents for the period. Each loads as its own record type: the trial balance as
 * one record per ledger account, each investor's capital account (the PCAP, with the commitment, unfunded and fee
 * figures by investor merged onto it), and the valuation support as one record per position and period. The fee
 * calculation, the waterfall's carry and the subsequent events stay on the statement (statementTable). The capital
 * call and distribution summary is read and listed, never loaded over the fund's capital activity: those records come
 * from the notices, and the reconciliation compares the two.
 */
export interface PackInvestorMatch {
  investor: string;
  isGp: boolean;
  /** The investor record the account is linked to, matched by name among the fund's investors. */
  matched: { id: string; code: string; name: string; by: string } | null;
}

export interface PackValuationMatch {
  investment: string;
  /** The position the valuation supports: one the schedule loads or the fund holds. */
  positionCode: string | null;
}

export interface PackDocumentSearch {
  document: string;
  documentId: string;
  /** The parts the document supplied that the report did not hold. */
  taken: PackComponentKey[];
}

export interface PackLoadPlan {
  reading: PackReading;
  investors: PackInvestorMatch[];
  valuations: PackValuationMatch[];
  /** The fund's other documents for the period that were read for parts the report lacks. */
  searched: PackDocumentSearch[];
  /** Parts this reader takes that neither the report nor the fund's documents held, and that the pack does not rule out. */
  notFound: PackComponentKey[];
  /** Parts the pack's contents list that could not be read. A person checks them before the report loads. */
  listedNotRead: PackComponentKey[];
}

const PACK = {
  code: 'Record code',
  name: 'Record name',
  fund: 'Fund code',
  investor: 'Investor code',
  position: 'Position code',
  periodEnd: 'Period end',
  periodStart: 'Income from',
  account: 'Account',
  accountName: 'Account name',
  accountClass: 'Account class',
  debit: 'Debit',
  credit: 'Credit',
  balance: 'Balance',
  opening: 'Opening',
  contributions: 'Contributions',
  distributions: 'Distributions',
  pnl: 'Profit or loss',
  mgmtFee: 'Management fee',
  feeRatePct: 'Fee rate (%)',
  carry: 'Carried interest',
  carryBalance: 'Carry held',
  closing: 'Closing',
  commitment: 'Commitment',
  contributedItd: 'Contributed to date',
  unfunded: 'Unfunded',
  ownershipPct: 'Ownership (%)',
  valuationDate: 'Valuation date',
  source: 'Source',
  method: 'Method',
  provider: 'Provider',
  fairValue: 'Concluded value',
  low: 'Low',
  high: 'High',
  document: 'Document',
} as const;

const PART_LABEL = new Map(PACK_COMPONENTS.map((part) => [part.key, part.label]));
export const packPartLabel = (key: PackComponentKey) => PART_LABEL.get(key) || key.toLowerCase().replace(/_/g, ' ');

/** A record code part from a name: letters and digits, upper case. */
const codePart = (text: string) => investorKey(text).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'X';

/** The PDF pages of a stored file, or null when it is not a PDF or has no bytes. */
async function pdfPagesOf(bytes: Buffer | null) {
  if (!bytes || bytes.subarray(0, 5).toString() !== '%PDF-') return null;
  return extractPdfFragments(new Uint8Array(bytes));
}

/** The fund's documents for the period, other than the report itself: linked to the fund, and tagged with or dated at the period end. */
async function periodDocuments(database: SupabaseClient, clientId: string, fund: FundRow, periodEnd: string, except: string) {
  const links = await database.schema('docs').from('document_entities').select('document_id').eq('entity_id', fund.id);
  if (links.error) throw new Error(links.error.message);
  const ids = [...new Set((links.data || []).map((row) => row.document_id as string))];
  if (!ids.length) return [];
  const found = await database.schema('docs').from('documents')
    .select('id, file_name, title, media_type, storage_path, document_date, tags, sha256')
    .eq('client_id', clientId).in('id', ids.slice(0, 200));
  if (found.error) throw new Error(found.error.message);
  return (found.data || []).filter((row) => {
    if (!row.storage_path || row.file_name === except) return false;
    if (!/pdf/i.test(String(row.media_type || '')) && !/\.pdf$/i.test(String(row.file_name || ''))) return false;
    const tags = Array.isArray(row.tags) ? row.tags.map(String) : [];
    return tags.includes(`period:${periodEnd}`) || String(row.document_date || '').slice(0, 10) === periodEnd;
  }) as Array<{ id: string; file_name: string; storage_path: string }>;
}

/** The fund's investors, through its commitments, for matching the pack's investors by name. */
async function fundInvestors(database: SupabaseClient, clientId: string, fund: FundRow): Promise<RecordCandidate[]> {
  const commitments = await database.schema('entity_instances').from('entity_relationships')
    .select('parent_entity_id, valid_to, system_to').eq('relationship_code', 'COMMITMENT_FUND').eq('child_entity_id', fund.id);
  if (commitments.error) throw new Error(commitments.error.message);
  const commitmentIds = (commitments.data || []).filter((row) => linkOpen(row, null)).map((row) => row.parent_entity_id as string);
  if (!commitmentIds.length) return [];
  const investorIds = new Set<string>();
  for (let offset = 0; offset < commitmentIds.length; offset += 150) {
    const found = await database.schema('entity_instances').from('entity_relationships')
      .select('child_entity_id, valid_to, system_to').eq('relationship_code', 'COMMITMENT_INVESTOR').in('parent_entity_id', commitmentIds.slice(offset, offset + 150));
    if (found.error) throw new Error(found.error.message);
    for (const row of (found.data || []).filter((item) => linkOpen(item, null))) investorIds.add(row.child_entity_id as string);
  }
  const ids = [...investorIds];
  const out: RecordCandidate[] = [];
  for (let offset = 0; offset < ids.length; offset += 150) {
    const chunk = ids.slice(offset, offset + 150);
    const [records, aliases] = await Promise.all([
      database.schema('entity_instances').from('master_entities').select('id, entity_code, entity_name, is_active').eq('client_id', clientId).in('id', chunk),
      database.schema('entity_instances').from('entity_aliases').select('entity_id, alias_label').eq('is_active', true).in('entity_id', chunk),
    ]);
    if (records.error) throw new Error(records.error.message);
    if (aliases.error) throw new Error(aliases.error.message);
    for (const row of records.data || []) {
      if (row.is_active === false) continue;
      out.push({ id: row.id, code: row.entity_code, name: row.entity_name, aliases: (aliases.data || []).filter((alias) => alias.entity_id === row.id).map((alias) => String(alias.alias_label || '')).filter(Boolean) });
    }
  }
  return out;
}

/** The schedule position a valuation names: by name, alias or close name, else the one position whose name starts the valuation's. */
export function matchValuation(investment: string, plan: Pick<NavReportPlan, 'positions'>, rules: MatchRule[]): string | null {
  const candidates: RecordCandidate[] = plan.positions.map((position) => ({ id: position.code, code: null, name: position.company, aliases: [position.name, position.security.issuerName].filter(Boolean) }));
  const result = resolveRecord({ text: investment }, candidates, rulesForDomain(rules, 'ISSUER'));
  if (result.kind === 'match') return result.id;
  const words = comparableName(investment);
  const starts = plan.positions.filter((position) => [position.company, position.name].some((name) => {
    const held = comparableName(name || '');
    return held && (words === held || words.startsWith(`${held} `) || held.startsWith(`${words} `));
  }));
  return starts.length === 1 ? starts[0].code : null;
}

/**
 * Read the pack: the report's own parts, then the fund's other documents for the period for the parts the report
 * lacks. Investors are matched to the fund's investors and valuations to the schedule's positions.
 */
async function planPack(database: SupabaseClient, clientId: string, instance: InstanceRow, fund: FundRow | null, plan: NavReportPlan): Promise<PackLoadPlan | null> {
  const pages = await pdfPagesOf(await importFileBytes(database, instance));
  if (!pages) return null;
  let reading = readNavPack(pages);
  const searched: PackDocumentSearch[] = [];
  const missing = () => READ_PARTS.filter((key) => !partsRead(reading).includes(key) && !reading.notApplicable.includes(key));
  if (fund && plan.periodEnd && missing().length) {
    for (const document of await periodDocuments(database, clientId, fund, plan.periodEnd, instance.file_name)) {
      if (!missing().length) break;
      const downloaded = await database.storage.from(DOCUMENT_BUCKET).download(document.storage_path);
      if (downloaded.error || !downloaded.data) continue;
      const otherPages = await pdfPagesOf(Buffer.from(await downloaded.data.arrayBuffer()));
      if (!otherPages) continue;
      const merged = mergeReading(reading, readNavPack(otherPages), document.file_name);
      reading = merged.reading;
      searched.push({ document: document.file_name, documentId: document.id, taken: merged.taken });
    }
  }
  const rules = await loadMatchRules(database);
  const candidates = fund ? await fundInvestors(database, clientId, fund) : [];
  const investorRules = rulesForDomain(rules, 'INVESTOR');
  const investors = reading.investors.map((item): PackInvestorMatch => {
    const result = candidates.length ? resolveRecord({ text: item.investor }, candidates.map((candidate) => ({ ...candidate, code: null })), investorRules) : { kind: 'none' as const };
    if (result.kind !== 'match') return { investor: item.investor, isGp: item.isGp, matched: null };
    const held = candidates.find((candidate) => candidate.id === result.id)!;
    return { investor: item.investor, isGp: item.isGp, matched: { id: held.id, code: held.code || '', name: held.name || '', by: result.matchedBy } };
  });
  const valuations = reading.valuations.map((item) => ({ investment: item.investment, positionCode: matchValuation(item.investment, plan, rules) }));
  const read = partsRead(reading);
  return {
    reading, investors, valuations, searched,
    notFound: missing(),
    listedNotRead: reading.listed.filter((key) => READ_PARTS.includes(key) && !read.includes(key)),
  };
}

const amount = (figure: PackFigure | null | undefined) => (figure ? String(figure.value) : '');

/** The pack's parts as tables to load: the trial balance, the capital accounts (linked to an investor or not), the valuation support. */
export function packTables(pack: PackLoadPlan, plan: NavReportPlan, fund: Pick<FundRow, 'entity_code'>, fileName: string, pages: PageSize[]): Array<{ key: PackComponentKey; tableId: string; table: ParsedTable; map: FeedMap }> {
  const out: Array<{ key: PackComponentKey; tableId: string; table: ParsedTable; map: FeedMap }> = [];
  const { reading } = pack;
  const periodEnd = plan.periodEnd;
  const boxed = <T extends string>(headers: readonly T[], cells: Partial<Record<T, PackFigure['box']>>) => headers.map((header) => located(cells[header]));

  const tb = reading.trialBalance;
  if (tb && tb.lines.length && (!tb.asOf || tb.asOf === periodEnd)) {
    const headers = [PACK.code, PACK.name, PACK.fund, PACK.periodEnd, PACK.periodStart, PACK.account, PACK.accountName, PACK.accountClass, PACK.debit, PACK.credit, PACK.balance];
    const rows = tb.lines.map((line) => ({
      [PACK.code]: `${fund.entity_code}-TB-${codePart(line.account || line.name)}`,
      [PACK.name]: `${line.account ? `${line.account} ` : ''}${line.name}`.trim(),
      [PACK.fund]: fund.entity_code,
      [PACK.periodEnd]: periodEnd,
      [PACK.periodStart]: tb.incomeFrom ?? '',
      [PACK.account]: line.account,
      [PACK.accountName]: line.name,
      [PACK.accountClass]: line.accountClass ?? '',
      [PACK.debit]: amount(line.debit),
      [PACK.credit]: amount(line.credit),
      [PACK.balance]: amount(line.balance),
    }));
    out.push({
      key: 'TRIAL_BALANCE', tableId: 'nav-report-trial-balance',
      table: { headers, rows, locations: tb.lines.map((line) => boxed(headers, { [PACK.debit]: line.debit?.box, [PACK.credit]: line.credit?.box, [PACK.balance]: line.balance?.box })), pages },
      map: {
        mapCode: 'NAV_REPORT_TRIAL_BALANCE', sourceCode: ADMIN_SOURCE, name: 'NAV pack: trial balance',
        description: 'One record per ledger account of the fund, with its balance at the period end, read from the NAV pack.',
        asOfHintColumn: PACK.periodEnd,
        domains: [{
          domainCode: 'TRIAL_BALANCE_LINE', templateCode: 'TRIAL_BALANCE_LINE_STANDARD', identityColumn: PACK.code, nameColumn: PACK.name,
          attributes: [
            { column: PACK.periodEnd, attributeCode: 'TB_PERIOD_END' }, { column: PACK.periodStart, attributeCode: 'TB_PERIOD_START' },
            { column: PACK.account, attributeCode: 'TB_ACCOUNT_NUMBER' }, { column: PACK.accountName, attributeCode: 'TB_ACCOUNT_NAME' },
            { column: PACK.accountClass, attributeCode: 'TB_ACCOUNT_CLASS' }, { column: PACK.debit, attributeCode: 'TB_DEBIT' },
            { column: PACK.credit, attributeCode: 'TB_CREDIT' }, { column: PACK.balance, attributeCode: 'TB_BALANCE' },
          ],
          parents: [{ column: PACK.fund, parentDomainCode: 'FUND', existing: true, relationshipCode: 'TB_LINE_FUND' }],
        }],
      },
    });
  }

  if (reading.investors.length) {
    const fields = [
      [PACK.opening, 'opening', 'CAPACCT_OPENING'], [PACK.contributions, 'contributions', 'CAPACCT_CONTRIBUTIONS'], [PACK.distributions, 'distributions', 'CAPACCT_DISTRIBUTIONS'],
      [PACK.pnl, 'pnl', 'CAPACCT_PNL'], [PACK.mgmtFee, 'mgmtFee', 'CAPACCT_MGMT_FEE'], [PACK.feeRatePct, 'feeRatePct', 'CAPACCT_FEE_RATE_PCT'],
      [PACK.carry, 'carry', 'CAPACCT_CARRY'], [PACK.closing, 'closing', 'CAPACCT_CLOSING'], [PACK.commitment, 'commitment', 'CAPACCT_COMMITMENT'],
      [PACK.contributedItd, 'contributedItd', 'CAPACCT_CONTRIBUTED_ITD'], [PACK.unfunded, 'unfunded', 'CAPACCT_UNFUNDED'], [PACK.ownershipPct, 'ownershipPct', 'CAPACCT_OWNERSHIP_PCT'],
    ] as const;
    const build = (linked: boolean) => {
      const members = reading.investors.map((item, index) => ({ item, match: pack.investors[index] })).filter(({ match }) => Boolean(match?.matched) === linked);
      if (!members.length) return;
      const headers = [PACK.code, PACK.name, PACK.fund, ...(linked ? [PACK.investor] : []), PACK.periodEnd, ...fields.map(([column]) => column), PACK.carryBalance];
      const rows = members.map(({ item, match }) => ({
        [PACK.code]: `${fund.entity_code}-CAP-${codePart(match.matched?.name || item.investor)}`,
        [PACK.name]: `${match.matched?.name || item.investor} capital account`,
        [PACK.fund]: fund.entity_code,
        ...(linked ? { [PACK.investor]: match.matched!.code } : {}),
        [PACK.periodEnd]: periodEnd,
        ...Object.fromEntries(fields.map(([column, field]) => [column, amount(item.figures[field])])),
        // The carry the general partner holds is the PCAP's, or the waterfall's when the PCAP does not split it out.
        [PACK.carryBalance]: item.isGp ? amount(reading.gpCarryBalance) : '',
      }));
      out.push({
        key: 'CAPITAL_ACCOUNTS', tableId: linked ? 'nav-report-capital-accounts' : 'nav-report-capital-accounts-unmatched',
        table: {
          headers, rows, pages,
          locations: members.map(({ item }) => boxed(headers, {
            ...Object.fromEntries(fields.map(([column, field]) => [column, item.figures[field]?.box ?? null])),
            [PACK.name]: item.nameBox, ...(item.isGp ? { [PACK.carryBalance]: reading.gpCarryBalance?.box ?? null } : {}),
          })),
        },
        map: {
          mapCode: linked ? 'NAV_REPORT_CAPITAL_ACCOUNTS' : 'NAV_REPORT_CAPITAL_ACCOUNTS_UNMATCHED', sourceCode: ADMIN_SOURCE,
          name: linked ? 'NAV pack: capital accounts' : 'NAV pack: capital accounts of investors not on file',
          description: 'Each investor\'s capital account at the period end, with the commitment, unfunded and fee figures by investor, read from the NAV pack.',
          asOfHintColumn: PACK.periodEnd,
          domains: [{
            domainCode: 'CAPITAL_ACCOUNT', templateCode: 'CAPITAL_ACCOUNT_STANDARD', identityColumn: PACK.code, nameColumn: PACK.name,
            attributes: [
              { column: PACK.periodEnd, attributeCode: 'CAPACCT_PERIOD_END' },
              ...fields.map(([column, , attributeCode]) => ({ column, attributeCode })),
              { column: PACK.carryBalance, attributeCode: 'CAPACCT_CARRY_BALANCE' },
            ],
            parents: [
              { column: PACK.fund, parentDomainCode: 'FUND', existing: true, relationshipCode: 'CAPACCT_FUND' },
              ...(linked ? [{ column: PACK.investor, parentDomainCode: 'INVESTOR', existing: true, relationshipCode: 'CAPACCT_INVESTOR' }] : []),
            ],
          }],
        },
      });
    };
    build(true);
    build(false);
  }

  const valued = reading.valuations.map((item, index) => ({ item, code: pack.valuations[index]?.positionCode })).filter((entry): entry is { item: typeof entry.item; code: string } => Boolean(entry.code));
  if (valued.length) {
    const document = reading.parts.find((part) => part.key === 'VALUATION')?.document || fileName;
    const headers = [PACK.code, PACK.name, PACK.position, PACK.valuationDate, PACK.source, PACK.method, PACK.provider, PACK.fairValue, PACK.low, PACK.high, PACK.document];
    const rows = valued.map(({ item, code }) => ({
      [PACK.code]: `${code}-VAL-${periodEnd}`,
      [PACK.name]: `${item.investment} valuation, ${periodEnd}`,
      [PACK.position]: code,
      [PACK.valuationDate]: item.date || periodEnd,
      [PACK.source]: item.source ?? '',
      [PACK.method]: item.method ?? '',
      [PACK.provider]: item.provider ?? '',
      [PACK.fairValue]: amount(item.concluded ?? item.fairValue),
      [PACK.low]: amount(item.low),
      [PACK.high]: amount(item.high),
      [PACK.document]: document,
    }));
    out.push({
      key: 'VALUATION', tableId: 'nav-report-valuation-support',
      table: { headers, rows, pages, locations: valued.map(({ item }) => boxed(headers, { [PACK.fairValue]: (item.concluded ?? item.fairValue)?.box, [PACK.low]: item.low?.box, [PACK.high]: item.high?.box })) },
      map: {
        mapCode: 'NAV_REPORT_VALUATION_SUPPORT', sourceCode: ADMIN_SOURCE, name: 'NAV pack: valuation support',
        description: 'The valuation behind each position\'s mark for the period: who valued it, how, the range and the concluded value, read from the NAV pack.',
        domains: [{
          domainCode: 'VALUATION_SUPPORT', templateCode: 'VALUATION_SUPPORT_STANDARD', identityColumn: PACK.code, nameColumn: PACK.name,
          attributes: [
            { column: PACK.valuationDate, attributeCode: 'VALUATION_DATE' }, { column: PACK.source, attributeCode: 'VALUATION_SOURCE_TYPE' },
            { column: PACK.method, attributeCode: 'VALUATION_METHOD' }, { column: PACK.provider, attributeCode: 'VALUATION_PROVIDER' },
            { column: PACK.fairValue, attributeCode: 'VALUATION_FAIR_VALUE' }, { column: PACK.low, attributeCode: 'VALUATION_LOW' },
            { column: PACK.high, attributeCode: 'VALUATION_HIGH' }, { column: PACK.document, attributeCode: 'VALUATION_DOCUMENT' },
          ],
          parents: [{ column: PACK.position, parentDomainCode: 'POSITION', existing: true, relationshipCode: 'VALUATION_POSITION' }],
        }],
      },
    });
  }
  return out;
}

/** What the pack read says, for the read step and the load: parts, where each came from, and what was not matched. */
function describePack(pack: PackLoadPlan | null) {
  if (!pack) return null;
  const { reading } = pack;
  return {
    parts: reading.parts.map((part) => ({ key: part.key, label: packPartLabel(part.key), title: part.title, pages: part.pages, read: part.read, document: part.document ?? null })),
    listed: reading.listed,
    notApplicable: reading.notApplicable,
    notFound: pack.notFound.map((key) => ({ key, label: packPartLabel(key) })),
    listedNotRead: pack.listedNotRead.map((key) => ({ key, label: packPartLabel(key) })),
    searched: pack.searched,
    trialBalance: reading.trialBalance ? { accounts: reading.trialBalance.lines.length, asOf: reading.trialBalance.asOf, incomeFrom: reading.trialBalance.incomeFrom } : null,
    investors: { read: reading.investors.length, matched: pack.investors.filter((item) => item.matched).length, notOnFile: pack.investors.filter((item) => !item.matched).map((item) => item.investor) },
    valuations: { read: reading.valuations.length, matched: pack.valuations.filter((item) => item.positionCode).length, noPosition: pack.valuations.filter((item) => !item.positionCode).map((item) => item.investment) },
    fee: reading.fee ? { calculated: reading.fee.calculated?.value ?? null, charged: reading.fee.charged?.value ?? null, dayCount: reading.fee.dayCount, days: reading.fee.days, adjustments: reading.fee.adjustments.map((item) => ({ label: item.label, amount: item.amount.value })) } : null,
    gpCarry: reading.waterfall?.gpCarry?.value ?? reading.gpCarryBalance?.value ?? null,
    calls: reading.calls.map((item) => ({ notice: item.notice, date: item.date, called: item.called?.value ?? null, received: item.received?.value ?? null, outstanding: item.outstanding?.value ?? null })),
    distributions: reading.distributions.map((item) => ({ name: item.name, date: item.date, amount: item.amount?.value ?? null, status: item.status })),
    subsequentEvents: reading.subsequentEvents ? { call: reading.subsequentEvents.call?.value ?? null, distribution: reading.subsequentEvents.distribution?.value ?? null, page: reading.subsequentEvents.page } : null,
  };
}

/* ------------------------------------------------------------------- read */

export interface NavReportInput {
  /** The fund, when the run was given one or a person chose it. */
  fundId?: string | null;
  /** The run's selection. The first fund among them is the fund. */
  entityIds?: string[] | null;
  periodEnd?: string | null;
  /** The date the report arrived. Defaults to today. */
  receivedDate?: string | null;
  /** Read only: also run the load without writing, and say what it would do. */
  trial?: boolean;
}

const round = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100);

/** A flagged value the loader keeps as it was typed: off its list, or naming no record. */
const STORED_AS_TYPED = /Stored as (typed|given)\.$/;

function digestLoad(result: FeedLoadResult) {
  const rejects = result.rejects || [];
  const typed = rejects.filter((reject) => STORED_AS_TYPED.test(reject.message));
  return {
    dryRun: result.dryRun === true,
    rowCount: result.rowCount,
    records: result.domains.map((domain) => ({ domainCode: domain.domainCode, distinct: domain.distinctEntities, created: domain.created, matched: domain.matched, failed: domain.failed, errors: domain.errors.slice(0, 5) })),
    values: result.attributes,
    links: result.relationships,
    resolutions: result.resolutions.length,
    rejectCount: result.rejectCount ?? rejects.length,
    storedAsTyped: typed.length,
    typedExamples: [...new Set(typed.map((reject) => `${reject.attributeCode} "${reject.value}"${reject.suggestions?.length ? ` (closest: ${describeSuggestion(reject.suggestions[0])})` : ''}`))].slice(0, 3),
    /** Values off their list or naming no record that are close to one, for a person to accept. One per attribute and value. */
    suggestions: [...new Map(rejects.filter((reject) => reject.suggestions?.length && reject.suggestionTarget)
      .map((reject) => [`${reject.attributeCode}|${reject.value}`, {
        attributeCode: reject.attributeCode || '', value: reject.value || '', target: reject.suggestionTarget!, suggestions: reject.suggestions!,
      }])).values()].slice(0, 25),
    /** Values and records matched on an alias, an identifier or a scored name: loaded, and listed so a person can see how. */
    matched: (result.matched || []).slice(0, 25),
    /** Rows close to a stored record but not the same: the load waits for a person to use one or create a new record. */
    closeRecords: result.resolutions.filter((resolution) => resolution.via === 'fuzzy').length,
    rejects: rejects.slice(0, 15),
    warnings: result.warnings.slice(0, 10),
    errors: result.errors.slice(0, 10),
  };
}

async function prepare(database: SupabaseClient, instanceId: string, clientId: string, input: NavReportInput, save = false) {
  const instance = await instanceOf(database, instanceId, clientId);
  const report = await reportOfFile(database, instance, clientId, save);
  const resolution = await resolveFund(database, clientId, input, report);
  const chart = await chartOf(database);
  const plan = planNavReport(report, chart, { fundCode: resolution.fund?.entity_code || 'FUND', periodEnd: input.periodEnd || null });
  const statement = resolution.fund ? await statementOf(database, resolution.fund) : null;
  // The schedule's rows onto the fund's positions already on file, so the load updates them.
  const positionMatches = resolution.fund ? await matchSchedulePositions(database, clientId, resolution.fund, plan, await loadMatchRules(database)) : [];
  await applyScheduleMatches(database, clientId, plan, positionMatches);
  const stored = Array.isArray(instance.tables) ? instance.tables : [];
  const pages = stored.find((table) => Array.isArray(table.pages) && table.pages.length)?.pages ?? [];
  const allPages = [...new Map(stored.flatMap((table) => table.pages || []).map((page) => [page.page, page])).values()];
  // The pack's other parts: the report's own, and the fund's other documents for the period for those it lacks.
  const pack = await planPack(database, clientId, instance, resolution.fund, plan);
  return { instance, report, resolution, plan, statement, positionMatches, pack, pages: allPages.length ? allPages : pages };
}

/** Lines left out because nothing on the chart takes their wording, with a figure in a column that loads. */
function unplacedLines(plan: NavReportPlan): string[] {
  const out: string[] = [];
  for (const statement of plan.statements) {
    const columns = [statement.periodColumn, statement.comparativeColumn].filter((column): column is number => column != null);
    for (const entry of statement.unmapped) {
      if (!/^No line on the NAV chart/.test(entry.reason)) continue;
      if (columns.some((column) => (entry.values[column] ?? 0) !== 0)) out.push(`${statement.title}: ${entry.section ? `${entry.section}: ` : ''}${entry.label}`);
    }
  }
  return out;
}

/**
 * Why a report needs a person before it loads. Empty when it can load on its own.
 * Each says what a person has to look at.
 */
export function holdsFor(
  plan: NavReportPlan,
  resolution: FundResolution,
  reportChecks: Array<{ label: string; result: string }>,
  trial: { statement: ReturnType<typeof digestLoad>; positions: ReturnType<typeof digestLoad> | null; pack?: Array<{ label: string; load: ReturnType<typeof digestLoad> }> } | null,
  positionMatches: SchedulePositionMatch[] = [],
  pack: PackLoadPlan | null = null,
): string[] {
  const holds: string[] = [];
  // A part the pack's contents list that was not read would load as missing: a person checks the reading first.
  if (pack?.listedNotRead.length) {
    holds.push(`The pack's contents list ${pack.listedNotRead.map(packPartLabel).join(', ')}, but ${pack.listedNotRead.length === 1 ? 'it was' : 'they were'} not read. Check the pages before the report loads, or load ${pack.listedNotRead.length === 1 ? 'that part' : 'those parts'} from Load data.`);
  }
  if (!resolution.fund) holds.push(resolution.note);
  // A row close to a position on file would otherwise load as a second one.
  const close = positionMatches.filter((match) => !match.matched && match.suggestions.length);
  if (close.length) {
    holds.push(`${close.length} investment${close.length === 1 ? ' in the schedule is' : 's in the schedule are'} close to a position the fund already holds but not the same: ${close.slice(0, 3).map((match) => `${match.company} → ${describeSuggestion(match.suggestions[0])}`).join('; ')}${close.length > 3 ? '; …' : ''}. Accept the match to load onto that position, or confirm to load ${close.length === 1 ? 'it' : 'them'} as new.`);
  }
  holds.push(...plan.problems);
  if (!plan.rows.length || !plan.rows[0].values.length) holds.push('Nothing in the report maps onto the NAV statement at its period end.');
  const broken = reportChecks.filter((check) => check.result === 'Break');
  if (broken.length) holds.push(`${broken.length} of the report's own subtotals or totals do not add up (${broken.slice(0, 3).map((check) => check.label).join('; ')}${broken.length > 3 ? '; …' : ''}). Check that the report was read right before it loads.`);
  const unplaced = unplacedLines(plan);
  if (unplaced.length) holds.push(`${unplaced.length} line${unplaced.length === 1 ? ' has' : 's have'} no place on the NAV statement: ${unplaced.slice(0, 3).join('; ')}${unplaced.length > 3 ? '; …' : ''}.`);
  const loads: Array<readonly [string, ReturnType<typeof digestLoad> | null | undefined]> = [['NAV statement', trial?.statement], ['Positions', trial?.positions], ...(trial?.pack || []).map((item) => [item.label, item.load] as const)];
  for (const [what, load] of loads) {
    if (!load) continue;
    const typed = load.storedAsTyped ?? 0;
    const refused = load.records.reduce((total, record) => total + record.failed, 0) + load.rejectCount - typed;
    if (refused) holds.push(`${what}: the trial load refuses ${refused} record${refused === 1 ? '' : 's'} or value${refused === 1 ? '' : 's'}.`);
    if (typed) holds.push(`${what}: ${typed} value${typed === 1 ? ' is' : 's are'} not on ${typed === 1 ? 'its list' : 'their lists'} or name${typed === 1 ? 's' : ''} no record, so ${typed === 1 ? 'it' : 'they'} would be stored as typed (${(load.typedExamples ?? []).join(', ')}). Add the wording as a synonym on the list, or correct it, before the report loads.`);
    const several = load.resolutions - (load.closeRecords ?? 0);
    if (several > 0) holds.push(`${what}: ${several} record${several === 1 ? ' matches' : 's match'} more than one stored record.`);
    if (load.closeRecords) holds.push(`${what}: ${load.closeRecords} record${load.closeRecords === 1 ? ' is' : 's are'} close to a stored record but not the same. Use the stored record or create a new one.`);
    if (load.values.updated) holds.push(`${what}: the report changes ${load.values.updated} figure${load.values.updated === 1 ? '' : 's'} already on file for this period, so it restates them.`);
  }
  return holds;
}

/** Every table the report loads, run without writing: the statement, the schedule and the pack's parts. */
async function trialLoads(
  database: SupabaseClient, clientId: string, fileName: string, plan: NavReportPlan, report: FinancialReport,
  statement: { code: string; name: string }, fund: FundRow, received: string, pages: PageSize[], pack: PackLoadPlan | null,
) {
  const first = statementTable(plan, report, statement, fund, received, pages, pack?.reading ?? null);
  const second = plan.positions.length ? positionTable(plan, fund, pages) : null;
  const trial = (table: { map: FeedMap; table: ParsedTable }) => executeParsedFeed(table.map, fileName, table.table, plan.periodEnd, database, clientId, ADMIN_SOURCE, { dryRun: true });
  const packLoads: Array<{ label: string; load: ReturnType<typeof digestLoad> }> = [];
  for (const part of pack ? packTables(pack, plan, fund, fileName, pages) : []) {
    // Valuations of a position the schedule adds are linked once that position is loaded, so their trial would refuse the link.
    packLoads.push({ label: part.map.name, load: digestLoad(await trial(part)) });
  }
  return {
    statement: digestLoad(await trial(first)),
    positions: second ? digestLoad(await trial(second)) : null,
    pack: packLoads,
  };
}

/**
 * What a filed report holds and what loading it onto the fund would write:
 * each statement's lines on the NAV chart with both dates, the lines left out
 * and why, the schedule, and the report's own checks. Writes nothing.
 */
export async function readNavReport(instanceId: string, clientId: string, input: NavReportInput, client?: SupabaseClient) {
  const database = db(client);
  const { instance, report, resolution, plan, statement, positionMatches, pack, pages } = await prepare(database, instanceId, clientId, input);
  const fund = resolution.fund;
  const schedule = report.schedules.find((item) => item.date === plan.periodEnd) ?? null;
  const investments = schedule ? schedule.rows.filter((row) => row.kind === 'investment') : [];
  const classes = [...new Set(investments.map((row) => row.assetClass))].map((name) => {
    const members = investments.filter((row) => row.assetClass === name);
    return { name, investments: members.length, fairValue: round(members.reduce((total, row) => total + (row.fairValue ?? 0), 0)), cost: round(members.reduce((total, row) => total + (row.cost ?? 0), 0)) };
  });
  const out = {
    instanceId: instance.id,
    fileName: instance.file_name,
    fileStatus: instance.status,
    fund: fund ? { id: fund.id, code: fund.entity_code, name: fund.entity_name, matchedBy: resolution.matchedBy, nameMatch: resolution.nameMatch ?? null } : null,
    fundNote: resolution.note,
    fundChoices: resolution.choices,
    /** Funds close to the report's name, when none has it. Accepting one adds the name as its alias. */
    fundSuggestions: resolution.suggestions ?? [],
    /** Each schedule row against the fund's positions on file: matched (and how), close, or new. */
    positionMatches,
    statement: statement ? { code: statement.code, name: statement.name, exists: statement.exists } : null,
    report: {
      entityName: report.entityName,
      form: report.form,
      periodEnd: plan.periodEnd,
      comparativeDate: plan.comparativeDate,
      months: plan.months,
      statements: plan.statements.map((item) => ({
        kind: item.kind,
        title: item.title,
        tableId: REPORT_TABLE[item.kind],
        periodColumn: item.periodColumn == null ? null : item.columns[item.periodColumn]?.label ?? null,
        comparativeColumn: item.comparativeColumn == null ? null : item.columns[item.comparativeColumn]?.label ?? null,
        lines: item.lines.map((line) => ({
          code: line.code,
          name: line.name,
          unit: line.unit,
          period: item.periodColumn == null ? null : round(line.values[item.periodColumn]),
          comparative: item.comparativeColumn == null ? null : round(line.values[item.comparativeColumn]),
          from: line.from.map((source) => (source.section ? `${source.section}: ${source.label}` : source.label)),
          rows: line.from.map((source) => source.index),
          /** What each line behind the figure says, at the period end and at the date it compares with. */
          fromPeriod: line.from.map((source) => (item.periodColumn == null ? null : round(source.values[item.periodColumn]))),
          fromComparative: line.from.map((source) => (item.comparativeColumn == null ? null : round(source.values[item.comparativeColumn]))),
          /** The page each line behind the figure is printed on. */
          pages: line.from.map((source) => ((item.periodColumn != null ? source.cells[item.periodColumn] : null) ?? source.cells.find(Boolean))?.page ?? null),
          detail: line.detail.length,
          note: line.note,
        })),
        unmapped: item.unmapped.map((entry) => ({ ...entry, row: entry.index })),
      })),
      schedules: report.schedules.map((item) => ({
        date: item.date,
        pages: item.pages,
        investments: item.rows.filter((row) => row.kind === 'investment').length,
        loaded: item.date === plan.periodEnd,
      })),
      schedule: schedule ? { date: schedule.date, tableId: `${REPORT_SCHEDULE_TABLE}-${schedule.date}`, investments: investments.length, classes } : null,
    },
    checks: {
      total: report.checks.length,
      ties: report.checks.filter((check) => check.result === 'Ties').length,
      notTied: report.checks.filter((check) => check.result !== 'Ties').slice(0, 40).map((check) => ({
        label: check.label, where: check.where, reported: round(check.reported), computed: round(check.computed), difference: round(check.difference), result: check.result,
      })),
    },
    willLoad: {
      statementValues: plan.rows.map((row) => ({ asOf: row.asOf, values: row.values.length })),
      positions: plan.positions.length,
      source: ADMIN_SOURCE,
    },
    /** The pack's other parts: where each was found, what loads, and what was not found or not matched. */
    pack: describePack(pack),
    problems: plan.problems,
    ready: Boolean(fund) && plan.problems.length === 0 && plan.rows.length > 0 && plan.rows[0].values.length > 0,
    trial: null as null | { statement: ReturnType<typeof digestLoad>; positions: ReturnType<typeof digestLoad> | null; pack: Array<{ label: string; load: ReturnType<typeof digestLoad> }> },
    /** Why a person has to look before it loads. Empty when it loads on its own. */
    holds: [] as string[],
    /** True when nothing needs a person: the workflow loads it without asking. */
    autoLoad: false,
  };
  if (input.trial !== false && out.ready && fund && statement) {
    const received = input.receivedDate || new Date().toISOString().slice(0, 10);
    out.trial = await trialLoads(database, clientId, instance.file_name, plan, report, statement, fund, received, pages, pack);
  }
  out.holds = holdsFor(plan, resolution, report.checks, out.trial, positionMatches, pack);
  if (input.trial === false && out.ready) out.holds.push('The trial load was not run.');
  out.autoLoad = out.ready && out.holds.length === 0;
  return out;
}

/* ------------------------------------------------------------------- load */

function combined(results: FeedLoadResult[], plan: NavReportPlan, fileName: string): FeedLoadResult {
  const first = results[0];
  return {
    ...first,
    mapCode: 'NAV_REPORT',
    asOfDate: plan.periodEnd,
    fileName,
    rowCount: results.reduce((total, result) => total + result.rowCount, 0),
    domains: results.flatMap((result) => result.domains),
    relationships: {
      created: results.reduce((total, result) => total + result.relationships.created, 0),
      matched: results.reduce((total, result) => total + result.relationships.matched, 0),
      failed: results.reduce((total, result) => total + result.relationships.failed, 0),
    },
    attributes: {
      created: results.reduce((total, result) => total + result.attributes.created, 0),
      updated: results.reduce((total, result) => total + result.attributes.updated, 0),
      unchanged: results.reduce((total, result) => total + result.attributes.unchanged, 0),
    },
    warnings: results.flatMap((result) => result.warnings),
    errors: results.flatMap((result) => result.errors),
    rejects: results.flatMap((result) => result.rejects || []),
    rejectCount: results.reduce((total, result) => total + (result.rejectCount ?? result.rejects?.length ?? 0), 0),
    resolutions: results.flatMap((result) => result.resolutions),
    matched: results.flatMap((result) => result.matched || []),
    normalizations: results.flatMap((result) => result.normalizations),
    loadWaves: results.flatMap((result) => result.loadWaves),
  };
}

/**
 * Load a filed report onto a fund: the NAV statement at the period end and the
 * comparative date, and the schedule of investments at the period end. One
 * batch, journaled, so Load data can revert it. Loading the same report again
 * changes nothing that is already on file.
 */
export async function loadNavReport(
  instanceId: string,
  clientId: string,
  input: NavReportInput & { userId?: string | null; confirmed?: boolean },
  client?: SupabaseClient,
) {
  const database = db(client);
  const { instance, report, resolution, plan, statement: found, positionMatches, pack, pages } = await prepare(database, instanceId, clientId, input, true);
  const fund = resolution.fund;
  if (!fund || !found) throw new Error(`${resolution.note} Nothing was loaded.`);
  const statement = found;
  if (input.confirmed !== true) {
    // Loading without a person is allowed only when nothing needs one: the same holds the read step reports.
    const received = input.receivedDate || new Date().toISOString().slice(0, 10);
    const trial = await trialLoads(database, clientId, instance.file_name, plan, report, statement, fund, received, pages, pack);
    const holds = holdsFor(plan, resolution, report.checks, trial, positionMatches, pack);
    if (holds.length) throw new Error(`This report needs a person before it loads. ${holds.join(' ')} Nothing was loaded.`);
  }
  if (!plan.rows.length || !plan.rows[0].values.length) {
    throw new Error(`Nothing in ${instance.file_name} maps onto the NAV chart at ${plan.periodEnd || 'its period end'}. ${plan.problems.join(' ')}`.trim());
  }
  const received = input.receivedDate || new Date().toISOString().slice(0, 10);
  const first = statementTable(plan, report, statement, fund, received, pages, pack?.reading ?? null);
  const second = plan.positions.length ? positionTable(plan, fund, pages) : null;
  const packParts = pack ? packTables(pack, plan, fund, instance.file_name, pages) : [];

  const batchId = await openDirectBatch(database, {
    clientId,
    importInstanceId: instance.id,
    fileName: instance.file_name,
    mapCode: 'NAV_REPORT',
    sourceCode: ADMIN_SOURCE,
    asOfDate: plan.periodEnd,
    userId: input.userId ?? null,
  });
  const journal: JournalEntry[] = [];
  const recorder: LoadRecorder | undefined = batchId ? { journal: (entry) => { journal.push(entry); } } : undefined;
  const startedAt = new Date().toISOString();
  const results: FeedLoadResult[] = [];
  try {
    try {
      results.push(await executeParsedFeed(first.map, instance.file_name, first.table, plan.periodEnd, database, clientId, ADMIN_SOURCE, {
        provenance: { instanceId: instance.id, tableId: 'nav-report-statement' },
        recorder,
        batchId: batchId || undefined,
      }));
      if (second) {
        // A person who confirms the report has seen the rows close to a record on file and left them: those load
        // as new records. A row that matches two records exactly still stops the load, as before.
        const close = input.confirmed === true
          ? (await executeParsedFeed(second.map, instance.file_name, second.table, plan.periodEnd, database, clientId, ADMIN_SOURCE, { dryRun: true }))
            .resolutions.filter((item) => item.via === 'fuzzy')
            .map((item) => ({ domainCode: item.domainCode, fileCode: item.fileCode, action: 'create' as const }))
          : [];
        results.push(await executeParsedFeed(second.map, instance.file_name, second.table, plan.periodEnd, database, clientId, ADMIN_SOURCE, {
          provenance: { instanceId: instance.id, tableId: 'nav-report-positions' },
          recorder,
          batchId: batchId || undefined,
          ...(close.length ? { decisions: close } : {}),
        }));
      }
      // The pack's parts load after the positions, so a valuation finds the position the schedule just loaded.
      for (const part of packParts) {
        results.push(await executeParsedFeed(part.map, instance.file_name, part.table, plan.periodEnd, database, clientId, ADMIN_SOURCE, {
          provenance: { instanceId: instance.id, tableId: part.tableId },
          recorder,
          batchId: batchId || undefined,
        }));
      }
    } finally {
      if (batchId && journal.length) await writeJournal(database, batchId, journal);
    }
  } catch (error) {
    if (batchId) await finishDirectBatch(database, batchId, { status: 'FAILED', result: null, errorMessage: error instanceof Error ? error.message : 'The load failed.' });
    throw error;
  }
  const result = combined(results, plan, instance.file_name);
  const needsResolution = result.resolutions.length > 0;
  const failed = needsResolution || result.domains.some((domain) => domain.failed > 0) || result.errors.length > 0;
  if (batchId) await finishDirectBatch(database, batchId, { status: failed ? 'FAILED' : 'PROMOTED', result, errorMessage: failed ? (result.errors.slice(0, 3).join(' ') || `${result.resolutions.length} records match more than one stored record.`) : null });

  const runs = Array.isArray(instance.runs) ? instance.runs : [];
  const summary = resultDigest(result);
  runs.push({
    startedAt,
    completedAt: new Date().toISOString(),
    asOfDate: plan.periodEnd,
    status: failed ? 'FAILED' : 'SUCCEEDED',
    created: result.domains.reduce((total, domain) => total + domain.created, 0),
    matched: result.domains.reduce((total, domain) => total + domain.matched, 0),
    failed: result.domains.reduce((total, domain) => total + domain.failed, 0),
  });
  const saved = await database.schema('entity_instances').from('import_instances').update({
    status: failed ? 'FAILED' : 'SUCCEEDED',
    completed_at: new Date().toISOString(),
    as_of_date: plan.periodEnd,
    source_code: ADMIN_SOURCE,
    map_code: 'NAV_REPORT',
    result,
    runs,
    error_message: failed ? (result.errors.slice(0, 3).join(' ') || 'Some records were refused. Open the batch to see which.') : null,
  }).eq('id', instance.id).eq('client_id', clientId);
  if (saved.error) throw new Error(saved.error.message);

  return {
    instanceId: instance.id,
    fileName: instance.file_name,
    fund: { id: fund.id, code: fund.entity_code, name: fund.entity_name, matchedBy: resolution.matchedBy },
    confirmedBy: input.confirmed === true ? 'a person' : 'nobody: nothing needed a person',
    statement: { code: statement.code, name: statement.name, created: !statement.exists },
    periodEnd: plan.periodEnd,
    comparativeDate: plan.comparativeDate,
    months: plan.months,
    batchId,
    status: failed ? 'FAILED' : 'SUCCEEDED',
    statementLoad: digestLoad(results[0]),
    positionLoad: second ? digestLoad(results[1]) : null,
    /** Each part of the pack loaded, by its map's name. */
    packLoad: results.slice(second ? 2 : 1).map((result, index) => ({ label: packParts[index]?.map.name ?? result.mapCode, load: digestLoad(result) })),
    pack: describePack(pack),
    summary,
    reportChecks: { total: report.checks.length, ties: report.checks.filter((check) => check.result === 'Ties').length },
    problems: plan.problems,
  };
}
