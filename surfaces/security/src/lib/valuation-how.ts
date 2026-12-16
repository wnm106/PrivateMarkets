/**
 * How each figure on the Valuation tab is worked out, in words, with the records and rows behind it.
 * Shown in the sources panel when a person right-clicks it. Every number came back from
 * securityValuation (packages/graphql/src/lib/security-valuation.ts); nothing is recomputed here.
 */
import type { DcfRow, DebtValuation, FundValuation, SecurityBook, SpreadFrom, TaYear } from './data';
import { onFlow, onPosition, onSecurity, onStatement, type Derivation } from './binds';
import { adjustedNavHow, calledHow, distributedHow, priceHow, unfundedHow } from './how';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtPrice, fmtRate, fmtX, words } from './format';

const MAX_ROWS = 40;
const bp = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 1)} bp`);
const pts = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);

export const SPREAD_LABEL: Record<SpreadFrom, string> = {
  CALIBRATED: 'Calibrated to purchase',
  CONTRACTUAL: 'Loan\'s own spread',
  MARK: 'Implied by the mark',
  ENTERED: 'Entered',
};

// ---------------------------------------------------------------- loans and bonds

/** One cash flow date: what is owed, what is expected after defaults, and what it is worth today. */
export function dcfRowHow(v: DebtValuation, row: DcfRow): Derivation {
  return {
    title: `Cash flow, ${fmtDay(row.date)}`,
    value: fmtNum(row.presentValue, 4),
    formula: 'Expected = (interest + principal) x chance of no default by the date + recovery on balances that defaulted since the last date. Present value = expected x discount factor; the factor compounds 1 / (1 + (base + spread) x days / 365) over each stretch from the As Of date. Per 100 of par.',
    rows: [
      { label: 'Interest', value: fmtNum(row.interest, 4), sub: 'projected from the terms (cashflow engine)' },
      { label: 'Principal', value: fmtNum(row.principal, 4) },
      { label: 'Balance owed before it', value: fmtNum(row.balance, 4) },
      { label: 'Chance of no default by the date', value: fmtPct(row.survival * 100, 2), sub: `${fmtPct(v.inputs.defaultRatePct, 2)} a year` },
      { label: 'Recovery', value: fmtNum(row.recovery, 4), sub: `${fmtPct(v.inputs.recoveryPct, 1)} of the balance that defaulted` },
      { label: 'Expected', value: fmtNum(row.expected, 4) },
      { label: 'Base rate', value: fmtPct(row.basePct, 3), sub: v.base.label },
      { label: 'Discount rate', value: fmtPct(row.ratePct, 3), sub: `base + ${bp(v.spreadBps)}` },
      { label: 'Discount factor', value: fmtNum(row.discountFactor, 6) },
      { label: 'Present value', value: fmtNum(row.presentValue, 4) },
    ],
  };
}

export function dcfPriceHow(v: DebtValuation): Derivation {
  const rows = v.rows.map((r) => ({ label: fmtDay(r.date), sub: `expected ${fmtNum(r.expected, 3)} x ${fmtNum(r.discountFactor, 5)}`, value: fmtNum(r.presentValue, 4), how: () => dcfRowHow(v, r) }));
  return {
    title: 'DCF value per 100',
    value: fmtPrice(v.price),
    formula: `The present value of every cash flow after ${fmtDay(v.asOfDate)}, per 100 of par, discounted at the base rate plus ${bp(v.spreadBps)} after expected defaults, less the interest already earned in the current period (accrued), so it is a clean price like the mark. The terms are projected from ${fmtDay(v.projectedFrom)}.`,
    rows: [...rows.slice(0, MAX_ROWS), { label: 'Present value of the flows', value: fmtNum(v.totals.presentValue, 4) }, { label: 'Less accrued interest', value: fmtNum(-v.accrued, 4) }, { label: 'DCF value (clean)', value: fmtPrice(v.price) }],
    more: Math.max(0, rows.length - MAX_ROWS),
  };
}

export function spreadHow(v: DebtValuation, book: SecurityBook, from: SpreadFrom): Derivation {
  const sec = book.security!;
  const value = from === 'CALIBRATED' ? v.spreads.calibrated : from === 'CONTRACTUAL' ? v.spreads.contractual : from === 'MARK' ? v.spreads.mark : v.spreads.entered;
  const has = (code: string) => book.attributes.some((a) => a.code === code);
  if (from === 'CALIBRATED') {
    const traded = book.positions.filter((p) => !p.hypothetical && p.tradeDate && p.tradeDate < v.asOfDate && p.cost != null && p.par);
    return {
      title: 'Spread calibrated to purchase', value: bp(value),
      formula: `The discount spread that prices the loan at what the funds paid: cost over par (${fmtPrice(v.calibration.purchasePrice)}) on the earliest trade date (${fmtDay(v.calibration.tradeDate)}), with the cash flows projected from that date. ${v.calibration.note ?? ''}`,
      rows: traded.flatMap((p) => [
        { label: `Cost, ${p.fundName}`, value: fmtMoney(p.cost), bind: onPosition(p, p.costCode, 'Cost') ?? undefined },
        { label: `Funded par, ${p.fundName}`, value: fmtMoney(p.par), bind: onPosition(p, 'FUNDED_PAR_AMOUNT', 'Funded par') ?? undefined },
        { label: `Trade date, ${p.fundName}`, value: fmtDay(p.tradeDate), bind: onPosition(p, 'TRADE_DATE', 'Trade date') ?? undefined },
      ]).slice(0, MAX_ROWS),
    };
  }
  if (from === 'CONTRACTUAL') {
    const rows: Derivation['rows'] = [{ label: 'Coupon', value: v.couponLabel }];
    if (has('SPREAD_BPS')) rows.push({ label: 'Spread on the security', value: bp(book.debt?.spreadBps), bind: onSecurity(sec, 'SPREAD_BPS', 'Spread') });
    if (has('COUPON_RATE')) rows.push({ label: 'Coupon rate on the security', value: fmtPct(book.debt?.couponPct, 3), bind: onSecurity(sec, 'COUPON_RATE', 'Coupon rate') });
    for (const t of v.terms.filter((x) => /spread|fixed|index/i.test(x.term)).slice(0, 6)) {
      rows.push({ label: t.label, value: t.raw ?? '—', sub: words(t.level), bind: t.entityId && t.attributeCode && t.domainCode ? { entityId: t.entityId, domainCode: t.domainCode, code: t.attributeCode, name: t.label } : undefined });
    }
    return { title: 'Loan\'s own spread', value: bp(value), formula: 'A floating rate\'s spread plus any credit adjustment, from the contract in force (else the security). A fixed rate\'s coupon less the average base rate over its life.', rows };
  }
  if (from === 'MARK') {
    return {
      title: 'Spread implied by the mark', value: bp(value),
      formula: 'The discount spread at which the cash flows after the As Of date are worth the price on file plus accrued interest, with the same defaults and recovery.',
      rows: [{ label: 'Price on file', value: fmtPrice(v.markPrice), how: () => priceHow(book, v.markPrice) }, { label: 'Accrued interest', value: fmtNum(v.accrued, 4) }],
    };
  }
  return { title: 'Spread entered', value: bp(value), formula: 'Typed on the Valuation tab. It is not saved.', rows: [] };
}

export function usedSpreadHow(v: DebtValuation, book: SecurityBook): Derivation {
  const from = v.inputs.spreadFrom;
  const base = from === 'CALIBRATED' ? v.spreads.calibrated : from === 'CONTRACTUAL' ? v.spreads.contractual : from === 'MARK' ? v.spreads.mark : v.spreads.entered;
  return {
    title: 'Discount spread', value: bp(v.spreadBps),
    formula: `${SPREAD_LABEL[from]}${base == null ? ' (none: the loan\'s own spread stands in)' : ''}, plus the market move entered.`,
    rows: [
      { label: SPREAD_LABEL[from], value: bp(base ?? v.spreads.contractual), how: () => spreadHow(v, book, base == null ? 'CONTRACTUAL' : from) },
      { label: 'Market move', value: bp(v.inputs.moveBps) },
    ],
  };
}

export function baseHow(v: DebtValuation): Derivation {
  const sample = v.rows.slice(0, 12).map((r) => ({ label: fmtDay(r.date), value: fmtPct(r.basePct, 3), sub: 'base over the stretch to this date' }));
  return {
    title: 'Base rate', value: fmtPct(v.base.nowPct, 3),
    formula: `${v.base.label}. The figure shown is the base over the next three months; each cash flow is discounted at the base over its own stretch.`,
    rows: [
      ...(v.base.curveId ? [{ label: 'Forward curve', value: 'open', bind: { entityId: v.base.curveId, domainCode: 'FORWARD_CURVE', code: 'CURVE_NAME', name: 'Forward curve' } }] : []),
      ...sample,
    ],
  };
}

export function differenceHow(v: DebtValuation, book: SecurityBook): Derivation {
  return {
    title: 'DCF less the mark', value: pts(v.differencePts),
    formula: 'The DCF value per 100 less the price on file, in points. Above zero, the model values the loan above its mark.',
    rows: [
      { label: 'DCF value', value: fmtPrice(v.price), how: () => dcfPriceHow(v) },
      { label: 'Price on file', value: fmtPrice(v.markPrice), how: () => priceHow(book, v.markPrice) },
    ],
  };
}

export function heldValueHow(v: DebtValuation, book: SecurityBook): Derivation {
  return {
    title: 'DCF value of every fund\'s holding', value: fmtMoney(v.heldValue),
    formula: 'DCF value per 100 x each fund\'s funded par / 100, added up. Scenario positions are left out. Unfunded commitments are not valued.',
    rows: v.positions.map((p) => {
      const pos = book.positions.find((x) => x.id === p.positionId);
      return { label: p.fundName, sub: `${fmtMoney(p.par)} par x ${fmtPrice(v.price)} / 100`, value: fmtMoney(p.value), bind: pos ? onPosition(pos, 'FUNDED_PAR_AMOUNT', 'Funded par') ?? undefined : undefined };
    }),
  };
}

export function fundDifferenceHow(v: DebtValuation, book: SecurityBook, positionId: string): Derivation {
  const p = v.positions.find((x) => x.positionId === positionId)!;
  const pos = book.positions.find((x) => x.id === positionId);
  return {
    title: `DCF less fair value, ${p.fundName}`, value: fmtMoney(p.difference),
    formula: 'The fund\'s holding at the DCF value less the fair value on file for the position.',
    rows: [
      { label: 'DCF value', value: fmtMoney(p.value), sub: `${fmtMoney(p.par)} par x ${fmtPrice(v.price)} / 100` },
      { label: 'Fair value on file', value: fmtMoney(p.fairValue), bind: pos ? onPosition(pos, pos.fairValueCode, 'Fair value') ?? undefined : undefined },
    ],
  };
}

export function yieldHow(v: DebtValuation): Derivation {
  return {
    title: 'Discount yield', value: fmtPct(v.discountYieldPct, 2),
    formula: 'The single annual rate (XIRR) at which the expected cash flows are worth the DCF value plus accrued interest: what a buyer at the DCF value earns if the defaults assumed happen.',
    rows: [{ label: 'Paid at the As Of date (with accrued)', value: fmtNum(v.totals.presentValue, 4) }, ...v.rows.slice(0, MAX_ROWS - 1).map((r) => ({ label: fmtDay(r.date), value: fmtNum(r.expected, 4), how: () => dcfRowHow(v, r) }))],
  };
}

export function durationHow(v: DebtValuation): Derivation {
  const up = v.sensitivity.find((s) => s.moveBps === 50);
  const down = v.sensitivity.find((s) => s.moveBps === -50);
  return {
    title: 'Spread duration', value: `${fmtNum(v.spreadDuration, 2)} yrs`,
    formula: 'The percent change in the DCF value for a one point (100 bp) move in the discount spread, worked out from the value one basis point either side.',
    rows: [
      { label: 'Value at the spread', value: fmtPrice(v.price) },
      ...(down ? [{ label: 'Value at 50 bp less', value: fmtPrice(down.price) }] : []),
      ...(up ? [{ label: 'Value at 50 bp more', value: fmtPrice(up.price) }] : []),
    ],
  };
}

export function lifeHow(v: DebtValuation): Derivation {
  return {
    title: 'Weighted average life', value: `${fmtNum(v.weightedLife, 2)} yrs`,
    formula: 'Each principal payment times the years from the As Of date to it, over all principal.',
    rows: v.rows.filter((r) => r.principal > 0).map((r) => ({ label: fmtDay(r.date), value: fmtNum(r.principal, 4) })).slice(0, MAX_ROWS),
  };
}

/** When the valuation takes the principal as repaid: a date entered, the expected life from the As Of date, or maturity. */
export function repaymentHow(v: DebtValuation): Derivation {
  const r = v.repayment;
  const life = r.lifeYears;
  return {
    title: 'Taken as repaid', value: fmtDay(r.date),
    formula: 'A date entered in Repaid early on, else the As Of date plus Expected life, else maturity; never after maturity. The balance then owed is repaid at par with interest to that day. A loan starts at an expected life of 3.5 years, as loans are refinanced well before maturity; a bond runs to maturity. Enter 0 to run to maturity.',
    rows: [
      { label: 'As Of date', value: fmtDay(v.asOfDate) },
      { label: 'Expected life', value: life ? `${fmtNum(life, 2)} yrs` : 'none: runs to maturity' },
      { label: 'Repaid early on', value: v.inputs.exitDate ? fmtDay(v.inputs.exitDate) : 'not entered' },
      { label: 'Last contractual payment', value: fmtDay(r.maturity) },
      { label: 'Used', value: r.from === 'ENTERED' ? 'The date entered' : r.from === 'EXPECTED_LIFE' ? 'As Of date plus expected life' : life ? 'Maturity, which comes first' : 'Maturity' },
      ...(life && v.calibration.tradeDate ? [{ label: 'In the calibrated spread', value: `the same ${fmtNum(life, 2)} yrs, counted from the trade date ${fmtDay(v.calibration.tradeDate)}` }] : []),
    ],
  };
}

export function lossHow(v: DebtValuation): Derivation {
  return {
    title: 'Expected loss', value: `${pts(v.expectedLossPts == null ? null : -v.expectedLossPts)} pts`,
    formula: `The value with no defaults less the value with ${fmtPct(v.inputs.defaultRatePct, 2)} a year defaulting and ${fmtPct(v.inputs.recoveryPct, 1)} recovered, per 100.`,
    rows: v.rows.slice(0, MAX_ROWS).map((r) => ({ label: fmtDay(r.date), sub: `owed ${fmtNum(r.contractual, 3)}`, value: fmtNum(r.expected, 4), how: () => dcfRowHow(v, r) })),
  };
}

export function sensitivityHow(v: DebtValuation, move: number): Derivation {
  const s = v.sensitivity.find((x) => x.moveBps === move)!;
  return {
    title: `Value with the spread ${move > 0 ? '+' : ''}${move} bp`, value: fmtPrice(s.price),
    formula: `The same cash flows discounted at ${bp((v.spreadBps ?? 0) + move)} instead of ${bp(v.spreadBps)}. Holdings = value x every fund's par / 100.`,
    rows: [{ label: 'Value per 100', value: fmtPrice(s.price) }, { label: 'Every fund\'s par', value: fmtMoney(v.heldPar) }, { label: 'Holdings', value: fmtMoney(s.heldValue) }],
  };
}

export function totalHow(v: DebtValuation, key: 'interest' | 'principal' | 'expected' | 'presentValue' | 'contractual'): Derivation {
  const name = { interest: 'Interest', principal: 'Principal', expected: 'Expected', presentValue: 'Present value', contractual: 'Owed' }[key];
  const total = v.rows.reduce((s, r) => s + r[key], 0);
  return {
    title: `${name}, every date`, value: fmtNum(total, 4), formula: `${name} at each cash flow date, per 100 of par, added up.`,
    rows: v.rows.slice(0, MAX_ROWS).map((r) => ({ label: fmtDay(r.date), value: fmtNum(r[key], 4), how: () => dcfRowHow(v, r) })), more: Math.max(0, v.rows.length - MAX_ROWS),
  };
}

// ---------------------------------------------------------------- fund interests

export function taYearHow(f: FundValuation, y: TaYear): Derivation {
  const prevNav = y.year === 1 ? f.start.nav ?? 0 : f.years[y.year - 2].nav;
  return {
    title: `Year ${y.year}, to ${fmtDay(y.date)}`, value: fmtMoney(y.net),
    formula: `Call = ${fmtPct(y.contributionRatePct, 1)} x unfunded. Distribution = ${fmtPct(y.distributionRatePct, 1)} (max(yield, (age ${fmtNum(y.age, 2)} / life ${f.inputs.lifeYears}) ^ bow ${f.inputs.bow})) x NAV grown ${fmtPct(f.inputs.growthPct, 1)}. NAV = NAV x (1 + growth) + call - distribution. Present value = net / (1 + ${fmtPct(f.inputs.discountPct, 1)}) ^ ${y.year}.`,
    rows: [
      { label: 'NAV at the start', value: fmtMoney(prevNav) },
      { label: 'Growth', value: fmtMoney(y.growth) },
      { label: 'Unfunded at the start', value: fmtMoney(y.unfundedStart) },
      { label: 'Call', value: fmtMoney(y.call) },
      { label: 'Distribution', value: fmtMoney(y.distribution) },
      { label: 'NAV at the end', value: fmtMoney(y.nav) },
      { label: 'Net (distribution - call)', value: fmtMoney(y.net) },
      { label: 'Discount factor', value: fmtNum(y.discountFactor, 5) },
      { label: 'Present value', value: fmtMoney(y.presentValue) },
    ],
  };
}

export function taValueHow(f: FundValuation): Derivation {
  return {
    title: 'Value of our interest', value: fmtMoney(f.value),
    formula: `Each projected year's distributions less calls, discounted at ${fmtPct(f.inputs.discountPct, 1)} a year, added up (Takahashi-Alexander). Calls still to come count against the value.`,
    rows: f.years.map((y) => ({ label: `Year ${y.year}`, sub: fmtDay(y.date), value: fmtMoney(y.presentValue), how: () => taYearHow(f, y) })),
  };
}

export function navStartHow(f: FundValuation, book: SecurityBook): Derivation {
  if (book.fund) return adjustedNavHow(book, book.fund);
  return { title: 'NAV carried to today', value: fmtMoney(f.start.nav), formula: 'The latest statement\'s ending NAV, plus calls and less distributions after it.', rows: [] };
}

export function premiumHow(f: FundValuation, book: SecurityBook): Derivation {
  return {
    title: 'Value against NAV', value: fmtPct(f.premiumPct, 1),
    formula: 'Value over NAV carried to today, less one. Below zero is a discount to NAV, above a premium.',
    rows: [
      { label: 'Value', value: fmtMoney(f.value), how: () => taValueHow(f) },
      { label: 'NAV carried to today', value: fmtMoney(f.start.nav), how: () => navStartHow(f, book) },
      { label: 'Difference', value: fmtMoney(f.difference) },
    ],
  };
}

export function projectedHow(f: FundValuation, key: 'call' | 'distribution'): Derivation {
  const total = key === 'call' ? f.projected.calls : f.projected.distributions;
  return {
    title: key === 'call' ? 'Calls still to come' : 'Distributions still to come', value: fmtMoney(total),
    formula: key === 'call' ? 'Each year\'s contribution rate times the commitment not yet called, added up over the projection.' : 'Each year\'s distribution rate times the NAV grown for the year, added up over the projection.',
    rows: f.years.map((y) => ({ label: `Year ${y.year}`, sub: fmtDay(y.date), value: fmtMoney(y[key]), how: () => taYearHow(f, y) })),
  };
}

export function lapsedHow(f: FundValuation, book: SecurityBook): Derivation {
  return {
    title: 'Commitment never called', value: fmtMoney(f.projected.lapsed),
    formula: 'The unfunded commitment less the calls projected: the model calls nothing in the fund\'s last year, so what is left lapses.',
    rows: [
      { label: 'Unfunded today', value: fmtMoney(f.start.unfunded), how: book.fund ? () => unfundedHow(book, book.fund!) : undefined },
      { label: 'Calls still to come', value: fmtMoney(f.projected.calls), how: () => projectedHow(f, 'call') },
    ],
  };
}

export function endMultipleHow(f: FundValuation, book: SecurityBook): Derivation {
  return {
    title: 'TVPI at the end of the fund', value: fmtX(f.tvpiAtEnd),
    formula: 'Distributions to date plus those projected, over calls to date plus those projected.',
    rows: [
      { label: 'Distributed to date', value: fmtMoney(f.start.distributed), how: book.fund ? () => distributedHow(book, book.fund!) : undefined },
      { label: 'Distributions to come', value: fmtMoney(f.projected.distributions), how: () => projectedHow(f, 'distribution') },
      { label: 'Called to date', value: fmtMoney(f.start.called), how: book.fund ? () => calledHow(book, book.fund!) : undefined },
      { label: 'Calls to come', value: fmtMoney(f.projected.calls), how: () => projectedHow(f, 'call') },
    ],
  };
}

export function endIrrHow(f: FundValuation, book: SecurityBook): Derivation {
  const past = book.cashFlows.filter((c) => c.signed !== 0 && c.date <= f.asOfDate);
  const rows: NonNullable<Derivation['rows']> = [
    ...past.slice(0, 24).map((c) => ({ label: fmtDay(c.date), sub: words(c.type), value: fmtMoney(c.signed), bind: onFlow(c, c.holderAmount != null ? 'holder' : 'amount', 'Amount') })),
    ...f.years.map((y) => ({ label: fmtDay(y.date), sub: 'projected', value: fmtMoney(y.net), how: () => taYearHow(f, y) })),
  ];
  return {
    title: 'IRR at the end of the fund', value: fmtRate(f.irrAtEnd),
    formula: 'The XIRR of every call and distribution on our positions to date (money in negative) and each projected year\'s net cash flow.',
    rows,
  };
}

export function vintageHow(f: FundValuation, book: SecurityBook): Derivation {
  const v = f.vintage;
  const rows: NonNullable<Derivation['rows']> = [];
  if (v.from === 'RECORD' && v.code && book.security) rows.push({ label: 'Vintage on the record', value: String(v.year), bind: onSecurity(book.security, v.code, 'Vintage') });
  if (v.from === 'FIRST_CALL') {
    const c = book.cashFlows.filter((x) => x.bucket === 'INVESTED').sort((a, b) => a.date.localeCompare(b.date))[0];
    if (c) rows.push({ label: 'First capital call', value: fmtDay(c.date), bind: onFlow(c, 'date', 'Date') });
  }
  if (v.from === 'FIRST_STATEMENT' && book.fund) {
    const s = [...book.fund.statements].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd))[0];
    if (s) rows.push({ label: 'First statement', value: fmtDay(s.periodEnd), bind: onStatement(s, 'periodEnd') });
  }
  rows.push({ label: 'Fund age at the As Of date', value: `${fmtNum(f.age, 2)} yrs`, sub: `from ${fmtDay(v.date)}` });
  const from = { ENTERED: 'entered on this tab', RECORD: 'the vintage on the record', FIRST_CALL: 'the first capital call', FIRST_STATEMENT: 'the first statement', TRADE_DATE: 'the earliest trade date', NONE: 'nothing on file' }[v.from];
  return { title: 'Vintage', value: v.year != null ? String(v.year) : '—', formula: `From ${from}. Age is the years from it to the As Of date and sets where on the fund's life the projection starts.`, rows };
}

export function taSensitivityHow(f: FundValuation, discountPct: number, growthPct: number): Derivation {
  const s = f.sensitivity.find((x) => x.discountPct === discountPct && x.growthPct === growthPct)!;
  return {
    title: `Value at ${fmtPct(discountPct, 1)} discount, ${fmtPct(growthPct, 1)} growth`, value: fmtMoney(s.value),
    formula: 'The same projection run again with this growth rate, discounted at this rate. Every other input as on the tab.',
    rows: [{ label: 'Value', value: fmtMoney(s.value) }, { label: 'NAV carried to today', value: fmtMoney(f.start.nav) }],
  };
}

export function taTotalHow(f: FundValuation, key: 'call' | 'distribution' | 'net' | 'presentValue'): Derivation {
  const name = { call: 'Calls', distribution: 'Distributions', net: 'Net cash flow', presentValue: 'Present value' }[key];
  return {
    title: `${name}, every year`, value: fmtMoney(f.years.reduce((s, y) => s + y[key], 0)), formula: `${name} in each projected year, added up.`,
    rows: f.years.map((y) => ({ label: `Year ${y.year}`, sub: fmtDay(y.date), value: fmtMoney(y[key]), how: () => taYearHow(f, y) })),
  };
}
