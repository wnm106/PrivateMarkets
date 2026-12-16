import type { SupabaseClient } from '@supabase/supabase-js';
import { ManualOverrideError, refreshCalculations, writeManualOverride } from './source-write';
import { readStatementSeries } from './borrower-financials-store';
import { knowledgeInstant, loadEntities } from './fund-surface';
import { BASIS_FIELD, PERIOD_TYPE_FIELD, PLAN_STATEMENT_LINK } from './statement-book';
import { statementCode, statementName, type StatementPeriodType } from './financial-package/load-table';
import type { PeriodBasis } from './financial-package/periods';

/*
 * A borrower's twelve-month figures entered by hand.
 *
 * When fewer than four quarters are on file (a new borrower, or the first quarters after close) the statement book
 * starts its twelve months from a twelve-month statement: an LTM, or a full year. A person enters that statement's
 * figures on the deal's Financials tab, from the CIM, the model or the lender presentation. The figures go onto the
 * borrower's statement record with the same key a loaded file would use (issuer, period end, period type, basis), as
 * Manual Entry values: a source of their own, so nothing a file loaded is changed, with who saved them, when (Known)
 * and why (the reason). They hold from the period end (As Of). A file loaded later for the same key adds its own
 * source beside them.
 */

const TWELVE_MONTH_TYPES: StatementPeriodType[] = ['LTM', 'YEAR'];
const BASES: PeriodBasis[] = ['ACTUAL', 'UNDERWRITTEN'];
const PERIOD_END_FIELD = 'STATEMENT_END';
const REPORTED_LINK = 'STATEMENT_ISSUER';
const NUMERIC = new Set(['NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL']);

export interface StatementEntryInput {
  issuerId: string;
  periodEnd: string;
  periodType: string;
  basis?: string | null;
  /** Line code to amount, in the stored sign (costs positive), whole units. */
  figures: Record<string, unknown>;
  reason: string;
  /** The client a new statement record belongs to, as the caller may create records in. */
  clientId: string;
}

export interface StatementEntryResult {
  entityId: string;
  entityCode: string;
  entityName: string;
  created: boolean;
  written: string[];
}

const dateOnly = (value: unknown) => String(value ?? '').slice(0, 10);
const keyText = (value: unknown) => String(value ?? '').trim().toUpperCase();

function monthEnd(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate() === day;
}

/** Validate the entry and keep only the figures that are stored statement lines, as numbers. */
export function statementEntryFigures(
  input: Pick<StatementEntryInput, 'periodEnd' | 'periodType' | 'basis' | 'figures' | 'reason'>,
  register: Array<{ attribute_code: string; data_type: string | null; derivation_formula: string | null }>,
): { periodEnd: string; periodType: StatementPeriodType; basis: PeriodBasis; figures: Array<[string, number]> } {
  const periodEnd = dateOnly(input.periodEnd);
  if (!monthEnd(periodEnd)) throw new ManualOverrideError('INVALID_VALUE', 'The period end must be the last day of a month.');
  const periodType = keyText(input.periodType) as StatementPeriodType;
  if (!TWELVE_MONTH_TYPES.includes(periodType)) throw new ManualOverrideError('INVALID_VALUE', 'Enter twelve months: an LTM or a full year.');
  const basis = (keyText(input.basis) || 'ACTUAL') as PeriodBasis;
  if (!BASES.includes(basis)) throw new ManualOverrideError('INVALID_VALUE', 'The basis must be Actual or Underwritten.');
  if (!String(input.reason ?? '').trim()) throw new ManualOverrideError('REASON_REQUIRED', 'Say where the figures come from.');
  const lines = new Map(register.map((row) => [row.attribute_code, row]));
  const figures: Array<[string, number]> = [];
  for (const [code, raw] of Object.entries(input.figures || {})) {
    if (raw == null || String(raw).trim() === '') continue;
    const line = lines.get(code);
    if (!line || line.derivation_formula || !NUMERIC.has(String(line.data_type || '').toUpperCase())) {
      throw new ManualOverrideError('INVALID_VALUE', `${code} is not a statement line that is entered (calculated lines are worked out).`);
    }
    const value = Number(String(raw).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(value)) throw new ManualOverrideError('INVALID_VALUE', `${code}: "${raw}" is not a number.`);
    figures.push([code, value]);
  }
  if (figures.length === 0) throw new ManualOverrideError('INVALID_VALUE', 'Enter at least one figure.');
  return { periodEnd, periodType, basis, figures };
}

export async function enterStatementFigures(supabase: SupabaseClient, input: StatementEntryInput): Promise<StatementEntryResult> {
  const registerRead = await supabase
    .from('attribute_register')
    .select('id, attribute_code, data_type, derivation_formula')
    .eq('domain_code', 'STATEMENT_PERIOD');
  if (registerRead.error) throw new Error(registerRead.error.message);
  const register = registerRead.data || [];
  const entry = statementEntryFigures(input, register);
  const fieldOf = new Map(register.map((row) => [row.attribute_code, row]));
  for (const code of [PERIOD_END_FIELD, PERIOD_TYPE_FIELD, BASIS_FIELD]) {
    if (!fieldOf.has(code)) throw new ManualOverrideError('NOT_SET_UP', `${code} is not set up.`);
  }

  const [issuer] = await loadEntities(supabase, [input.issuerId]);
  if (!issuer) throw new ManualOverrideError('NO_ACCESS', 'That borrower was not found, or you may not read it.');
  if (issuer.domain_code !== 'ISSUER') throw new ManualOverrideError('INVALID_VALUE', 'Statements belong to a borrower (an issuer record).');

  // The borrower's statements as of the period end, to find one with the same key and to name a new one like the rest.
  const link = entry.basis === 'ACTUAL' ? REPORTED_LINK : PLAN_STATEMENT_LINK;
  const series = await readStatementSeries(supabase, input.issuerId, entry.periodEnd, knowledgeInstant(null), link);
  const sameKey = series.periods.find((period) => period.end === entry.periodEnd
    && (period.periodType || 'QUARTER') === entry.periodType
    && (keyText(series.storedOf.get(period.entityId || '')?.[BASIS_FIELD]) || 'ACTUAL') === entry.basis);
  const records = await loadEntities(supabase, series.periods.map((period) => period.entityId).filter((id): id is string => Boolean(id)));
  const same = sameKey ? records.find((row) => row.id === sameKey.entityId) || null : null;

  let entityId = same?.id || '';
  let entityCode = same?.entity_code || '';
  let entityName = same?.entity_name || '';
  const created = !same;
  if (!same) {
    entityCode = statementCode(records.map((row) => row.entity_code), issuer.entity_code, entry.periodEnd, entry.basis, entry.periodType);
    entityName = statementName(issuer.entity_name, entry.periodEnd, entry.basis, entry.periodType);
    const inserted = await supabase
      .from('master_entities')
      .insert({ entity_code: entityCode, entity_name: entityName, domain_code: 'STATEMENT_PERIOD', client_id: input.clientId })
      .select('id')
      .single();
    if (inserted.error) throw new Error(inserted.error.message);
    entityId = String(inserted.data.id);
    const linked = await supabase.from('entity_relationships').insert({
      parent_entity_id: entityId,
      child_entity_id: input.issuerId,
      relationship_type: link === REPORTED_LINK ? 'Statement of issuer' : 'Plan statement of issuer',
      relationship_code: link,
      is_primary: true,
      valid_from: entry.periodEnd,
    });
    if (linked.error) throw new Error(linked.error.message);
  }

  const reason = String(input.reason).trim();
  const metadata = { enteredFor: 'TWELVE_MONTHS', issuerId: input.issuerId, periodEnd: entry.periodEnd, periodType: entry.periodType };
  const write = (code: string, value: unknown) => writeManualOverride(supabase as never, {
    entityId,
    attribute: { id: fieldOf.get(code)!.id, data_type: fieldOf.get(code)!.data_type },
    value,
    validFrom: entry.periodEnd,
    reason,
    metadata,
  });
  if (created) {
    // The statement's key, written like its figures so it has a source too.
    await write(PERIOD_END_FIELD, entry.periodEnd);
    await write(PERIOD_TYPE_FIELD, entry.periodType);
    await write(BASIS_FIELD, entry.basis);
  }
  const written: string[] = [];
  for (const [code, value] of entry.figures) {
    await write(code, value);
    written.push(code);
  }
  await refreshCalculations(supabase as never, entityId);
  return { entityId, entityCode, entityName, created, written };
}
