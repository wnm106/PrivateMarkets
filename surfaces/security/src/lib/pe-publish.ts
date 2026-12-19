/**
 * What the private equity surface's tabs tell the assistant (docs/SURFACE_TABS.md), built from the
 * same peInvestment run the tabs draw. No React: read_surface builds the same tabs on the server.
 * The class's own page (security-pe) tells Overview and Valuation; the deal page tells the company's
 * story (Capital structure, which is the company's cap table, Exit, Waterfall, Equity cashflows)
 * from the same run for the deal. Waterfall carries each class at book against what the waterfall
 * pays it now, then cash down the stack at each planned event.
 */
import type { SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { PeFlowRow, PeInvestment, PeWaterfall } from './pe';
import { classExit, leverageThrough } from './pe-class';

type Info = { label: string; purpose: string; howToRead: string };

/** overview and valuation are the class's own page; the rest are the deal page's tabs for the company. */
export type PeTabKey = 'overview' | 'valuation' | 'captable' | 'exit' | 'waterfall' | 'equityflows';

export const PE_TAB_INFO = {
  overview: {
    label: 'Overview',
    purpose: 'The investment at a glance: the company\'s enterprise value, leverage and cash, what our funds put in and what their holdings are worth through the waterfall now, our ownership, the returns to date and projected, and the next planned flow.',
    howToRead: 'Amounts in the company\'s currency at the As Of date, as known at the Knowledge date. enterpriseValue is kept on the company or LTM EBITDA times the multiple (evFrom). valueNow is what our holdings are paid through the waterfall at that value plus cash, not the fair value on file (fairValue). ourFdPct is our funds\' share of the fully diluted equity (preferred as converted). irr is a decimal (0.18 = 18%); toDate counts flows made and the value now, projected counts every flow made and planned. proForma, when set, means the deal has not closed and our proposals are shown as if they closed on that date.',
  },
  captable: {
    label: 'Capital structure',
    purpose: 'The company\'s capital structure as its full cap table, from the senior debt down to the incentive pool: each class (term loan, bonds, bridge, preferred, common, incentive units) with its terms, units or balance, fully diluted share, claim, where it attaches in the enterprise value, leverage through each debt class and what it is worth through the waterfall; every holder in each class, ours and everyone else\'s (co-invest and employee vehicles, co-sponsor, management, lenders); and ownership by kind of holder.',
    howToRead: 'classes come most senior first. fdPct counts common and incentive units as they are and preferred as converted; debt has none. claim is a debt class\'s balance or a preferred class\'s preference (paid in x multiple plus accrued dividends); common has none. attachPct and detachPct are the claims above and through the class over the enterprise value. valueNow is what the class is paid in the waterfall at the enterprise value plus cash; valuePerUnit per unit (debt per 100). ourPct is our funds\' share of the class. A holder\'s value is its share of the class times the class value. ties false means the holders on file do not add up to the class outstanding. leverageThrough is a debt class\'s leverage: every debt class ranked at or above it over LTM EBITDA, in turns (equity has none); netLeverage is net debt over LTM EBITDA. Proposals (scenario positions) are listed but left out of the class until the deal closes, unless proForma is set.',
  },
  equityflows: {
    label: 'Equity cashflows',
    purpose: 'Our equity cash flows: what each fund and vehicle has put in and taken out, and what the plan expects (equity infusions and follow-ons, bridge draws and takeouts, dividend recaps, partial and full realizations), year by year and fund by fund, with IRR and multiple to date and projected.',
    howToRead: 'Money put in is negative, money back positive. actual is settled to the As Of date; projected is the plan stepped after it, each line paid down the waterfall (a realization) or funded pro rata by the class\'s holders (an infusion). residual is what is left after the last line valued at the mark, not cash. byYear is every fund together. events list each plan line with what it moved for the company (amount), what it paid or called from our funds (toUs) and everyone else (toOthers).',
  },
  exit: {
    label: 'Exit',
    purpose: 'Exit expectations for the company: when and at what EBITDA and multiple the plan exits (changeable on the tab), what the exit enterprise value pays each class and each holder (with cost basis and total MOIC), what reaches each of our funds and all our funds together, and the returns on our equity and all our funds across exit multiples and EBITDA levels.',
    howToRead: 'The exit is the plan\'s full exit line (or the page\'s changes: exitMultiple, exitEbitda, exitDate, partialSoldPct; nothing is saved). Incentive units vest fully at the exit. toUs is what the exit pays all our funds together, across every class including credit debt. Equity MOIC and IRR count only our funds\' equity and bridge stakes; all-funds MOIC and IRR add our credit funds\' debt positions. All four count every flow made and planned, and at the base case equityMoic/equityIrr equal ours.moicProjected/irrProjected in returns. sensitivity runs the whole plan again at each exit multiple; sensitivityGrid runs it across multiples (rows) and EBITDA levels (columns, base +/- 10% and 20%). byClass is what each class is paid at that exit. In the exit waterfall byHolder, amount is paid at the exit, costBasis is cost on file plus planned calls, interimProceeds is cash paid before the exit, and moic = (interimProceeds + amount) / costBasis. When there is no exit line, what is left is valued at the mark at the last plan date and nothing is shown here.',
  },
  waterfall: {
    label: 'Waterfall',
    purpose: 'Each class at book against what the waterfall pays it now, and then cash at each planned event down the whole capital stack, from senior debt to common: what each event moved for the company, what it paid or called from each class, the debt it raised (the permanent financing that takes out a sponsor bridge, a recap\'s new term loan), each class\'s balance after it, and what reached our funds and everyone else.',
    howToRead: 'classes lists each class with its rank, nowBalance (balance for debt, units for equity), book (a debt class\'s balance, or an equity class\'s units x issue price), valueNow (what the waterfall pays the class now at the enterprise value plus cash) and overBook = valueNow / book. events are the plan lines after the As Of date in date order, stepped through the waterfall. Each event\'s byClass amounts are positive when paid to the class and negative when the class funds the line. raised is new borrowing in the class named (it is not a flow to our funds unless they hold that class). after is each class once the line has run: balance for debt, units for equity, 0 once repaid or sold. toUs is our funds\' share across every class they hold (credit funds that hold the debt count too); skipped says why a line did nothing.',
  },
  valuation: {
    label: 'Valuation',
    purpose: 'This class valued through the company\'s waterfall: what it is paid now at the enterprise value plus cash against its mark and fair value on file, its claim and where it attaches, what the plan\'s exit pays it (exit inputs can be changed on the tab), and what it is paid at exit multiples around the plan\'s. The company\'s capital structure (its cap table), exit, waterfall and equity cash flows are on the deal page.',
    howToRead: 'valueNow is what the class is paid in the waterfall at the enterprise value now plus cash; perUnit is per unit (debt per 100 of balance); markPrice is the price on file. atExit is the plan\'s exit (or the page\'s inputs); sensitivity runs the whole plan again at each multiple and gives what this class is paid (paid) and that over its value now (multipleOfNow). Nothing is saved.',
  },
} satisfies Record<PeTabKey, Info>;

const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n));
const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const flow = (f: PeFlowRow | null) => (f ? { date: f.date, kind: f.kind, label: f.label, class: f.className, amount: usd(f.amount), projected: f.projected } : null);
const waterfall = (w: PeWaterfall | null) => (w ? {
  date: w.date, enterpriseValue: usd(w.enterpriseValue), cash: usd(w.cash), equityValue: usd(w.equityValue), commonPerUnit: r(w.commonPerUnit, 4), toUs: usd(w.toUs),
  steps: w.steps.map((s) => ({ class: s.name, kind: s.kindLabel, claim: usd(s.claim), paid: usd(s.paid), shortfall: usd(s.shortfall), perUnit: r(s.perUnit, 4), converted: s.converted, toUs: usd(s.toUs) })),
  byHolder: w.byHolder.map((h) => ({
    holder: h.name, kind: h.kindLabel, ours: h.ours, amount: usd(h.amount),
    ...(h.costBasis != null || h.interimProceeds ? { costBasis: usd(h.costBasis), interimProceeds: usd(h.interimProceeds), moic: r(h.moic) } : {}),
  })),
} : null);

/** Data for one private equity tab, from the run the tab draws. Null when the run has not come back. */
export function peTabData(key: PeTabKey, pe: PeInvestment | null): Record<string, unknown> | null {
  if (!pe) return null;
  if (!pe.ok) return { ran: false, reason: pe.reason };
  const flags = pe.flags.filter((f) => f.area === key || (key === 'overview' && f.severity === 'HIGH')).map((f) => ({ severity: f.severity, text: f.text }));
  const c = pe.company!;
  const head = { company: c.name, deal: pe.deal ? { name: pe.deal.name, stage: pe.deal.stage, targetClose: pe.deal.targetClose } : null, proForma: pe.proForma, asOf: pe.asOfDate };
  switch (key) {
    case 'overview': {
      const o = pe.ours;
      const thisClass = pe.classes.find((x) => x.isThis);
      return {
        ...head, flags,
        company: {
          name: c.name, sector: c.sector, ltmEbitda: usd(c.ltmEbitda), evMultiple: r(c.evMultiple), enterpriseValue: usd(c.enterpriseValueNow), evFrom: c.evFrom, cash: usd(c.cash),
          debt: usd(c.debt), netDebt: usd(c.netDebt), netLeverage: r(c.netLeverage), entryDate: c.entryDate, entryEnterpriseValue: usd(c.entryEnterpriseValue),
        },
        thisClass: thisClass ? { name: thisClass.name, kind: thisClass.kindLabel, valuePerUnit: r(thisClass.valuePerUnit, 4), ourPct: r(thisClass.ourPct) } : null,
        ours: {
          cost: usd(o.cost), fairValueOnFile: usd(o.fairValue), valueNow: usd(o.valueNow), ourFdPct: r(pe.ownership.ourFdPct), paidIn: usd(o.paidIn), distributed: usd(o.distributed),
          projectedCalls: usd(o.projectedCalls), projectedDistributions: usd(o.projectedDistributions), residual: usd(o.residual),
          irrToDate: r(o.irrToDate, 4), moicToDate: r(o.moicToDate), irrProjected: r(o.irrProjected, 4), moicProjected: r(o.moicProjected), allFundsIrr: r(o.allFundsIrr, 4), allFundsMoic: r(o.allFundsMoic), nextFlow: flow(o.nextFlow),
        },
        funds: pe.funds.map((f) => ({ fund: f.fundName, kind: f.kindLabel, cost: usd(f.cost), valueNow: usd(f.valueNow), fdPct: r(f.fdPct), irrProjected: r(f.irrProjected, 4), moicProjected: r(f.moicProjected) })),
        assumptions: pe.assumptions,
      };
    }
    case 'captable':
      return {
        ...head, flags,
        enterpriseValue: usd(c.enterpriseValueNow), cash: usd(c.cash), ltmEbitda: usd(c.ltmEbitda), totalDebt: usd(c.debt), totalLeverage: r(c.ltmEbitda && c.ltmEbitda > 0 ? c.debt / c.ltmEbitda : null), netDebt: usd(c.netDebt), netLeverage: r(c.netLeverage), fdUnits: usd(pe.ownership.fdUnits), ourFdPct: r(pe.ownership.ourFdPct),
        classes: pe.classes.map((x) => ({
          name: x.name, kind: x.kindLabel, thisSecurity: x.isThis, rank: x.rank, balance: usd(x.principal), units: usd(x.units), fdPct: r(x.fdPct),
          terms: x.debt ? { couponPct: x.couponPct, pik: x.pik, maturity: x.maturity } : x.kind === 'PREFERRED' ? { issuePrice: x.issuePrice, prefRatePct: x.prefRatePct, liqPrefMultiple: x.liqPrefMultiple, participating: x.participating, conversionRatio: x.conversionRatio } : x.kind === 'INCENTIVE' ? { strikePrice: x.strikePrice, vestedPct: x.vestedPct } : { issuePrice: x.issuePrice },
          claim: usd(x.claim), attachPct: r(x.attachPct, 1), detachPct: r(x.detachPct, 1), leverageThrough: r(leverageThrough(pe, x.id)?.turns), valueNow: usd(x.valueNow), valuePerUnit: r(x.valuePerUnit, 4), ourPct: r(x.ourPct), holders: x.holders, ties: x.ties,
        })),
        holders: pe.holders.map((h) => ({ holder: h.ours ? h.fundName ?? h.name : h.name, kind: h.kindLabel, ours: h.ours, class: h.className, units: usd(h.units), pctOfClass: r(h.pctOfClass, 3), fdPct: r(h.fdPct, 3), cost: usd(h.cost), valueNow: usd(h.valueNow), proposal: h.hypothetical })),
        ownershipByKind: pe.ownership.byKind.map((k) => ({ kind: k.label, fdPct: r(k.fdPct), valueNow: usd(k.valueNow), holders: k.holders })),
        waterfallNow: waterfall(pe.valueNow),
      };
    case 'equityflows':
      return {
        ...head, flags,
        totals: { paidIn: usd(pe.ours.paidIn), distributed: usd(pe.ours.distributed), projectedCalls: usd(pe.ours.projectedCalls), projectedDistributions: usd(pe.ours.projectedDistributions), residual: usd(pe.ours.residual), irrToDate: r(pe.ours.irrToDate, 4), irrProjected: r(pe.ours.irrProjected, 4), moicProjected: r(pe.ours.moicProjected) },
        nextFlow: flow(pe.ours.nextFlow),
        byYear: pe.byYear.map((y) => ({ year: y.year, paidIn: usd(y.paidIn), distributed: usd(y.distributed), net: usd(y.net), cumulative: usd(y.cumulative), projected: y.projected })),
        byFund: pe.funds.map((f) => ({
          fund: f.fundName, kind: f.kindLabel, actual: { paidIn: usd(f.actual.paidIn), distributed: usd(f.actual.distributed) }, projected: { calls: usd(f.projected.calls), distributions: usd(f.projected.distributions), residual: usd(f.projected.residual) },
          irrToDate: r(f.irrToDate, 4), irrProjected: r(f.irrProjected, 4), moicProjected: r(f.moicProjected), dpiProjected: r(f.dpiProjected),
        })),
        events: pe.events.map((e) => ({ date: e.date, kind: e.kindLabel, name: e.name, class: e.className, amount: usd(e.amount), enterpriseValue: usd(e.enterpriseValue), toUs: usd(e.toUs), toOthers: usd(e.toOthers), byFund: e.byFund.map((f) => ({ fund: f.fundName, amount: usd(f.amount) })), skipped: e.skipped })),
      };
    case 'valuation': {
      const me = pe.classes.find((x) => x.isThis);
      if (!me) return { ...head, flags, thisClass: null };
      const step = pe.valueNow?.steps.find((x) => x.classId === me.id) ?? null;
      const ex = classExit(pe, me.id);
      return {
        ...head, flags, inputs: pe.inputs,
        thisClass: { name: me.name, kind: me.kindLabel, rank: me.rank, balance: usd(me.principal), units: usd(me.units), claim: usd(me.claim), attachPct: r(me.attachPct, 1), detachPct: r(me.detachPct, 1), ourPct: r(me.ourPct) },
        now: { enterpriseValue: usd(pe.valueNow?.enterpriseValue), cash: usd(pe.valueNow?.cash), valueNow: usd(me.valueNow), perUnit: r(me.valuePerUnit, 4), markPrice: me.price, paid: usd(step?.paid), shortfall: usd(step?.shortfall), toUs: usd(step?.toUs) },
        atExit: ex ? { date: ex.date, enterpriseValue: usd(ex.enterpriseValue), paid: usd(ex.paid), perUnit: r(ex.perUnit, 4), toUs: usd(ex.toUs), multipleOfNow: r(ex.multipleOfNow) } : null,
        sensitivity: ex?.sensitivity.map((x) => ({ multiple: x.multiple, enterpriseValue: usd(x.enterpriseValue), paid: usd(x.paid), multipleOfNow: r(x.multipleOfNow) })) ?? [],
      };
    }
    case 'waterfall':
      return {
        ...head, flags,
        classes: pe.classes.map((x) => {
          const book = x.debt ? x.principal : x.units != null && x.issuePrice != null ? x.units * x.issuePrice : null;
          return {
            name: x.name, kind: x.kindLabel, rank: x.rank, nowBalance: usd(x.debt ? x.principal : x.units),
            book: usd(book), valueNow: usd(x.valueNow), overBook: r(book && x.valueNow != null ? x.valueNow / book : null),
          };
        }),
        events: pe.events.map((e) => ({
          date: e.date, name: e.name, kind: e.kindLabel, amount: usd(e.amount), enterpriseValue: usd(e.enterpriseValue), skipped: e.skipped,
          raised: e.raised ? { class: e.raised.className, amount: usd(e.raised.amount) } : null,
          byClass: e.byClass.map((c) => ({ class: c.className, amount: usd(c.amount) })),
          after: e.after.map((a) => ({ class: a.className, balance: usd(a.balance), debt: a.debt })),
          toUs: usd(e.toUs), toOthers: usd(e.toOthers),
        })),
      };
    case 'exit': {
      const e = pe.exit;
      const sens = (s: NonNullable<typeof e>['sensitivity'][number]) => ({
        multiple: s.multiple, ebitda: usd(s.ebitda), enterpriseValue: usd(s.enterpriseValue), toUs: usd(s.toUs),
        equityMoic: r(s.equityMoic), equityIrr: r(s.equityIrr, 4), allFundsMoic: r(s.allFundsMoic), allFundsIrr: r(s.allFundsIrr, 4),
        byClass: s.byClass.map((c) => ({ class: pe.classes.find((x) => x.id === c.classId)?.name ?? c.classId, paid: usd(c.paid) })),
      });
      const o = pe.ours;
      return {
        ...head, flags, inputs: pe.inputs,
        exit: e ? { date: e.date, enterpriseValue: usd(e.enterpriseValue), evFrom: e.evFrom, ebitda: usd(e.ebitda), multiple: r(e.multiple), toUs: usd(e.toUs), toOthers: usd(e.toOthers), byFund: e.byFund.map((f) => ({ fund: f.fundName, amount: usd(f.amount) })) } : null,
        returns: {
          equityCostOnFile: usd(o.cost), equityPaidIn: usd(o.paidIn), equityPlannedCalls: usd(o.projectedCalls),
          equityMoic: r(o.moicProjected), equityIrr: r(o.irrProjected, 4), allFundsMoic: r(o.allFundsMoic), allFundsIrr: r(o.allFundsIrr, 4),
        },
        waterfall: waterfall(e?.waterfall ?? null),
        sensitivity: (e?.sensitivity ?? []).map(sens),
        sensitivityGrid: e?.sensitivityGrid ? {
          multiples: e.sensitivityGrid.multiples, ebitdas: e.sensitivityGrid.ebitdas.map(usd), cells: e.sensitivityGrid.cells.map(sens),
        } : null,
        planInputs: { exitDate: e?.date ?? null, exitEbitda: usd(e?.ebitda), exitMultiple: r(e?.multiple) },
      };
    }
  }
}

/** What the Outlook pane shows for a class of a private equity company, by tab. */
export const PE_PANE: SurfacePaneSummary = {
  overview: [
    { label: 'Company', path: 'company.name' },
    { label: 'Enterprise value', path: 'company.enterpriseValue', format: 'amount' },
    { label: 'Net leverage', path: 'company.netLeverage', format: 'number' },
    { label: 'Our cost', path: 'ours.cost', format: 'amount' },
    { label: 'Value through the waterfall', path: 'ours.valueNow', format: 'amount' },
    { label: 'Our ownership', path: 'ours.ourFdPct', format: 'percent' },
    { label: 'Projected IRR', path: 'ours.irrProjected', format: 'fraction' },
    { label: 'Projected MOIC', path: 'ours.moicProjected', format: 'number' },
  ],
  valuation: [
    { label: 'Value through the waterfall', path: 'now.valueNow', format: 'amount' },
    { label: 'Per unit', path: 'now.perUnit', format: 'number' },
    { label: 'Paid at exit', path: 'atExit.paid', format: 'amount' },
    { label: 'Exit date', path: 'atExit.date', format: 'date' },
  ],
  captable: [
    { label: 'Enterprise value', path: 'enterpriseValue', format: 'amount' },
    { label: 'Classes', value: (data) => (Array.isArray(data.classes) ? data.classes.length : null), format: 'number' },
    { label: 'Our ownership', path: 'ourFdPct', format: 'percent' },
  ],
  equityflows: [
    { label: 'Put in', path: 'totals.paidIn', format: 'amount' },
    { label: 'Taken out', path: 'totals.distributed', format: 'amount' },
    { label: 'Planned calls', path: 'totals.projectedCalls', format: 'amount' },
    { label: 'Planned distributions', path: 'totals.projectedDistributions', format: 'amount' },
    { label: 'Next flow', path: 'nextFlow.amount', format: 'amount' },
    { label: 'Next flow date', path: 'nextFlow.date', format: 'date' },
  ],
  exit: [
    { label: 'Exit date', path: 'exit.date', format: 'date' },
    { label: 'Exit value', path: 'exit.enterpriseValue', format: 'amount' },
    { label: 'To our funds at exit', path: 'exit.toUs', format: 'amount' },
    { label: 'Equity MOIC', path: 'returns.equityMoic', format: 'number' },
    { label: 'Equity IRR', path: 'returns.equityIrr', format: 'fraction' },
  ],
};
