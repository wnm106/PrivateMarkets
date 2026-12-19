/**
 * The seeded credit agreement framework and house playbook, read from the seed file, and
 * readings of made-up agreements. For tests only.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanFramework, cleanPlaybook } from './framework';
import type { Basket, ExtractedField, FieldMap, FieldValue, Framework, Playbook } from './types';

const SEED = resolve(__dirname, '../../../../../supabase/seed/credit_agreement_framework.sql');

function between(text: string, tag: string): unknown {
  const open = text.indexOf(`$${tag}$`);
  const close = text.indexOf(`$${tag}$`, open + tag.length + 2);
  if (open < 0 || close < 0) throw new Error(`The seed has no $${tag}$ block.`);
  return JSON.parse(text.slice(open + tag.length + 2, close));
}

export function seededJson(): { framework: unknown; playbook: unknown } {
  const text = readFileSync(SEED, 'utf8');
  return { framework: between(text, 'framework'), playbook: between(text, 'playbook') };
}

export function seededFramework(): Framework {
  return {
    id: 'framework-1', clientId: null, typeId: 'type-ca', typeCode: 'CREDIT_AGREEMENT', code: 'CREDIT_AGREEMENT', name: 'Credit agreement',
    version: 1, status: 'PUBLISHED', definition: cleanFramework(seededJson().framework), publishedAt: '2026-12-01T00:00:00Z',
  };
}

export function seededPlaybook(): Playbook {
  return {
    id: 'playbook-1', clientId: null, typeId: 'type-ca', name: 'House standard', version: 1, status: 'PUBLISHED',
    definition: cleanPlaybook(seededJson().playbook), publishedAt: '2026-12-01T00:00:00Z',
  };
}

export function found(fieldCode: string, value: FieldValue, quote = `${fieldCode} clause`): ExtractedField {
  return {
    fieldCode, status: 'FOUND', value, note: null, confidence: 0.9, source: 'MODEL', definitions: [],
    citations: [{ chunkId: `chunk-${fieldCode}`, charStart: 0, charEnd: quote.length, page: 12, section: 'Section 7.1', quote, verified: true }],
  };
}

export function absent(fieldCode: string): ExtractedField {
  return { fieldCode, status: 'ABSENT', value: null, note: null, confidence: 0.8, source: 'MODEL', definitions: [], citations: [] };
}

export function notAddressed(fieldCode: string): ExtractedField {
  return { fieldCode, status: 'NOT_ADDRESSED', value: null, note: null, confidence: null, source: 'MODEL', definitions: [], citations: [] };
}

export const basket = (fixedUsd: number | null, growerPctEbitda: number | null, extra: Partial<Basket> = {}): Basket => ({
  fixedUsd, growerPctEbitda, testType: null, leverageCondition: null, reclassificationAllowed: null, ...extra,
});

export function fieldMap(fields: ExtractedField[]): FieldMap {
  return Object.fromEntries(fields.map((field) => [field.fieldCode, field]));
}

/** A tight lender-friendly agreement: every criterion strong, $100m EBITDA. */
export function strongDeal(): ExtractedField[] {
  return [
    found('closing_ebitda_usd', 100_000_000),
    found('jcrew_blocker', 'HARD'),
    found('serta_blocker', 'ALL_LENDERS_FULL'),
    found('chewy_blocker', 'FMV_BONA_FIDE'),
    found('plenum_double_dip', 'FULL'),
    found('sacred_rights', 'CLEAN'),
    found('maintenance_covenant', 'FULL_LEVERAGE_AND_FCCR'),
    found('addback_cap_pct', 15),
    found('addback_uncapped_categories', false),
    found('addback_lookforward_months', 12),
    found('ebitda_definition_quality', 'STRICT_GAAP'),
    found('ebitda_run_rate_revenue', false),
    found('equity_cure_per_4q', 2),
    found('equity_cure_total', 5),
    found('equity_cure_mandatory_paydown', true),
    found('equity_cure_netting', false),
    found('equity_cure_builder_credit', false),
    found('incremental_free_clear', basket(50_000_000, null, { testType: 'FIXED' })),
    found('incremental_ratio_test', 'CLOSING_LEVERAGE'),
    found('unsub_permitted', false),
    absent('unsub_investment_basket'),
    found('ratio_investments', false),
    found('rp_ratio_test', 'PROHIBITED_UNTIL_DELEVER'),
    absent('rp_day1_basket'),
    found('asset_sale_sweep_pct', 100),
    found('asset_sale_stepdowns', false),
    found('asset_sale_reinvestment_days', 180),
    found('reclassification', 'NONE'),
    found('basket_stacking', 'NONE'),
    found('mfn_present', true),
    found('mfn_bps', 50),
    found('mfn_life_of_loan', true),
    found('mfn_scope', 'ALL_PARI_DEBT'),
    found('call_protection', 'STEPDOWN_102_101'),
    found('change_of_control', 'STRICT_EOD'),
    found('monthly_financials', true),
    found('quarterly_reporting_days', 45),
    found('annual_reporting_days', 90),
    found('assignment_free_on_eod', true),
    found('dq_list_scope', 'COMPETITORS_ONLY'),
    found('spread_bps', 575),
  ];
}

/** The strong deal with some fields replaced. */
export function dealWith(...changes: ExtractedField[]): FieldMap {
  const map = fieldMap(strongDeal());
  for (const change of changes) map[change.fieldCode] = change;
  return map;
}
