/**
 * How each figure on the ABS tabs is worked out, and the records behind it, for right-click. A value
 * kept on a record (a pool line's balance, a class's coupon, the vehicle's fee) binds to its
 * attribute; a figure the projection works out opens one of these. No React here.
 */
import type { BindTarget, Derivation } from './binds';
import { ABS_ATTR, type AbsStructure, type AssumptionKey, type CollateralMonth, type FlowRow, type LineSummary, type NoteSummary, type PaymentPeriod } from './abs';
import { fmtDay, fmtMoney, fmtNum, fmtPct } from './format';

const money = (v: number | null | undefined) => fmtMoney(v);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

export const onLine = (l: Pick<LineSummary, 'id' | 'name'>, code: string, name: string): BindTarget => ({ entityId: l.id, entityName: l.name, domainCode: 'ABS_COLLATERAL_POOL', code, name: `${name}, ${l.name}` });
export const onVehicle = (a: AbsStructure, code: string, name: string): BindTarget | null => (a.vehicle ? { entityId: a.vehicle.id, entityName: a.vehicle.name, domainCode: 'ISSUER', code, name } : null);
export const onNote = (n: Pick<NoteSummary, 'id' | 'name'>, code: string, name: string): BindTarget => ({ entityId: n.id, entityName: n.name, domainCode: 'SECURITY', code, name: `${name}, ${n.name}` });

const ASSUMPTION_WORD: Record<AssumptionKey, string> = { cprPct: 'CPR', cdrPct: 'CDR', severityPct: 'Loss severity', recoveryLagMonths: 'Recovery lag' };
const LINE_CODE: Record<AssumptionKey, string> = { cprPct: ABS_ATTR.line.cpr, cdrPct: ABS_ATTR.line.cdr, severityPct: ABS_ATTR.line.severity, recoveryLagMonths: ABS_ATTR.line.lag };
const VEHICLE_CODE: Record<AssumptionKey, string> = { cprPct: ABS_ATTR.vehicle.cpr, cdrPct: ABS_ATTR.vehicle.cdr, severityPct: ABS_ATTR.vehicle.severity, recoveryLagMonths: ABS_ATTR.vehicle.lag };
const assumptionShown = (k: AssumptionKey, v: number) => (k === 'recoveryLagMonths' ? `${fmtNum(v, 0)} months` : fmtPct(v, 2));

/** Where one line's assumption came from: the page, the line, the vehicle or the collateral type's default. */
export function assumptionHow(a: AbsStructure, l: LineSummary, k: AssumptionKey): Derivation {
  const from = l.assumptions.from[k];
  const v = l.assumptions[k];
  const word = ASSUMPTION_WORD[k];
  const rows: Derivation['rows'] = [];
  if (from === 'LINE') rows.push({ label: `${word} on the pool line`, value: assumptionShown(k, v), bind: onLine(l, LINE_CODE[k], word) });
  if (from === 'VEHICLE') { const b = onVehicle(a, VEHICLE_CODE[k], `Base ${word}`); rows.push({ label: `${word} on the vehicle`, value: assumptionShown(k, v), bind: b ?? undefined }); }
  return {
    title: `${word}, ${l.name}`, value: assumptionShown(k, v),
    formula: from === 'PAGE' ? `Typed on the page; it applies to every pool line for this run. Nothing is saved.`
      : from === 'LINE' ? 'Kept on the pool line; it wins over the vehicle\'s and the default.'
        : from === 'VEHICLE' ? 'The vehicle\'s base assumption: the pool line keeps none of its own.'
          : `Neither the page, the pool line nor the vehicle gives one, so the ${l.typeLabel.toLowerCase()} default is used (residential 10 CPR, 1 CDR, 30% severity, 12 months; commercial 5 CPR after lockout, 1.5 CDR, 35%, 18 months).`,
    rows,
  };
}

/** A pool total: every line's figure added up. */
export function poolTotalHow(a: AbsStructure, title: string, pick: (l: LineSummary) => number | null, code: string | null, shown: (v: number | null) => string): Derivation {
  return {
    title, value: shown(sum(a.lines.map((l) => pick(l) ?? 0))),
    formula: 'Every pool line\'s figure added up, at its balance date.',
    rows: a.lines.map((l) => ({ label: l.name, sub: l.typeLabel, value: shown(pick(l)), bind: code ? onLine(l, code, title) : undefined })),
  };
}

/** A weighted average over the lines, weighted by current balance. */
export function poolAverageHow(a: AbsStructure, title: string, pick: (l: LineSummary) => number | null, code: string | null, shown: (v: number | null) => string, total: number | null): Derivation {
  return {
    title, value: shown(total),
    formula: 'Each pool line\'s figure weighted by its current balance; lines that keep none are left out.',
    rows: a.lines.map((l) => ({ label: l.name, sub: `balance ${money(l.balance)}`, value: shown(pick(l)), bind: code ? onLine(l, code, title) : undefined })),
  };
}

export function factorHow(title: string, current: number, original: number | null, currentBind?: BindTarget, originalBind?: BindTarget): Derivation {
  return {
    title, value: original ? fmtNum(current / original, 4) : '—',
    formula: 'Current balance over original balance.',
    rows: [{ label: 'Current balance', value: money(current), bind: currentBind }, { label: 'Original balance', value: money(original), bind: originalBind }],
  };
}

/** One line's projected totals. */
export function lineProjectedHow(a: AbsStructure, l: LineSummary, what: 'interest' | 'principal' | 'loss' | 'lossPct' | 'walYears'): Derivation {
  const p = l.projected;
  const value = what === 'lossPct' ? fmtPct(p.lossPct, 2) : what === 'walYears' ? `${fmtNum(p.walYears, 2)} yrs` : money(p[what]);
  return {
    title: `Projected ${what === 'lossPct' ? 'loss' : what === 'walYears' ? 'average life' : what}, ${l.name}`, value,
    formula: what === 'walYears' ? 'Each month\'s principal (scheduled, prepaid and recovered) times years from the balance date, over all principal.'
      : what === 'lossPct' ? 'Losses realized over the life (defaults times severity, after the lag), over the current balance.'
        : 'Every projected month of the line added up, from the balance date until it pays off and its last recovery is in.',
    rows: [
      { label: 'Current balance', value: money(l.balance), bind: onLine(l, ABS_ATTR.line.balance, 'Current balance') },
      { label: 'Rate now', value: `${fmtPct(l.ratePctNow, 3)} (${l.rateLabel})` },
      { label: 'CPR', value: fmtPct(l.assumptions.cprPct), how: () => assumptionHow(a, l, 'cprPct') },
      { label: 'CDR', value: fmtPct(l.assumptions.cdrPct), how: () => assumptionHow(a, l, 'cdrPct') },
      { label: 'Severity', value: fmtPct(l.assumptions.severityPct), how: () => assumptionHow(a, l, 'severityPct') },
      { label: 'Recovery lag', value: `${l.assumptions.recoveryLagMonths} months`, how: () => assumptionHow(a, l, 'recoveryLagMonths') },
      { label: 'Projected defaults', value: money(p.defaulted) },
      { label: 'Projected losses', value: money(p.loss) },
      { label: 'Last month', value: fmtDay(p.lastDate) },
    ],
  };
}

/** One collection month of the pool. */
export function monthHow(a: AbsStructure, m: CollateralMonth): Derivation {
  return {
    title: `Collections, month to ${fmtDay(m.date)}`, value: money(m.interest + m.scheduled + m.prepaid + m.recovered),
    formula: 'Each pool line: defaults = balance x MDR (the CDR as a monthly rate); interest = performing balance x rate / 12; scheduled = the level payment less interest after interest-only months (the rest at maturity is the balloon); prepaid = what is left x SMM (the CPR as a monthly rate) once out of lockout; recovery and loss come in the lag after a default. Lines added up.',
    rows: [
      { label: 'Balance at the start', value: money(m.begin) },
      { label: 'Defaulted', value: money(m.defaulted) },
      { label: 'Interest', sub: `${fmtPct(m.ratePct, 3)} weighted rate`, value: money(m.interest) },
      { label: 'Scheduled principal', sub: m.balloon > 0.5 ? `incl. balloon ${money(m.balloon)}` : undefined, value: money(m.scheduled) },
      { label: 'Prepaid', value: money(m.prepaid) },
      { label: 'Recovered', value: money(m.recovered) },
      { label: 'Loss realized', value: money(m.loss) },
      { label: 'Balance at the end', value: money(m.end) },
    ],
  };
}

/** A payment date: what came in and where it went. */
export function periodHow(a: AbsStructure, p: PaymentPeriod): Derivation {
  const name = (id: string) => a.notes.find((n) => n.id === id)?.name ?? id;
  return {
    title: `Payment date ${fmtDay(p.date)}`, value: money(p.interestAvailable + p.principalAvailable),
    formula: `Collections ${fmtDay(p.collectionStart)} to ${fmtDay(p.collectionEnd)} stepped down the waterfall: fees, then each class's interest by priority, ${p.ocPass === false ? 'the OC test failing so excess interest pays down the senior notes, ' : ''}losses covered from what is left, the rest of the interest to the equity; principal ${p.sequential ? 'sequentially, most senior first' : 'pro rata by balance'}${p.called ? ', and the clean-up call pays every note off' : ''}.`,
    rows: [
      { label: 'Interest collected', value: money(p.interestAvailable) },
      { label: 'Principal collected', sub: 'scheduled, prepaid and recovered', value: money(p.principalAvailable) },
      { label: 'Servicing fee', value: money(-p.fees.servicing), bind: onVehicle(a, ABS_ATTR.vehicle.servicingFee, 'Servicing fee (bp)') ?? undefined },
      { label: 'Trustee and admin fee', value: money(-p.fees.trustee), bind: onVehicle(a, ABS_ATTR.vehicle.trusteeFee, 'Trustee fee (bp)') ?? undefined },
      ...p.notes.map((n) => ({ label: name(n.id), sub: `interest ${money(n.interestPaid)}, principal ${money(n.principal)}`, value: money(-(n.interestPaid + n.principal)), how: () => notePeriodHow(a, p, n.id) })),
      { label: a.equity.name ?? 'Equity', sub: p.called ? `incl. call proceeds ${money(p.equity.callProceeds)}` : undefined, value: money(-p.equity.total), how: () => equityPeriodHow(a, p) },
    ],
  };
}

/** One class on one payment date. */
export function notePeriodHow(a: AbsStructure, p: PaymentPeriod, id: string): Derivation {
  const n = a.notes.find((x) => x.id === id);
  const row = p.notes.find((x) => x.id === id);
  if (!n || !row) return { title: 'Payment', formula: 'Not paid on this date.', rows: [] };
  const fixed = /fixed/.test(n.rateLabel);
  return {
    title: `${n.name}, ${fmtDay(p.date)}`, value: money(row.interestPaid + row.principal),
    formula: `Interest due = balance x ${fixed ? 'coupon x 30/360 (a month is 1/12)' : `(SOFR + spread) x ${p.accrualDays} days / 360`}, plus any shortfall carried. ${n.deferrable ? 'A shortfall is deferred and added to the balance.' : 'A shortfall is paid from principal collections.'} Principal is this class's turn in the ${p.sequential ? 'sequential' : 'pro rata'} principal waterfall; a write-down is where the notes stand above the collateral behind them.`,
    rows: [
      { label: 'Balance before', value: money(row.begin), bind: p.index === a.periods[0]?.index ? onNote(n, ABS_ATTR.note.balance, 'Current balance') : undefined },
      { label: 'Rate', sub: n.rateLabel, value: fmtPct(row.ratePct, 4), bind: fixed ? onNote(n, ABS_ATTR.note.coupon, 'Coupon') : onNote(n, ABS_ATTR.note.spread, 'Spread') },
      { label: 'Interest due', value: money(row.interestDue) },
      { label: 'Interest paid', sub: row.interestFromPrincipal > 0.5 ? `${money(row.interestFromPrincipal)} from principal` : undefined, value: money(row.interestPaid) },
      ...(row.deferred > 0.5 ? [{ label: 'Deferred (capitalized)', value: money(row.deferred) }] : []),
      { label: 'Principal paid', value: money(row.principal) },
      ...(row.writedown > 0.5 ? [{ label: 'Written down', value: money(-row.writedown) }] : []),
      { label: 'Balance after', value: money(row.end) },
    ],
  };
}

export function equityPeriodHow(a: AbsStructure, p: PaymentPeriod): Derivation {
  const notesInterest = sum(p.notes.map((n) => n.interestPaid - n.interestFromPrincipal));
  return {
    title: `${a.equity.name ?? 'Equity'}, ${fmtDay(p.date)}`, value: money(p.equity.total),
    formula: 'Interest left after fees, every class\'s interest, any OC cure and the loss cure; and principal left once every note is paid (with the clean-up call\'s proceeds after the notes).',
    rows: [
      { label: 'Interest collected', value: money(p.interestAvailable) },
      { label: 'Fees', value: money(-(p.fees.servicing + p.fees.trustee - p.fees.shortfall)) },
      { label: 'Note interest from interest', value: money(-notesInterest) },
      { label: 'OC cure to principal', value: money(-p.ocCure), how: () => ocHow(a, p) },
      { label: 'Loss cure to principal', value: money(-p.lossCure) },
      { label: 'Equity from interest', value: money(p.equity.interest) },
      { label: 'Equity from principal', value: money(p.equity.principal + p.equity.callProceeds) },
    ],
  };
}

export function ocHow(a: AbsStructure, p: PaymentPeriod): Derivation {
  const notes = sum(p.notes.map((n) => n.begin));
  return {
    title: `OC test, ${fmtDay(p.date)}`, value: p.ocRatioPct == null ? '—' : fmtPct(p.ocRatioPct, 2),
    formula: 'Collateral (performing balance at the end of the collection period, defaults not yet liquidated, and principal collected) over the notes before principal is paid. Below the trigger, excess interest pays down the senior notes by notes less collateral / trigger, and principal is paid sequentially.',
    rows: [
      { label: 'Performing balance', value: money(p.pool.end) },
      { label: 'Defaults not yet liquidated', value: money(p.pool.pendingDefaults) },
      { label: 'Principal collected', value: money(p.principalAvailable) },
      { label: 'Notes before principal', value: money(notes) },
      { label: 'Trigger', value: fmtPct(a.vehicle?.ocTriggerPct, 2), bind: onVehicle(a, ABS_ATTR.vehicle.ocTrigger, 'OC trigger') ?? undefined },
      { label: 'Cure paid from interest', value: money(p.ocCure) },
    ],
  };
}

/** A class's own figure: next payment, totals, average life, yield, credit enhancement. */
export function noteHow(a: AbsStructure, n: NoteSummary, what: 'next' | 'interest' | 'principal' | 'writedown' | 'wal' | 'yield' | 'ce' | 'final' | 'factor' | 'stack' | 'rate'): Derivation {
  const debt = a.notes.filter((x) => !x.residual);
  const flowRows = n.flows.slice(0, 60).map((f) => ({ label: fmtDay(f.date), sub: `interest ${money(f.interest)}, principal ${money(f.principal)}`, value: money(f.total), how: () => periodAt(a, f.date) }));
  switch (what) {
    case 'next': return {
      title: `Next payment, ${n.name}`, value: money(n.nextPayment?.total), formula: 'The first payment date after the As Of date in this run: the class\'s interest and principal on that date.',
      rows: n.nextPayment ? [{ label: 'Date', value: fmtDay(n.nextPayment.date), how: () => periodAt(a, n.nextPayment!.date) }, { label: 'Interest', value: money(n.nextPayment.interest) }, { label: 'Principal', value: money(n.nextPayment.principal) }] : [],
    };
    case 'interest': case 'principal': case 'writedown': return {
      title: `Projected ${what}, ${n.name}`, value: money(n.totals[what]), formula: `Every projected payment date after the As Of date added up (${n.flows.length} dates).`, rows: flowRows, more: Math.max(0, n.flows.length - 60),
    };
    case 'wal': return { title: `Average life, ${n.name}`, value: `${fmtNum(n.walYears, 2)} yrs`, formula: 'Each principal payment times years from the As Of date (Actual/365), over all principal.', rows: flowRows, more: Math.max(0, n.flows.length - 60) };
    case 'final': return { title: `Last payment, ${n.name}`, value: fmtDay(n.finalDate), formula: 'The last projected date the class is paid anything; the legal final on the record is the latest it may be paid.', rows: [{ label: 'Legal final', value: fmtDay(n.legalFinal), bind: onNote(n, ABS_ATTR.note.maturity, 'Legal final') }] };
    case 'yield': return {
      title: `Yield at the mark, ${n.name}`, value: fmtPct(n.yieldAtMarkPct, 2),
      formula: 'The annual rate (Actual/365) at which the projected payments are worth the mark times the balance plus interest accrued since the last payment date, settling on the As Of date.',
      rows: [{ label: 'Mark (per 100)', value: fmtNum(n.price, 3), bind: onNote(n, ABS_ATTR.note.price, 'Price') }, { label: 'Balance', value: money(n.balance), bind: onNote(n, ABS_ATTR.note.balance, 'Current balance') }, ...flowRows.slice(0, 24)],
      more: Math.max(0, n.flows.length - 24),
    };
    case 'ce': {
      const senior = debt.filter((x) => x.priority <= n.priority);
      return {
        title: `Credit enhancement, ${n.name}`, value: fmtPct(n.creditEnhancementPct, 2),
        formula: 'Pool balance less this class and every class senior to it, over the pool balance: the share of the pool that can be lost before this class is.',
        rows: [{ label: 'Pool balance', value: money(a.pool.balance), how: () => poolTotalHow(a, 'Pool balance', (l) => l.balance, ABS_ATTR.line.balance, money) }, ...senior.map((x) => ({ label: x.name, value: money(-x.balance), bind: onNote(x, ABS_ATTR.note.balance, 'Current balance') }))],
      };
    }
    case 'factor': return factorHow(`Factor, ${n.name}`, n.balance, n.originalBalance, onNote(n, ABS_ATTR.note.balance, 'Current balance'), onNote(n, ABS_ATTR.note.original, 'Original balance'));
    case 'stack': return {
      title: `Share of the stack, ${n.name}`, value: fmtPct(n.stackPct, 2), formula: 'The class\'s balance over every class\'s balance (the residual at its notional).',
      rows: a.notes.map((x) => ({ label: x.name, value: money(x.balance), bind: onNote(x, ABS_ATTR.note.balance, 'Current balance') })),
    };
    case 'rate': return {
      title: `Rate now, ${n.name}`, value: fmtPct(n.ratePctNow, 4), formula: /fixed/.test(n.rateLabel) ? 'The fixed coupon on the record.' : `SOFR for the first period (${a.index.label}) plus the spread, with the floor.`,
      rows: [/fixed/.test(n.rateLabel) ? { label: 'Coupon', value: fmtPct(n.ratePctNow, 3), bind: onNote(n, ABS_ATTR.note.coupon, 'Coupon') } : { label: 'Spread', value: n.rateLabel, bind: onNote(n, ABS_ATTR.note.spread, 'Spread') }, { label: 'SOFR now', value: fmtPct(a.index.nowPct, 3) }],
    };
  }
}

/** The payment date a flow belongs to. */
export function periodAt(a: AbsStructure, date: string): Derivation {
  const p = a.periods.find((x) => x.date === date);
  return p ? periodHow(a, p) : { title: fmtDay(date), formula: 'Not a payment date in this run.', rows: [] };
}

/** Our share of the class. */
export function heldShareHow(a: AbsStructure): Derivation {
  const n = a.thisNote;
  return {
    title: 'Our share of the class', value: fmtPct(a.held.sharePct, 3),
    formula: 'Par held across every fund (scenario positions left out) over the class\'s current balance. Each projected payment to the class is shared the same way.',
    rows: [
      ...a.held.positions.filter((p) => !p.hypothetical).map((p) => ({ label: p.fundName, sub: p.positionName, value: money(p.par), bind: { entityId: p.positionId, entityName: p.positionName, domainCode: 'POSITION', code: ABS_ATTR.position.par, name: `Funded par, ${p.fundName}` } })),
      ...(n ? [{ label: 'Class balance', value: money(n.balance), bind: onNote(n, ABS_ATTR.note.balance, 'Current balance') }] : []),
    ],
  };
}

/** One of our projected payments. */
export function heldFlowHow(a: AbsStructure, f: FlowRow): Derivation {
  const cls = a.thisNote?.flows.find((x) => x.date === f.date);
  return {
    title: `Our payment, ${fmtDay(f.date)}`, value: money(f.total),
    formula: 'The class\'s payment on the date times our share of the class.',
    rows: [
      { label: 'Class interest', value: money(cls?.interest), how: () => periodAt(a, f.date) },
      { label: 'Class principal', value: money(cls?.principal), how: () => periodAt(a, f.date) },
      { label: 'Our share', value: fmtPct(a.held.sharePct, 3), how: () => heldShareHow(a) },
      { label: 'Our interest', value: money(f.interest) },
      { label: 'Our principal', value: money(f.principal) },
    ],
  };
}

export function heldTotalHow(a: AbsStructure, what: 'interest' | 'principal' | 'total' | 'writedown'): Derivation {
  return {
    title: `Our projected ${what === 'total' ? 'payments' : what}`, value: money(a.held.totals[what]),
    formula: `Every projected payment to the class after the As Of date times our share (${fmtPct(a.held.sharePct, 3)}), added up.`,
    rows: a.held.flows.slice(0, 60).map((f) => ({ label: fmtDay(f.date), value: money(what === 'total' ? f.total : f[what]), how: () => heldFlowHow(a, f) })),
    more: Math.max(0, a.held.flows.length - 60),
  };
}

export function positionFlowHow(a: AbsStructure, positionId: string): Derivation {
  const p = a.held.positions.find((x) => x.positionId === positionId);
  if (!p) return { title: 'Position', formula: 'Not found.', rows: [] };
  return {
    title: `${p.fundName}: share and payments`, value: money(p.totals.total),
    formula: 'The position\'s par over the class balance is its share; each of the class\'s projected payments times that share.',
    rows: [
      { label: 'Funded par', value: money(p.par), bind: { entityId: p.positionId, entityName: p.positionName, domainCode: 'POSITION', code: ABS_ATTR.position.par, name: `Funded par, ${p.fundName}` } },
      { label: 'Class balance', value: money(a.thisNote?.balance), bind: a.thisNote ? onNote(a.thisNote, ABS_ATTR.note.balance, 'Current balance') : undefined },
      { label: 'Share', value: fmtPct(p.sharePct, 3) },
      { label: 'Next payment', sub: p.nextPayment ? fmtDay(p.nextPayment.date) : undefined, value: money(p.nextPayment?.total) },
      { label: 'Projected interest', value: money(p.totals.interest) },
      { label: 'Projected principal', value: money(p.totals.principal) },
    ],
  };
}

/** Sum of a projected column over the pool's months. */
export function poolProjectedHow(a: AbsStructure, what: 'interest' | 'principal' | 'defaulted' | 'loss' | 'lossPct' | 'walYears'): Derivation {
  const v = a.pool.projected[what];
  return {
    title: `Pool projected ${what === 'lossPct' ? 'loss' : what === 'walYears' ? 'average life' : what}`, value: what === 'lossPct' ? fmtPct(v, 2) : what === 'walYears' ? `${fmtNum(v, 2)} yrs` : money(v),
    formula: what === 'lossPct' ? 'Losses realized over the life over the pool balance.' : what === 'walYears' ? 'Each month\'s principal times years from the balance date, over all principal.' : 'Every pool line\'s projection added up.',
    rows: a.lines.map((l) => ({ label: l.name, value: what === 'lossPct' ? fmtPct(l.projected.lossPct, 2) : what === 'walYears' ? `${fmtNum(l.projected.walYears, 2)} yrs` : money(what === 'principal' ? l.projected.principal : l.projected[what]), how: () => lineProjectedHow(a, l, what === 'defaulted' ? 'loss' : what) })),
  };
}

export function indexHow(a: AbsStructure): Derivation {
  return {
    title: 'SOFR', value: fmtPct(a.index.nowPct, 3),
    formula: a.index.from === 'CURVE' ? `The forward curve ${a.index.label}, read at each period's start${a.inputs.rateShiftBps ? `, moved ${a.inputs.rateShiftBps} bp` : ''}.` : a.index.from === 'FLAT' ? `No SOFR curve on file: held flat at ${fmtPct(a.index.nowPct, 2)}.` : 'No SOFR on file.',
    rows: [],
  };
}
