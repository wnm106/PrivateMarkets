/**
 * How each figure with no attribute of its own is worked out, in words, with the records behind it.
 * Shown when a person right-clicks it. Every number came back from securityBook; nothing is
 * recomputed here, only listed.
 */
import type { CashFlowRow, FundInterest, HistoryPoint, Holding, Measure, Metrics, PositionRow, SecurityBook, Slice, Statement, StatementField } from './data';
import { ATTR } from './data';
import { onFlow, onHolding, onPosition, onSecurity, onStatement, statementName, type CashFlow, type Derivation } from './binds';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtPrice, fmtRate, fmtShares, fmtUsd, fmtX, words } from './format';

const live = (book: SecurityBook) => book.positions.filter((p) => !p.hypothetical);
const MAX_ROWS = 40;

/** A plain count, with what was counted. */
export function countHow(title: string, formula: string, value: string, rows: Array<{ label: string; value: string }>): Derivation {
  return { title, value, formula, rows: rows.slice(0, MAX_ROWS), more: Math.max(0, rows.length - MAX_ROWS) };
}

type PositionAmount = 'fairValue' | 'cost' | 'par' | 'unfunded' | 'commitment' | 'shares' | 'income';
const POSITION_LABEL: Record<PositionAmount, string> = {
  fairValue: 'Fair value', cost: 'Cost', par: 'Funded par', unfunded: 'Unfunded commitment', commitment: 'Commitment', shares: 'Shares held', income: 'Income received',
};
const codeOf = (p: PositionRow, field: PositionAmount): string | null => {
  if (field === 'fairValue') return p.fairValueCode;
  if (field === 'cost') return p.costCode;
  if (field === 'shares') return p.sharesCode;
  if (field === 'par') return ATTR.position.par;
  if (field === 'unfunded') return ATTR.position.unfunded;
  if (field === 'commitment') return ATTR.position.commitment;
  return ATTR.position.income;
};

/** A total across every fund's position, each row opening that position's own value. */
export function totalHow(book: SecurityBook, field: PositionAmount, value: number): Derivation {
  const label = POSITION_LABEL[field];
  const fmt = field === 'shares' ? fmtShares : fmtMoney;
  const rows = live(book).filter((p) => p[field] != null).map((p) => ({
    label: p.fundName, sub: p.name, value: fmt(p[field]), bind: onPosition(p, codeOf(p, field), label) ?? undefined,
  }));
  return {
    title: `${label}, every fund`,
    value: fmt(value),
    formula: `${label} of each fund's position in this security at the As Of date, added up. Scenario (hypothetical) positions are left out.`,
    rows: rows.slice(0, MAX_ROWS),
    more: Math.max(0, rows.length - MAX_ROWS),
  };
}

export function unrealizedHow(p: PositionRow): Derivation {
  return {
    title: `Unrealized gain, ${p.fundName}`,
    value: fmtMoney(p.unrealized),
    formula: 'Fair value less cost, at the As Of date.',
    rows: [
      { label: 'Fair value', value: fmtMoney(p.fairValue), bind: onPosition(p, p.fairValueCode, 'Fair value') ?? undefined },
      { label: 'Cost', value: fmtMoney(p.cost), bind: onPosition(p, p.costCode, 'Cost') ?? undefined },
    ],
  };
}

export function totalUnrealizedHow(book: SecurityBook): Derivation {
  return {
    title: 'Unrealized gain, every fund',
    value: fmtMoney(book.totals.unrealized),
    formula: 'Each position\'s fair value less its cost, added up across funds.',
    rows: live(book).filter((p) => p.unrealized != null).map((p) => ({ label: p.fundName, sub: p.name, value: fmtMoney(p.unrealized), how: () => unrealizedHow(p) })),
  };
}

export function shareOfFundHow(p: PositionRow): Derivation {
  return {
    title: `Share of ${p.fundName}`,
    value: fmtPct(p.shareOfFund, 1),
    formula: 'The position\'s fair value over the fund\'s live book: every position in the fund with a value above zero that is not a scenario, at the As Of date.',
    rows: [
      { label: 'Position fair value', value: fmtMoney(p.fairValue), bind: onPosition(p, p.fairValueCode, 'Fair value') ?? undefined },
      { label: 'Fund live book', value: fmtMoney(p.fundBook) },
    ],
  };
}

export function concentrationHow(book: SecurityBook, fundId: string): Derivation {
  const c = book.concentration.find((x) => x.fundId === fundId)!;
  const own = live(book).filter((p) => p.fundId === fundId);
  return {
    title: `Share of ${c.fundName}`,
    value: fmtPct(c.sharePct, 1),
    formula: 'Fair value of the fund\'s positions in this security over the fund\'s live book at the As Of date.',
    rows: [
      ...own.map((p) => ({ label: p.name, sub: 'position fair value', value: fmtMoney(p.fairValue), bind: onPosition(p, p.fairValueCode, 'Fair value') ?? undefined })),
      { label: 'Fund live book', value: fmtMoney(c.fundBook) },
    ],
  };
}

/** The security's price: on the security when it has one, else the positions' prices weighted by par. */
export function priceHow(book: SecurityBook, price: number | null): Derivation {
  const onRecord = book.attributes.find((a) => a.code === ATTR.security.price);
  if (onRecord && book.security) {
    return { title: 'Price', value: fmtPrice(price), formula: 'The price on the security record.', rows: [{ label: 'Price', value: onRecord.value, bind: onSecurity(book.security, ATTR.security.price, 'Price') }] };
  }
  const rows = live(book).filter((p) => p.price != null).map((p) => ({ label: p.fundName, sub: `par ${fmtMoney(p.par ?? p.fairValue)}`, value: fmtPrice(p.price), bind: onPosition(p, p.priceCode, 'Price') ?? undefined }));
  return { title: 'Price', value: fmtPrice(price), formula: 'No price on the security record, so each position\'s price weighted by its funded par (or fair value where par is not kept).', rows };
}

const MEASURE_FORMULA: Record<string, string> = {
  yieldToMaturity: 'The rate that discounts every coupon and the return of par at maturity to the price plus accrued interest. Coupons are paid on the security\'s frequency, counted back from maturity.',
  currentYield: 'The annual coupon over the clean price.',
  spreadToMaturityBps: 'The floating spread plus the discount to par spread evenly over the years left: spread + (100 - price) / years x 100.',
  macaulayDuration: 'The present-value-weighted average time to each coupon and the return of par, in years.',
  modifiedDuration: 'Macaulay duration over (1 + yield / payments a year): the price change, in percent, for a one point move in yield.',
  convexity: 'How much duration itself changes as yield moves: the second derivative of price in yield, over price.',
  dv01Per100: 'Modified duration times the price plus accrued interest, over 10,000: the dollar change for one basis point, per 100 of par.',
  volatility: 'The standard deviation of the period returns in the price history, annualized by the number of periods a year.',
  maxDrawdown: 'The largest fall from a peak to a later low in the price history, as a percent of the peak.',
};

/** A risk measure: from the record when it carries one, else worked out from the terms and the price. */
export function measureHow(book: SecurityBook, key: keyof typeof MEASURE_FORMULA, label: string, m: Measure, shown: string): Derivation {
  const sec = book.security!;
  if (m.basis === 'ON_FILE' && m.code) {
    return { title: label, value: shown, formula: 'Kept on the security record; it wins over the figure the platform would work out.', rows: [{ label, value: shown, bind: onSecurity(sec, m.code, label) }] };
  }
  const d = book.debt;
  const e = book.equity;
  const rows: Derivation['rows'] = [];
  if (d) {
    const add = (code: string, name: string, value: string) => {
      if (book.attributes.some((a) => a.code === code)) rows.push({ label: name, value, bind: onSecurity(sec, code, name) });
      else rows.push({ label: name, value });
    };
    if (d.couponPct != null) add(ATTR.security.coupon, 'Coupon', fmtPct(d.couponPct, 3));
    if (d.spreadBps != null) add(ATTR.security.spread, 'Spread', `${fmtNum(d.spreadBps, 0)}bps`);
    rows.push({ label: 'Price', value: fmtPrice(d.price), how: () => priceHow(book, d.price) });
    add(ATTR.security.maturity, 'Maturity', fmtDay(d.maturity));
    rows.push({ label: 'Payments a year', value: String(d.paymentsPerYear) });
    rows.push({ label: 'Settlement (As Of)', value: fmtDay(book.asOfDate) });
  }
  if (e) {
    for (const h of book.history) rows.push({ label: fmtDay(h.date), value: fmtPrice(h.price) });
  }
  return { title: label, value: shown, formula: m.note || MEASURE_FORMULA[key] || 'Worked out from the terms and the price.', rows };
}

export function dv01HoldingsHow(book: SecurityBook): Derivation {
  const d = book.debt!;
  return {
    title: 'DV01 of the holdings',
    value: fmtMoney(d.dv01Holdings),
    formula: 'DV01 per 100 of par times every fund\'s funded par, over 100: the dollar change in the holdings\' value for one basis point.',
    rows: [
      { label: 'DV01 per 100', value: fmtNum(d.dv01Per100.value, 4), how: () => measureHow(book, 'dv01Per100', 'DV01 per 100', d.dv01Per100, fmtNum(d.dv01Per100.value, 4)) },
      { label: 'Funded par, every fund', value: fmtMoney(book.totals.par), how: () => totalHow(book, 'par', book.totals.par) },
    ],
  };
}

export function yearsHow(book: SecurityBook): Derivation {
  const d = book.debt!;
  return {
    title: 'Years to maturity', value: fmtNum(d.yearsToMaturity, 2),
    formula: 'Days from the As Of date to the maturity date, over 365.25.',
    rows: [
      { label: 'Maturity', value: fmtDay(d.maturity), bind: book.security ? onSecurity(book.security, ATTR.security.maturity, 'Maturity') : undefined },
      { label: 'As Of', value: fmtDay(book.asOfDate) },
    ],
  };
}

export function leverageHow(book: SecurityBook): Derivation {
  return {
    title: 'Issuer leverage',
    value: fmtX(book.debt?.leverage),
    formula: 'The leverage each position carries for the issuer, weighted by the position\'s fair value.',
    rows: live(book).filter((p) => p.leverage != null).map((p) => ({ label: p.fundName, sub: `fair value ${fmtMoney(p.fairValue)}`, value: fmtX(p.leverage), bind: onPosition(p, ATTR.position.leverage, 'Leverage') ?? undefined })),
  };
}

export function returnOnCostHow(book: SecurityBook): Derivation {
  const e = book.equity!;
  return {
    title: 'Return on cost', value: fmtPct(e.returnOnCost, 1),
    formula: 'The price now over the cost per share (every fund\'s cost over every fund\'s shares), less one.',
    rows: [
      { label: 'Price', value: fmtPrice(e.price), how: () => priceHow(book, e.price) },
      { label: 'Cost, every fund', value: fmtMoney(book.totals.cost), how: () => totalHow(book, 'cost', book.totals.cost) },
      { label: 'Shares held, every fund', value: fmtShares(e.sharesHeld), how: () => totalHow(book, 'shares', book.totals.shares) },
    ],
  };
}

export function ownershipHow(book: SecurityBook): Derivation {
  const e = book.equity!;
  return {
    title: 'Ownership of the company', value: fmtPct(e.ownershipPct, 2),
    formula: 'Shares held by every fund over the company\'s voting shares outstanding.',
    rows: [
      { label: 'Shares held, every fund', value: fmtShares(e.sharesHeld), how: () => totalHow(book, 'shares', book.totals.shares) },
      { label: 'Voting shares outstanding', value: fmtShares(e.sharesOutstanding), bind: book.security ? onSecurity(book.security, ATTR.security.sharesOutstanding, 'Voting shares outstanding') : undefined },
    ],
  };
}

export function historyHow(book: SecurityBook, h: HistoryPoint, field: 'fairValue' | 'par' | 'price'): Derivation {
  const what = field === 'fairValue' ? 'Fair value held' : field === 'par' ? 'Funded par held' : 'Price';
  const src = h.priceSource === 'SECURITY' ? 'the price on the security record as it stood then' : h.priceSource === 'POSITION' ? 'the positions\' prices as they stood then, weighted by par' : 'fair value over par, times 100';
  return {
    title: `${what}, ${fmtDay(h.date)}`,
    value: field === 'price' ? fmtPrice(h.price) : fmtMoney(h[field]),
    formula: field === 'price'
      ? `The price at that date: ${src}.`
      : `Every fund's position in this security, as each stood at ${fmtDay(h.date)} and as known at the Knowledge date, added up.`,
    rows: live(book).map((p) => ({ label: p.fundName, sub: p.name, value: 'open the position', bind: onPosition(p, field === 'fairValue' ? p.fairValueCode : field === 'par' ? ATTR.position.par : p.priceCode, what) ? { ...onPosition(p, field === 'fairValue' ? p.fairValueCode : field === 'par' ? ATTR.position.par : p.priceCode, what)!, asOfDate: h.date } : undefined })),
  };
}

// ---------- returns ----------

const flowLine = (f: CashFlowRow): CashFlow => ({ date: f.date, amount: f.signed, label: words(f.type), sub: f.fundName, bind: onFlow(f, f.holderAmount != null ? 'holder' : 'amount', 'Amount'), dateBind: onFlow(f, 'date', 'Date') });

/** IRR and multiples of a set of positions: each leg's cash flows to the As Of date and its fair value then. */
export function returnHow(book: SecurityBook, m: Metrics, key: 'irr' | 'moic' | 'dpi' | 'gain', positionIds: string[] | null, who: string): Derivation {
  const ids = positionIds ? new Set(positionIds) : null;
  const flows = book.cashFlows.filter((f) => f.signed !== 0 && (!ids || ids.has(f.positionId)));
  const label = key === 'irr' ? 'IRR' : key === 'moic' ? 'MOIC' : key === 'dpi' ? 'DPI' : 'Gain';
  const value = key === 'irr' ? fmtRate(m.irr) : key === 'gain' ? fmtMoney(m.gain) : fmtX(m[key]);
  const formula = key === 'irr'
    ? 'The rate that brings every cash flow to and from the funds, and the fair value at the As Of date, to zero. Money put in counts negative, money back positive.'
    : key === 'moic' ? 'Money back plus the fair value at the As Of date, over money put in.'
      : key === 'dpi' ? 'Money back (income, principal and distributions) over money put in.'
        : 'Money back plus the fair value at the As Of date, less money put in.';
  return {
    title: `${label}, ${who}`,
    value,
    formula,
    rows: [
      { label: 'Money put in', value: fmtMoney(m.paidIn) },
      { label: 'Money back', value: fmtMoney(m.distributed) },
      { label: 'Fair value at the As Of date', value: fmtMoney(m.closing) },
      ...(m.excluded ? [{ label: 'Positions left out', sub: 'a value with nothing put in', value: String(m.excluded) }] : []),
    ],
    load: async () => [
      ...flows.map(flowLine).sort((a, b) => (a.date < b.date ? -1 : 1)),
      ...(m.closing ? [{ date: book.asOfDate, amount: m.closing, label: 'Fair value at the As Of date', sub: who }] : []),
    ],
  };
}

export function quarterHow(book: SecurityBook, quarter: string, bucket: 'invested' | 'income' | 'fees' | 'principal' | 'distributions' | 'net', value: number): Derivation {
  const q = book.quarters.find((x) => x.quarter === quarter);
  const map: Record<string, string[]> = { invested: ['INVESTED'], income: ['INCOME'], fees: ['FEES'], principal: ['PRINCIPAL'], distributions: ['DISTRIBUTION'], net: ['INVESTED', 'INCOME', 'FEES', 'PRINCIPAL', 'DISTRIBUTION'] };
  const rows = book.cashFlows.filter((f) => q && f.date <= q.end && f.date > prevEnd(q.end) && map[bucket].includes(f.bucket));
  return {
    title: `${bucket === 'net' ? 'Net cash flow' : words(bucket.toUpperCase())}, ${quarter}`,
    value: fmtMoney(value),
    formula: bucket === 'net' ? 'Every settled cash flow in the quarter, money put in negative, money back positive, added up.' : 'Every settled cash flow of this kind in the quarter, added up. Projected and scheduled flows are left out.',
    rows: rows.slice(0, MAX_ROWS).map((f) => ({ label: `${words(f.type)} · ${f.fundName}`, sub: fmtDay(f.date), value: fmtMoney(f.signed), bind: onFlow(f, f.holderAmount != null ? 'holder' : 'amount', 'Amount') })),
    more: Math.max(0, rows.length - MAX_ROWS),
  };
}

function prevEnd(end: string): string {
  const d = new Date(`${end}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 0)).toISOString().slice(0, 10);
}

// ---------- interests in other funds ----------

const sRow = (s: Statement, field: StatementField, sign = '') => ({ label: `${sign}${statementName(field)}`, value: fmtMoney(s[field] as number | null), bind: onStatement(s, field) });

export function rolledHow(s: Statement): Derivation {
  return {
    title: `NAV rolled forward, ${fmtDay(s.periodEnd)}`,
    value: fmtMoney(s.rolled),
    formula: 'Beginning NAV plus contributions, less distributions, management fees and fund expenses, plus net investment income and realized and unrealized gains, less carried interest.',
    rows: [
      sRow(s, 'beginning'), sRow(s, 'contributions', '+ '), sRow(s, 'distributions', '− '), sRow(s, 'managementFees', '− '), sRow(s, 'expenses', '− '),
      sRow(s, 'income', '+ '), sRow(s, 'realized', '+ '), sRow(s, 'unrealized', '+ '), sRow(s, 'carry', '− '),
    ],
  };
}

export function unexplainedHow(s: Statement): Derivation {
  return {
    title: `Not explained by the movements, ${fmtDay(s.periodEnd)}`,
    value: fmtMoney(s.unexplained),
    formula: 'The ending NAV on the statement less the NAV rolled forward from its beginning NAV and movements. Zero means the statement adds up.',
    rows: [sRow(s, 'ending'), { label: 'NAV rolled forward', value: fmtMoney(s.rolled), how: () => rolledHow(s) }],
  };
}

export function netChangeHow(s: Statement): Derivation {
  return {
    title: `What the period earned, ${fmtDay(s.periodEnd)}`,
    value: fmtMoney(s.netChange),
    formula: 'Net investment income plus realized and unrealized gains, less management fees, fund expenses and carried interest.',
    rows: [sRow(s, 'income'), sRow(s, 'realized', '+ '), sRow(s, 'unrealized', '+ '), sRow(s, 'managementFees', '− '), sRow(s, 'expenses', '− '), sRow(s, 'carry', '− ')],
  };
}

export function stakeHow(s: Statement): Derivation {
  return {
    title: `Our share of the fund, ${fmtDay(s.periodEnd)}`,
    value: fmtPct(s.ownershipPct, 2),
    formula: 'Our ending NAV over the whole fund\'s NAV, from the same statement.',
    rows: [sRow(s, 'ending'), { label: statementName('fundNav'), value: fmtMoney(s.fundNav), bind: onStatement(s, 'fundNav') }],
  };
}

const flowRows = (flows: CashFlowRow[]) => flows.slice(0, MAX_ROWS).map((f) => ({ label: `${words(f.type)} · ${f.fundName}`, sub: fmtDay(f.date), value: fmtMoney(f.signed), bind: onFlow(f, f.holderAmount != null ? 'holder' : 'amount', 'Amount') }));
const calls = (book: SecurityBook) => book.cashFlows.filter((f) => f.bucket === 'INVESTED');
const backs = (book: SecurityBook) => book.cashFlows.filter((f) => f.bucket === 'DISTRIBUTION' || f.bucket === 'PRINCIPAL' || f.bucket === 'INCOME');

export function adjustedNavHow(book: SecurityBook, f: FundInterest): Derivation {
  const latest = f.latest;
  const after = (x: CashFlowRow) => latest != null && x.date > latest.periodEnd;
  return {
    title: 'NAV carried to the As Of date',
    value: fmtMoney(f.adjustedNav),
    formula: latest
      ? `The ending NAV on the latest statement (${fmtDay(latest.periodEnd)}), plus capital called and less distributions received after it, to the As Of date. Gains after the statement are not known until the next one.`
      : 'No statement on or before the As Of date, so the fair value the positions carry.',
    rows: latest ? [
      sRow(latest, 'ending'),
      ...flowRows([...calls(book).filter(after), ...backs(book).filter(after)]),
    ] : live(book).map((p) => ({ label: p.fundName, value: fmtMoney(p.fairValue), bind: onPosition(p, p.fairValueCode, 'Fair value') ?? undefined })),
  };
}

export function calledHow(book: SecurityBook, f: FundInterest): Derivation {
  const rows = calls(book);
  return {
    title: 'Capital called', value: fmtMoney(f.called),
    formula: rows.length ? 'Every capital call and contribution paid, to the As Of date.' : 'No calls on file, so contributed to date from the latest statement.',
    rows: rows.length ? flowRows(rows) : f.latest ? [sRow(f.latest, 'contributedItd')] : [],
    more: Math.max(0, rows.length - MAX_ROWS),
  };
}

export function distributedHow(book: SecurityBook, f: FundInterest): Derivation {
  const rows = backs(book);
  return {
    title: 'Distributions received', value: fmtMoney(f.distributed),
    formula: rows.length ? 'Every distribution, return of capital and income received, to the As Of date.' : 'No distributions on file, so distributed to date from the latest statement.',
    rows: rows.length ? flowRows(rows) : f.latest ? [sRow(f.latest, 'distributedItd')] : [],
    more: Math.max(0, rows.length - MAX_ROWS),
  };
}

export function commitmentHow(book: SecurityBook, f: FundInterest): Derivation {
  if (f.latest?.commitment != null) return { title: 'Commitment', value: fmtMoney(f.commitment), formula: 'The commitment on the latest statement from the fund.', rows: [sRow(f.latest, 'commitment')] };
  return totalHow(book, 'commitment', f.commitment ?? 0);
}

export function unfundedHow(book: SecurityBook, f: FundInterest): Derivation {
  return {
    title: 'Unfunded commitment', value: fmtMoney(f.unfunded),
    formula: 'The commitment less capital called to the As Of date.',
    rows: [
      { label: 'Commitment', value: fmtMoney(f.commitment), how: () => commitmentHow(book, f) },
      { label: '− Capital called', value: fmtMoney(f.called), how: () => calledHow(book, f) },
    ],
  };
}

export function multipleHow(book: SecurityBook, f: FundInterest, key: 'dpi' | 'rvpi' | 'tvpi'): Derivation {
  const formula = key === 'dpi' ? 'Distributions received over capital called.' : key === 'rvpi' ? 'NAV carried to the As Of date over capital called.' : 'Distributions received plus NAV carried to the As Of date, over capital called.';
  return {
    title: key.toUpperCase(), value: fmtX(f[key]), formula,
    rows: [
      ...(key !== 'rvpi' ? [{ label: 'Distributions received', value: fmtMoney(f.distributed), how: () => distributedHow(book, f) }] : []),
      ...(key !== 'dpi' ? [{ label: 'NAV carried to the As Of date', value: fmtMoney(f.adjustedNav), how: () => adjustedNavHow(book, f) }] : []),
      { label: 'Capital called', value: fmtMoney(f.called), how: () => calledHow(book, f) },
    ],
  };
}

export function fundIrrHow(book: SecurityBook, f: FundInterest): Derivation {
  const flows = [...calls(book), ...backs(book)];
  return {
    title: 'Net IRR of our interest', value: fmtRate(f.irr),
    formula: 'The rate that brings every call (negative) and distribution (positive), and the NAV carried to the As Of date, to zero. It is net of the fund\'s fees and carry, which the NAV is after.',
    rows: [
      { label: 'Capital called', value: fmtMoney(f.called), how: () => calledHow(book, f) },
      { label: 'Distributions received', value: fmtMoney(f.distributed), how: () => distributedHow(book, f) },
      { label: 'NAV carried to the As Of date', value: fmtMoney(f.adjustedNav), how: () => adjustedNavHow(book, f) },
    ],
    load: async () => [
      ...flows.map(flowLine).sort((a, b) => (a.date < b.date ? -1 : 1)),
      ...(f.adjustedNav ? [{ date: book.asOfDate, amount: f.adjustedNav, label: 'NAV carried to the As Of date' }] : []),
    ],
  };
}

export function navAgeHow(f: FundInterest, asOf: string): Derivation {
  return {
    title: 'Age of the latest NAV', value: `${f.navAgeDays ?? '—'} days`,
    formula: 'Days from the period end of the latest statement to the As Of date.',
    rows: f.latest ? [sRow(f.latest, 'periodEnd'), { label: 'As Of', value: fmtDay(asOf) }] : [],
  };
}

export function ourValueHow(h: Holding, s: Statement): Derivation {
  return {
    title: `Our share of ${h.name}`, value: fmtMoney(h.ourValue),
    formula: 'The holding\'s fair value in the fund times our share of the fund (our ending NAV over the whole fund\'s NAV), from the same statement.',
    rows: [
      { label: 'Fair value in the fund', value: fmtMoney(h.fundFairValue), bind: onHolding(h, 'fundFairValue') },
      { label: 'Our share of the fund', value: fmtPct(s.ownershipPct, 2), how: () => stakeHow(s) },
    ],
  };
}

export function holdingShareHow(h: Holding, f: FundInterest): Derivation {
  const total = f.holdings.reduce((sum, x) => sum + (x.fundFairValue ?? 0), 0);
  return {
    title: `${h.name}, share of the holdings`, value: fmtPct(h.sharePct, 1),
    formula: 'The holding\'s fair value in the fund over every holding the latest statement lists.',
    rows: [{ label: 'Fair value in the fund', value: fmtMoney(h.fundFairValue), bind: onHolding(h, 'fundFairValue') }, { label: 'Every holding listed', value: fmtMoney(total) }],
  };
}

export function holdingMoicHow(h: Holding): Derivation {
  return {
    title: `${h.name}, multiple of cost`, value: fmtX(h.moic),
    formula: 'Fair value in the fund over cost in the fund.',
    rows: [{ label: 'Fair value in the fund', value: fmtMoney(h.fundFairValue), bind: onHolding(h, 'fundFairValue') }, { label: 'Cost in the fund', value: fmtMoney(h.fundCost), bind: onHolding(h, 'fundCost') }],
  };
}

export function sliceHow(slice: Slice, f: FundInterest, pick: (h: Holding) => string | null, what: string): Derivation {
  const own = f.holdings.filter((h) => (pick(h) || 'Not stated') === slice.key);
  return {
    title: `${what}: ${slice.key}`, value: `${fmtUsd(slice.ourValue)} · ${fmtPct(slice.sharePct, 1)}`,
    formula: `Our share of each holding the fund lists under ${slice.key}, added up; the percent is of every holding listed.`,
    rows: own.map((h) => ({ label: h.name, value: fmtMoney(h.ourValue), how: () => ourValueHow(h, f.latest!) })),
  };
}

export function coveredHow(f: FundInterest): Derivation {
  const total = f.holdings.reduce((sum, x) => sum + (x.fundFairValue ?? 0), 0);
  return {
    title: 'NAV covered by the holdings listed', value: fmtPct(f.lookThrough.covered, 1),
    formula: 'The fair value of every holding the latest statement lists over the whole fund\'s NAV. The rest is cash, other assets and liabilities, or holdings the fund did not list.',
    rows: [{ label: 'Holdings listed', value: fmtMoney(total) }, ...(f.latest ? [{ label: statementName('fundNav'), value: fmtMoney(f.latest.fundNav), bind: onStatement(f.latest, 'fundNav') }] : [])],
  };
}

export function holdingLeverageHow(f: FundInterest): Derivation {
  return {
    title: 'Weighted net leverage', value: fmtX(f.lookThrough.weightedLeverage),
    formula: 'Each holding\'s net leverage weighted by its fair value in the fund. Holdings with no leverage stated are left out.',
    rows: f.holdings.filter((h) => h.netLeverage != null).map((h) => ({ label: h.name, sub: `fair value ${fmtMoney(h.fundFairValue)}`, value: fmtX(h.netLeverage), bind: onHolding(h, 'netLeverage') })),
  };
}

export { MAX_ROWS };
