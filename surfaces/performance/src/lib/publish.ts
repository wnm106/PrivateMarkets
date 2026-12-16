/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Built from the same
 * stories the tabs draw (stories.ts), with totals and flags first and long lists capped. No ids.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { Book, Group } from './data';
import { contextFor, dealSecurities, fundLabel, fundVehicles, metricsData, sectorDealSecurities, spread, vehicleDealSecurities, type Ctx } from './view';
import { adhocRows, GROUP_BY, MEASURES, STANDARD_PERIODS, type AdhocSpec } from './adhoc';
import { FLAG_INFO, FLAG_ORDER, heldOutFundIds } from './signals';
import { dealStory, fundsStory, investorStory, overviewStory, portfolioStory, vehicleStory, type NetScope } from './stories';
import { TAB_INFO, type TabKey } from './tab-info';
import { resolveScope, type OverviewScope } from './scope';
import { differsWhy, INCOME_GROUP_BY, incomeStory, type IncomeData, type IncomeGroupBy } from './income';

export { TAB_INFO, TABS, type TabKey } from './tab-info';

const TERMS = 'Rates are annualised XIRR in decimals (0.12 is 12%), except QTD in the period table, which is not annualised in the period sense but is still the XIRR of a short window; multiples are times money put in. Gross is asset level, pooled from position cash flows (investor amounts, money out negative) and market values. Net is investor level, pooled from quarterly capital account statements, so it is after fees, expenses and carry, and it runs only to the last statement. Paid in is the opening value plus money out; MOIC and TVPI are distributions plus value over paid in; DPI is distributions over paid in. Gain is distributions plus value less paid in. A period opens with each position’s market value (or each account’s closing balance) on its start day, counted as money put in. Each row pools its own records; nothing is averaged. Positions with a value but nothing put in during the period are left out and counted as excluded.';
const FLAGS = FLAG_ORDER.map((k) => `${FLAG_INFO[k].label}: ${FLAG_INFO[k].detail}`).join(' ');

const cap = <T,>(list: T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });
const r4 = (v: number | null | undefined) => (v == null ? null : Number(v.toFixed(4)));
const usd = (v: number | null | undefined) => (v == null ? null : Math.round(v));
const g = (group: Group | null | undefined) => metricsData(group?.gross ?? null);
const n = (group: Group | null | undefined) => metricsData(group?.net ?? null);

function period(ctx: Ctx) {
  return { label: ctx.window.label, from: ctx.window.startDate ?? 'inception', to: ctx.window.endDate };
}

function overviewData(ctx: Ctx, scope: NetScope, where: OverviewScope) {
  const s = overviewStory(ctx, scope, where);
  const firm = where.level === 'firm';
  const rowKey = firm ? 'family' : 'vehicle';
  return {
    period: period(ctx),
    scope: firm
      ? { level: 'firm', name: 'All funds', note: 'Firm aggregate: every fund pooled as one book. No investor earned its IRR; read the families for returns.' }
      : { level: where.level, name: where.name },
    dataConfidence: s.issues.map((i) => `${i.title}. ${i.detail}`),
    ...(firm
      ? {
        byFamily: {
          grossIrrRange: s.grossRange?.map(r4) ?? null,
          netIrrRange: s.net.range?.map(r4) ?? null,
          netLeavesOut: s.net.heldOut,
          netStatementsTo: s.net.statementEnd,
        },
        firmAggregate: { gross: g(s.total), note: 'Pooled across every fund: a size of the money at work, not a return. No firm net is quoted.' },
      }
      : {
        [where.level]: {
          gross: g(s.total),
          net: s.net.heldOut.length && !scope.ctx ? `held out: ${s.net.heldOut.join(', ')} reads a net TVPI above 3x, so its net is not quoted until its contributions are checked` : n(s.net.group),
          netStatementsTo: s.net.statementEnd,
        },
      }),
    coverage: s.coverage,
    grossToNet: s.rows.map((f) => ({
      [rowKey]: f.row.label,
      grossIrr: r4(f.row.group.gross?.irr), netIrr: r4(f.row.group.net?.irr), netLessGross: r4(f.spread),
      ...(f.row.group.netEndDate ? { netRunsTo: f.row.group.netEndDate, grossIrrToNetEnd: r4(f.row.group.grossAtNetEnd?.irr) } : {}),
      reportedNetIrrPct: f.reportedNet, heldOut: f.row.heldOut || undefined, flags: f.row.flags.map((k) => FLAG_INFO[k].label),
    })),
    whereTheGainCameFrom: firm
      ? {
        firmGain: usd(s.gain.total),
        families: s.gain.byFamily.map((f) => ({
          family: f.row.label, gain: usd(f.gain), shareOfFirmGain: r4(f.share),
          topDeal: f.topDeal ? { deal: f.topDeal.name, gain: usd(f.topDeal.gain), shareOfFamilyGain: r4(f.topDeal.shareOfFamily) } : null,
        })),
        familiesAddToFirm: s.gain.gap === 0 ? true : { gapNotOnAFamily: usd(s.gain.gap) },
        note: s.gain.note,
      }
      : {
        [`${where.noun}Gain`]: usd(s.gain.total),
        deals: s.gain.deals.map((d) => ({ deal: d.group.label, gain: usd(d.group.gross?.gain), shareOfGain: r4(d.gainShare), shareOfValue: r4(d.valueShare), gross: g(d.group) })),
        otherDeals: { count: s.gain.others.count, gain: usd(s.gain.others.gain), shareOfGain: r4(s.gain.others.gainShare) },
        note: s.gain.note,
      },
    acrossPeriods: {
      rows: s.periods.rows.map((row) => ({
        [rowKey]: row.row.label,
        grossIrr: Object.fromEntries(row.cells.map((c) => [c.key, r4(c.group?.gross?.irr)])),
        netIrrItd: r4(row.netItd?.net?.irr),
      })),
      note: s.periods.note,
    },
    concentration: {
      topDealsShareOfValue: r4(s.concentration.topShare),
      deals: s.concentration.top.map((d) => ({ deal: d.group.label, value: usd(d.group.gross?.closing), shareOfValue: r4(d.valueShare) })),
      otherDeals: { count: s.concentration.others.count, value: usd(s.concentration.others.value), shareOfValue: r4(s.concentration.others.valueShare) },
      mostVehicles: s.concentration.widest,
    },
    creditSignals: { marksDownQtd: s.marksDown, nonAccruals: 'not recorded', covenantHeadroomUnder10pct: 'not recorded' },
  };
}

function portfolioData(ctx: Ctx, where: OverviewScope, dealId: string | null) {
  const s = portfolioStory(ctx);
  const list = cap(s.deals, 40);
  const deal = dealId ? dealStory(ctx, dealId) : null;
  const unmeasured = cap(s.notMeasured, 40);
  return {
    period: period(ctx),
    scope: where.level === 'firm' ? { level: 'firm', name: 'All funds' } : { level: where.level, name: where.name },
    total: g(s.total),
    positionsMeasured: s.total.gross?.legs ?? 0,
    positionsOnNoDeal: s.noDeal,
    measuredPositionsWithNoIndustry: s.unmapped,
    notMeasured: {
      note: 'Deals with positions in these funds that had no money put in during the period. They are in no figure on this tab.',
      deals: unmeasured.shown.map((d) => ({ deal: d.name, positionsWithValueButNothingPutIn: d.valueOnly, positionsWithNoCashFlowOrValue: d.empty })),
      more: unmeasured.more,
    },
    deals: list.shown.map((d) => ({
      deal: d.deal.label,
      sector: d.sector,
      vehicles: d.vehicles.length,
      shareOfTotalValue: r4(s.valueTotal ? (d.deal.gross?.closing ?? 0) / s.valueTotal : null),
      gross: g(d.deal),
      securities: dealSecurities(ctx, d).map((x) => ({ security: x.name, gross: g(x.group) })),
    })),
    moreDeals: list.more,
    byFund: fundVehicles(ctx).map((v) => {
      const tree = vehicleDealSecurities(ctx, v.key);
      const deals = cap(tree.deals, 12);
      return {
        vehicle: fundLabel(ctx, v.key, v.label),
        gross: g(v),
        deals: deals.shown.map((d) => ({ deal: d.name, gross: g(d.group), securities: d.securities.map((x) => ({ security: x.name, gross: g(x.group) })) })),
        moreDeals: deals.more,
        positionsOnNoDeal: tree.loose.length,
      };
    }),
    bySector: s.sectors.map((x) => {
      const tree = sectorDealSecurities(ctx, x.key);
      const deals = cap(tree.deals, 12);
      return {
        sector: x.label,
        gross: g(x),
        deals: deals.shown.map((d) => ({ deal: d.name, gross: g(d.group), securities: d.securities.map((y) => ({ security: y.name, gross: g(y.group) })) })),
        moreDeals: deals.more,
        positionsOnNoDeal: tree.loose.length,
      };
    }),
    chosenDeal: deal ? {
      deal: deal.node.deal.label,
      sector: deal.node.sector,
      vehicles: deal.node.vehicles.length,
      families: deal.node.families,
      shareOfTotalValue: r4(deal.valueShare),
      gross: g(deal.node.deal),
      tranches: deal.node.tranches.map((t) => ({
        tranche: t.name,
        shareOfDealPaidIn: r4(deal.node.deal.gross?.paidIn ? (t.tranche.gross?.paidIn ?? 0) / deal.node.deal.gross.paidIn : null),
        gross: g(t.tranche),
        byFund: t.funds.map((f) => ({ fund: f.label, gross: g(f), matchesTranche: deal.checks.get(f.key)?.matches ?? null, irrGapToTranche: r4(deal.checks.get(f.key)?.gap) })),
      })),
      comparison: deal.comparison,
    } : null,
  };
}

function fundsData(ctx: Ctx, scope: NetScope, fundId: string | null) {
  const s = fundsStory(ctx, scope);
  const list = cap(s.views, 40);
  const v = fundId ? vehicleStory(ctx, fundId) : null;
  return {
    period: period(ctx),
    firmTotal: { gross: g(s.total), net: s.heldOut.length && !s.netTotal ? 'withheld' : n(s.netTotal), netLeavesOut: s.heldOut },
    needsAttention: { vehicles: s.attention.vehicles, flagged: s.attention.flagged, byFlag: Object.fromEntries(FLAG_ORDER.map((k) => [FLAG_INFO[k].label, s.attention.counts[k]])) },
    grossIrrMedian: r4(s.irrMedian),
    families: list.shown.map((view) => ({
      family: view.family.label,
      vintage: view.fund?.vintage ?? null,
      strategy: view.fund?.strategy ?? null,
      gross: g(view.family),
      net: n(view.family),
      grossToNetIrr: r4(spread(view.family)),
      ...(view.family.netEndDate ? { netRunsTo: view.family.netEndDate, grossIrrToNetEnd: r4(view.family.grossAtNetEnd?.irr) } : {}),
      netBasis: s.bases.get(`FAMILY|${view.family.key}`)?.text,
      reportedNetIrrPct: view.fund?.reportedNetIrr ?? null,
      flags: view.flags.map((k) => FLAG_INFO[k].label),
      heldOutOfPooledNet: view.heldOut || undefined,
      vehicles: view.rows.length > 1 ? view.rows.map((r) => ({ vehicle: r.label, gross: g(r), net: n(r), grossToNetIrr: r4(spread(r)), ...(r.netEndDate ? { netRunsTo: r.netEndDate, grossIrrToNetEnd: r4(r.grossAtNetEnd?.irr) } : {}), netBasis: s.bases.get(`FUND|${r.key}`)?.text, flags: (view.vehicleFlags.get(r.key) ?? []).map((k) => FLAG_INFO[k].label) })) : [],
    })),
    moreFamilies: list.more,
    chosenVehicle: v ? {
      vehicle: v.group.label,
      gross: g(v.group),
      net: n(v.group),
      netStatementsTo: v.statementEnd,
      deals: v.deals.map((d) => ({
        deal: d.name, sector: d.sector, gross: g(d.share),
        shareOfFundGain: r4(v.group.gross?.gain ? (d.share.gross?.gain ?? 0) / v.group.gross.gain : null),
        weight: r4(v.group.gross?.closing ? (d.share.gross?.closing ?? 0) / v.group.gross.closing : null),
        tranches: d.tranches.map((t) => ({ tranche: t.name, gross: g(t.share) })),
      })),
      positionsOnNoDeal: { count: v.loose.count, paidIn: usd(v.loose.paidIn), distributed: usd(v.loose.distributed), value: usd(v.loose.value), gain: usd(v.loose.gain) },
      notes: v.notes,
      ...(v.group.netEndDate ? { netRunsTo: v.group.netEndDate, grossIrrToNetEnd: r4(v.group.grossAtNetEnd?.irr), grossToNetIrr: r4(spread(v.group)) } : { grossToNetIrr: r4(spread(v.group)) }),
      feesAndExpenses: 'not split out: the gross to net bridge shows the total drag only',
    } : null,
  };
}

function investorsData(ctx: Ctx, scope: NetScope) {
  const s = investorStory(ctx, new Set(heldOutFundIds(ctx)), scope.heldOut);
  const list = cap(s.rows, 40);
  return {
    period: period(ctx),
    netExcludedByFilter: ctx.window.netExcluded,
    investors: list.shown.map((row) => ({
      investor: row.investor.label,
      type: row.type,
      funds: row.funds.length,
      commitment: usd(row.commitment), contributed: usd(row.contributed), nav: usd(row.nav), unfunded: usd(row.unfunded),
      netIrrRangeAcrossFunds: row.range?.map(r4) ?? null,
      pooledNet: n(row.investor),
      statements: row.dates.length > 1 ? 'mixed dates' : row.dates[0] ?? null,
      byFund: row.funds.map(({ group, latest, accountId }) => ({
        fund: group.label,
        net: n(group),
        heldOut: row.heldOut.has(accountId) || undefined,
        lastStatement: latest ? { periodEnd: latest.periodEnd, commitment: latest.commitment, contributedToDate: latest.contributedItd, distributedToDate: latest.distributedItd, nav: latest.closing, unfunded: latest.unfunded } : null,
      })),
    })),
    moreInvestors: list.more,
    sameFundDifferentNet: s.sameFund.slice(0, 8).map((f) => ({ vehicle: f.name, tiers: f.tiers.map((t) => ({ netIrr: t.irr, investors: t.investors })) })),
    statementFreshness: s.freshness.map((f) => ({ statementsTo: f.date ?? 'none loaded', vehicles: f.families })),
  };
}

function exploreData(book: Book, spec: AdhocSpec, base: Book) {
  const names = (values: string[], from: Array<{ id: string; name: string }>) => values.map((v) => from.find((x) => x.id === v)?.name || v);
  const pick = (mode: string, list: string[]) => (mode === 'all' ? 'all' : `${mode === 'only' ? 'only' : 'all except'}: ${list.join(', ') || 'none chosen'}`);
  const view = adhocRows(book, spec.groupBy);
  const list = cap(view.rows, 60);
  const shown = MEASURES.filter((m) => spec.measures.includes(m.key));
  const cell = (group: Group | undefined) => Object.fromEntries(shown.map((m) => {
    const metrics = m.basis === 'gross' ? group?.gross : group?.net;
    const v = metrics && metrics.legs ? metrics[m.metric] : null;
    return [m.label, m.metric === 'irr' || m.metric === 'moic' || m.metric === 'dpi' ? r4(v) : usd(v)];
  }));
  return {
    selection: {
      funds: pick(spec.funds.mode, names(spec.funds.values, base.funds)),
      deals: pick(spec.deals.mode, names(spec.deals.values, base.deals)),
      sectors: pick(spec.sectors.mode, spec.sectors.values),
      rows: GROUP_BY.find((x) => x.key === spec.groupBy)?.label,
      periods: [...STANDARD_PERIODS.filter((p) => spec.periods.includes(p.key)).map((p) => p.label), ...spec.custom.map((c) => c.label)],
      measures: shown.map((m) => m.label),
    },
    netLeftOut: book.windows[0]?.netExcluded ?? false,
    total: view.total.cells.map(({ ctx, group }) => ({ period: ctx.window.label, from: ctx.window.startDate ?? 'inception', to: ctx.window.endDate, ...cell(group) })),
    rows: list.shown.map((row) => ({ name: row.label, byPeriod: row.cells.map(({ ctx, group }) => ({ period: ctx.window.label, ...cell(group) })) })),
    moreRows: list.more,
  };
}

function incomeData(book: Book, data: IncomeData, basis: string | null, by: IncomeGroupBy = 'deal') {
  const s = incomeStory(book, data, basis, by);
  const label = (code: string | null) => s.bases.find((b) => b.code === code)?.label ?? code;
  const byBasis = (values: Record<string, number>) => Object.fromEntries(s.bases.map((b) => [b.label, usd(values[b.code] ?? 0)]));
  const list = cap(s.groups, 40);
  const one = INCOME_GROUP_BY.find((g) => g.key === s.groupBy)?.one ?? 'deal';
  return {
    period: { from: s.from ?? 'each book\'s first day', to: s.to },
    bases: s.bases.map((b) => b.label),
    shownOn: label(s.basis),
    comparedWith: label(s.other),
    groupedBy: one,
    coverage: {
      fundsKeepingBooks: s.fundsWithBooks,
      fundsOnPage: s.fundsMeasured,
      ...(s.unmatchedCount ? { leftOutNotOnAMeasuredPosition: byBasis(s.unmatched) } : {}),
    },
    total: { ...byBasis(s.totals), ...(s.diff != null ? { difference: usd(s.diff) } : {}) },
    totalByLine: Object.fromEntries(s.lines.filter((l) => Math.abs(l.byBasis[s.basis ?? ''] ?? 0) >= 0.5).map((l) => [l.label, usd(l.byBasis[s.basis ?? ''])])),
    rows: list.shown.map((g) => ({
      [one]: g.label,
      positions: g.holdings.length,
      onShownBasis: Object.fromEntries(Object.entries(g.byBasis[s.basis ?? ''] ?? {}).filter(([, v]) => Math.abs(v) >= 0.5).map(([k, v]) => [k, usd(v)])),
      total: byBasis(g.totals),
      ...(g.diff != null ? { difference: usd(g.diff), ...(Math.abs(g.diff) >= 0.5 ? { why: differsWhy(g, label(s.basis) ?? '', label(s.other) ?? '') } : {}) } : {}),
    })),
    moreRows: list.more,
  };
}

export interface BuildInput {
  book: Book | null;
  windowKey: string;
  /** The book measured without held-out families, for pooled net. Null until it loads, or when none is held out. */
  netBook?: Book | null;
  /** The deal open on Portfolio and the vehicle open on Funds. */
  dealId?: string | null;
  fundId?: string | null;
  adhoc: { book: Book | null; spec: AdhocSpec; stale: boolean };
  /** When the book was measured over fewer than every fund (read_surface reads one fund's family), what was measured. */
  scope?: string;
  /**
   * The scope picked on Overview (`scope=` in the URL) and the book measured over it. With no scope
   * the Overview is the firm's, read from `book`. With a scope whose book has not loaded, it is null.
   */
  overview?: { scope: string | null; book: Book | null };
  /**
   * Income by basis from the ledger, read over the same window (performanceIncome), and the basis the
   * rows are shown on (`basis=` in the URL), grouped by deal, fund or sector (`incomeBy=`). Null until it
   * loads; absent where it is not read.
   */
  income?: { data: IncomeData | null; basis: string | null; groupBy?: IncomeGroupBy; note?: string } | null;
}

/**
 * Every tab's payload. `scope` says what was measured when it is not the whole firm; each tab then
 * carries it as measuredOver, and the "firm" totals are that scope's.
 */
export function buildTabs(input: BuildInput): Record<TabKey, SurfaceTabPayload> {
  const { book } = input;
  const w = book?.windows.find((x) => x.key === input.windowKey) ?? book?.windows[0];
  const ctx = book && w ? contextFor(book, w) : null;
  const netWindow = input.netBook?.windows.find((x) => x.key === w?.key);
  const heldOut = ctx ? fundsStory(ctx, { ctx: null, heldOut: [] }).views.filter((v) => v.heldOut).map((v) => v.family.label) : [];
  const scope: NetScope = { ctx: input.netBook && netWindow ? contextFor(input.netBook, netWindow) : null, heldOut };
  const scoped = input.scope ? { measuredOver: input.scope } : {};
  const where = ctx ? resolveScope(ctx, input.overview?.scope ?? null) : null;
  const scopedBook = where && where.level !== 'firm' ? input.overview?.book ?? null : book;
  const scopedWindow = scopedBook?.windows.find((x) => x.key === w?.key) ?? scopedBook?.windows[0];
  const overviewCtx = where && where.level !== 'firm' ? (scopedBook && scopedWindow ? contextFor(scopedBook, scopedWindow) : null) : ctx;
  const overviewNet: NetScope = where && where.level !== 'firm' && overviewCtx
    ? { ctx: null, heldOut: fundsStory(overviewCtx, { ctx: null, heldOut: [] }).views.filter((v) => v.heldOut).map((v) => v.family.label) }
    : scope;
  const fundIdOk = ctx && input.fundId && (ctx.group('FUND', input.fundId) || ctx.group('FAMILY', input.fundId)) ? input.fundId : null;
  return {
    overview: {
      ...TAB_INFO.overview,
      howToRead: `${TERMS} scope says what the tab is measured over: the whole firm, one fund family, or one fund. For the firm there is no single return: byFamily gives the lowest and highest gross and net IRR of the families, and firmAggregate pools every fund only as a size of the money at work, not a return any investor earned. whereTheGainCameFrom then gives each family's gain and share of firm gain, with the deal that gave that family the most; gains add up, and each position sits in one vehicle, so the families add to the firm. For a family or a fund the figures are that scope's own, and each deal's share is of that scope's gain. A family whose net TVPI reads above 3x is held out of pooled net figures (netLeavesOut) until its contributions are checked; the family net IRR range leaves it out too. Gross runs to the As Of date and net to the last LP statement, so net above gross is usually a date difference, not a result. Coverage counts measured positions against every position of the funds. Marks down QTD counts positions whose market value at the quarter's end is below its value at the start of the quarter. Non-accruals and covenant headroom are not recorded on the platform yet.`,
      data: overviewCtx && where ? { ...scoped, ...overviewData(overviewCtx, overviewNet, where) } : null,
    },
    portfolio: {
      ...TAB_INFO.portfolio,
      howToRead: `${TERMS} scope is what the tab is measured over, the same pick as Overview (All funds, one fund family or one fund), so total ties to Overview's figures for that pick. Only deals, vehicles, sectors and securities with a measured position are listed; notMeasured lists deals on file in those funds whose positions had no money put in during the period, which are in no figure. A deal pools every measured position on its tranches, in every vehicle of the pick. A vehicle row pools that vehicle's positions in the deal; an instrument is one tranche in that vehicle. A tranche pools every vehicle that holds it, so its IRR is one number for the instrument; a vehicle's share of a tranche matches it when its IRR is within 5bps, and a mismatch means it bought in later or at a different price. shareOfTotalValue is the deal's value over the total's value. Deals are gross only: capital accounts are held by fund.`,
      data: overviewCtx && where ? { ...scoped, ...portfolioData(overviewCtx, where, input.dealId ?? null) } : null,
    },
    funds: {
      ...TAB_INFO.funds,
      howToRead: `${TERMS} A family is a fund and its parallel vehicles (feeders, sleeves, SMAs); its row pools every vehicle. Gross to net is net IRR less gross IRR over the same dates: where net stops at an earlier LP statement (netRunsTo), gross is measured to that date (grossIrrToNetEnd) and gross to net uses it, while grossIrr stays measured to the period end. Negative is the drag of fees, expenses and carry; positive means net is above gross over the same months, which fees cannot explain. Net basis is the date of the LP statements net runs to, or why there is no net. Flags: ${FLAGS} Reported net IRR is the fund's own FUND_NET_IRR attribute, in percent. With a vehicle chosen, share of fund gain is the deal's gain over the vehicle's, and weight is its value over the vehicle's.`,
      data: ctx ? { ...scoped, ...fundsData(ctx, scope, fundIdOk) } : null,
    },
    investors: {
      ...TAB_INFO.investors,
      howToRead: `${TERMS} An investor's net IRR range is the lowest and highest net IRR of its funds, not a pooled figure; pooledNet pools its accounts. Commitment, contributed, NAV and unfunded add up the last statement on or before the period end in each fund. Each quarterly statement's contributions and distributions are dated at its period end. A fund marked heldOut belongs to a family held out of pooled net figures.`,
      data: ctx ? { ...scoped, ...investorsData(ctx, scope) } : null,
    },
    income: {
      ...TAB_INFO.income,
      howToRead: `Amounts are dollars from the accounting ledger, not from cash flows and marks: each position's journal lines over the period summed by cause, the way Accounting's roll-forward groups them, income and gains positive. rows are grouped by groupedBy (deal, fund or sector, the Group by control; incomeBy= in the URL), each with its lines on the shownOn basis, its total on every basis, and difference, the shownOn basis less the comparedWith basis, with why it differs; total and totalByLine add up every row. A position on no deal is its own row when grouped by deal; a position whose issuer and deal carry no sector sits under "No sector on file". The basis decides when income is recognized, not what is earned: on GAAP a discount (OID, an origination fee, a purchase below par) is taken into cost and accretes into income month by month at the effective yield (the "OID and discount accretion" line), and GAAP also carries marks (change in unrealized); on Cash nothing accretes and there are no marks, so the same discount shows up as realized gain when principal is repaid or the loan is sold. Over a loan's whole life the two add to the same; in a period they differ by what has accreted and not yet been repaid, plus the marks. Returns on the other tabs (IRR, MOIC) come from cash flows and fair value, so they are the same on every basis. Only funds whose books Accounting keeps have figures here (coverage); a book read as of an earlier Known that is still being worked out adds nothing until it is. Lines booked on no position the page measures (book-level lines, facility borrowing costs) are left out and counted under coverage.`,
      data: book && input.income?.data ? { ...scoped, ...(input.income.note ? { note: input.income.note } : {}), ...incomeData(book, input.income.data, input.income.basis, input.income.groupBy) } : null,
    },
    explore: {
      ...TAB_INFO.explore,
      howToRead: `${TERMS} "Start + in" is the value at the start of the period plus money paid in during it, so it does not compare directly with paid in at inception. Include and exclude filters apply to positions. Capital accounts are held by fund, not by deal or sector, so a deal or sector filter leaves net figures out.${input.adhoc.stale ? ' The person has changed the selection but it is not measured yet; the figures are for the selection described.' : ''}`,
      data: book && input.adhoc.book ? { ...scoped, ...exploreData(input.adhoc.book, input.adhoc.spec, book) } : null,
    },
  };
}
