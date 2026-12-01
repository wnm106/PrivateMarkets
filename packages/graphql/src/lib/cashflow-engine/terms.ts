/**
 * The terms resolver: one typed snapshot of what a projection needs, from the records a deal
 * already holds. Each term is read from the highest-ranked record that supplies it:
 *
 *   contract (INTEREST_CONTRACT under the security)  >  security master  >  tranche  >  deal
 *
 * The ranking is the TERM_RANKING table below, not branches on instrument type. A term no record
 * supplies takes a stated default and is listed in `assumptions`, so a gap is never a silent zero.
 * Every resolved term records its source, which is what right-click on a projected figure opens.
 */

import { attributeText } from '../attribute-text';
import { addMonths, BUSINESS_DAYS, DAY_COUNTS, FREQUENCIES, STUBS, type BusinessDay, type DayCount, type Frequency, type Stub } from './dates';
import type { FlatIndex, InstrumentTerms, PrincipalEvent, PrincipalKind, RateLeg, RateTerm, ResetMethod, Rounding, TermSource } from './types';

export interface TermRecord {
  id: string;
  name?: string | null;
  attributes: Record<string, unknown>;
}

export interface TermRecords {
  /** What positions point at: the tranche (or the security when there is no tranche). */
  instrumentId: string;
  name: string;
  /** The deal's close date: when the facility starts. */
  startDate: string | null;
  tranche: TermRecord | null;
  security: TermRecord | null;
  contracts: TermRecord[];
  /** AMORTIZATION rows under the security: draws and principal payments. */
  schedule: TermRecord[];
  deal: TermRecord | null;
}

/** Attribute codes the resolver reads, by entity type, so a server loader can fetch exactly these. */
export const TERM_ATTRIBUTES = {
  INTEREST_CONTRACT: [
    'CONTRACT_SEQUENCE', 'CONTRACT_LABEL', 'CONTRACT_KIND', 'CONTRACT_STATUS', 'CONTRACT_EFFECTIVE_DATE', 'CONTRACT_END_DATE',
    'CONTRACT_CURRENCY', 'CONTRACT_AMOUNT', 'CONTRACT_RATE_TYPE', 'CONTRACT_BASE_RATE', 'CONTRACT_BASE_RATE_FIXING',
    'CONTRACT_SPREAD_BPS', 'CONTRACT_FIXED_RATE', 'CONTRACT_CREDIT_ADJUSTMENT_BPS', 'CONTRACT_FLOOR_RATE', 'CONTRACT_FLOOR_APPLIES_TO',
    'CONTRACT_CAP_RATE', 'CONTRACT_CAP_APPLIES_TO', 'CONTRACT_PIK_ELECTION', 'CONTRACT_PIK_RATE', 'CONTRACT_UNFUNDED_RATE',
    'CONTRACT_DAY_COUNT', 'CONTRACT_ACCRUAL_METHOD', 'CONTRACT_RESET_METHOD', 'CONTRACT_LOOKBACK_DAYS', 'CONTRACT_PAYMENT_FREQUENCY',
    'CONTRACT_BUSINESS_DAY_CONVENTION', 'CONTRACT_ACCRUAL_ADJUSTED', 'CONTRACT_STUB', 'CONTRACT_ROLL_DAY', 'CONTRACT_RATE_ROUNDING',
    'CONTRACT_RATE_DECIMALS',
  ],
  SECURITY: [
    'CURRENCY', 'MATURITY_DATE', 'ORIGINAL_PRINCIPAL_AMOUNT', 'INSTRUMENT_TYPE', 'IS_FIXED_RATE', 'COUPON_RATE', 'SPREAD_BPS',
    'BENCHMARK_REFERENCE_RATE', 'DAY_COUNT_CONVENTION', 'INTEREST_PAYMENT_FREQUENCY', 'PIK_MARGIN',
  ],
  AMORTIZATION: ['AMORT_DATE', 'AMORT_TYPE', 'AMORT_PRINCIPAL_AMOUNT', 'AMORT_STATUS'],
  DEAL_TRANCHE: ['TRANCHE_SIZE', 'TRANCHE_PRICING', 'TRANCHE_IS_UNFUNDED', 'TRANCHE_COMMITMENT_FEE_PCT'],
  DEAL: ['SERVICING_INDEX_RATE', 'DEAL_BASE_RATE', 'SERVICING_UNDRAWN_FEE_PCT', 'SERVICING_PIK_RATE', 'SERVICING_AMORTIZATION_PCT'],
} as const;

const DRAW_TYPES = new Set(['DELAYED_DRAW', 'REVOLVER_DRAW']);
const REPAY_TYPES: Record<string, PrincipalKind> = {
  SCHEDULED: 'SCHEDULED',
  BULLET: 'BALLOON',
  EXCESS_CASH_FLOW: 'SWEEP',
  MANDATORY_PREPAY: 'PREPAY',
  VOLUNTARY: 'PREPAY',
};
const DEFAULT_TERM_YEARS = 7;

export function text(raw: unknown): string {
  return attributeText(raw).trim();
}

export function numberOf(raw: unknown): number | null {
  const body = text(raw).replace(/[$,%\s]/g, '');
  if (!body) return null;
  const value = Number(body);
  return Number.isFinite(value) ? value : null;
}

function boolOf(raw: unknown): boolean | null {
  const value = text(raw).toLowerCase();
  if (value === 'true' || value === 'yes' || value === '1') return true;
  if (value === 'false' || value === 'no' || value === '0') return false;
  return null;
}

function dayOf(raw: unknown): string | null {
  const value = text(raw).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function codeIn<T extends string>(raw: unknown, allowed: readonly T[]): T | null {
  const value = text(raw).toUpperCase().replace(/[\s/-]+/g, '_');
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/** What a tranche pricing label says, such as "SOFR + 575, 1.00% floor" or "11.0% cash + 3.0% PIK". */
export interface PricingText {
  index: string | null;
  spread: number | null;
  fixed: number | null;
  pik: number | null;
  floor: number | null;
}

/** The shorthand a schedule of investments uses for an index: "S + 6.25%" is SOFR, "L + 550" is LIBOR. */
const INDEX_SHORTHAND: Record<string, string> = { S: 'SOFR', L: 'LIBOR', E: 'EURIBOR', SN: 'SONIA', C: 'CORRA' };

export function parsePricing(label: string | null | undefined): PricingText {
  const value = label || '';
  const floating = value.match(/(?<![A-Za-z])(SOFR|EURIBOR|SONIA|ESTR|CORRA|SARON|TONA|BBSW|PRIME|LIBOR|SN|S|L|E|C)\s*\+\s*(\d+(?:\.\d+)?)(\s*%)?/i);
  const floor = value.match(/(\d+(?:\.\d+)?)\s*%\s*floor/i);
  const pik = value.match(/(\d+(?:\.\d+)?)\s*%\s*PIK/i);
  const cash = value.match(/(\d+(?:\.\d+)?)\s*%\s*cash/i);
  const bare = !floating && !cash && !pik ? value.match(/(\d+(?:\.\d+)?)\s*%/) : null;
  const word = floating ? floating[1].toUpperCase() : null;
  return {
    index: word ? INDEX_SHORTHAND[word] || word : null,
    // A spread with a percent sign is in percent ("S + 6.25%"); without one it is in basis points ("SOFR + 575").
    spread: floating ? Number(floating[2]) / (floating[3] ? 100 : 10000) : null,
    fixed: cash ? Number(cash[1]) / 100 : bare ? Number(bare[1]) / 100 : null,
    pik: pik ? Number(pik[1]) / 100 : null,
    floor: floor ? Number(floor[1]) / 100 : null,
  };
}

/** The index a pricing word or currency means when the records name none. */
function defaultIndex(word: string | null, currency: string): string {
  const family = (word || '').toUpperCase();
  if (family === 'SOFR' || (!family && currency === 'USD')) return 'TERM_SOFR_3M';
  if (family === 'EURIBOR' || (!family && currency === 'EUR')) return 'EURIBOR_3M';
  if (family === 'SONIA' || (!family && currency === 'GBP')) return 'SONIA';
  return family || 'TERM_SOFR_3M';
}

interface Candidate<T> {
  level: TermSource['level'];
  record: TermRecord | null;
  domainCode: string;
  code: string;
  label: string;
  read: (raw: unknown) => T | null;
}

/** Which records each term is read from, highest rank first. */
const TERM_RANKING = {
  spreadBps: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_SPREAD_BPS', label: 'Spread (bps)' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'SPREAD_BPS', label: 'Spread (bps)' },
  ],
  dayCount: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_DAY_COUNT', label: 'Day Count' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'DAY_COUNT_CONVENTION', label: 'Day Count Convention' },
  ],
  frequency: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_PAYMENT_FREQUENCY', label: 'Payment Frequency' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'INTEREST_PAYMENT_FREQUENCY', label: 'Interest Payment Frequency' },
  ],
  index: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_BASE_RATE', label: 'Base Rate' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'BENCHMARK_REFERENCE_RATE', label: 'Benchmark Reference Rate' },
  ],
  pikRate: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_PIK_RATE', label: 'PIK Rate' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'PIK_MARGIN', label: 'PIK Margin' },
  ],
  fixedRate: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_FIXED_RATE', label: 'Fixed Rate' },
    { level: 'SECURITY', domainCode: 'SECURITY', code: 'COUPON_RATE', label: 'Coupon Rate' },
  ],
  unfundedFee: [
    { level: 'CONTRACT', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_UNFUNDED_RATE', label: 'Unfunded Rate' },
    { level: 'TRANCHE', domainCode: 'DEAL_TRANCHE', code: 'TRANCHE_COMMITMENT_FEE_PCT', label: 'Commitment Fee' },
    { level: 'DEAL', domainCode: 'DEAL', code: 'SERVICING_UNDRAWN_FEE_PCT', label: 'Undrawn Fee' },
  ],
  flatIndex: [
    { level: 'DEAL', domainCode: 'DEAL', code: 'SERVICING_INDEX_RATE', label: 'Index Rate' },
    { level: 'DEAL', domainCode: 'DEAL', code: 'DEAL_BASE_RATE', label: 'Base Rate' },
  ],
} as const;

function source(level: TermSource['level'], record: TermRecord | null, domainCode: string | null, code: string | null, label: string, raw: string | null): TermSource {
  return { level, entityId: record?.id ?? null, domainCode, attributeCode: code, label, raw };
}

const DEFAULT_SOURCE = (label: string, raw: string | null = null): TermSource => source('DEFAULT', null, null, null, label, raw);

/** Resolve one instrument's terms. Returns null when there is nothing to project (no start or no size). */
export function resolveTerms(records: TermRecords): { terms: InstrumentTerms | null; flat: FlatIndex | null } {
  const sources: Record<string, TermSource> = {};
  const assumptions: string[] = [];
  const { tranche, security, deal } = records;
  const attr = (record: TermRecord | null, code: string) => (record ? record.attributes[code] : undefined);

  const contracts = records.contracts
    .filter((row) => !['CANCELLED'].includes(text(row.attributes.CONTRACT_STATUS).toUpperCase()))
    .filter((row) => !['UNFUNDED', 'LETTER_OF_CREDIT'].includes(text(row.attributes.CONTRACT_KIND).toUpperCase()))
    .sort((a, b) =>
      (dayOf(a.attributes.CONTRACT_EFFECTIVE_DATE) || '').localeCompare(dayOf(b.attributes.CONTRACT_EFFECTIVE_DATE) || '')
      || (numberOf(a.attributes.CONTRACT_SEQUENCE) ?? 0) - (numberOf(b.attributes.CONTRACT_SEQUENCE) ?? 0));
  const unfundedContract = records.contracts.find((row) => ['UNFUNDED', 'DELAYED_DRAW'].includes(text(row.attributes.CONTRACT_KIND).toUpperCase()));
  const lead = contracts[0] || null;
  const pricingRaw = text(attr(tranche, 'TRANCHE_PRICING'));
  const pricing = parsePricing(pricingRaw);
  const pricingSource = (label: string) => source('TRANCHE', tranche, 'DEAL_TRANCHE', 'TRANCHE_PRICING', label, pricingRaw || null);

  /** The first candidate with a value, recorded as the term's source. */
  function rank<T>(term: string, list: ReadonlyArray<{ level: string; domainCode: string; code: string; label: string }>, read: (raw: unknown) => T | null, contract: TermRecord | null = lead): T | null {
    for (const item of list) {
      const record = item.level === 'CONTRACT' ? contract : item.level === 'SECURITY' ? security : item.level === 'TRANCHE' ? tranche : deal;
      const raw = attr(record, item.code);
      const value = raw === undefined ? null : read(raw);
      if (value != null) {
        sources[term] = source(item.level as TermSource['level'], record, item.domainCode, item.code, item.label, text(raw));
        return value;
      }
    }
    return null;
  }

  const startDate = records.startDate ? records.startDate.slice(0, 10) : null;
  if (!startDate) return { terms: null, flat: null };
  sources.startDate = source('DEAL', deal, 'DEAL', null, 'Close date', startDate);

  const currency = text(attr(security, 'CURRENCY')) || text(attr(lead, 'CONTRACT_CURRENCY')) || 'USD';
  sources.currency = text(attr(security, 'CURRENCY'))
    ? source('SECURITY', security, 'SECURITY', 'CURRENCY', 'Currency', currency)
    : DEFAULT_SOURCE('Currency', currency);

  // Size: the tranche, then the security, then the contracts.
  let commitment = numberOf(attr(tranche, 'TRANCHE_SIZE'));
  if (commitment != null && commitment > 0) sources.commitment = source('TRANCHE', tranche, 'DEAL_TRANCHE', 'TRANCHE_SIZE', 'Tranche Size', text(attr(tranche, 'TRANCHE_SIZE')));
  else {
    commitment = numberOf(attr(security, 'ORIGINAL_PRINCIPAL_AMOUNT'));
    if (commitment != null && commitment > 0) sources.commitment = source('SECURITY', security, 'SECURITY', 'ORIGINAL_PRINCIPAL_AMOUNT', 'Original Principal Amount', text(attr(security, 'ORIGINAL_PRINCIPAL_AMOUNT')));
    else {
      commitment = contracts.reduce((sum, row) => sum + (numberOf(row.attributes.CONTRACT_AMOUNT) || 0), 0);
      if (commitment > 0) sources.commitment = source('CONTRACT', lead, 'INTEREST_CONTRACT', 'CONTRACT_AMOUNT', 'Amount', String(commitment));
    }
  }
  if (!commitment || commitment <= 0) return { terms: null, flat: null };

  const unfunded = boolOf(attr(tranche, 'TRANCHE_IS_UNFUNDED')) === true;
  const fundedAtStart = unfunded ? 0 : commitment;
  sources.fundedAtStart = unfunded
    ? source('TRANCHE', tranche, 'DEAL_TRANCHE', 'TRANCHE_IS_UNFUNDED', 'Unfunded', 'true')
    : sources.commitment;

  // Maturity: the security, then the last contract end, then a default term.
  let maturityDate = dayOf(attr(security, 'MATURITY_DATE'));
  if (maturityDate && maturityDate > startDate) sources.maturityDate = source('SECURITY', security, 'SECURITY', 'MATURITY_DATE', 'Maturity Date', maturityDate);
  else {
    const lastEnd = contracts.map((row) => dayOf(row.attributes.CONTRACT_END_DATE)).filter((day): day is string => Boolean(day)).sort().pop() || null;
    if (lastEnd && lastEnd > startDate) {
      maturityDate = lastEnd;
      sources.maturityDate = source('CONTRACT', contracts[contracts.length - 1], 'INTEREST_CONTRACT', 'CONTRACT_END_DATE', 'End Date', lastEnd);
    } else {
      maturityDate = addMonths(startDate, DEFAULT_TERM_YEARS * 12);
      sources.maturityDate = DEFAULT_SOURCE('Maturity', maturityDate);
      assumptions.push(`No maturity date after close; assumed ${DEFAULT_TERM_YEARS} years, ${maturityDate}.`);
    }
  }

  // Fixed or floating.
  const rateTypeOf = (record: TermRecord | null) => text(attr(record, 'CONTRACT_RATE_TYPE')).toUpperCase();
  const securityFixed = boolOf(attr(security, 'IS_FIXED_RATE'));
  const isFixedFor = (contract: TermRecord | null): boolean => {
    const type = rateTypeOf(contract);
    if (type === 'FIXED') return true;
    if (type === 'FLOATING' || type === 'BASE_RATE') return false;
    if (securityFixed != null) return securityFixed;
    if (pricing.index) return false;
    if (pricing.fixed != null) return true;
    return false;
  };

  const dayCountRead = (raw: unknown) => codeIn<DayCount>(raw, DAY_COUNTS);
  const frequencyRead = (raw: unknown) => codeIn<Frequency>(raw, FREQUENCIES);
  const pct = (raw: unknown) => { const value = numberOf(raw); return value == null ? null : value / 100; };
  const bps = (raw: unknown) => { const value = numberOf(raw); return value == null ? null : value / 10000; };

  const firstFixed = isFixedFor(lead);
  let dayCount = rank('dayCount', TERM_RANKING.dayCount, dayCountRead);
  if (!dayCount) {
    dayCount = firstFixed ? 'THIRTY_360' : ['GBP', 'AUD', 'CAD', 'NZD', 'HKD', 'SGD'].includes(currency.toUpperCase()) ? 'ACT_365F' : 'ACT_360';
    sources.dayCount = DEFAULT_SOURCE('Day count', dayCount);
    assumptions.push(`No day count on the records; ${firstFixed ? 'fixed rate, so 30/360' : `floating ${currency}, so ${dayCount === 'ACT_360' ? 'Actual/360' : 'Actual/365'}`}.`);
  }
  let frequency = rank('frequency', TERM_RANKING.frequency, frequencyRead);
  if (!frequency) {
    frequency = 'QUARTERLY';
    sources.frequency = DEFAULT_SOURCE('Payment frequency', 'QUARTERLY');
    assumptions.push('No payment frequency on the records; assumed quarterly.');
  }
  const businessDay = codeIn<BusinessDay>(attr(lead, 'CONTRACT_BUSINESS_DAY_CONVENTION'), BUSINESS_DAYS) || 'MODIFIED_FOLLOWING';
  const stub = codeIn<Stub>(attr(lead, 'CONTRACT_STUB'), STUBS) || 'SHORT_FINAL';
  const rollDay = numberOf(attr(lead, 'CONTRACT_ROLL_DAY'));
  const adjustAccrual = boolOf(attr(lead, 'CONTRACT_ACCRUAL_ADJUSTED')) ?? !firstFixed;
  assumptions.push('Business days skip weekends only; holiday calendars are not loaded yet.');

  /** One contract's rate leg, falling back to the security, tranche and deal for each term. */
  const legFor = (contract: TermRecord | null, termKey: string): RateLeg => {
    const fixed = isFixedFor(contract);
    const tag = (term: string) => `${term}${termKey}`;
    let fixedRate: number | null = null;
    let spread = 0;
    let index: string | null = null;
    if (fixed) {
      fixedRate = rank(tag('fixedRate'), TERM_RANKING.fixedRate, pct, contract);
      if (fixedRate == null && pricing.fixed != null) {
        fixedRate = pricing.fixed;
        sources[tag('fixedRate')] = pricingSource('Tranche pricing');
      }
      if (fixedRate == null) {
        fixedRate = 0;
        sources[tag('fixedRate')] = DEFAULT_SOURCE('Fixed rate', '0');
        assumptions.push('Fixed rate with no coupon on the records; projected at 0%.');
      }
    } else {
      const spreadValue = rank(tag('spread'), TERM_RANKING.spreadBps, bps, contract);
      if (spreadValue != null) spread = spreadValue;
      else if (pricing.spread != null) {
        spread = pricing.spread;
        sources[tag('spread')] = pricingSource('Tranche pricing');
      } else {
        sources[tag('spread')] = DEFAULT_SOURCE('Spread', '0');
        assumptions.push('Floating rate with no spread on the records; projected at the index alone.');
      }
      index = rank(tag('index'), TERM_RANKING.index, (raw) => text(raw).toUpperCase() || null, contract);
      if (!index) {
        index = defaultIndex(pricing.index, currency.toUpperCase());
        sources[tag('index')] = pricing.index ? pricingSource('Tranche pricing') : DEFAULT_SOURCE('Index', index);
        if (!pricing.index) assumptions.push(`No index on the records; assumed ${index}.`);
      }
    }
    let floor = pct(attr(contract, 'CONTRACT_FLOOR_RATE'));
    if (floor != null) sources[tag('floor')] = source('CONTRACT', contract, 'INTEREST_CONTRACT', 'CONTRACT_FLOOR_RATE', 'Floor', text(attr(contract, 'CONTRACT_FLOOR_RATE')));
    else if (!fixed && pricing.floor != null) { floor = pricing.floor; sources[tag('floor')] = pricingSource('Tranche pricing'); }
    const cap = pct(attr(contract, 'CONTRACT_CAP_RATE'));
    if (cap != null) sources[tag('cap')] = source('CONTRACT', contract, 'INTEREST_CONTRACT', 'CONTRACT_CAP_RATE', 'Cap', text(attr(contract, 'CONTRACT_CAP_RATE')));
    const adjustment = bps(attr(contract, 'CONTRACT_CREDIT_ADJUSTMENT_BPS')) ?? 0;
    if (adjustment) sources[tag('adjustment')] = source('CONTRACT', contract, 'INTEREST_CONTRACT', 'CONTRACT_CREDIT_ADJUSTMENT_BPS', 'Credit Adjustment (bps)', text(attr(contract, 'CONTRACT_CREDIT_ADJUSTMENT_BPS')));

    const election = text(attr(contract, 'CONTRACT_PIK_ELECTION')).toUpperCase();
    let pikRate = election === 'CASH' ? 0 : rank(tag('pik'), TERM_RANKING.pikRate, pct, contract);
    if (pikRate == null && pricing.pik != null) { pikRate = pricing.pik; sources[tag('pik')] = pricingSource('Tranche pricing'); }
    if (pikRate == null) {
      const dealPik = pct(attr(deal, 'SERVICING_PIK_RATE'));
      if (dealPik) { pikRate = dealPik; sources[tag('pik')] = source('DEAL', deal, 'DEAL', 'SERVICING_PIK_RATE', 'PIK Rate', text(attr(deal, 'SERVICING_PIK_RATE'))); }
    }

    const reset = (codeIn<ResetMethod>(attr(contract, 'CONTRACT_RESET_METHOD'), ['IN_ADVANCE', 'IN_ARREARS', 'LOOKBACK', 'OBSERVATION_SHIFT', 'LOCKOUT', 'PAYMENT_DELAY', 'LAST_RESET', 'NOT_APPLICABLE'] as const))
      || (index && /COMPOUNDED|AVERAGE|^SOFR$|SONIA|ESTR|SARON|TONA|CORRA/.test(index) && !/^TERM_/.test(index) ? 'IN_ARREARS' : 'IN_ADVANCE');
    const accrual = text(attr(contract, 'CONTRACT_ACCRUAL_METHOD')).toUpperCase();
    const accrualMethod = accrual === 'COMPOUNDED' || (index || '').endsWith('_COMPOUNDED') ? 'COMPOUNDED'
      : accrual === 'SIMPLE_AVERAGE' || (index || '').endsWith('_AVERAGE') ? 'SIMPLE_AVERAGE'
      : reset === 'IN_ADVANCE' || reset === 'LAST_RESET' ? 'SIMPLE' : 'COMPOUNDED';
    const fixing = pct(attr(contract, 'CONTRACT_BASE_RATE_FIXING'));
    if (fixing != null) sources[tag('fixing')] = source('CONTRACT', contract, 'INTEREST_CONTRACT', 'CONTRACT_BASE_RATE_FIXING', 'Base Rate Fixing', text(attr(contract, 'CONTRACT_BASE_RATE_FIXING')));
    return {
      kind: fixed ? 'FIXED' : 'FLOATING',
      fixedRate,
      index,
      currency,
      resetMethod: reset,
      accrualMethod,
      lookbackDays: numberOf(attr(contract, 'CONTRACT_LOOKBACK_DAYS')) || 0,
      spread,
      adjustment,
      floor,
      floorAppliesTo: text(attr(contract, 'CONTRACT_FLOOR_APPLIES_TO')).toUpperCase() === 'ALL_IN' ? 'ALL_IN' : 'INDEX',
      cap,
      capAppliesTo: text(attr(contract, 'CONTRACT_CAP_APPLIES_TO')).toUpperCase() === 'INDEX' ? 'INDEX' : 'ALL_IN',
      rounding: (codeIn<Rounding>(attr(contract, 'CONTRACT_RATE_ROUNDING'), ['HALF_UP', 'HALF_EVEN', 'HALF_DOWN', 'TRUNCATE', 'NONE'] as const)) || 'NONE',
      decimals: numberOf(attr(contract, 'CONTRACT_RATE_DECIMALS')),
      pikRate: pikRate || 0,
      fixing,
    };
  };

  // Rate terms: each funded contract for its own dates; the last rolls on to maturity.
  const rateTerms: RateTerm[] = [];
  if (contracts.length) {
    contracts.forEach((contract, index) => {
      const from = dayOf(contract.attributes.CONTRACT_EFFECTIVE_DATE) || (index === 0 ? startDate : rateTerms[rateTerms.length - 1]?.to || startDate);
      const ownEnd = dayOf(contract.attributes.CONTRACT_END_DATE);
      const nextStart = dayOf(contracts[index + 1]?.attributes.CONTRACT_EFFECTIVE_DATE);
      const to = index === contracts.length - 1 ? maturityDate as string : (nextStart || ownEnd || maturityDate as string);
      const previous = rateTerms[rateTerms.length - 1];
      if (previous && from < previous.to) {
        assumptions.push(`${contracts.length} contracts are active together; each later contract replaces the earlier one from its effective date.`);
        previous.to = from;
      }
      const label = text(contract.attributes.CONTRACT_LABEL) || contract.name || `Contract ${index + 1}`;
      rateTerms.push({ from: index === 0 && from > startDate ? startDate : from, to, leg: legFor(contract, index === 0 ? '' : `#${index}`), contractId: contract.id, label });
      if (index === contracts.length - 1 && ownEnd && ownEnd < (maturityDate as string)) {
        assumptions.push(`Contract periods after ${ownEnd} are assumed to roll on the same terms to maturity.`);
        // A set fixing belongs to its own period; the roll uses the curve.
        rateTerms.push({ from: ownEnd, to: maturityDate as string, leg: { ...legFor(contract, ''), fixing: null }, contractId: contract.id, label: `${label} (rolled)` });
        rateTerms[rateTerms.length - 2].to = ownEnd;
      }
    });
  } else {
    rateTerms.push({ from: startDate, to: maturityDate as string, leg: legFor(null, ''), contractId: null, label: 'Security terms' });
  }

  // Undrawn fee: an unfunded contract, the tranche, then the deal.
  let unfundedFeeRate = 0;
  if (unfunded || unfundedContract) {
    const fee = rank('unfundedFee', TERM_RANKING.unfundedFee, pct, unfundedContract || lead);
    unfundedFeeRate = fee ?? 0;
  }

  // Principal: draws and repayments from the security's rows.
  const principal: PrincipalEvent[] = [];
  for (const row of records.schedule) {
    const type = text(row.attributes.AMORT_TYPE).toUpperCase();
    const date = dayOf(row.attributes.AMORT_DATE);
    const amount = numberOf(row.attributes.AMORT_PRINCIPAL_AMOUNT) || 0;
    const status = text(row.attributes.AMORT_STATUS).toUpperCase() || 'PROJECTED';
    if (!date || amount <= 0 || status === 'WAIVED') continue;
    const kind: PrincipalKind | undefined = DRAW_TYPES.has(type) ? 'DRAW' : REPAY_TYPES[type];
    if (!kind) continue;
    principal.push({ id: row.id, label: row.name || type, date, amount, kind, status });
  }
  principal.sort((a, b) => a.date.localeCompare(b.date));
  const repayments = principal.filter((event) => event.kind !== 'DRAW');

  let amortization: InstrumentTerms['amortization'];
  if (repayments.length) {
    amortization = { method: 'SCHEDULE', quarterlyRate: 0 };
    sources.amortization = source('SECURITY', security, 'AMORTIZATION', 'AMORT_PRINCIPAL_AMOUNT', 'Amortization schedule', `${repayments.length} payments`);
  } else {
    const dealPct = numberOf(attr(deal, 'SERVICING_AMORTIZATION_PCT'));
    if (dealPct) {
      amortization = { method: 'PERCENT', quarterlyRate: dealPct / 100 };
      sources.amortization = source('DEAL', deal, 'DEAL', 'SERVICING_AMORTIZATION_PCT', 'Amortization', text(attr(deal, 'SERVICING_AMORTIZATION_PCT')));
    } else {
      amortization = { method: 'BULLET', quarterlyRate: 0 };
      sources.amortization = DEFAULT_SOURCE('Amortization', 'BULLET');
      assumptions.push('No amortization terms; principal is repaid at maturity.');
    }
  }

  // The index level when no curve is loaded: the deal's servicing index, then its base rate.
  let flat: FlatIndex | null = null;
  for (const item of TERM_RANKING.flatIndex) {
    const value = pct(attr(deal, item.code));
    if (value) {
      flat = { rate: value, source: source('DEAL', deal, 'DEAL', item.code, item.label, text(attr(deal, item.code))) };
      break;
    }
  }

  return {
    flat,
    terms: {
      instrumentId: records.instrumentId,
      name: records.name,
      currency,
      startDate,
      maturityDate: maturityDate as string,
      commitment,
      fundedAtStart,
      rateTerms,
      dayCount,
      frequency,
      businessDay,
      stub,
      rollDay: rollDay && rollDay > 0 ? rollDay : null,
      adjustAccrual,
      unfundedFeeRate,
      principal,
      amortization,
      sources,
      assumptions: [...new Set(assumptions)],
    },
  };
}
