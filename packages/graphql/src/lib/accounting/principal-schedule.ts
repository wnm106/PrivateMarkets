/**
 * The forward principal schedule of a loan we hold, and what a prepayment does to it.
 *
 * The schedule is the cashflow engine's (resolveTerms, then projectInstrument: docs/CASHFLOW_ENGINE.md),
 * run for the whole facility from its terms on file and then scaled to our par: every lender is repaid in
 * proportion, so our share of each installment is our par over the schedule's balance on the end day.
 *
 * A paydown is booked as principal repaid whatever it pays, so a prepayment is found by comparing: the
 * share of our par a booked paydown took off, against the share the schedule had due around that day. What
 * is over is a prepayment. Rows on the security typed as prepayments count as prepayments too.
 *
 * Where a prepayment goes against the installments to come is the contract's Prepayments term (inverse
 * order when it states none). The schedule is run without the prepayments and with them under each of the
 * three treatments, so the page can put before beside after.
 *
 * Pure: no database, no React. The facility and position tabs both build from it (position-tabs.ts).
 */

import {
  daysBetween, projectInstrument, resolveTerms,
  type AmortizationMethod, type FlowLine, type InstrumentTerms, type MarketData, type PrepaymentApplication, type PrincipalEvent, type TermRecord, type TermSource,
} from '../cashflow-engine';
import { money } from './money';

export interface PrincipalTerms {
  /** The security with the terms the resolver reads (TERM_ATTRIBUTES.SECURITY), as known on the Knowledge date. */
  security: TermRecord | null;
  contracts: TermRecord[];
  /** The security's AMORTIZATION rows: draws, installments and prepayments on file. */
  schedule: TermRecord[];
}

export interface PrincipalScheduleInput {
  name: string;
  /** The end day: the schedule runs forward from it. */
  asOf: string;
  terms: PrincipalTerms | null;
  /** Our par on the end day. */
  par: number;
  /** Our face moves over the holding's whole life, signed: a paydown is negative. */
  moves: ReadonlyArray<{ date: string; face: number; cause: string }>;
  /** The first day we held any of it. */
  firstHeld: string | null;
  /** Our undrawn commitment on file. */
  unfunded: number | null;
  /** The index level the latest accrual ran at, held flat for a level payment on a floating rate. */
  indexRate: number | null;
  /** A prepayment to try, in our par, dated after the end day. */
  whatIf?: { date: string; amount: number } | null;
}

export const PREPAYMENT_TREATMENTS: ReadonlyArray<{ code: PrepaymentApplication; label: string; effect: string }> = [
  { code: 'INVERSE_ORDER', label: 'Inverse order of maturity', effect: 'Comes off the last payment: installments stay as they were and the final payment shrinks.' },
  { code: 'DIRECT_ORDER', label: 'Direct order of maturity', effect: 'Comes off the next installments due: they are skipped until it is used up.' },
  { code: 'PRO_RATA', label: 'Pro rata (re-amortized)', effect: 'Comes off every installment to come in proportion: the schedule is recast on the lower balance.' },
];

export type ScheduleTypeCode = 'BULLET' | 'PERCENT_ORIGINAL' | 'PERCENT_OUTSTANDING' | 'LEVEL_PAYMENT' | 'FIXED_SCHEDULE' | 'AD_HOC';
type RowKind = 'DRAW' | 'PIK' | 'SCHEDULED' | 'PREPAY' | 'BALLOON';

export interface ScheduleRow {
  date: string;
  kind: RowKind;
  what: string;
  /** Draws and PIK capitalized: par added. */
  added: number;
  repaid: number;
  /** Our par after the row. */
  balance: number;
  /** The facility's own amount in the schedule, before it is scaled to ours. */
  facilityAmount: number;
}

const REPAID = new Set<FlowLine['type']>(['PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON']);
const ROW_KIND: Partial<Record<FlowLine['type'], RowKind>> = { DRAW: 'DRAW', INTEREST_PIK: 'PIK', PRINCIPAL_SCHEDULED: 'SCHEDULED', PRINCIPAL_PREPAY: 'PREPAY', BALLOON: 'BALLOON' };
const KIND_LABEL: Record<RowKind, string> = { DRAW: 'Draw', PIK: 'PIK capitalized', SCHEDULED: 'Scheduled installment', PREPAY: 'Prepayment', BALLOON: 'Final payment at maturity' };
/** Days either side of a booked paydown in which an installment on the schedule counts as the one it paid. */
const MATCH_DAYS = 15;
const MAX_PAYDOWNS = 60;
const ROW_CAP = 120;
const EPSILON = 0.005;

const day = (value: unknown) => String(value ?? '').slice(0, 10);
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const trim = (value: number) => String(round(value, 4));

/** The balance of a projection's flows through a day (or before it). */
function balanceAt(flows: readonly FlowLine[], through: string, inclusive = true): number {
  let balance = 0;
  for (const flow of flows) {
    if (inclusive ? flow.date > through : flow.date >= through) continue;
    if (flow.type === 'FUNDING' || flow.type === 'DRAW') balance -= flow.amount;
    else if (flow.type === 'INTEREST_PIK') balance += flow.amount;
    else if (REPAID.has(flow.type)) balance -= flow.amount;
  }
  return balance;
}

function sourceOf(source: TermSource | undefined) {
  if (!source || !source.entityId || !source.domainCode || !source.attributeCode) return null;
  return { entityId: source.entityId, domainCode: source.domainCode, attributeCode: source.attributeCode, label: source.label, raw: source.raw };
}

/** What kind of schedule the loan follows, in the words the page uses. */
function typeOf(terms: InstrumentTerms): { code: ScheduleTypeCode; label: string; detail: string; ratePctAYear: number | null } {
  const method: AmortizationMethod = terms.amortization.method;
  const annual = round(terms.amortization.quarterlyRate * 400, 4);
  if (method === 'BULLET') return { code: 'BULLET', label: 'Bullet', detail: 'All of the principal is repaid at maturity.', ratePctAYear: null };
  if (method === 'PERCENT') {
    return annual > 0
      ? { code: 'PERCENT_ORIGINAL', label: `Amortizing, ${trim(annual)}% a year`, detail: `${trim(annual)}% of the original principal a year, in equal installments, and the rest at maturity.`, ratePctAYear: annual }
      : { code: 'BULLET', label: 'Bullet', detail: 'Percent of original amortization with no rate on file: nothing is repaid before maturity.', ratePctAYear: null };
  }
  if (method === 'PCT_OUTSTANDING') {
    return annual > 0
      ? { code: 'PERCENT_OUTSTANDING', label: `Amortizing, ${trim(annual)}% a year of the balance`, detail: `${trim(annual)}% a year of the balance then outstanding, so each installment is a little smaller than the last, and the rest at maturity.`, ratePctAYear: annual }
      : { code: 'BULLET', label: 'Bullet', detail: 'Percent of outstanding amortization with no rate on file: nothing is repaid before maturity.', ratePctAYear: null };
  }
  if (method === 'LEVEL_PAYMENT') return { code: 'LEVEL_PAYMENT', label: 'Amortizing, level payment', detail: 'Interest and principal together are the same each due date, so the principal part grows as interest falls.', ratePctAYear: null };
  // A schedule of rows: regular when the installments are the same amount at the same spacing.
  const rows = terms.principal.filter((event) => event.kind === 'SCHEDULED');
  const amounts = rows.map((event) => event.amount);
  const gaps = rows.slice(1).map((event, index) => daysBetween(rows[index].date, event.date));
  const even = (values: number[], tolerance: number) => values.length > 0 && Math.max(...values) - Math.min(...values) <= tolerance;
  if (rows.length >= 2 && even(amounts, Math.max(0.01, amounts[0] * 0.001)) && even(gaps, 4)) {
    const every = gaps[0] <= 32 ? 'month' : gaps[0] <= 93 ? 'quarter' : gaps[0] <= 185 ? 'half year' : 'year';
    return { code: 'FIXED_SCHEDULE', label: 'Amortizing, fixed schedule', detail: `${rows.length} equal installments on file, one a ${every}, and the rest at maturity.`, ratePctAYear: null };
  }
  return { code: 'AD_HOC', label: 'Ad hoc schedule', detail: `${rows.length || terms.principal.filter((event) => event.kind !== 'DRAW').length} dated payment${rows.length === 1 ? '' : 's'} on file of differing amounts or spacing.`, ratePctAYear: null };
}

interface Scenario {
  flows: FlowLine[];
  /** Our par on the end day under the scenario. */
  par: number;
  rows: ScheduleRow[];
}

function measuresOf(scenario: Scenario, asOf: string) {
  const repaid = scenario.rows.filter((row) => row.repaid > EPSILON);
  const next = scenario.rows.find((row) => row.kind === 'SCHEDULED') || null;
  const last = repaid[repaid.length - 1] || null;
  const total = repaid.reduce((sum, row) => sum + row.repaid, 0);
  const weighted = repaid.reduce((sum, row) => sum + row.repaid * (daysBetween(asOf, row.date) / 365.25), 0);
  return {
    par: scenario.par,
    nextInstallment: next ? { date: next.date, amount: next.repaid } : null,
    installments: scenario.rows.filter((row) => row.kind === 'SCHEDULED').length,
    scheduledBeforeMaturity: money(scenario.rows.filter((row) => row.kind === 'SCHEDULED').reduce((sum, row) => sum + row.repaid, 0)),
    finalPayment: last && last.kind === 'BALLOON' ? last.repaid : 0,
    repaidInFullOn: last ? last.date : null,
    averageLifeYears: total > EPSILON ? round(weighted / total, 2) : null,
  };
}

export type PrincipalSchedule = ReturnType<typeof principalSchedule>;

/** The forward principal schedule on our par, its type, and the prepayments against it. */
export function principalSchedule(input: PrincipalScheduleInput) {
  const asOf = day(input.asOf);
  const par = money(input.par);
  const unfunded = input.unfunded != null && input.unfunded > EPSILON ? money(input.unfunded) : null;
  const none = (note: string) => ({
    name: input.name, asOf, available: false as const, note, par, unfunded,
    type: null, prepaymentTerm: null, maturity: null as string | null, measures: null, share: null,
    rows: [] as ScheduleRow[], rowsLeftOut: 0, totals: { added: 0, repaid: 0 }, prepayments: [] as AppliedPrepayment[], compare: null as Compare | null,
    whatIf: null as { date: string; amount: number } | null, assumptions: [] as string[],
  });
  if (!input.terms) return none('The terms of the loan are not read yet.');
  const contracts = input.terms.contracts.filter((row) => String(row.attributes.CONTRACT_STATUS ?? '').trim().toUpperCase() !== 'CANCELLED');
  const lending = contracts.filter((row) => String(row.attributes.CONTRACT_KIND ?? '').trim().toUpperCase() !== 'ADJUSTMENT');
  const firstContract = lending.map((row) => day(row.attributes.CONTRACT_EFFECTIVE_DATE)).filter(isDay).sort()[0] || null;
  const firstHeld = input.firstHeld && isDay(day(input.firstHeld)) ? day(input.firstHeld) : null;
  const startDate = [firstContract, firstHeld].filter((value): value is string => Boolean(value)).sort()[0] || null;
  if (!startDate) return none('No contract start and no purchase on file, so there is no day to run the schedule from.');

  // The facility's size: the security's original principal; else what its schedule repays; else per 100.
  const security = input.terms.security;
  const original = Number(String(security?.attributes.ORIGINAL_PRINCIPAL_AMOUNT ?? '').replace(/[$,\s]/g, ''));
  const rowAmount = (row: TermRecord) => Number(String(row.attributes.AMORT_PRINCIPAL_AMOUNT ?? '').replace(/[$,\s]/g, '')) || 0;
  const rowType = (row: TermRecord) => String(row.attributes.AMORT_TYPE ?? '').trim().toUpperCase();
  const scheduledTotal = input.terms.schedule.filter((row) => rowType(row) === 'SCHEDULED' || rowType(row) === 'BULLET').reduce((sum, row) => sum + rowAmount(row), 0);
  const hasBalloonRow = input.terms.schedule.some((row) => rowType(row) === 'BULLET');
  const sizedOn: 'ORIGINAL' | 'SCHEDULE' | 'UNIT' = Number.isFinite(original) && original > 0 ? 'ORIGINAL' : scheduledTotal > 0 && hasBalloonRow ? 'SCHEDULE' : 'UNIT';
  const size = sizedOn === 'ORIGINAL' ? original : sizedOn === 'SCHEDULE' ? scheduledTotal : 100;
  // Dated rows are amounts of the whole facility: without its size they cannot be scaled to ours.
  const schedule = sizedOn === 'UNIT' ? [] : input.terms.schedule;

  const resolved = resolveTerms({
    instrumentId: security?.id || input.name, name: input.name, startDate,
    tranche: { id: security?.id || input.name, name: input.name, attributes: { TRANCHE_SIZE: String(size) } },
    security, contracts, schedule, deal: null,
  }).terms;
  if (!resolved) return none('The terms on file could not be read into a schedule.');
  const draws = resolved.principal.filter((event) => event.kind === 'DRAW').reduce((sum, event) => sum + event.amount, 0);
  const terms: InstrumentTerms = { ...resolved, commitment: resolved.fundedAtStart + draws };
  // Only what bears on principal: day counts and calendars are the accrual's notes.
  const assumptions = terms.assumptions.filter((text) => /maturity|principal|amortiz|schedule/i.test(text) && !/No amortization terms/.test(text));
  if (sizedOn === 'UNIT' && input.terms.schedule.length) assumptions.push('The security has dated principal rows but no Original Principal Amount, so the rows cannot be scaled to our par and are left out: the schedule follows the contract\'s principal method.');
  if (sizedOn === 'SCHEDULE') assumptions.push('No Original Principal Amount on the security: the facility is sized on what its schedule rows repay.');

  const market: MarketData = {
    curves: [],
    flat: input.indexRate != null && Number.isFinite(input.indexRate)
      ? { rate: input.indexRate, source: { level: 'DEFAULT', entityId: null, domainCode: null, attributeCode: null, label: 'Index level of the latest accrual', raw: `${round(input.indexRate * 100, 4)}%` } }
      : null,
  };
  const onFile = terms.principal.filter((event) => event.kind !== 'PREPAY' && event.kind !== 'SWEEP');
  const onFilePrepays = terms.principal.filter((event) => event.kind === 'PREPAY' || event.kind === 'SWEEP');
  const run = (prepays: PrincipalEvent[], application?: PrepaymentApplication) => projectInstrument({
    ...terms,
    principal: [...onFile, ...prepays].sort((a, b) => a.date.localeCompare(b.date)),
    amortization: { ...terms.amortization, ...(application ? { prepayment: application } : {}) },
  }, market, { calendarEnds: true });

  // Prepayments booked: what a paydown took off our par over what the schedule had due around its day.
  const moves = input.moves.map((move) => ({ date: day(move.date), face: Number(move.face) || 0, cause: move.cause })).filter((move) => isDay(move.date) && move.date <= asOf);
  const parBefore = (date: string) => moves.filter((move) => move.date < date).reduce((sum, move) => sum + move.face, 0);
  const paidOn = new Map<string, number>();
  for (const move of moves) if (move.cause === 'PAYDOWN' && move.face < 0) paidOn.set(move.date, (paidOn.get(move.date) || 0) - move.face);
  const paydowns = [...paidOn.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (paydowns.length > MAX_PAYDOWNS) assumptions.push(`Only the latest ${MAX_PAYDOWNS} booked paydowns are checked against the schedule for prepayments.`);
  const booked: PrincipalEvent[] = [];
  const bookedOurs = new Map<string, number>();
  const matched = new Set<string>();
  for (const [date, amount] of paydowns.slice(-MAX_PAYDOWNS)) {
    const held = parBefore(date);
    if (held <= EPSILON) continue;
    const flows = run([...onFilePrepays, ...booked]).flows;
    const key = (flow: FlowLine) => `${flow.date}|${flow.type}|${flow.eventId || ''}`;
    const near = flows.filter((flow) => REPAID.has(flow.type) && !String(flow.eventId || '').startsWith('booked:') && Math.abs(daysBetween(flow.date, date)) <= MATCH_DAYS && !matched.has(key(flow)));
    const first = [date, ...near.map((flow) => flow.date)].sort()[0];
    const before = balanceAt(flows, first, false);
    if (before <= EPSILON) continue;
    for (const flow of near) matched.add(key(flow));
    const excess = amount / held - near.reduce((sum, flow) => sum + flow.amount, 0) / before;
    if (excess * held <= Math.max(0.01, held * 0.0005)) continue;
    booked.push({ id: `booked:${date}`, label: 'Prepayment booked', date, amount: excess * before, kind: 'PREPAY', status: 'ACTUAL' });
    bookedOurs.set(date, money(excess * held));
  }

  // Our share of the schedule: our par over the schedule's balance on the end day, prepayments included.
  const current = run([...onFilePrepays, ...booked]);
  const facilityBalance = asOf < startDate ? terms.fundedAtStart : balanceAt(current.flows, asOf);
  const maturity = terms.maturityDate;
  const type = typeOf(terms);
  const stated = terms.amortization.prepayment || null;
  const inForce: PrepaymentApplication = stated || 'INVERSE_ORDER';
  const base = {
    name: input.name, asOf, par, unfunded, maturity,
    type: { ...type, source: sourceOf(terms.sources.amortization), rateSource: sourceOf(terms.sources.amortizationRate), from: terms.sources.amortization?.level === 'DEFAULT' ? 'No principal terms on file' : terms.sources.amortization?.label || null },
    prepaymentTerm: {
      code: inForce, label: PREPAYMENT_TREATMENTS.find((item) => item.code === inForce)!.label, effect: PREPAYMENT_TREATMENTS.find((item) => item.code === inForce)!.effect,
      stated: Boolean(stated), source: sourceOf(terms.sources.prepayment),
      matters: terms.amortization.method !== 'BULLET' && terms.amortization.method !== 'PCT_OUTSTANDING' && type.code !== 'BULLET',
    },
  };
  const empty = (note: string) => ({
    ...base, available: true as const, note, measures: null, share: null,
    rows: [] as ScheduleRow[], rowsLeftOut: 0, totals: { added: 0, repaid: 0 }, prepayments: [] as AppliedPrepayment[], compare: null as Compare | null,
    whatIf: null as { date: string; amount: number } | null, assumptions: [...new Set(assumptions)],
  });
  if (par <= EPSILON) return empty('Nothing is outstanding on the end day, so there is no principal to come.');
  if (asOf >= maturity) return empty(`The loan matured on ${maturity} and par is still on the books: there is no schedule to come.`);
  if (facilityBalance <= EPSILON) return empty('The schedule on file has the loan repaid by the end day while par is still on the books, so it cannot be scaled to ours. Check the schedule rows and the paydowns booked.');
  const factor = par / facilityBalance;

  const scenario = (flows: FlowLine[]): Scenario => {
    let balance = money(balanceAt(flows, asOf) * factor);
    const opening = balance;
    const byKey = new Map<string, ScheduleRow>();
    for (const flow of flows) {
      const kind = ROW_KIND[flow.type];
      if (!kind || flow.date <= asOf) continue;
      const key = `${flow.date}|${kind}`;
      const row = byKey.get(key) || { date: flow.date, kind, what: KIND_LABEL[kind], added: 0, repaid: 0, balance: 0, facilityAmount: 0 };
      const amount = Math.abs(flow.amount);
      row.facilityAmount += amount;
      if (kind === 'DRAW' || kind === 'PIK') row.added += amount * factor; else row.repaid += amount * factor;
      byKey.set(key, row);
    }
    const rows = [...byKey.values()];
    for (const row of rows) {
      row.added = money(row.added); row.repaid = money(row.repaid); row.facilityAmount = round(row.facilityAmount, 4);
      balance = money(balance + row.added - row.repaid);
      row.balance = Math.abs(balance) < 0.02 ? 0 : balance;
    }
    return { flows, par: opening, rows };
  };

  // A prepayment to try: in our par, so the facility's is ours over our share.
  const asked = input.whatIf && isDay(day(input.whatIf.date)) && Number(input.whatIf.amount) > 0 ? { date: day(input.whatIf.date), amount: money(Number(input.whatIf.amount)) } : null;
  let whatIf: typeof asked = null;
  if (asked) {
    if (asked.date <= asOf || asked.date >= maturity) assumptions.push(`The prepayment to try is dated ${asked.date}, which is not between the end day and maturity, so it is left out.`);
    else whatIf = asked;
  }
  const tried: PrincipalEvent[] = whatIf ? [{ id: 'tried', label: 'Prepayment tried', date: whatIf.date, amount: whatIf.amount / factor, kind: 'PREPAY', status: 'PROJECTED' }] : [];
  const known = [...onFilePrepays, ...booked];
  // Before: the schedule without the prepayments shown. Trying one puts it against the schedule as it stands.
  const beforeEvents = whatIf ? known : [];
  const shownEvents = whatIf ? tried : known;
  const after = scenario(whatIf ? run([...known, ...tried]).flows : current.flows);

  const prepayments: AppliedPrepayment[] = shownEvents.map((event) => {
    const ours = event.id === 'tried' ? whatIf!.amount : bookedOurs.get(event.date) ?? money(event.amount * factor);
    return {
      date: event.date, amount: ours,
      source: event.id === 'tried' ? 'TRIED' as const : String(event.id || '').startsWith('booked:') ? 'BOOKED' as const : 'ON_FILE' as const,
      what: event.id === 'tried' ? 'Tried here, not booked' : String(event.id || '').startsWith('booked:') ? 'Booked paydown over what the schedule had due' : `On the security's schedule (${event.label})`,
      rowId: event.id && event.id !== 'tried' && !String(event.id).startsWith('booked:') ? event.id : null,
    };
  });

  let compare: Compare | null = null;
  if (shownEvents.length) {
    const before = scenario(run(beforeEvents).flows);
    const all = whatIf ? [...known, ...tried] : known;
    // Trying one varies only its own treatment: the prepayments already made stay as they were applied.
    const held = whatIf ? known.map((event) => ({ ...event, application: inForce })) : [];
    const treated = PREPAYMENT_TREATMENTS.map((item) => ({ ...item, scenario: item.code === inForce ? after : scenario(run(whatIf ? [...held, ...tried] : all, item.code).flows) }));
    const repaidOn = (item: Scenario) => {
      const out = new Map<string, number>();
      for (const row of item.rows) if (row.repaid > EPSILON) out.set(row.date, money((out.get(row.date) || 0) + row.repaid));
      return out;
    };
    const beforeBy = repaidOn(before);
    const by = treated.map((item) => repaidOn(item.scenario));
    const dates = [...new Set([...beforeBy.keys(), ...by.flatMap((map) => [...map.keys()])])].sort();
    const afterBy = by[treated.findIndex((item) => item.code === inForce)];
    const rows = dates.map((date) => ({
      date,
      before: beforeBy.get(date) || 0,
      INVERSE_ORDER: by[0].get(date) || 0, DIRECT_ORDER: by[1].get(date) || 0, PRO_RATA: by[2].get(date) || 0,
      after: afterBy.get(date) || 0,
      change: money((afterBy.get(date) || 0) - (beforeBy.get(date) || 0)),
    }));
    const differ = rows.some((row) => Math.abs(row.INVERSE_ORDER - row.DIRECT_ORDER) > 0.01 || Math.abs(row.INVERSE_ORDER - row.PRO_RATA) > 0.01);
    const total = (pick: (row: typeof rows[number]) => number) => money(rows.reduce((sum, row) => sum + pick(row), 0));
    const m = { before: measuresOf(before, asOf), INVERSE_ORDER: measuresOf(treated[0].scenario, asOf), DIRECT_ORDER: measuresOf(treated[1].scenario, asOf), PRO_RATA: measuresOf(treated[2].scenario, asOf) };
    compare = {
      tried: Boolean(whatIf),
      beforeLabel: whatIf ? 'As it stands' : 'Without the prepayment',
      inForce,
      differ,
      treatments: PREPAYMENT_TREATMENTS.map((item) => ({ code: item.code, label: item.label, effect: item.effect, inForce: item.code === inForce })),
      prepaid: money(prepayments.reduce((sum, item) => sum + item.amount, 0)),
      rows: rows.slice(0, ROW_CAP),
      rowsLeftOut: Math.max(0, rows.length - ROW_CAP),
      totals: { before: total((row) => row.before), INVERSE_ORDER: total((row) => row.INVERSE_ORDER), DIRECT_ORDER: total((row) => row.DIRECT_ORDER), PRO_RATA: total((row) => row.PRO_RATA), after: total((row) => row.after), change: total((row) => row.change) },
      measures: m,
      // What the prepayment did, in a sentence, under the treatment in force.
      effect: effectText(m.before, m[inForce], prepayments, base.prepaymentTerm.matters, whatIf ? 'would' : 'did'),
    };
  }

  if (unfunded && !after.rows.some((row) => row.kind === 'DRAW')) assumptions.push('The undrawn commitment has no dated draws on file, so no draws are in the schedule.');
  if (after.rows.some((row) => row.kind === 'PIK')) assumptions.push('PIK to come is projected at the rate in force and adds to par on each payment date.');
  if (type.code === 'LEVEL_PAYMENT' && market.flat) assumptions.push('A floating rate is held at the index level of the latest accrual to work the level payment.');
  for (const text of current.assumptions) if (/principal row|capped|replaces the scheduled rows/.test(text)) assumptions.push(text);

  return {
    ...base,
    available: true as const,
    note: null as string | null,
    measures: measuresOf(after, asOf),
    // How the facility's schedule is scaled to ours.
    share: { par, facilityBalance: round(facilityBalance, 4), factor, sizedOn, unit: sizedOn === 'UNIT' ? 'per 100 of original principal' : 'the facility' },
    rows: after.rows.slice(0, ROW_CAP),
    rowsLeftOut: Math.max(0, after.rows.length - ROW_CAP),
    totals: { added: money(after.rows.reduce((sum, row) => sum + row.added, 0)), repaid: money(after.rows.reduce((sum, row) => sum + row.repaid, 0)) },
    prepayments,
    compare,
    whatIf,
    assumptions: [...new Set(assumptions)],
  };
}

export interface AppliedPrepayment {
  date: string;
  /** In our par. */
  amount: number;
  source: 'BOOKED' | 'ON_FILE' | 'TRIED';
  what: string;
  /** The AMORTIZATION row behind it, when it is on the security's schedule. */
  rowId: string | null;
}

type Measures = ReturnType<typeof measuresOf>;
type TreatmentAmounts = Record<PrepaymentApplication, number>;

export interface Compare {
  tried: boolean;
  beforeLabel: string;
  inForce: PrepaymentApplication;
  /** False when every treatment gives the same schedule (a bullet, or a share of the balance). */
  differ: boolean;
  treatments: Array<{ code: PrepaymentApplication; label: string; effect: string; inForce: boolean }>;
  prepaid: number;
  rows: Array<{ date: string; before: number; after: number; change: number } & TreatmentAmounts>;
  rowsLeftOut: number;
  totals: { before: number; after: number; change: number } & TreatmentAmounts;
  measures: { before: Measures } & Record<PrepaymentApplication, Measures>;
  effect: string;
}

function effectText(before: Measures, after: Measures, prepayments: AppliedPrepayment[], matters: boolean, verb: 'did' | 'would'): string {
  const amount = (value: number) => Math.round(value).toLocaleString('en-US');
  const prepaid = prepayments.reduce((sum, item) => sum + item.amount, 0);
  const lead = `${prepayments.length === 1 ? `The prepayment of ${amount(prepaid)} on ${prepayments[0].date}` : `${prepayments.length} prepayments adding up to ${amount(prepaid)}`}`;
  const parts: string[] = [];
  const will = verb === 'would' ? 'would' : null;
  const say = (past: string, conditional: string) => (will ? conditional : past);
  if (Math.abs(after.finalPayment - before.finalPayment) > 0.5) parts.push(`${say('took', 'would take')} the final payment from ${amount(before.finalPayment)} to ${amount(after.finalPayment)}`);
  if (before.nextInstallment && after.nextInstallment && Math.abs(after.nextInstallment.amount - before.nextInstallment.amount) > 0.5) parts.push(`${say('recast', 'would recast')} the next installment from ${amount(before.nextInstallment.amount)} to ${amount(after.nextInstallment.amount)}`);
  if (before.nextInstallment && after.nextInstallment && after.nextInstallment.date !== before.nextInstallment.date) parts.push(`${say('moved', 'would move')} the next installment from ${before.nextInstallment.date} to ${after.nextInstallment.date}`);
  if (before.nextInstallment && !after.nextInstallment) parts.push(`${say('left', 'would leave')} no installment before the final payment`);
  if (before.repaidInFullOn && after.repaidInFullOn && before.repaidInFullOn !== after.repaidInFullOn) parts.push(`${say('brought', 'would bring')} full repayment from ${before.repaidInFullOn} to ${after.repaidInFullOn}`);
  if (before.averageLifeYears != null && after.averageLifeYears != null && Math.abs(before.averageLifeYears - after.averageLifeYears) >= 0.01) parts.push(`${say('took', 'would take')} the average life of what is left from ${before.averageLifeYears.toFixed(2)} to ${after.averageLifeYears.toFixed(2)} years`);
  if (!parts.length) return `${lead} ${say('left', 'would leave')} the payments to come as they were.`;
  return `${lead} ${parts.join(', ')}.${matters ? '' : ' On this kind of schedule every treatment gives the same result.'}`;
}
