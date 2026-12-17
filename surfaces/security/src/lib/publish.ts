/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Each tab's data is built
 * from the same book the tab draws, with the user's dates applied. No React: the assistant's
 * reader (read_surface) builds the same tabs on the server from the same load.
 */
import type { SurfaceTabPayload, SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { AssetClass, DebtValuation, FlagArea, FundValuation, SecurityBook, Slice, Valuation } from './data';
import type { AbsStructure } from './abs';
import { ABS_PANE, ABS_TAB_INFO, absTabData } from './abs-publish';
import type { PeInvestment } from './pe';
import { PE_PANE, PE_TAB_INFO, peTabData, type PeTabKey } from './pe-publish';

/** The ABS tabs drawn from the projection run (absStructure), not the book. */
export type AbsTabKey = 'collateral' | 'structure' | 'cashflows';
/** The private equity tabs drawn from the investment run (peInvestment), not the book. */
export type PeOnlyTabKey = Exclude<PeTabKey, 'overview'>;
export type TabKey = FlagArea | 'valuation' | AbsTabKey | PeOnlyTabKey;
export const ABS_PROJECTION_TABS: readonly TabKey[] = ['overview', 'collateral', 'structure', 'cashflows'];
export const PE_RUN_TABS: readonly TabKey[] = ['overview', 'captable', 'equityflows', 'exit'];

/** The tabs each asset class shows, in order. The first opens by default. */
export const TABS_BY_CLASS: Record<AssetClass, readonly TabKey[]> = {
  LOAN: ['overview', 'terms', 'positions', 'risk', 'valuation', 'performance'],
  BOND: ['overview', 'terms', 'positions', 'risk', 'valuation', 'performance'],
  EQUITY: ['overview', 'terms', 'positions', 'risk', 'performance'],
  FUND: ['overview', 'statements', 'lookthrough', 'capital', 'valuation', 'positions', 'performance', 'terms'],
  ABS: ['overview', 'collateral', 'structure', 'cashflows', 'positions', 'performance', 'terms'],
  PE: ['overview', 'captable', 'equityflows', 'exit', 'positions', 'performance', 'terms'],
};

/** Where a flag shows: on its own tab when this asset class has it, else on Overview. */
export const flagTab = (assetClass: AssetClass, area: FlagArea): TabKey => (TABS_BY_CLASS[assetClass].includes(area) ? area : 'overview');

/** The tabs whose data comes from the valuation run, not the book. */
export const VALUATION_TAB: TabKey = 'valuation';

const CLASS_WORD: Record<AssetClass, string> = { LOAN: 'loan', BOND: 'bond', EQUITY: 'equity', FUND: 'interest in a fund', ABS: 'class of notes or equity in an asset-backed vehicle', PE: 'class of a private equity portfolio company' };

type Info = { label: string; purpose: string; howToRead: string };

const COMMON = {
  positions: {
    label: 'Positions',
    purpose: 'Which funds hold the security and how much: each fund\'s position with its size, price, cost, fair value, gain and share of the fund, how the holdings moved quarter by quarter, and how concentrated each fund is in it.',
    howToRead: 'Amounts are in the security\'s currency at the As Of date, as known at the Knowledge date. par is funded par for debt (shares for equity, amount drawn for a fund interest). shareOfFundPct is the position\'s fair value over the fund\'s live book (every non-scenario position with a value). Scenario (hypothetical) positions are listed but left out of totals. history is each quarter end before the As Of date and the As Of date itself.',
  },
  performance: {
    label: 'Performance',
    purpose: 'What the security has returned across every fund that holds it: IRR, multiple and gain from the cash flows and the fair value now, each fund\'s return, and the cash flows by quarter and one by one.',
    howToRead: 'irr is a decimal (0.081 = 8.1%), from every settled cash flow to the As Of date (money put in negative, money back positive) and the fair value at the As Of date. moic = (money back + fair value) / money put in; dpi = money back / money put in. Projected and scheduled flows, and non-cash entries such as PIK capitalized or transfers, are listed but not counted.',
  },
  terms: {
    label: 'Terms',
    purpose: 'Every attribute on the security\'s record, laid out by its template\'s sections, with the issuer and deal it belongs to.',
    howToRead: 'Values are as they stood at the As Of date and as known at the Knowledge date. A section is the template\'s; an attribute the template does not place is under "Other". validFrom is the date the value took effect.',
  },
} satisfies Record<string, Info>;

/** The Valuation tab: a DCF of a loan or bond, Takahashi-Alexander for an interest in a fund. */
export const VALUATION_INFO = {
  DEBT: {
    label: 'Valuation',
    purpose: 'What the security is worth on a discounted cash flow: its contractual cash flows projected from the terms on file, weighted for expected defaults, discounted at the base rate plus a discount spread, against the mark and the fair value on file.',
    howToRead: 'price is per 100 of par, clean: the present value of the flows less accruedPer100 (interest already earned this period), so it compares with the mark; differencePts is price less the mark. spreadFrom says where the discount spread came from: CALIBRATED (the spread that prices the loan at what the funds paid, cost over par, on the earliest trade date; the default), CONTRACTUAL (the loan\'s own spread, or a fixed coupon less the base), MARK (the spread implied by the price on file) or ENTERED; moveBps is added to it. spreads lists what each source gives. base is the forward curve of the loan\'s index, a flat level, or the coupon less the spread. repayment says when the principal is taken as repaid at par: ENTERED (a date typed), EXPECTED_LIFE (As Of plus inputs.expectedLifeYears; a loan defaults to 3.5 years, a refinancing assumption, and the calibrated spread counts the same life from the trade date) or MATURITY (the terms, also when maturity comes first; a bond\'s default); weightedLife follows it. defaultRatePct is a chance of default a year and recoveryPct what a default pays back. heldValue is price times every fund\'s par / 100. sensitivity is price at the spread moved by moveBps. A run is an estimate until a person presses Save as mark on the tab: that writes price on the security (PRICE) and price and fair value on each position as the Valuation Model source, dated As Of, and the source preference (template, attribute or source sequence, or a pin) decides whether it or another source is the mark, so markPrice and fairValue here may still be another source\'s. inputs are those the run used; a person may have changed them on the tab.',
  },
  FUND: {
    label: 'Valuation',
    purpose: 'What our interest in the fund is worth on the Takahashi-Alexander (Yale) model: calls, distributions and NAV projected year by year to the end of the fund\'s life from the NAV carried to today and the commitment still to call, discounted to a value and set against NAV.',
    howToRead: 'Each year: call = contribution rate x unfunded; distribution = max(yield, (age / life) ^ bow) x NAV x (1 + growth); NAV = NAV x (1 + growth) + call - distribution. The last year distributes all NAV and calls nothing (any unfunded left lapses). value = the sum of (distribution - call) / (1 + discount) ^ year. premiumPct = value / NAV - 1, so negative is a discount to NAV. tvpiAtEnd and irrAtEnd include every call and distribution to date. Percent inputs are percent (12 means 12%). A run is an estimate until a person presses Save as mark on the tab: that writes each position\'s fair value as the Valuation Model source, dated As Of (shared by fair value on file between funds), and the source preference decides whether it or the statement\'s figure is the fair value shown.',
  },
} satisfies Record<string, Info>;

/** The asset-backed and private equity tabs, on a surface that does not show them. */
const notShown = (what: string): Record<AbsTabKey | PeOnlyTabKey, Info> => ({
  collateral: { label: 'Collateral', purpose: `Not shown for ${what}.`, howToRead: '' },
  structure: { label: 'Structure', purpose: `Not shown for ${what}.`, howToRead: '' },
  cashflows: { label: 'Cashflows', purpose: `Not shown for ${what}.`, howToRead: '' },
  ...notShownPe(what),
});
const notShownPe = (what: string): Record<PeOnlyTabKey, Info> => ({
  captable: { label: 'Cap table', purpose: `Not shown for ${what}.`, howToRead: '' },
  equityflows: { label: 'Equity cashflows', purpose: `Not shown for ${what}.`, howToRead: '' },
  exit: { label: 'Exit', purpose: `Not shown for ${what}.`, howToRead: '' },
});

export const TAB_INFO_BY_CLASS: Record<AssetClass, Record<TabKey, Info>> = {
  LOAN: {
    overview: {
      label: 'Overview',
      purpose: 'The loan at a glance: what to look at first, how much every fund holds and what it is worth, the price, coupon and yield, and the borrower and deal behind it.',
      howToRead: 'flags come most serious first (HIGH, WARN, INFO). Coupon is a percent; spread is in basis points over the base rate. Price is per 100 of par. Yields are percent a year. heldFairValue and heldPar add up every fund\'s position.',
    },
    terms: COMMON.terms,
    positions: COMMON.positions,
    risk: {
      label: 'Risk',
      purpose: 'How much the loan could lose and why: yield and spread at the current price, how sensitive it is to rates, the credit picture (lien, ratings, PIK, covenants, non-accruals, leverage), and what else the funds hold of the same borrower.',
      howToRead: 'Each measure has a basis: ON_FILE when the record carries it, WORKED_OUT when the platform worked it out from the coupon, price and maturity, NONE when neither is possible. A floating-rate loan resets each period, so its rate duration is the time to the next reset (rateResetYears); its spread to maturity is spread + (100 - price) / years left x 100. dv01Holdings is the dollar change in every fund\'s holding for one basis point.',
    },
    performance: COMMON.performance,
    statements: { label: 'NAV statements', purpose: 'Not shown for a loan.', howToRead: '' },
    lookthrough: { label: 'Look-through', purpose: 'Not shown for a loan.', howToRead: '' },
    capital: { label: 'Commitment & flows', purpose: 'Not shown for a loan.', howToRead: '' },
    valuation: VALUATION_INFO.DEBT,
    ...notShown('a loan'),
  },
  BOND: {
    overview: {
      label: 'Overview',
      purpose: 'The bond at a glance: what to look at first, how much every fund holds and what it is worth, the price, coupon and yield to maturity, and the issuer behind it.',
      howToRead: 'flags come most serious first. Coupon and yields are percent a year; price is per 100 of par (clean). heldFairValue and heldPar add up every fund\'s position.',
    },
    terms: COMMON.terms,
    positions: COMMON.positions,
    risk: {
      label: 'Risk',
      purpose: 'How the bond\'s value moves with rates and credit: yield to maturity, current yield, Macaulay and modified duration, convexity and DV01, ratings and credit marks, and what else the funds hold of the same issuer.',
      howToRead: 'Each measure has a basis: ON_FILE (on the record), WORKED_OUT (from coupon, clean price, maturity and payment frequency, settling at the As Of date) or NONE. Modified duration is the percent price change for a one point move in yield; DV01 per 100 is the dollar change for one basis point per 100 of par; dv01Holdings applies it to every fund\'s par.',
    },
    performance: COMMON.performance,
    statements: { label: 'NAV statements', purpose: 'Not shown for a bond.', howToRead: '' },
    lookthrough: { label: 'Look-through', purpose: 'Not shown for a bond.', howToRead: '' },
    capital: { label: 'Commitment & flows', purpose: 'Not shown for a bond.', howToRead: '' },
    valuation: VALUATION_INFO.DEBT,
    ...notShown('a bond'),
  },
  EQUITY: {
    overview: {
      label: 'Overview',
      purpose: 'The equity at a glance: what to look at first, shares held and what they are worth, the price and return on cost, how much of the company the funds own, and the company behind it.',
      howToRead: 'flags come most serious first. Price is per share. returnOnCostPct is the price over cost per share, less one. ownershipPct is shares held over the company\'s voting shares outstanding.',
    },
    terms: COMMON.terms,
    positions: COMMON.positions,
    risk: {
      label: 'Risk',
      purpose: 'How much the equity moves and has fallen: volatility and the largest drawdown in the price history, beta and valuation multiples on the record, ownership of the company, and what else the funds hold of the same issuer.',
      howToRead: 'volatility is the annualized standard deviation of period returns, percent; maxDrawdown is the largest fall from a peak, percent (negative). Each has a basis: ON_FILE or WORKED_OUT from the price history on this tab (quarter ends and the As Of date). Other measures (beta, P/E, EV/EBITDA) are as the record carries them.',
    },
    performance: COMMON.performance,
    statements: { label: 'NAV statements', purpose: 'Not shown for an equity.', howToRead: '' },
    lookthrough: { label: 'Look-through', purpose: 'Not shown for an equity.', howToRead: '' },
    capital: { label: 'Commitment & flows', purpose: 'Not shown for an equity.', howToRead: '' },
    valuation: { label: 'Valuation', purpose: 'Not shown for an equity.', howToRead: '' },
    ...notShown('an equity'),
  },
  FUND: {
    overview: {
      label: 'Overview',
      purpose: 'Our interest in the fund at a glance: what to look at first, NAV carried to today, commitment and what is still to be called, returns (DPI, TVPI, IRR) and the latest statement.',
      howToRead: 'adjustedNav is the latest statement\'s ending NAV plus calls and less distributions after it, to the As Of date. Multiples are over capital called. irr is a decimal, net of the fund\'s fees and carry. navAgeDays counts from the latest statement\'s period end.',
    },
    statements: {
      label: 'NAV statements',
      purpose: 'Each capital account statement the fund sent: the roll-forward from beginning to ending NAV (contributions, distributions, fees, expenses, income, gains, carry), whether it adds up, our share of the fund, and NAV over time.',
      howToRead: 'Amounts are our capital account in the fund, from the statements on or before the As Of date. rolled is beginning + contributions - distributions - management fees - expenses + income + realized + unrealized - carry. unexplained is ending less rolled; anything but zero means the statement does not add up. ownershipPct is our ending NAV over the whole fund\'s NAV.',
    },
    lookthrough: {
      label: 'Look-through',
      purpose: 'What the fund owns underneath, from its latest statement: each underlying holding with its value, cost, multiple and leverage, our share of it, and the exposure by sector, geography and asset type.',
      howToRead: 'ourValue is the holding\'s fair value in the fund times our share of the fund (from the same statement). sharePct is of every holding listed. covered is the listed holdings over the whole fund\'s NAV; the rest is cash, other net assets or holdings not listed. weightedLeverage weights each holding\'s net leverage by its fair value.',
    },
    capital: {
      label: 'Commitment & flows',
      purpose: 'Our commitment to the fund and the money that has moved: capital called, unfunded commitment, distributions, the NAV carried from the latest statement to today, and every call and distribution by quarter and one by one.',
      howToRead: 'called and distributed come from the cash flows on our positions (CAPITAL_CALL, DISTRIBUTION, RETURN_OF_CAPITAL and the like); where none are kept, from the latest statement\'s to-date figures. unfunded = commitment - called. Amounts are positive; in the flow list money put in is negative.',
    },
    positions: COMMON.positions,
    performance: { ...COMMON.performance, purpose: 'What our interest has returned: net IRR and multiples from every call and distribution and the NAV carried to today, each fund\'s position, and the cash flows by quarter.' },
    terms: { ...COMMON.terms, label: 'Fund terms', purpose: 'Every attribute on the fund interest\'s record (vintage, strategy, manager, terms), laid out by its template\'s sections.' },
    risk: { label: 'Risk', purpose: 'Not shown for a fund interest; see Look-through.', howToRead: '' },
    valuation: VALUATION_INFO.FUND,
    ...notShown('a fund interest'),
  },
  ABS: {
    overview: ABS_TAB_INFO.overview,
    collateral: ABS_TAB_INFO.collateral,
    structure: ABS_TAB_INFO.structure,
    cashflows: ABS_TAB_INFO.cashflows,
    positions: COMMON.positions,
    performance: COMMON.performance,
    terms: COMMON.terms,
    risk: { label: 'Risk', purpose: 'Not shown for an asset-backed class; see Structure and Collateral.', howToRead: '' },
    statements: { label: 'NAV statements', purpose: 'Not shown for an asset-backed class.', howToRead: '' },
    lookthrough: { label: 'Look-through', purpose: 'Not shown for an asset-backed class; see Collateral.', howToRead: '' },
    capital: { label: 'Commitment & flows', purpose: 'Not shown for an asset-backed class.', howToRead: '' },
    valuation: { label: 'Valuation', purpose: 'Not shown for an asset-backed class; Overview has the yield at the mark.', howToRead: '' },
    ...notShownPe('an asset-backed class'),
  },
  PE: {
    overview: PE_TAB_INFO.overview,
    captable: PE_TAB_INFO.captable,
    equityflows: PE_TAB_INFO.equityflows,
    exit: PE_TAB_INFO.exit,
    positions: COMMON.positions,
    performance: COMMON.performance,
    terms: COMMON.terms,
    risk: { label: 'Risk', purpose: 'Not shown for a private equity class; Cap table has where it sits and what it is worth through the waterfall.', howToRead: '' },
    statements: { label: 'NAV statements', purpose: 'Not shown for a private equity class.', howToRead: '' },
    lookthrough: { label: 'Look-through', purpose: 'Not shown for a private equity class.', howToRead: '' },
    capital: { label: 'Commitment & flows', purpose: 'Not shown for a private equity class; see Equity cashflows.', howToRead: '' },
    valuation: { label: 'Valuation', purpose: 'Not shown for a private equity class; Overview and Cap table value it through the waterfall.', howToRead: '' },
    collateral: { label: 'Collateral', purpose: 'Not shown for a private equity class.', howToRead: '' },
    structure: { label: 'Structure', purpose: 'Not shown for a private equity class; see Cap table.', howToRead: '' },
    cashflows: { label: 'Cashflows', purpose: 'Not shown for a private equity class; see Equity cashflows.', howToRead: '' },
  },
};

const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n));
const slices = (list: Slice[]) => list.map((s) => ({ key: s.key, ourValue: usd(s.ourValue), sharePct: r(s.sharePct, 1), holdings: s.holdings }));

/** Every tab of the surface for this asset class. A tab that cannot be built yet publishes data: null. */
export function buildTabs(assetClass: AssetClass, book: SecurityBook | null, valuation?: Valuation | null, abs?: AbsStructure | null, pe?: PeInvestment | null): Record<string, SurfaceTabPayload> {
  const info = TAB_INFO_BY_CLASS[assetClass];
  const tabs = TABS_BY_CLASS[assetClass];
  const ready = Boolean(book?.security);
  const head = ready ? { security: book!.security!.name, assetClass: CLASS_WORD[assetClass], asOf: book!.asOfDate, currency: book!.security!.currency } : {};
  const flagsFor = (key: TabKey) => (book?.flags ?? []).filter((f) => flagTab(assetClass, f.area) === key).map((f) => ({ severity: f.severity, text: f.text }));
  const out: Record<string, SurfaceTabPayload> = {};
  for (const key of tabs) {
    if (key === VALUATION_TAB) {
      out[key] = { label: info[key].label, purpose: info[key].purpose, howToRead: info[key].howToRead, data: ready && valuation ? { ...head, ...valuationData(valuation) } : null };
      continue;
    }
    if (assetClass === 'ABS' && ABS_PROJECTION_TABS.includes(key)) {
      const projected = absTabData(key as 'overview' | AbsTabKey, abs ?? null);
      const base = key === 'overview' && ready ? tabData(assetClass, key, book!) : {};
      out[key] = { label: info[key].label, purpose: info[key].purpose, howToRead: info[key].howToRead, data: ready && projected ? { ...head, ...base, ...projected } : null };
      continue;
    }
    if (assetClass === 'PE' && PE_RUN_TABS.includes(key)) {
      const run = peTabData(key as PeTabKey, pe ?? null);
      const base = key === 'overview' && ready ? tabData(assetClass, key, book!) : {};
      out[key] = { label: info[key].label, purpose: info[key].purpose, howToRead: info[key].howToRead, data: ready && run ? { ...head, ...base, ...run } : null };
      continue;
    }
    out[key] = { label: info[key].label, purpose: info[key].purpose, howToRead: info[key].howToRead, data: ready ? { ...head, flags: flagsFor(key), ...tabData(assetClass, key, book!) } : null };
  }
  return out;
}

function tabData(assetClass: AssetClass, key: TabKey, b: SecurityBook): Record<string, unknown> {
  const t = b.totals;
  const d = b.debt;
  const e = b.equity;
  const f = b.fund;
  const measure = (m: { value: number | null; basis: string } | undefined) => (m ? { value: m.value, basis: m.basis } : null);
  const live = b.positions.filter((p) => !p.hypothetical);
  switch (key) {
    case 'overview': {
      const base = {
        issuer: b.issuer ? { name: b.issuer.name, sector: b.issuer.sector, country: b.issuer.country, industry: b.issuer.industry } : null,
        deal: b.deal?.name ?? null, tranche: b.tranche?.name ?? null,
        heldFairValue: usd(t.fairValue), heldCost: usd(t.cost), unrealizedGain: usd(t.unrealized), funds: t.funds, positions: t.positions,
        returns: { irr: r(b.returns.total.irr, 4), moic: r(b.returns.total.moic), gain: usd(b.returns.total.gain) },
      };
      if (d) {
        return {
          ...base, heldPar: usd(t.par), unfunded: usd(d.unfunded), couponType: d.couponType, couponPct: d.couponPct, spreadBps: d.spreadBps, maturity: d.maturity,
          yearsToMaturity: d.yearsToMaturity, price: d.price, yieldToMaturityPct: measure(d.yieldToMaturity), spreadToMaturityBps: measure(d.spreadToMaturityBps),
          lien: d.lien, ratings: d.ratings.map((x) => `${x.agency} ${x.value}`), nonAccrualPositions: d.nonAccrualPositions,
        };
      }
      if (e) return { ...base, sharesHeld: e.sharesHeld, price: e.price, returnOnCostPct: e.returnOnCost, ownershipPct: e.ownershipPct };
      if (f) {
        return {
          ...base, adjustedNav: usd(f.adjustedNav), navDate: f.navDate, navAgeDays: f.navAgeDays, commitment: usd(f.commitment), called: usd(f.called),
          unfunded: usd(f.unfunded), distributed: usd(f.distributed), dpi: r(f.dpi), tvpi: r(f.tvpi), irr: r(f.irr, 4),
          latestStatement: f.latest ? { periodEnd: f.latest.periodEnd, endingNav: usd(f.latest.ending), netChange: usd(f.latest.netChange), managerNetIrrPct: f.latest.gpIrr, managerNetTvpi: f.latest.gpTvpi } : null,
        };
      }
      return base;
    }
    case 'terms': {
      const sections: Record<string, Record<string, string>> = {};
      for (const a of b.attributes) (sections[a.section] ??= {})[a.name] = a.value;
      return { template: b.security?.templateName ?? null, issuer: b.issuer?.name ?? null, deal: b.deal?.name ?? null, tranche: b.tranche?.name ?? null, sections };
    }
    case 'positions':
      return {
        totals: { fairValue: usd(t.fairValue), cost: usd(t.cost), par: usd(t.par), shares: t.shares || null, unfunded: usd(t.unfunded), unrealized: usd(t.unrealized), funds: t.funds },
        positions: b.positions.map((p) => ({
          fund: p.fundName, position: p.name, par: usd(p.par), shares: p.shares, commitment: usd(p.commitment), price: p.price, cost: usd(p.cost), fairValue: usd(p.fairValue),
          unrealized: usd(p.unrealized), shareOfFundPct: r(p.shareOfFund, 2), nonAccrual: p.nonAccrual, hypothetical: p.hypothetical, booked: p.booked, valuationLevel: p.valuationLevel,
        })),
        concentration: b.concentration.map((c) => ({ fund: c.fundName, fairValue: usd(c.fairValue), shareOfFundPct: r(c.sharePct, 2) })),
        history: b.history.map((h) => ({ date: h.date, fairValue: usd(h.fairValue), par: usd(h.par), price: r(h.price) })),
      };
    case 'risk':
      if (d) {
        return {
          couponType: d.couponType, couponPct: d.couponPct, spreadBps: d.spreadBps, price: d.price, maturity: d.maturity, yearsToMaturity: d.yearsToMaturity,
          yieldToMaturityPct: measure(d.yieldToMaturity), currentYieldPct: measure(d.currentYield), spreadToMaturityBps: measure(d.spreadToMaturityBps),
          macaulayDurationYears: measure(d.macaulayDuration), modifiedDuration: measure(d.modifiedDuration), convexity: measure(d.convexity), dv01Per100: measure(d.dv01Per100),
          dv01Holdings: r(d.dv01Holdings), rateResetYears: d.rateResetYears, lien: d.lien, ratings: d.ratings.map((x) => ({ agency: x.agency, rating: x.value })),
          pik: d.pik, covLite: d.covLite, revolver: d.revolver, delayedDraw: d.delayedDraw, defaulted: d.defaulted, deferringInterest: d.deferring, ccc: d.ccc,
          recoveryPct: d.recoveryPct, issuerLeverage: d.leverage, nonAccrualPositions: d.nonAccrualPositions, unfunded: usd(d.unfunded),
          issuerExposure: b.issuerExposure.map((x) => ({ security: x.name, fairValue: usd(x.fairValue), positions: x.positions, thisSecurity: x.isThis })),
        };
      }
      if (e) {
        return {
          price: e.price, volatilityPct: measure(e.volatility), maxDrawdownPct: measure(e.maxDrawdown), returnOnCostPct: e.returnOnCost, ownershipPct: e.ownershipPct,
          sharesHeld: e.sharesHeld, sharesOutstanding: e.sharesOutstanding, onFile: Object.fromEntries(e.onFile.map((x) => [x.name, x.value])),
          priceHistory: b.history.map((h) => ({ date: h.date, price: r(h.price) })),
          issuerExposure: b.issuerExposure.map((x) => ({ security: x.name, fairValue: usd(x.fairValue), positions: x.positions, thisSecurity: x.isThis })),
        };
      }
      return {};
    case 'performance':
      return {
        total: { irr: r(b.returns.total.irr, 4), moic: r(b.returns.total.moic), dpi: r(b.returns.total.dpi), paidIn: usd(b.returns.total.paidIn), returned: usd(b.returns.total.distributed), fairValueNow: usd(b.returns.total.closing), gain: usd(b.returns.total.gain) },
        byPosition: b.returns.positions.map((x) => ({ fund: x.fundName, irr: r(x.metrics.irr, 4), moic: r(x.metrics.moic), paidIn: usd(x.metrics.paidIn), returned: usd(x.metrics.distributed), gain: usd(x.metrics.gain) })),
        byQuarter: b.quarters.map((q) => ({ quarter: q.quarter, invested: usd(q.invested), income: usd(q.income), fees: usd(q.fees), principal: usd(q.principal), distributions: usd(q.distributions), net: usd(q.net) })),
        recentFlows: b.cashFlows.slice(0, 25).map((c) => ({ date: c.date, fund: c.fundName, type: c.type, kind: c.bucket, amount: usd(c.signed), status: c.status })),
        heldFairValue: usd(live.reduce((s, p) => s + (p.fairValue ?? 0), 0)),
      };
    case 'statements':
      return f ? {
        navDate: f.navDate, navAgeDays: f.navAgeDays,
        statements: f.statements.map((s) => ({
          periodEnd: s.periodEnd, received: s.received, kind: s.kind, beginning: usd(s.beginning), contributions: usd(s.contributions), distributions: usd(s.distributions),
          managementFees: usd(s.managementFees), expenses: usd(s.expenses), income: usd(s.income), realized: usd(s.realized), unrealized: usd(s.unrealized), carry: usd(s.carry),
          ending: usd(s.ending), rolled: usd(s.rolled), unexplained: usd(s.unexplained), netChange: usd(s.netChange), fundNav: usd(s.fundNav), ownershipPct: r(s.ownershipPct, 3),
          managerNetIrrPct: s.gpIrr, managerNetTvpi: s.gpTvpi,
        })),
      } : {};
    case 'lookthrough':
      return f ? {
        asOfStatement: f.holdingsDate, holdings: f.holdings.length, coveredPct: r(f.lookThrough.covered, 1), weightedLeverage: r(f.lookThrough.weightedLeverage),
        bySector: slices(f.lookThrough.bySector), byGeography: slices(f.lookThrough.byGeography), byAssetType: slices(f.lookThrough.byAssetType),
        top: f.holdings.slice(0, 25).map((h) => ({ name: h.name, sector: h.sector, geography: h.geography, assetType: h.assetType, fundFairValue: usd(h.fundFairValue), fundCost: usd(h.fundCost), moic: r(h.moic), ourValue: usd(h.ourValue), sharePct: r(h.sharePct, 1), netLeverage: h.netLeverage, status: h.status })),
      } : {};
    case 'capital':
      return f ? {
        commitment: usd(f.commitment), called: usd(f.called), unfunded: usd(f.unfunded), distributed: usd(f.distributed), latestNav: usd(f.latest?.ending), navDate: f.navDate,
        callsSinceNav: usd(f.callsSinceNav), distributionsSinceNav: usd(f.distributionsSinceNav), adjustedNav: usd(f.adjustedNav),
        dpi: r(f.dpi), rvpi: r(f.rvpi), tvpi: r(f.tvpi), irr: r(f.irr, 4),
        byQuarter: b.quarters.map((q) => ({ quarter: q.quarter, called: usd(q.invested), distributed: usd(q.distributions + q.principal + q.income), net: usd(q.net) })),
        flows: b.cashFlows.filter((c) => c.bucket !== 'NON_CASH').slice(0, 40).map((c) => ({ date: c.date, type: c.type, amount: usd(c.signed), status: c.status })),
      } : {};
    default:
      void assetClass;
      return {};
  }
}

/** What the Valuation tab shows, for the assistant: the inputs used, the value and what it rests on, the sensitivity and the cash flows. */
export function valuationData(v: Valuation): Record<string, unknown> {
  if (!v.ok) return { model: v.model, ran: false, reason: v.reason };
  if (v.model === 'DCF') {
    const d = v as DebtValuation;
    return {
      model: 'DCF', ran: true, inputs: d.inputs, spreads: d.spreads, spreadBps: d.spreadBps, base: { from: d.base.from, label: d.base.label, nowPct: d.base.nowPct },
      coupon: d.couponLabel, maturity: d.maturity, repayment: d.repayment, calibration: d.calibration,
      price: r(d.price, 4), accruedPer100: r(d.accrued, 4), projectedFrom: d.projectedFrom, markPrice: d.markPrice, differencePts: r(d.differencePts, 4), discountYieldPct: d.discountYieldPct, spreadDurationYears: d.spreadDuration,
      weightedLifeYears: d.weightedLife, expectedLossPts: r(d.expectedLossPts, 4), heldPar: usd(d.heldPar), heldValue: usd(d.heldValue), heldFairValue: usd(d.heldFairValue),
      byFund: d.positions.map((p) => ({ fund: p.fundName, par: usd(p.par), value: usd(p.value), fairValue: usd(p.fairValue), difference: usd(p.difference) })),
      sensitivity: d.sensitivity.map((s) => ({ moveBps: s.moveBps, price: r(s.price, 4), heldValue: usd(s.heldValue) })),
      cashFlows: d.rows.slice(0, 80).map((x) => ({ date: x.date, interest: r(x.interest, 4), principal: r(x.principal, 4), survival: r(x.survival, 4), recovery: r(x.recovery, 4), expected: r(x.expected, 4), ratePct: x.ratePct, discountFactor: r(x.discountFactor, 6), presentValue: r(x.presentValue, 4) })),
      assumptions: d.assumptions,
    };
  }
  const f = v as FundValuation;
  return {
    model: 'TAKAHASHI_ALEXANDER', ran: true, inputs: f.inputs, vintage: f.vintage, ageYears: f.age, start: { ...f.start, nav: usd(f.start.nav), commitment: usd(f.start.commitment), called: usd(f.start.called), distributed: usd(f.start.distributed), unfunded: usd(f.start.unfunded) },
    value: usd(f.value), difference: usd(f.difference), premiumPct: f.premiumPct, projected: { calls: usd(f.projected.calls), distributions: usd(f.projected.distributions), lapsed: usd(f.projected.lapsed), endDate: f.projected.endDate },
    tvpiAtEnd: r(f.tvpiAtEnd), irrAtEnd: r(f.irrAtEnd, 4),
    years: f.years.map((y) => ({ year: y.year, date: y.date, age: y.age, call: usd(y.call), distribution: usd(y.distribution), nav: usd(y.nav), net: usd(y.net), presentValue: usd(y.presentValue), contributionRatePct: y.contributionRatePct, distributionRatePct: y.distributionRatePct })),
    sensitivity: f.sensitivity.map((s) => ({ discountPct: s.discountPct, growthPct: s.growthPct, value: usd(s.value) })),
    assumptions: f.assumptions,
  };
}

const DEBT_PANE: SurfacePaneSummary = {
  overview: [
    { label: 'Issuer', path: 'issuer.name' },
    { label: 'Held par', path: 'heldPar', format: 'amount' },
    { label: 'Held fair value', path: 'heldFairValue', format: 'amount' },
    { label: 'Coupon', path: 'couponPct', format: 'percent' },
    { label: 'Spread', path: 'spreadBps', format: 'bps' },
    { label: 'Maturity', path: 'maturity', format: 'date' },
    { label: 'Price', path: 'price', format: 'number' },
    { label: 'Yield to maturity', path: 'yieldToMaturityPct.value', format: 'percent' },
  ],
  positions: [
    { label: 'Funds holding', path: 'totals.funds', format: 'number' },
    { label: 'Par', path: 'totals.par', format: 'amount' },
    { label: 'Fair value', path: 'totals.fairValue', format: 'amount' },
    { label: 'Cost', path: 'totals.cost', format: 'amount' },
    { label: 'Unrealized', path: 'totals.unrealized', format: 'amount' },
    { label: 'Unfunded', path: 'totals.unfunded', format: 'amount' },
  ],
  performance: [
    { label: 'IRR', path: 'total.irr', format: 'fraction' },
    { label: 'MOIC', path: 'total.moic', format: 'multiple' },
    { label: 'Paid in', path: 'total.paidIn', format: 'amount' },
    { label: 'Returned', path: 'total.returned', format: 'amount' },
    { label: 'Fair value now', path: 'total.fairValueNow', format: 'amount' },
    { label: 'Gain', path: 'total.gain', format: 'amount' },
  ],
  risk: [
    { label: 'Lien', path: 'lien' },
    { label: 'Ratings', value: (data) => (Array.isArray(data.ratings) && data.ratings.length ? data.ratings.map((x) => `${(x as { agency: string }).agency} ${(x as { rating: string }).rating}`).join(', ') : null) },
    { label: 'Modified duration', path: 'modifiedDuration.value', format: 'number' },
    { label: 'Issuer leverage', path: 'issuerLeverage', format: 'multiple' },
    { label: 'Non-accrual positions', path: 'nonAccrualPositions', format: 'number' },
    { label: 'Defaulted', path: 'defaulted', format: 'yesNo' },
    { label: 'PIK', path: 'pik', format: 'yesNo' },
  ],
};

/**
 * What the Outlook pane shows for a security on each asset class's surface (pane summary,
 * docs/SURFACE_TABS.md), by tab, from the data buildTabs publishes, tabs in the order shown.
 * IRRs are fractions here; coupons and yields are in percent.
 */
export const PANE_BY_CLASS: Record<AssetClass, SurfacePaneSummary> = {
  LOAN: DEBT_PANE,
  BOND: DEBT_PANE,
  EQUITY: {
    overview: [
      { label: 'Issuer', path: 'issuer.name' },
      { label: 'Shares held', path: 'sharesHeld', format: 'number' },
      { label: 'Price', path: 'price', format: 'number' },
      { label: 'Held fair value', path: 'heldFairValue', format: 'amount' },
      { label: 'Held cost', path: 'heldCost', format: 'amount' },
      { label: 'Return on cost', path: 'returnOnCostPct', format: 'percent' },
      { label: 'Ownership', path: 'ownershipPct', format: 'percent' },
      { label: 'IRR', path: 'returns.irr', format: 'fraction' },
    ],
    positions: DEBT_PANE.positions.filter((field) => field.label !== 'Par' && field.label !== 'Unfunded'),
    performance: DEBT_PANE.performance,
    risk: [
      { label: 'Volatility', path: 'volatilityPct.value', format: 'percent' },
      { label: 'Max drawdown', path: 'maxDrawdownPct.value', format: 'percent' },
      { label: 'Shares outstanding', path: 'sharesOutstanding', format: 'number' },
    ],
  },
  ABS: { ...ABS_PANE, positions: DEBT_PANE.positions, performance: DEBT_PANE.performance },
  PE: { ...PE_PANE, positions: DEBT_PANE.positions.filter((field) => field.label !== 'Unfunded'), performance: DEBT_PANE.performance },
  FUND: {
    overview: [
      { label: 'Manager', path: 'issuer.name' },
      { label: 'Adjusted NAV', path: 'adjustedNav', format: 'amount' },
      { label: 'NAV date', path: 'navDate', format: 'date' },
      { label: 'Commitment', path: 'commitment', format: 'amount' },
      { label: 'Unfunded', path: 'unfunded', format: 'amount' },
      { label: 'TVPI', path: 'tvpi', format: 'multiple' },
      { label: 'DPI', path: 'dpi', format: 'multiple' },
      { label: 'IRR', path: 'irr', format: 'fraction' },
    ],
    capital: [
      { label: 'Commitment', path: 'commitment', format: 'amount' },
      { label: 'Called', path: 'called', format: 'amount' },
      { label: 'Unfunded', path: 'unfunded', format: 'amount' },
      { label: 'Distributed', path: 'distributed', format: 'amount' },
      { label: 'Calls since NAV', path: 'callsSinceNav', format: 'amount' },
      { label: 'Distributions since NAV', path: 'distributionsSinceNav', format: 'amount' },
    ],
    performance: DEBT_PANE.performance,
    statements: [
      { label: 'Latest NAV date', path: 'navDate', format: 'date' },
      { label: 'NAV age', value: (data) => (data.navAgeDays == null ? null : `${data.navAgeDays} days`) },
      { label: 'Statements on file', value: (data) => (Array.isArray(data.statements) ? data.statements.length : null), format: 'number' },
    ],
  },
};
