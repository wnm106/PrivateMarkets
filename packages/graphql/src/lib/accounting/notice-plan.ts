/**
 * What an agent notice asks the books to do, and whether it holds up (docs/AGENT_NOTICES.md, "Check"
 * and "Propose"). Pure: notice-store.ts reads the facility's holdings, contracts and global figures.
 *
 * A notice states global figures: the whole facility, for every lender. It is checked at that level
 * first (its own arithmetic, the facility's global outstanding on file, the contract's terms), then
 * allocated to our holdings pro rata by face on the effective day and compared with any share the
 * notice states for us. It is proposed as the input of an existing workflow, so the booking, its
 * preview, approval and rollback are the workflow's own:
 *
 *   Rate set or rollover        Contract roll: the contract ending when the new period starts, with
 *                               the fixing, the period's end and a changed margin
 *   Scheduled paydown           Global paydown at the global outstanding stated
 *   Early paydown, prepayment   Global paydown on the day paid, whatever installment it pays ahead
 *   Amendment, restructuring    Restructuring (carry over) into the tranches stated, each tranche our
 *                               share of its global amount
 *   Interest, PIK, fee, other   Nothing to book: the engine accrues from the contract and cash rec
 *                               matches the receipt. The notice is checked and filed.
 */
import { allocate, money } from './money';
import { rollCandidates, type ContractOnFile, type Holding, type PaydownInput, type RestructureInput, type RollInput, type WorkflowKind } from './workflows';
import { NOTICE_KIND_LABELS, numberField, textField, type NoticeKind, type NoticeReading } from './notice-reader';

/** What the store reads about the facility a notice is matched to, on the notice's effective day. */
export interface NoticeFacility {
  securityId: string;
  name: string;
  code: string;
  issuerName: string | null;
  /** CURRENT_OUTSTANDING_AMOUNT on the day, as known: the facility's global funded outstanding. */
  outstandingOnFile: number | null;
  commitmentOnFile: number | null;
  /** Our holdings on the day: each position's face in each book. */
  holdings: Array<Pick<Holding, 'bookId' | 'bookName' | 'positionId' | 'positionName' | 'face' | 'currency'>>;
  /** The facility's contracts on file. */
  contracts: ContractOnFile[];
  /** The latest day any book holding it is locked through. */
  lockedThrough: string | null;
}

export type NoticeCheckLevel = 'ok' | 'warn' | 'stop' | 'info';
export interface NoticeCheck {
  key: string;
  level: NoticeCheckLevel;
  text: string;
  /** How it is worked out, for right-click. */
  rows?: Array<{ label: string; value: string }>;
}

export interface NoticeProposal {
  /** The workflow it becomes, or null when there is nothing to book. */
  workflow: WorkflowKind | null;
  input: PaydownInput | RollInput | RestructureInput | null;
  /** Said beside the proposal. */
  why: string;
  /** What must be given before a draft can be made. */
  missing: string[];
}

/** Each of our holdings' share of a global amount, to the cent, by face over the global outstanding. */
export interface Allocation {
  global: number | null;
  globalFrom: 'NOTICE' | 'ON_FILE' | 'HELD' | null;
  held: number;
  sharePct: number | null;
  ours: number | null;
  rows: Array<{ bookId: string; bookName: string; positionId: string; positionName: string; face: number; amount: number }>;
}

const tolerance = 1;
const shown = (value: number | null | undefined, digits = 2) => (value == null ? 'not stated' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const pct = (value: number | null | undefined, digits = 4) => (value == null ? 'not stated' : `${value.toFixed(digits)}%`);
const addDaysTo = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The day a notice takes effect on the books: the effective date, else the payment date, else the new period's start. */
export function noticeDay(kind: NoticeKind, reading: Pick<NoticeReading, 'fields'>): string | null {
  if (kind === 'INTEREST' || kind === 'FEE') return textField(reading, 'paymentDate') || textField(reading, 'periodEnd') || textField(reading, 'effectiveDate');
  if (kind === 'RATE_SET') return textField(reading, 'periodStart') || textField(reading, 'effectiveDate');
  return textField(reading, 'effectiveDate') || textField(reading, 'paymentDate') || textField(reading, 'periodStart');
}

/** The amount a notice is about, for telling a repeat from a new event. */
export function noticeAmount(kind: NoticeKind, reading: Pick<NoticeReading, 'fields'>): number | null {
  if (kind === 'INTEREST') return numberField(reading, 'interestAmount');
  if (kind === 'PIK') return numberField(reading, 'pikAmount');
  if (kind === 'FEE') return numberField(reading, 'feeAmount');
  if (kind === 'RATE_SET') return numberField(reading, 'baseRate');
  return numberField(reading, 'amount') ?? numberField(reading, 'outstandingBefore');
}

/** kind | facility | day | amount: the same event told twice has the same key. */
export function noticeKey(kind: NoticeKind, securityId: string | null, reading: Pick<NoticeReading, 'fields'>): string | null {
  const day = noticeDay(kind, reading);
  if (!securityId || !day) return null;
  const amount = noticeAmount(kind, reading);
  return [kind, securityId, day, amount == null ? '' : amount.toFixed(4)].join('|');
}

/** The global outstanding a notice is checked against: stated, else on file, else what we hold. */
export function allocationOf(amount: number | null, reading: Pick<NoticeReading, 'fields'>, facility: Pick<NoticeFacility, 'outstandingOnFile' | 'holdings'>): Allocation {
  const held = money(facility.holdings.reduce((sum, row) => sum + row.face, 0));
  const stated = numberField(reading, 'outstandingBefore');
  const global = stated ?? facility.outstandingOnFile ?? (held > 0 ? held : null);
  const globalFrom: Allocation['globalFrom'] = stated != null ? 'NOTICE' : facility.outstandingOnFile != null ? 'ON_FILE' : held > 0 ? 'HELD' : null;
  const share = global && global > 0 ? Math.min(1, held / global) : null;
  const ours = amount != null && share != null ? money(amount * share) : null;
  const parts = ours != null ? allocate(ours, facility.holdings.map((row) => row.face)) : facility.holdings.map(() => 0);
  return {
    global, globalFrom, held, sharePct: share == null ? null : Math.round(share * 1_000_000) / 10_000, ours,
    rows: facility.holdings.map((row, index) => ({ bookId: row.bookId, bookName: row.bookName, positionId: row.positionId, positionName: row.positionName, face: row.face, amount: parts[index] })),
  };
}

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** The contract a rate set rolls: a floating contract on the facility ending when the new period starts (a week either way). */
export function contractToRoll(facility: Pick<NoticeFacility, 'contracts'>, periodStart: string | null) {
  if (!periodStart) return null;
  const candidates = rollCandidates(facility.contracts, { from: addDaysTo(periodStart, -7), to: addDaysTo(periodStart, 7) });
  return candidates.sort((a, b) => Math.abs(daysBetween(a.endDate, periodStart)) - Math.abs(daysBetween(b.endDate, periodStart)))[0] || null;
}

/** The workflow a notice becomes, and what it still needs. */
export function proposeFromNotice(kind: NoticeKind, reading: NoticeReading, facility: NoticeFacility | null, body = ''): NoticeProposal {
  const missing: string[] = [];
  if (!facility) return { workflow: null, input: null, why: 'Pick the facility first.', missing: ['the facility'] };
  const day = noticeDay(kind, reading);
  switch (kind) {
    case 'PAYDOWN':
    case 'PREPAYMENT': {
      const amount = numberField(reading, 'amount');
      if (!isDay(day)) missing.push('the date it is paid');
      if (amount == null || amount <= 0) missing.push('the principal amount repaid across the facility');
      const installment = textField(reading, 'installmentDate');
      return {
        workflow: 'GLOBAL_PAYDOWN',
        input: missing.length ? null : { securityId: facility.securityId, date: day!, amount: amount!, globalOutstanding: numberField(reading, 'outstandingBefore') },
        why: kind === 'PREPAYMENT'
          ? `A global paydown on ${day || 'the day paid'}${installment ? `, paying ahead the installment due ${installment}` : ''}: principal comes off on the day it is paid, not the day it was due.`
          : `A global paydown on ${day || 'its date'} of the amount the agent states across the facility; each of our positions takes its share by face.`,
        missing,
      };
    }
    case 'RATE_SET': {
      const start = textField(reading, 'periodStart') || textField(reading, 'effectiveDate');
      const end = textField(reading, 'periodEnd');
      const fixing = numberField(reading, 'baseRate');
      const contract = contractToRoll(facility, start);
      if (!start) missing.push('the day the new period starts');
      if (!contract) missing.push(start ? `a floating contract on ${facility.name} that ends on or near ${start}` : 'the contract to roll');
      const changes: Record<string, string> = {};
      const spread = numberField(reading, 'spreadBps');
      const onFile = contract ? Number(contract.spreadBps) : NaN;
      if (spread != null && contract && Number.isFinite(onFile) && Math.round(onFile) !== Math.round(spread)) changes.CONTRACT_SPREAD_BPS = String(spread);
      const benchmark = textField(reading, 'benchmark');
      if (benchmark && contract?.baseRate && contract.baseRate !== benchmark) changes.CONTRACT_BASE_RATE = benchmark;
      return {
        workflow: 'CONTRACT_ROLL',
        input: missing.length ? null : { rolls: [{ contractId: contract!.contractId, fixing, endDate: isDay(end) ? end : null, changes: Object.keys(changes).length ? changes : null }] },
        why: contract
          ? `Rolls ${contract.contractName} (ends ${contract.endDate}) into a new period from ${start}${end ? ` to ${end}` : ''}${fixing != null ? ` at a fixing of ${pct(fixing)}` : ''}${changes.CONTRACT_SPREAD_BPS ? `, with the margin changed to ${changes.CONTRACT_SPREAD_BPS} bps` : ''}.`
          : 'A rate set rolls the facility\'s floating contract, and none on file ends when this period starts.',
        missing,
      };
    }
    case 'RESTRUCTURING': {
      if (!isDay(day)) missing.push('the effective date');
      if (!reading.tranches.length) missing.push('the tranches it restructures into');
      const global = numberField(reading, 'outstandingBefore') ?? reading.tranches.reduce((sum, row) => sum + (row.amount || 0), 0);
      const held = facility.holdings.reduce((sum, row) => sum + row.face, 0);
      if (!held) missing.push(`a holding of ${facility.name} on ${day || 'the day'}`);
      // Our part of each tranche: its global amount times our share, to the cent, adding up to what we hold.
      const weights = reading.tranches.map((row) => row.amount || 0);
      const ours = global > 0 && held > 0 ? allocate(money(held), weights) : weights.map(() => 0);
      // Accrued interest goes into the tranches when the notice says so.
      const carryAccrued = /accrued[^.]{0,120}\b(carried|carry|rolled)\b|\bcarr(y|ied)\b[^.]{0,40}accrued/i.test(body);
      return {
        workflow: 'RESTRUCTURING',
        input: missing.length ? null : {
          securityId: facility.securityId, date: day!, method: 'CARRYOVER', carryAccrued,
          tranches: reading.tranches.map((row, index) => ({
            key: `t${index + 1}`, securityId: null, name: `${facility.issuerName || facility.name} ${row.name}`.trim(), code: null,
            face: ours[index], price: null, spreadBps: row.spreadBps, fixedRate: null, maturityDate: row.maturity,
          })),
        },
        why: `Restructures ${facility.name} on ${day || 'the effective date'} into ${reading.tranches.length} tranche${reading.tranches.length === 1 ? '' : 's'}, carrying each book's carrying value over by new face. Each tranche is our share of its global amount.`,
        missing,
      };
    }
    default:
      return {
        workflow: null, input: null, missing: [],
        why: kind === 'INTEREST'
          ? 'Nothing to book: the engine accrues interest from the contract, and cash rec matches the payment when it arrives. Check the figures and file the notice.'
          : kind === 'PIK'
            ? 'Nothing to book here: PIK is capitalized by the engine from the contract\'s PIK terms. If the notice and the terms differ, change the terms in Contract roll. Check and file.'
            : `A ${NOTICE_KIND_LABELS[kind].toLowerCase()} is checked and filed; no workflow books it yet.`,
      };
  }
}

/** Checks of the notice at the global level, then of our share. */
export function checkNotice(
  kind: NoticeKind,
  reading: NoticeReading,
  facility: NoticeFacility | null,
  context: { sure: boolean; matchWhy: string; asOf: string; repeatOf?: string | null; supersedes?: string | null; supersededBy?: string | null; copies?: number },
): NoticeCheck[] {
  const out: NoticeCheck[] = [];
  const add = (key: string, level: NoticeCheckLevel, text: string, rows?: NoticeCheck['rows']) => out.push({ key, level, text, rows });

  // The notice itself.
  add('kind', reading.kindConfidence >= 0.7 ? 'ok' : 'warn', `Read as ${NOTICE_KIND_LABELS[kind].toLowerCase()}${reading.kindConfidence < 0.7 ? `, but only ${Math.round(reading.kindConfidence * 100)}% sure: check the kind` : ''}.`,
    [{ label: 'Words that decided it', value: reading.kindWords.join(', ') || 'none' }, { label: 'Sure', value: `${Math.round(reading.kindConfidence * 100)}%` }]);
  add('facility', facility && context.sure ? 'ok' : 'stop', facility ? context.matchWhy : `No facility yet. ${context.matchWhy}`);
  if (context.repeatOf) add('repeat', 'warn', 'This notice repeats one already received (same facility, kind, day and amount). Nothing more to book: reject it as a repeat or file it.');
  if (context.supersedes) add('revision', 'info', 'This notice revises an earlier one, which is now marked replaced. If a draft was made from the earlier notice, discard it, or roll it back if it was booked.');
  if (context.supersededBy) add('replaced', 'stop', 'A revised notice replaced this one. Work from the revision.');
  if ((context.copies || 1) > 1) add('copies', 'info', `The same file arrived ${context.copies} times; it is kept once.`);
  if (reading.paymentInstructions) add('wire', 'warn', 'The notice carries payment instructions. They are never taken from a notice: call the agent on a number already on file before anything changes.', [{ label: 'Words in the notice', value: reading.paymentInstructions }]);

  const day = noticeDay(kind, reading);
  if (day && day > context.asOf) add('after-as-of', 'info', `It takes effect on ${day}, after the As Of date you are reading (${context.asOf}).`);
  if (!facility) return out;
  if (day && facility.lockedThrough && day <= facility.lockedThrough) add('locked', 'warn', `A book holding it is locked through ${facility.lockedThrough}, so booking it on ${day} is a prior-day adjustment.`);

  // The global figures: its own arithmetic, then against the facility on file.
  const before = numberField(reading, 'outstandingBefore');
  const after = numberField(reading, 'outstandingAfter');
  const amount = numberField(reading, 'amount');
  if (before != null && facility.outstandingOnFile != null) {
    const gap = money(before - facility.outstandingOnFile);
    add('global-on-file', Math.abs(gap) <= tolerance ? 'ok' : 'warn',
      Math.abs(gap) <= tolerance ? `The global outstanding stated, ${shown(before)}, matches the facility on file.` : `The global outstanding stated, ${shown(before)}, differs from the ${shown(facility.outstandingOnFile)} on file by ${shown(gap)}.`,
      [{ label: 'Stated by the agent', value: shown(before) }, { label: 'On file (Current outstanding amount)', value: shown(facility.outstandingOnFile) }, { label: '= Difference', value: shown(gap) }]);
  } else if (before == null && (kind === 'PAYDOWN' || kind === 'PREPAYMENT' || kind === 'RESTRUCTURING')) {
    add('global-on-file', 'warn', facility.outstandingOnFile != null ? `The notice states no global outstanding; ${shown(facility.outstandingOnFile)} on file is used.` : 'Neither the notice nor the facility gives a global outstanding, so the amount is taken as ours alone.');
  }
  if ((kind === 'PAYDOWN' || kind === 'PREPAYMENT') && before != null && amount != null && after != null) {
    const gap = money(before - amount - after);
    add('arithmetic', Math.abs(gap) <= tolerance ? 'ok' : 'stop', Math.abs(gap) <= tolerance ? 'Outstanding before less the paydown equals outstanding after.' : `Outstanding before less the paydown is ${shown(before - amount)}, not the ${shown(after)} stated.`,
      [{ label: 'Before', value: shown(before) }, { label: '− Paydown', value: shown(amount) }, { label: '= Worked out', value: shown(before - amount) }, { label: 'Stated after', value: shown(after) }]);
  }
  if (amount != null && before != null && amount > before + tolerance) add('too-much', 'stop', `The paydown (${shown(amount)}) is more than the global outstanding (${shown(before)}).`);
  if (kind === 'PREPAYMENT') {
    const installment = textField(reading, 'installmentDate');
    if (installment && day && installment > day) add('ahead', 'info', `Pays ahead the installment due ${installment}: the principal comes off on ${day}, and that installment is not expected again.`);
    const premium = numberField(reading, 'premium');
    if (premium != null && premium > 0) add('premium', 'warn', `A prepayment premium of ${shown(premium)} is stated. The paydown workflow books principal only; book the premium as a fee.`);
  }

  // Rate: the all-in against the fixing and margin, and the margin against the contract.
  if (kind === 'RATE_SET' || kind === 'INTEREST') {
    const fixing = numberField(reading, 'baseRate');
    const spread = numberField(reading, 'spreadBps');
    const floor = numberField(reading, 'floor');
    const allIn = numberField(reading, 'allInRate');
    if (fixing != null && spread != null && allIn != null) {
      const base = floor != null ? Math.max(fixing, floor) : fixing;
      const worked = Math.round((base + spread / 100) * 1e6) / 1e6;
      const ok = Math.abs(worked - allIn) < 0.00005;
      add('all-in', ok ? 'ok' : 'warn', ok ? `The all-in rate, ${pct(allIn)}, is the fixing plus the margin.` : `The fixing${floor != null ? ' (floored)' : ''} plus the margin is ${pct(worked)}, not the ${pct(allIn)} stated.`,
        [{ label: 'Base rate fixing', value: pct(fixing) }, ...(floor != null ? [{ label: 'Floor', value: pct(floor) }] : []), { label: '+ Margin', value: `${spread} bps` }, { label: '= Worked out', value: pct(worked) }, { label: 'Stated all-in', value: pct(allIn) }]);
    }
    if (kind === 'RATE_SET') {
      const start = textField(reading, 'periodStart') || textField(reading, 'effectiveDate');
      const contract = contractToRoll(facility, start);
      if (contract) {
        add('contract', contract.endDate === start ? 'ok' : 'warn', contract.endDate === start ? `${contract.contractName} ends on ${start}, when the new period starts.` : `The contract up for roll ends on ${contract.endDate}, not ${start}.`);
        if (spread != null && contract.spreadBps != null && Math.round(contract.spreadBps) !== Math.round(spread)) {
          add('margin', 'warn', `The margin changes from ${contract.spreadBps} bps on file to ${spread} bps. The roll writes the new margin on the new period; check it against the pricing grid.`,
            [{ label: 'On file', value: `${contract.spreadBps} bps` }, { label: 'Stated', value: `${spread} bps` }]);
        } else if (spread != null) add('margin', 'ok', `The margin, ${spread} bps, matches the contract.`);
        const benchmark = textField(reading, 'benchmark');
        if (benchmark && contract.baseRate && benchmark !== contract.baseRate) add('benchmark', 'warn', `The notice names ${benchmark}, but the contract is on ${contract.baseRate}.`);
        const end = textField(reading, 'periodEnd');
        if (end && end !== contract.nextEnd) add('period', 'info', `The new period ends ${end}; the contract's reset tenor would end it ${contract.nextEnd}. The notice's date is used.`);
      } else {
        add('contract', 'stop', start ? `No floating contract on ${facility.name} ends on or near ${start}, so there is nothing to roll. Set up the contract on the facility, or check the dates.` : 'The notice gives no period start to find the contract by.');
      }
    }
  }

  // Interest: the global amount against outstanding x rate x days.
  if (kind === 'INTEREST') {
    const stated = numberField(reading, 'interestAmount');
    const allIn = numberField(reading, 'allInRate');
    const principal = before ?? facility.outstandingOnFile;
    const start = textField(reading, 'periodStart');
    const end = textField(reading, 'periodEnd');
    const days = numberField(reading, 'days') ?? (start && end ? daysBetween(start, end) : null);
    if (stated != null && allIn != null && principal != null && days != null) {
      const worked = money((principal * allIn * days) / 36000);
      const gap = money(stated - worked);
      add('interest', Math.abs(gap) <= tolerance ? 'ok' : 'warn', Math.abs(gap) <= tolerance ? `Interest of ${shown(stated)} is the outstanding times the all-in rate for ${days} days (actual/360).` : `Outstanding × rate × ${days}/360 is ${shown(worked)}, ${shown(Math.abs(gap))} ${gap > 0 ? 'less' : 'more'} than the ${shown(stated)} stated.`,
        [{ label: 'Outstanding', value: shown(principal) }, { label: '× All-in rate', value: pct(allIn) }, { label: `× ${days} / 360`, value: (days / 360).toFixed(6) }, { label: '= Worked out', value: shown(worked) }, { label: 'Stated', value: shown(stated) }]);
    }
  }

  // Restructuring: the tranches add up to what is exchanged.
  if (kind === 'RESTRUCTURING' && reading.tranches.length) {
    const total = money(reading.tranches.reduce((sum, row) => sum + (row.amount || 0), 0));
    if (before != null) {
      const gap = money(total - before);
      add('tranches', Math.abs(gap) <= tolerance ? 'ok' : 'stop', Math.abs(gap) <= tolerance ? `The ${reading.tranches.length} tranches add up to the ${shown(before)} exchanged.` : `The tranches add up to ${shown(total)}, not the ${shown(before)} exchanged.`,
        [...reading.tranches.map((row) => ({ label: row.name, value: shown(row.amount) })), { label: '= Tranches', value: shown(total) }, { label: 'Exchanged', value: shown(before) }]);
    }
    if (reading.tranches.some((row) => row.spreadBps == null)) add('tranche-terms', 'warn', 'A tranche has no margin stated; it keeps the old note\'s.');
  }

  // Our share: the global amount allocated to our holdings, against any share the notice states for us.
  const globalAmount = kind === 'INTEREST' ? numberField(reading, 'interestAmount') : kind === 'PIK' ? numberField(reading, 'pikAmount') : kind === 'FEE' ? numberField(reading, 'feeAmount') : amount;
  const allocation = allocationOf(globalAmount, reading, facility);
  if (!facility.holdings.length) add('held', 'stop', `No book holds ${facility.name} on ${day || 'the day'}.`);
  else if (allocation.global != null) {
    const over = allocation.held > allocation.global + tolerance;
    add('held', over ? 'stop' : 'ok', over ? `We hold ${shown(allocation.held)}, more than the ${shown(allocation.global)} global outstanding: our holdings or the global figure are wrong.` : `We hold ${shown(allocation.held)} of ${shown(allocation.global)}, ${allocation.sharePct?.toFixed(4)}% of the facility.`,
      [...allocation.rows.map((row) => ({ label: `${row.bookName}: ${row.positionName}`, value: shown(row.face) })), { label: '= Held', value: shown(allocation.held) }, { label: `Global (${allocation.globalFrom === 'NOTICE' ? 'stated' : allocation.globalFrom === 'ON_FILE' ? 'on file' : 'held only'})`, value: shown(allocation.global) }]);
  }
  const statedShare = numberField(reading, 'lenderShare');
  if (statedShare != null && allocation.ours != null) {
    const gap = money(statedShare - allocation.ours);
    add('our-share', Math.abs(gap) <= tolerance ? 'ok' : 'warn',
      Math.abs(gap) <= tolerance ? `The share stated for us, ${shown(statedShare)}, matches our allocation.` : `The agent states ${shown(statedShare)} for us; our holdings give ${shown(allocation.ours)}. A difference here is nearly always holdings: a trade the agent has settled and we have not, or the reverse.`,
      [{ label: 'Global amount', value: shown(globalAmount) }, { label: '× Our share', value: `${allocation.sharePct?.toFixed(4)}%` }, { label: '= Our allocation', value: shown(allocation.ours) }, { label: 'Stated for us', value: shown(statedShare) }, { label: '= Difference', value: shown(gap) }]);
  }
  return out;
}

/** The worst level among checks: stop over warn over ok. */
export function worstLevel(checks: readonly NoticeCheck[]): NoticeCheckLevel {
  if (checks.some((check) => check.level === 'stop')) return 'stop';
  if (checks.some((check) => check.level === 'warn')) return 'warn';
  return 'ok';
}
