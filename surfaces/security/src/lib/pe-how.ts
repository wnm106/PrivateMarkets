/**
 * How each figure on the private equity tabs is worked out, and the records behind it, for
 * right-click. A value kept on a record (a class's units, the company's EBITDA, a holder's units, a
 * plan line's date) binds to its attribute; a figure the waterfall or the plan works out opens one
 * of these. No React here.
 */
import type { BindTarget, Derivation } from './binds';
import { PE_ATTR, type PeClass, type PeEvent, type PeFlowRow, type PeFund, type PeHolder, type PeInvestment, type PeSensitivity, type PeWaterfall } from './pe';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtRate, fmtX } from './format';

const money = (v: number | null | undefined) => fmtMoney(v);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const units = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));

export const onClass = (c: Pick<PeClass, 'id' | 'name'>, code: string, name: string): BindTarget => ({ entityId: c.id, entityName: c.name, domainCode: 'SECURITY', code, name: `${name}, ${c.name}` });
export const onCompany = (pe: PeInvestment, code: string, name: string): BindTarget | null => (pe.company ? { entityId: pe.company.id, entityName: pe.company.name, domainCode: 'ISSUER', code, name } : null);
/** A holder's units: on the position for our funds, on the cap table holding for everyone else. */
export const onHolderUnits = (h: PeHolder, debt: boolean): BindTarget => (h.source === 'POSITION'
  ? { entityId: h.id, entityName: h.name, domainCode: 'POSITION', code: debt ? PE_ATTR.position.par : PE_ATTR.position.units, name: `${debt ? 'Funded par' : 'Units held'}, ${h.fundName ?? h.name}` }
  : { entityId: h.id, entityName: h.name, domainCode: 'CAPITAL_STACK_HOLDER', code: PE_ATTR.holding.units, name: `Units held, ${h.name}` });
export const onHolderCost = (h: PeHolder): BindTarget => (h.source === 'POSITION'
  ? { entityId: h.id, entityName: h.name, domainCode: 'POSITION', code: PE_ATTR.position.cost, name: `Cost, ${h.fundName ?? h.name}` }
  : { entityId: h.id, entityName: h.name, domainCode: 'CAPITAL_STACK_HOLDER', code: PE_ATTR.holding.cost, name: `Cost, ${h.name}` });
export const onLine = (e: Pick<PeEvent, 'lineId' | 'name'>, code: string, name: string): BindTarget => ({ entityId: e.lineId, entityName: e.name, domainCode: 'CAPITAL_PLAN_LINE', code, name: `${name}, ${e.name}` });

/** The enterprise value the cap table is valued at: kept on the company, or LTM EBITDA times the multiple. */
export function evHow(pe: PeInvestment): Derivation {
  const c = pe.company!;
  if (c.evFrom === 'RECORD') return { title: 'Enterprise value', value: money(c.enterpriseValueNow), formula: 'Kept on the company at the As Of date.', rows: [{ label: 'Enterprise value', value: money(c.enterpriseValue), bind: onCompany(pe, PE_ATTR.company.ev, 'Enterprise value') ?? undefined }] };
  return {
    title: 'Enterprise value', value: money(c.enterpriseValueNow),
    formula: c.evFrom === 'MULTIPLE' ? 'LTM EBITDA times the valuation multiple, both as they stood at the As Of date.' : 'Neither an enterprise value nor an EBITDA and multiple is on file.',
    rows: [
      { label: 'LTM EBITDA', value: money(c.ltmEbitda), bind: onCompany(pe, PE_ATTR.company.ebitda, 'LTM EBITDA') ?? undefined },
      { label: 'EV / EBITDA multiple', value: fmtX(c.evMultiple), bind: onCompany(pe, PE_ATTR.company.multiple, 'EV / EBITDA multiple') ?? undefined },
    ],
  };
}

/** Debt less cash, and over LTM EBITDA. */
export function leverageHow(pe: PeInvestment, what: 'debt' | 'netDebt' | 'leverage'): Derivation {
  const c = pe.company!;
  const debt = pe.classes.filter((x) => x.debt);
  return {
    title: what === 'debt' ? 'Debt' : what === 'netDebt' ? 'Net debt' : 'Net leverage',
    value: what === 'debt' ? money(c.debt) : what === 'netDebt' ? money(c.netDebt) : fmtX(c.netLeverage),
    formula: what === 'debt' ? 'Every debt class\'s balance at the As Of date added up (a PIK balance as accreted).'
      : what === 'netDebt' ? 'Debt less the company\'s cash.' : 'Net debt over LTM EBITDA.',
    rows: [
      ...debt.map((x) => ({ label: x.name, sub: x.kindLabel, value: money(x.principal), bind: onClass(x, PE_ATTR.class.principal, 'Balance') })),
      ...(what !== 'debt' ? [{ label: 'Less cash', value: money(c.cash), bind: onCompany(pe, PE_ATTR.company.cash, 'Cash') ?? undefined }] : []),
      ...(what === 'leverage' ? [{ label: 'LTM EBITDA', value: money(c.ltmEbitda), bind: onCompany(pe, PE_ATTR.company.ebitda, 'LTM EBITDA') ?? undefined }] : []),
    ],
  };
}

/** Leverage through a debt class: the debt down to and including its rank over LTM EBITDA. */
export function throughHow(pe: PeInvestment, c: PeClass): Derivation {
  const through = pe.classes.filter((x) => x.debt && x.rank <= c.rank);
  const debt = through.reduce((total, x) => total + (x.principal ?? 0), 0);
  const ebitda = pe.company?.ltmEbitda ?? null;
  return {
    title: `Leverage through ${c.name}`, value: fmtX(ebitda && ebitda > 0 ? debt / ebitda : null),
    formula: 'Every debt class ranked at or above this one (pari passu classes together), balances added up, over LTM EBITDA. Equity is never in leverage.',
    rows: [
      ...through.map((x) => ({ label: x.name, sub: x.kindLabel, value: money(x.principal), bind: onClass(x, PE_ATTR.class.principal, 'Balance') })),
      { label: 'LTM EBITDA', value: money(ebitda), bind: onCompany(pe, PE_ATTR.company.ebitda, 'LTM EBITDA') ?? undefined },
    ],
  };
}

/** A waterfall stepped through: what each class is paid, in order, at one enterprise value. */
export function waterfallHow(pe: PeInvestment, w: PeWaterfall, title: string): Derivation {
  return {
    title, value: money(w.equityValue + sum(w.steps.filter((s) => s.kind === 'SENIOR_DEBT' || s.kind === 'BOND' || s.kind === 'BRIDGE').map((s) => s.paid))),
    formula: `Enterprise value plus cash, paid down the cap table on ${fmtDay(w.date)}: debt by rank (pro rata within a rank), then each preferred its preference unless converting pays it more, then common, converted preferred and vested incentive units over their strike at one value per common unit (${fmtNum(w.commonPerUnit, 2)}).`,
    rows: [
      { label: 'Enterprise value', value: money(w.enterpriseValue), how: pe.company ? () => evHow(pe) : undefined },
      { label: 'Plus cash', value: money(w.cash), bind: onCompany(pe, PE_ATTR.company.cash, 'Cash') ?? undefined },
      ...w.steps.map((s) => ({
        label: s.name, sub: `${s.kindLabel}${s.converted ? ', converts' : ''}${s.claim != null ? `, claim ${money(s.claim)}` : ''}${s.shortfall > 0.5 ? `, short ${money(s.shortfall)}` : ''}`,
        value: money(s.paid), how: () => stepHow(pe, w, s.classId),
      })),
    ],
  };
}

/** One class's step of a waterfall, and how it is shared among its holders. */
export function stepHow(pe: PeInvestment, w: PeWaterfall, classId: string): Derivation {
  const s = w.steps.find((x) => x.classId === classId);
  const c = pe.classes.find((x) => x.id === classId);
  if (!s || !c) return { title: 'Class', formula: 'This class is not in the waterfall.' };
  const above = w.steps.filter((x) => x.rank < s.rank);
  const formula = c.debt ? `Debt is paid its balance${c.pik ? ' (accreted at its PIK coupon)' : ''}, after every class ranked above it, from what the enterprise value and cash leave.`
    : c.kind === 'PREFERRED' ? (s.converted ? `Converting pays more than the preference, so the class takes ${fmtNum(c.conversionRatio, 4)} common units a unit and shares at the common value.` : `The class takes its preference: paid in x ${fmtNum(c.liqPrefMultiple ?? 1, 2)} plus accrued dividends${c.participating ? ', then shares in what is left as converted' : ''}.`)
      : c.kind === 'INCENTIVE' ? `Vested units (${fmtPct(c.vestedPct ?? 100, 0)}) are paid the common value less the ${fmtNum(c.strikePrice ?? 0, 2)} strike, never below zero.`
        : 'Common units share what is left at one value per unit, with converting preferred and vested incentive units.';
  return {
    title: `${c.name} on ${fmtDay(w.date)}`, value: money(s.paid), formula,
    rows: [
      ...(above.length ? [{ label: 'Paid to the classes above', value: money(sum(above.map((x) => x.paid))) }] : []),
      ...(s.claim != null ? [{ label: c.kind === 'PREFERRED' ? 'Preference' : 'Claim', value: money(s.claim), how: c.pref ? () => prefHow(pe, c) : undefined }] : []),
      ...(s.perUnit != null ? [{ label: c.debt ? 'Per 100 of principal' : 'Per unit', value: fmtNum(s.perUnit, 4) }] : []),
      { label: 'Paid to us', value: money(s.toUs) },
      ...pe.holders.filter((h) => h.classId === c.id && !h.hypothetical).map((h) => ({ label: h.ours ? h.fundName ?? h.name : h.name, sub: `${fmtPct(h.pctOfClass, 2)} of the class`, value: money(s.paid * (h.pctOfClass ?? 0) / 100), bind: onHolderUnits(h, c.debt) })),
    ],
  };
}

/** A preferred class's preference at the As Of date. */
export function prefHow(pe: PeInvestment, c: PeClass): Derivation {
  const p = c.pref!;
  return {
    title: `Preference, ${c.name}`, value: money(p.preference),
    formula: `Paid in x the liquidation multiple, plus dividends accrued at ${fmtPct(c.prefRatePct ?? 0, 2)} a year compounding${c.accrualStart ? ` from ${fmtDay(c.accrualStart)}` : ''} to the As Of date.`,
    rows: [
      { label: 'Units', value: units(c.units), bind: onClass(c, PE_ATTR.class.units, 'Units outstanding') },
      { label: 'Issue price', value: fmtNum(c.issuePrice, 2), bind: onClass(c, PE_ATTR.class.issuePrice, 'Issue price') },
      { label: 'Paid in', value: money(p.base) },
      { label: 'Liquidation multiple', value: fmtX(c.liqPrefMultiple ?? 1), bind: onClass(c, PE_ATTR.class.liqPref, 'Liquidation preference multiple') },
      { label: 'Dividend rate', value: fmtPct(c.prefRatePct, 2), bind: onClass(c, PE_ATTR.class.prefRate, 'Preferred dividend rate') },
      { label: 'Accreted', value: money(p.accreted) },
    ],
  };
}

/** A class's share of the fully diluted units. */
export function fdHow(pe: PeInvestment, c: PeClass): Derivation {
  return {
    title: `Fully diluted share, ${c.name}`, value: fmtPct(c.fdPct, 2),
    formula: 'The class\'s fully diluted units over every equity class\'s: common and incentive units as they are, preferred as converted (units x conversion ratio). Debt counts none.',
    rows: [
      { label: 'Units', value: units(c.units), bind: onClass(c, PE_ATTR.class.units, 'Units outstanding') },
      ...(c.kind === 'PREFERRED' ? [{ label: 'Conversion ratio', value: fmtNum(c.conversionRatio ?? 1, 4), bind: onClass(c, PE_ATTR.class.conversion, 'Conversion ratio') }] : []),
      { label: 'Fully diluted units', value: units(c.fdUnits) },
      { label: 'All fully diluted units', value: units(pe.ownership.fdUnits) },
    ],
  };
}

/** Where a class attaches and detaches in the enterprise value. */
export function attachHow(pe: PeInvestment, c: PeClass): Derivation {
  return {
    title: `Attachment, ${c.name}`, value: `${fmtPct(c.attachPct, 1)} to ${fmtPct(c.detachPct, 1)}`,
    formula: c.kind === 'INCENTIVE' ? 'Incentive units are paid alongside common above their strike, so they share the common\'s slice of the enterprise value.' : 'The claims of every class ranked above it, over the enterprise value on file, to that plus its own claim (debt balance or preference; common takes what is left).',
    rows: pe.classes.filter((x) => x.rank <= c.rank).map((x) => ({ label: x.name, sub: x.kindLabel, value: money(x.claim ?? x.valueNow) })),
  };
}

/** A holder's share of its class and what it is worth through the waterfall. */
export function holderHow(pe: PeInvestment, h: PeHolder): Derivation {
  const c = pe.classes.find((x) => x.id === h.classId);
  return {
    title: `${h.ours ? h.fundName ?? h.name : h.name}, ${h.className}`, value: money(h.valueNow),
    formula: `Units held over every holder's units in the class, times what the class is worth through the waterfall at the enterprise value on file.${h.hypothetical ? ' A proposal: left out of the class until the deal closes.' : ''}`,
    rows: [
      { label: c?.debt ? 'Principal held' : 'Units held', value: units(h.units), bind: onHolderUnits(h, Boolean(c?.debt)) },
      { label: 'Held by every holder', value: units(c?.heldUnits) },
      { label: 'Share of the class', value: fmtPct(h.pctOfClass, 3) },
      { label: 'Class value', value: money(c?.valueNow), how: c && pe.valueNow ? () => stepHow(pe, pe.valueNow!, c.id) : undefined },
      ...(h.cost != null ? [{ label: 'Cost', value: money(h.cost), bind: onHolderCost(h) }] : []),
    ],
  };
}

/** Our funds' share of the fully diluted equity. */
export function ownershipHow(pe: PeInvestment): Derivation {
  return {
    title: 'Our fully diluted ownership', value: fmtPct(pe.ownership.ourFdPct, 2),
    formula: 'Each of our positions\' fully diluted units (preferred as converted) over every equity class\'s fully diluted units.',
    rows: pe.holders.filter((h) => h.ours && !h.hypothetical && (h.fdPct ?? 0) > 0).map((h) => ({ label: h.fundName ?? h.name, sub: h.className, value: fmtPct(h.fdPct, 3), bind: onHolderUnits(h, false) })),
  };
}

/** The holders of one kind, added up. */
export function kindHow(pe: PeInvestment, kind: string): Derivation {
  const k = pe.ownership.byKind.find((x) => x.kind === kind);
  return {
    title: k?.label ?? kind, value: fmtPct(k?.fdPct, 2),
    formula: 'Each holder of this kind: its fully diluted share and what it is worth through the waterfall at the enterprise value on file.',
    rows: pe.holders.filter((h) => h.kind === kind && !h.hypothetical).map((h) => ({ label: h.ours ? h.fundName ?? h.name : h.name, sub: h.className, value: `${fmtPct(h.fdPct, 2)} · ${money(h.valueNow)}`, how: () => holderHow(pe, h) })),
  };
}

const flowRow = (f: PeFlowRow) => ({ label: `${fmtDay(f.date)} ${f.label}`, sub: `${f.className ?? ''}${f.projected ? ' · projected' : ''}`, value: money(f.amount) });

/** One fund's equity cash flows and what is worked out from them. */
export function fundHow(pe: PeInvestment, f: PeFund, what: 'paidIn' | 'distributed' | 'calls' | 'distributions' | 'residual' | 'irrToDate' | 'irrProjected' | 'moicToDate' | 'moicProjected' | 'valueNow'): Derivation {
  const actual = f.flows.filter((x) => !x.projected);
  const projected = f.flows.filter((x) => x.projected);
  const value: Record<typeof what, string> = {
    paidIn: money(f.actual.paidIn), distributed: money(f.actual.distributed), calls: money(f.projected.calls), distributions: money(f.projected.distributions), residual: money(f.projected.residual),
    irrToDate: fmtRate(f.irrToDate), irrProjected: fmtRate(f.irrProjected), moicToDate: fmtX(f.moicToDate), moicProjected: fmtX(f.moicProjected), valueNow: money(f.valueNow),
  };
  const formula: Record<typeof what, string> = {
    paidIn: 'Every settled purchase and call on the fund\'s positions to the As Of date.',
    distributed: 'Every settled distribution, sale and repayment to the fund to the As Of date.',
    calls: 'What the plan asks the fund to put in after the As Of date: its share of each infusion, follow-on or bridge draw (and a pro forma closing).',
    distributions: 'What the plan pays the fund after the As Of date: its share of each bridge takeout, recap dividend and realization.',
    residual: 'What the fund still holds after the last plan line, valued at the mark: a value, not cash.',
    irrToDate: 'The IRR of the flows to the As Of date with what the fund holds valued through the waterfall at the As Of date.',
    irrProjected: 'The IRR of every flow, made and planned, to the last plan line (and what is left, at the mark).',
    moicToDate: '(Money back + value now) / money put in.',
    moicProjected: '(Money back + planned distributions + what is left) / (money put in + planned calls).',
    valueNow: 'Each of the fund\'s positions\' share of its class\'s value through the waterfall at the enterprise value on file.',
  };
  const list = what === 'paidIn' || what === 'distributed' || what === 'irrToDate' || what === 'moicToDate' ? actual : what === 'valueNow' ? [] : what === 'irrProjected' || what === 'moicProjected' ? f.flows : projected.filter((x) => (what === 'calls' ? x.amount < 0 : what === 'residual' ? x.kind === 'RESIDUAL' : x.amount > 0 && x.kind !== 'RESIDUAL'));
  return {
    title: `${f.fundName}: ${what}`, value: value[what], formula: formula[what],
    rows: what === 'valueNow'
      ? pe.holders.filter((h) => h.fundId === f.fundId && !h.hypothetical).map((h) => ({ label: h.className, value: money(h.valueNow), how: () => holderHow(pe, h) }))
      : [...list.slice(0, 40).map(flowRow), ...(what === 'irrToDate' || what === 'moicToDate' ? [{ label: `${fmtDay(pe.asOfDate)} value now`, value: money(f.valueNow) }] : [])],
    more: list.length > 40 ? list.length - 40 : undefined,
  };
}

/** Our funds together: equity-only returns for irrProjected/moicProjected, all-funds returns when credit debt is included. */
export function oursHow(pe: PeInvestment, what: 'cost' | 'valueNow' | 'paidIn' | 'distributed' | 'projectedCalls' | 'projectedDistributions' | 'irrToDate' | 'irrProjected' | 'moicToDate' | 'moicProjected' | 'allFundsIrr' | 'allFundsMoic'): Derivation {
  const o = pe.ours;
  const shown = what.startsWith('irr') || what === 'allFundsIrr' ? fmtRate(o[what] as number | null) : what.startsWith('moic') || what === 'allFundsMoic' ? fmtX(o[what] as number | null) : money(o[what] as number);
  if (what === 'allFundsIrr' || what === 'allFundsMoic') {
    const allRows = (pe.exit?.waterfall?.byHolder ?? []).filter((h) => h.ours).map((h) => ({
      label: h.name, sub: h.kindLabel, value: `${money(h.costBasis)} cost · ${money(h.amount)} at exit${h.interimProceeds ? ` · ${money(h.interimProceeds)} interim` : ''}`,
    }));
    return {
      title: what === 'allFundsMoic' ? 'All-funds MOIC' : 'All-funds IRR', value: shown,
      formula: 'Every flow made and planned across all our funds and positions, including our credit funds\' debt holdings: (money back + exit proceeds) ÷ (money put in + planned calls); IRR is solved from the same dated flows. Equity MOIC and IRR exclude those credit positions.',
      rows: allRows,
    };
  }
  const per = (f: PeFund): string => ({
    cost: money(f.cost), valueNow: money(f.valueNow), paidIn: money(f.actual.paidIn), distributed: money(f.actual.distributed), projectedCalls: money(f.projected.calls),
    projectedDistributions: money(f.projected.distributions), irrToDate: fmtRate(f.irrToDate), irrProjected: fmtRate(f.irrProjected), moicToDate: fmtX(f.moicToDate), moicProjected: fmtX(f.moicProjected),
  })[what];
  const key = ({ cost: 'valueNow', valueNow: 'valueNow', paidIn: 'paidIn', distributed: 'distributed', projectedCalls: 'calls', projectedDistributions: 'distributions', irrToDate: 'irrToDate', irrProjected: 'irrProjected', moicToDate: 'moicToDate', moicProjected: 'moicProjected' } as const)[what];
  const formula = what === 'irrProjected'
    ? 'The IRR of every flow made and planned on our funds\' equity and bridge stakes; our credit funds\' debt positions are excluded.'
    : what === 'moicProjected'
      ? '(Money back + planned distributions + what is left) ÷ (money put in + planned calls), counting only our funds\' equity and bridge stakes; our credit funds\' debt positions are excluded. Every flow made and planned counts.'
      : what.startsWith('irr') || what.startsWith('moic') ? 'Worked out from every one of our funds\' flows together, not averaged.' : 'Each of our funds and vehicles added up.';
  return {
    title: `Our funds: ${what}`, value: shown, formula,
    rows: pe.funds.map((f) => ({ label: f.fundName, sub: f.kindLabel, value: per(f), how: () => fundHow(pe, f, key) })),
  };
}

/** One plan line: what it moved and who it paid or called. */
export function eventHow(pe: PeInvestment, e: PeEvent): Derivation {
  const evRow = e.enterpriseValue != null ? [{
    label: 'Enterprise value', sub: e.evFrom === 'PAGE' ? 'typed on the page' : e.evFrom === 'LINE' ? 'on the plan line' : e.evFrom === 'EBITDA_X_MULTIPLE' ? 'EBITDA x multiple' : 'the mark', value: money(e.enterpriseValue),
    bind: e.evFrom === 'LINE' ? onLine(e, PE_ATTR.plan.ev, 'Enterprise value') : e.evFrom === 'EBITDA_X_MULTIPLE' ? onLine(e, PE_ATTR.plan.multiple, 'EV / EBITDA multiple') : undefined,
  }] : [];
  return {
    title: `${e.kindLabel}, ${fmtDay(e.date)}`, value: money(e.amount),
    formula: e.skipped ? `Did nothing: ${e.skipped}` : e.kind === 'PARTIAL_REALIZATION' || e.kind === 'FULL_EXIT'
      ? `The enterprise value is paid down the waterfall at ${fmtDay(e.date)}; ${e.kind === 'FULL_EXIT' ? 'every holder is paid out' : `each holder sells ${fmtPct(e.soldPct, 0)} of its units and is paid that share of its class`}.`
      : e.kind === 'DIVIDEND_RECAP' ? 'New debt is raised in the class named and the proceeds paid to common units pro rata.'
        : e.kind === 'BRIDGE_REPAY' ? 'The bridge is repaid with its accreted PIK to its holders pro rata.'
          : 'The class\'s holders put the amount in pro rata to what they hold; equity is issued at its issue price.',
    rows: [
      { label: 'Date', value: fmtDay(e.date), bind: onLine(e, PE_ATTR.plan.date, 'Date') },
      ...(e.kind !== 'PARTIAL_REALIZATION' && e.kind !== 'FULL_EXIT' && e.kind !== 'BRIDGE_REPAY' ? [{ label: 'Amount', value: money(e.amount), bind: onLine(e, PE_ATTR.plan.amount, 'Amount') }] : []),
      ...evRow,
      ...(e.soldPct != null && e.kind === 'PARTIAL_REALIZATION' ? [{ label: 'Share sold', value: fmtPct(e.soldPct, 0), bind: onLine(e, PE_ATTR.plan.sold, 'Share sold') }] : []),
      ...e.byClass.map((c) => ({ label: c.className, sub: 'class', value: money(c.amount) })),
      ...e.byFund.map((f) => ({ label: f.fundName, sub: 'our fund', value: money(f.amount) })),
      { label: 'To or from everyone else', value: money(e.toOthers) },
    ],
  };
}

/** One holder's share of the exit: paid at exit, interim proceeds, cost basis and total MOIC. */
export function holderExitHow(h: PeWaterfall['byHolder'][number]): Derivation {
  const zeroCost = h.costBasis != null && h.costBasis <= 0;
  return {
    title: `${h.name} at the exit`, value: money(h.amount),
    formula: `Paid at exit is the holder's share of what the exit waterfall pays each class it holds. Cost basis is the cost on file plus planned capital calls before the exit; interim proceeds are settled distributions plus cash paid to the holder before the exit. Total MOIC = (interim proceeds + paid at exit) ÷ cost basis.${zeroCost ? ' Cost basis is zero, so a multiple is not meaningful.' : ''}`,
    rows: [
      { label: 'Paid at exit', value: money(h.amount) },
      { label: 'Interim proceeds', value: money(h.interimProceeds) },
      { label: 'Total proceeds', value: money(h.amount + h.interimProceeds) },
      { label: 'Cost on file', value: money(h.costOnFile) },
      ...(h.plannedCalls ? [{ label: 'Planned calls before exit', value: money(h.plannedCalls) }] : []),
      { label: 'Cost basis', value: money(h.costBasis) },
      { label: 'Total MOIC', value: fmtX(h.moic) },
    ],
  };
}

/** The exit run again at one multiple and EBITDA. */
export function sensitivityHow(row: Pick<PeSensitivity, 'multiple' | 'ebitda' | 'enterpriseValue' | 'toUs' | 'equityMoic' | 'equityIrr' | 'allFundsMoic' | 'allFundsIrr'>): Derivation {
  return {
    title: `Exit at ${fmtX(row.multiple)} / ${money(row.ebitda)} EBITDA`, value: fmtX(row.equityMoic),
    formula: 'The whole plan run again with the exit at this multiple of this exit EBITDA; everything else as on file. Equity MOIC and IRR count only our funds\' equity and bridge stakes, every flow made and planned; all-funds MOIC and IRR add our credit funds\' debt positions. Paid to our funds at exit includes every class we hold.',
    rows: [
      { label: 'Exit EBITDA', value: money(row.ebitda) },
      { label: 'Exit multiple', value: fmtX(row.multiple) },
      { label: 'Enterprise value', value: money(row.enterpriseValue) },
      { label: 'To our funds at exit (all classes)', value: money(row.toUs) },
      { label: 'Equity MOIC (all flows)', value: fmtX(row.equityMoic) },
      { label: 'Equity IRR (all flows)', value: fmtRate(row.equityIrr) },
      { label: 'All-funds MOIC (incl. credit debt)', value: fmtX(row.allFundsMoic) },
      { label: 'All-funds IRR (incl. credit debt)', value: fmtRate(row.allFundsIrr) },
    ],
  };
}

/** Our flows in one calendar year. */
export function yearHow(pe: PeInvestment, year: string): Derivation {
  const rows = pe.funds.flatMap((f) => f.flows.filter((x) => x.date.startsWith(year)).map((x) => ({ ...x, fund: f.fundName })));
  const y = pe.byYear.find((x) => x.year === year);
  return {
    title: `Our equity flows in ${year}`, value: money(y?.net),
    formula: 'Every one of our funds\' flows dated in the year: money put in negative, money back positive. Projected years are the plan; what is left after the last line is a value, not cash.',
    rows: rows.slice(0, 40).map((x) => ({ label: `${fmtDay(x.date)} ${x.label}`, sub: `${x.fund}${x.projected ? ' · projected' : ''}`, value: money(x.amount) })),
    more: rows.length > 40 ? rows.length - 40 : undefined,
  };
}

/** A class's own term, kept on its record. */
export const classTerm = (c: PeClass, field: keyof typeof PE_ATTR.class, name: string) => onClass(c, PE_ATTR.class[field], name);
