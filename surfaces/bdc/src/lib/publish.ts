/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Each tab's data is built
 * from the same book the tab draws, with the user's dates applied. No React: the assistant's
 * reader (read_surface) builds the same tabs on the server from the same load.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { Book, Quarter } from './data';

export const TABS = ['quarter', 'earnings', 'dividends', 'tax', 'capital'] as const;
export type TabKey = (typeof TABS)[number];

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
  quarter: {
    label: 'Quarter',
    purpose: 'The latest quarter as the BDC reports it to the street: what to look at first, the earnings release figures against the quarters before, and how NAV per share moved.',
    howToRead: 'Per-share figures are dollars a share; NII and net increase per share use weighted average shares, NAV per share uses shares at quarter end. "Net increase" is net increase in net assets from operations (GAAP earnings). Yields and returns are the quarter annualized (times four) over average net assets. Coverage is NII per share over the base dividend. flags are worked out from the figures and come most serious first.',
  },
  earnings: {
    label: 'NII & fees',
    purpose: 'How investment income becomes net investment income: the expenses, the base management fee and the income incentive fee, the NII yield before and after each fee, and whether the fees charged match the adviser\'s terms.',
    howToRead: 'preFeeNii is income less interest, administration, other expenses and taxes; preIncentiveNii is after the base fee; nii is after the incentive fee and any waiver. Yields are annualized percentages of average net assets, except incomeOnInvestments (of average investments at fair value). The incentive check tests pre-incentive NII over opening net assets against the quarterly hurdle: BELOW_HURDLE pays nothing, CATCH_UP pays all of the excess, ABOVE_CATCH_UP pays the full rate. A fee check MATCHES within 2% or $100,000.',
  },
  dividends: {
    label: 'Dividends',
    purpose: 'What the BDC pays its shareholders and whether it earns it: base, supplemental and special dividends against NII per share, coverage, dividend yield on NAV and on price, and the spillover income behind the dividend.',
    howToRead: 'Dividends are declared per share for each quarter. Coverage under 100% means the BDC paid more than it earned that quarter. Dividend yield is the base dividend times four over NAV per share or over the closing price. Spillover is taxable income earned and not yet paid out; spilloverQuarters is how many quarters of the base dividend it would pay.',
  },
  tax: {
    label: 'Tax & RIC',
    purpose: 'Whether the BDC keeps its regulated investment company tax status and avoids excise tax: the quarter-end tests, each tax year\'s distributions against the 90% requirement and the 4% excise test, spillover, and the tax character of distributions.',
    howToRead: 'Tests: PASS, NEAR (within a few points of the limit) or FAIL, at the latest quarter end. A tax year with fewer than four quarters on file is the year to date. meets90 is PASS when dividends declared, plus spillback from the next year where needed, reach 90% of taxable income; NEAR while the year or its spillback window is still open. exciseTaxEstimate is 4% of what fell short of 98% of ordinary income and 98.2% of capital gains, for a complete year only. Taxable income is the BDC\'s own estimate.',
  },
  capital: {
    label: 'Capital structure',
    purpose: 'How the BDC is financed: every facility, note, securitization, SBA debenture and preferred share, the stack from secured debt to common equity, leverage and 1940 Act asset coverage with the room left under it, cost, mix and the maturity ladder.',
    howToRead: 'Instruments are those outstanding at the As Of date; net assets and cash are from the latest quarter filed. Debt to equity includes SBA debentures; asset coverage leaves them out (SEC exemptive relief) and counts preferred stock in the numerator. debtCapacity is the debt that could be added before asset coverage reaches the minimum; navCushionPct is how far NAV could fall first. reportedDifference is debt on the instruments less debt the latest quarter reported. Amounts are dollars.',
  },
};

const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n));

/** The earnings release line for one quarter. */
function release(q: Quarter) {
  return {
    quarter: q.label, form: q.form === 'FORM_10K' ? '10-K' : '10-Q', filed: q.filed,
    niiPerShare: r(q.perShare.nii, 3), netIncreasePerShare: r(q.perShare.netIncrease, 3), navPerShare: r(q.perShare.nav), dividendsPerShare: r(q.perShare.dividendTotal),
    baseCoveragePct: r(q.coverage.base, 0), niiReturnOnEquityPct: r(q.yields.niiOnNav, 1), totalInvestmentIncome: usd(q.tii), nii: usd(q.nii),
    investmentsFairValue: usd(q.investmentsFv), portfolioCompanies: q.portfolioCompanies, debtYieldAtCostPct: q.debtYieldCostPct, firstLienPct: q.firstLienPct,
    nonAccrualAtCostPct: r(q.nonAccrual.costPct, 1), nonAccrualAtFvPct: r(q.nonAccrual.fvPct, 1), fundings: usd(q.fundings), repayments: usd(q.repayments), netDeployment: usd(q.netDeployment),
    debtToEquity: r(q.leverage.debtToEquity), sharePrice: q.sharePrice, priceToNav: r(q.priceToNav),
  };
}

export function buildTabs(input: { book: Book | null }): Record<TabKey, SurfaceTabPayload> {
  const { book } = input;
  const ready = Boolean(book?.fund?.isBdc && book.latest);
  const q = book?.latest ?? null;
  const qs = book?.quarters ?? [];
  const head = ready ? { bdc: book!.fund!.name, ticker: book!.fund!.ticker, asOf: book!.asOfDate, latestQuarter: q!.label } : {};
  const tab = (key: TabKey, data: Record<string, unknown> | null): SurfaceTabPayload => ({ ...TAB_INFO[key], data });
  const flagsFor = (key: TabKey) => (book?.flags ?? []).filter((f) => f.tab === key).map((f) => ({ severity: f.severity, text: f.text }));

  return {
    quarter: tab('quarter', !ready ? null : {
      ...head,
      flags: (book!.flags).map((f) => ({ severity: f.severity, tab: TAB_INFO[f.tab].label, text: f.text })),
      latest: release(q!),
      priorQuarters: qs.slice(0, -1).reverse().slice(0, 4).map(release),
      navBridge: q!.navBridge.map((s) => ({ step: s.label, perShare: r(s.perShare, 3) })),
    }),

    earnings: tab('earnings', !ready ? null : {
      ...head,
      flags: flagsFor('earnings'),
      incomeStatement: {
        interestIncome: usd(q!.interestIncome), pikIncome: usd(q!.pikIncome), dividendIncome: usd(q!.dividendIncome), feeIncome: usd(q!.feeIncome),
        totalInvestmentIncome: usd(q!.tii), interestExpense: usd(q!.interestExpense), adminAndOther: usd((q!.adminExpense ?? 0) + (q!.otherExpense ?? 0)), taxes: usd(q!.taxExpense),
        preFeeNii: usd(q!.preFeeNii), baseFee: usd(q!.baseFee), preIncentiveNii: usd(q!.preIncentiveNii), incentiveFee: usd(q!.incentiveFee), feeWaiver: usd(q!.feeWaiver),
        nii: usd(q!.nii), realizedGain: usd(q!.realizedGain), unrealizedChange: usd(q!.unrealizedChange), netIncrease: usd(q!.netIncrease),
        niiPerShare: r(q!.perShare.nii, 3), preFeeNiiPerShare: r(q!.perShare.preFeeNii, 3),
      },
      feeTerms: {
        baseFeePct: book!.fund!.terms.baseFeePct, baseFeeBasis: book!.fund!.terms.baseFeeBasis, hurdleQuarterlyPct: book!.fund!.terms.hurdleQtrPct,
        catchUpEndsPct: r(book!.fund!.terms.catchUpQtrPct, 3), incentiveRatePct: book!.fund!.terms.incentiveIncomePct, capitalGainsIncentivePct: book!.fund!.terms.incentiveCgPct,
      },
      feeChecks: {
        base: { expected: usd(q!.feeChecks.base.expected), reported: usd(q!.feeChecks.base.reported), status: q!.feeChecks.base.status },
        incentive: { returnOnOpeningNavPct: r(q!.feeChecks.incentive.returnPct, 3), zone: q!.feeChecks.incentive.zone, expected: usd(q!.feeChecks.incentive.expected), reported: usd(q!.feeChecks.incentive.reported), status: q!.feeChecks.incentive.status },
        adviserFeesPctOfIncome: r(q!.feeLoadPct, 1),
      },
      yieldsByQuarter: qs.map((x) => ({
        quarter: x.label, debtYieldAtCostPct: x.yields.debtYieldCost, incomeOnInvestmentsPct: r(x.yields.incomeOnInvestments, 2),
        preFeeNiiOnNavPct: r(x.yields.preFeeNiiOnNav, 2), afterBaseFeePct: r(x.yields.preIncentiveNiiOnNav, 2), niiOnNavPct: r(x.yields.niiOnNav, 2),
        baseFeeDragPct: r(x.yields.baseFeeDrag, 2), incentiveFeeDragPct: r(x.yields.incentiveFeeDrag, 2), costOfDebtPct: r(x.yields.costOfDebt, 2),
        incentiveZone: x.feeChecks.incentive.zone, baseFee: usd(x.baseFee), incentiveFee: usd(x.incentiveFee),
      })),
    }),

    dividends: tab('dividends', !ready ? null : {
      ...head,
      flags: flagsFor('dividends'),
      dividendFrequency: book!.fund!.dividendFrequency,
      byQuarter: qs.map((x) => ({
        quarter: x.label, niiPerShare: r(x.perShare.nii, 3), base: x.perShare.dividendBase, supplemental: x.perShare.dividendSupplemental, special: x.perShare.dividendSpecial,
        total: r(x.perShare.dividendTotal), baseCoveragePct: r(x.coverage.base, 0), totalCoveragePct: r(x.coverage.total, 0),
        yieldOnNavPct: r(x.yields.dividendOnNav, 1), yieldOnPricePct: r(x.yields.dividendOnPrice, 1), priceToNav: r(x.priceToNav), declared: usd(x.distributions),
      })).reverse(),
      spillover: book!.taxYears.length ? (() => { const y = book!.taxYears[book!.taxYears.length - 1]; return { asOf: q!.label, amount: usd(y.spilloverEnd), perShare: r(y.spilloverPerShare), quartersOfBaseDividend: r(y.spilloverQuarters, 1) }; })() : null,
    }),

    tax: tab('tax', !ready ? null : {
      ...head,
      flags: flagsFor('tax'),
      ricElection: book!.fund!.ricElection, bdcElection: book!.fund!.bdcElection, taxYearEndMonth: book!.fund!.terms.taxYearEndMonth,
      tests: book!.tests.map((t) => ({ test: t.label, value: r(t.value, 1), limit: t.limit, direction: t.direction, cushion: r(t.cushion, 1), status: t.status })),
      taxYears: [...book!.taxYears].reverse().map((y) => ({
        year: y.year, quartersOnFile: y.quarters, complete: y.complete, taxableIncome: usd(y.taxableIncome), declared: usd(y.distributions), paidOutPct: r(y.distributedPct, 0),
        requirement90: usd(y.requirement90), spillback: usd(y.spillback), meets90: y.meets90, exciseRequired: usd(y.exciseRequired), exciseShortfall: usd(y.exciseShortfall),
        exciseTaxEstimate: usd(y.exciseTaxEstimate), spilloverEnd: usd(y.spilloverEnd), spilloverPerShare: r(y.spilloverPerShare),
        characterPct: y.character,
      })),
    }),

    capital: tab('capital', !ready || !book!.capital ? null : (() => {
      const c = book!.capital!;
      return {
        ...head,
        flags: flagsFor('capital'),
        totals: {
          debt: usd(c.debt), preferred: usd(c.preferred), sbaDebentures: usd(c.sbaDebt), netAssets: usd(c.netAssets), debtToEquity: r(c.debtToEquity), netDebtToEquity: r(c.netDebtToEquity),
          targetRange: c.targetDeLow != null && c.targetDeHigh != null ? `${c.targetDeLow}x to ${c.targetDeHigh}x` : null,
          assetCoveragePct: r(c.assetCoverage, 0), assetCoverageWithPreferredPct: r(c.assetCoverageWithPreferred, 0), minimumAssetCoveragePct: c.minAssetCoverage,
          debtCapacity: usd(c.debtCapacity), navCushionPct: r(c.navCushionPct, 0), unsecuredPct: r(c.unsecuredPct, 0), fixedPct: r(c.fixedPct, 0),
          weightedFixedCouponPct: r(c.weightedFixedCouponPct, 2), weightedFloatingSpreadBps: r(c.weightedFloatingSpreadBps, 0), weightedYearsToMaturity: r(c.weightedYearsToMaturity, 1),
          undrawn: usd(c.undrawn), liquidity: usd(c.liquidity), dueWithinYear: usd(c.dueWithinYear), reportedDebt: usd(c.reportedDebt), reportedDifference: usd(c.reportedDifference),
        },
        stack: c.stack.map((s) => ({ layer: s.label, amount: usd(s.amount), pctOfCapitalization: r(s.sharePct, 1) })),
        instruments: c.instruments.map((i) => ({
          name: i.name, type: i.typeLabel, secured: i.secured, inAssetCoverage: i.inAssetCoverage, outstanding: usd(i.outstanding), commitment: usd(i.commitment), undrawn: usd(i.undrawn),
          rate: i.floating ? `${i.benchmark ?? 'benchmark'} + ${i.spreadBps ?? '?'} bps` : i.couponPct != null ? `${i.couponPct}% fixed` : null,
          maturity: i.maturity, dueWithinYear: i.dueWithinYear, rating: i.rating, pctOfDebtAndPreferred: r(i.sharePct, 1),
        })),
        ladder: c.ladder.map((l) => ({ year: l.year, amount: usd(l.amount) })),
        leverageByQuarter: qs.map((x) => ({ quarter: x.label, debt: usd(x.debt), netAssets: usd(x.netAssets), debtToEquity: r(x.leverage.debtToEquity), assetCoveragePct: r(x.leverage.assetCoverage, 0), costOfDebtPct: r(x.yields.costOfDebt, 2) })).reverse(),
      };
    })()),
  };
}
