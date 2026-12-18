/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Each tab's data is
 * built from the same book, groupings and series the tab draws, with the user's dates applied.
 */
import type { SurfaceTabPayload, SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { Book, Drift, Opportunities, Test, Vehicle } from './data';
import { COLLATERAL_VIEWS, COLLATERAL_VIEW_LABEL, byIndustry, byMaturityYear, byObligor, byRating, flagWords, holdingsInGroup, termSections, testGroups } from './view';
import { orderOpenFirst } from './view';
import { COMPARE_VIEW_LABEL, compareRows, type CompositionView } from './compare';
import { failCount, verdictLabel } from './format';
import { driftSeries, improvement, opportunityColumns } from './series';
import { COLLATERAL_TAB, DRIFT_TAB, HYPO_TAB, INDENTURE_TAB, KPI_TAB, LIABILITIES_TAB, MATRIX_TAB, MODEL_TAB, OPPORTUNITIES_TAB, OVERRIDES_TAB } from './tab-info';
import { overridesStory } from './overrides-view';
import type { OverridesData } from './overrides';
import { hypoStory, type HypoInput } from './hypo-view';
import { SET_KEYS, SET_LABEL, STATE_LABEL, reasonLabel, type CloModel } from './model';

export const TABS = ['model', 'indenture', 'collateral', 'kpis', 'matrix', 'drift', 'liabilities', 'opportunities', 'hypo', 'overrides'] as const;
export type TabKey = (typeof TABS)[number];

export const TAB_INFO: Record<TabKey, { label: string; purpose: string }> = {
  model: MODEL_TAB, indenture: INDENTURE_TAB, collateral: COLLATERAL_TAB, kpis: KPI_TAB, matrix: MATRIX_TAB,
  drift: DRIFT_TAB, liabilities: LIABILITIES_TAB, opportunities: OPPORTUNITIES_TAB, hypo: HYPO_TAB, overrides: OVERRIDES_TAB,
};

const UNITS = 'WARF is a Moody’s rating factor (lower is better). WAS is basis points over the benchmark (higher is better). WAL is years (lower is better). WARR is percent (higher is better). Coverage tests (OC, IC) and concentrations are percent. A test for a class covers every class ranked with or above it.';
const STATUS = 'Status is the compliance engine’s: PASS, HARD_BREACH (past its limit), SOFT_BREACH (warning), NO_DATA (a value it needs is missing). Cushion is value less limit for a minimum, limit less value for a maximum; negative is a breach.';

const r1 = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const kpiRow = (k: { label: string; value: number | null; limit: number | null; cushion: number | null; status: string }) => ({ measure: k.label, value: r1(k.value), limit: r1(k.limit), cushion: r1(k.cushion), status: k.status });

/** Breaches, then warnings, then tests with no data, then passes, each kept in the tab's order, so a cut list keeps the flags. */
const SEVERITY: Record<string, number> = { HARD_BREACH: 0, SOFT_BREACH: 1, NO_DATA: 2 };
const failingFirst = (tests: Test[]) => tests.map((t, i) => ({ t, i })).sort((a, b) => (SEVERITY[a.t.status] ?? 3) - (SEVERITY[b.t.status] ?? 3) || a.i - b.i).map((x) => x.t);

/** For a failing grouped test, the holdings in its group, as the test's drill-down lists them. */
function groupHoldings(v: Vehicle, t: Pick<Test, 'group' | 'status'>) {
  if (!t.group || t.status === 'PASS') return {};
  const list = [...holdingsInGroup(v, t.group)].sort((a, b) => b.par - a.par);
  return { holdings: list.slice(0, 12).map((h) => ({ loan: h.name, obligor: h.issuer, par: Math.round(h.par) })), holdingsTotal: list.length };
}

/** The Model tab's story, from the same cloModel answer the tab draws. */
function modelData(m: CloModel): Record<string, unknown> {
  const nameOf = (id: string) => m.securities.find((s) => s.securityId === id)?.name ?? id;
  return {
    clo: m.fundName, asOf: m.asOfDate, phase: m.phase, beforeClosing: m.beforeClosing, readOnly: m.readOnly,
    model: m.model ? { name: m.model.name, status: m.model.status, opened: m.model.opened } : null,
    comparedWith: m.baseline ? { baseline: m.baseline.label, knownAt: m.baseline.knownAt } : 'the model now',
    baselines: m.baselines.map((b) => ({ label: b.label, knownAt: b.knownAt })),
    warehouseFunds: m.warehouseFunds.map((w) => w.name),
    build: {
      modelPar: Math.round(m.totals.modelPar), cloTargetPar: m.totals.targetPar, filledPar: Math.round(m.totals.filledPar), remainingPar: Math.round(m.totals.remainingPar),
      progressPct: r1(m.totals.progressPct, 1), costDrift: Math.round(m.totals.costDrift), priceDrift: Math.round(m.totals.priceDrift),
      unplannedPar: Math.round(m.totals.unplannedPar), unsettledPar: Math.round(m.totals.unsettledPar),
      activeTargets: m.totals.activeTargets, droppedTargets: m.totals.droppedTargets, openTargets: m.totals.openTargets, unpricedRemaining: m.totals.unpriced,
    },
    portfolios: Object.fromEntries(SET_KEYS.map((s) => [SET_LABEL[s], {
      par: Math.round(m.sets[s].figures.par), positions: m.sets[s].figures.count, obligors: m.sets[s].figures.obligors,
      weightedPrice: r1(m.sets[s].figures.weightedPrice), weightedSpreadBps: r1(m.sets[s].figures.weightedSpreadBps, 0), parBuild: Math.round(m.sets[s].figures.parBuild),
      error: m.sets[s].error,
    }])),
    kpis: m.kpis.map((k) => ({ measure: `${k.metric}${k.rank != null ? ` rank ${k.rank}` : ''}`, test: k.ruleName, limit: r1(k.limit), model: r1(k.model), blended: r1(k.blended), filled: r1(k.filled), driftBetterIsPositive: r1(k.drift), status: k.status })),
    testsSlipping: m.tests.filter((t) => t.slipping).map((t) => ({ test: t.ruleName, group: t.group, model: r1(t.model?.value), blended: r1(t.blended?.value), limit: r1(t.blended?.limit ?? t.model?.limit) })),
    testsFailing: m.tests.filter((t) => !t.slipping && [t.model, t.blended].some((x) => x && x.status !== 'PASS' && x.status !== 'NO_DATA')).slice(0, 30)
      .map((t) => ({ test: t.ruleName, group: t.group, limit: r1(t.blended?.limit ?? t.model?.limit), model: r1(t.model?.value), modelStatus: t.model?.status ?? null, blended: r1(t.blended?.value), blendedStatus: t.blended?.status ?? null, filled: r1(t.filled?.value), filledStatus: t.filled?.status ?? null, filledInformational: t.filledInformational })),
    targets: m.rows.slice(0, 60).map((r) => ({
      security: nameOf(r.securityId), state: STATE_LABEL[r.state], targetPar: Math.round(r.targetPar), filledPar: Math.round(r.filledPar), remainingPar: Math.round(r.remainingPar),
      targetPrice: r.targetPrice, fillPrice: r1(r.fillPrice), todaysPrice: r.currentPrice, costDrift: r.costDrift, priceDrift: r.priceDrift, aboveMax: r.aboveMax,
      unsettledPar: Math.round(r.unsettledPar), lastChange: reasonLabel(r.reason),
    })),
    targetsListed: Math.min(60, m.rows.length), targetsTotal: m.rows.length,
    distribution: m.drift.map((d) => ({ split: d.dimension, buckets: d.buckets.map((b) => ({ bucket: b.label, modelPct: r1(b.modelPct, 1), blendedPct: r1(b.blendedPct, 1), filledPct: r1(b.filledPct, 1), driftPts: r1(b.driftPts, 1) })) })),
    errors: m.errors,
  };
}

/** The comparison's composition splits: each bucket's share of collateral par, per CLO, the open CLO first. */
function compositionAcross(vehicles: Vehicle[], view: CompositionView, cap = 40) {
  const rows = compareRows(vehicles, view);
  return {
    split: COMPARE_VIEW_LABEL[view],
    buckets: rows.slice(0, cap).map((r) => ({ bucket: r.label, sharePct: Object.fromEntries(vehicles.map((x, i) => [x.name, r1(r.cells[i]?.pct ?? 0, 1)])) })),
    bucketsListed: Math.min(cap, rows.length), bucketsTotal: rows.length,
    collateralPar: Object.fromEntries(vehicles.map((x) => [x.name, Math.round(x.collateral.par)])),
  };
}

export function buildTabs(input: {
  book: Book | null; vehicle: Vehicle | null;
  /** Every CLO, for the KPIs comparison. Null until that tab is first opened. */
  peers: Vehicle[] | null;
  drift: Drift | null; opportunities: Opportunities | null; opportunitiesOpened: boolean;
  /** The CLO's model portfolio (cloModel), read with the book when the CLO has one. */
  model?: CloModel | null;
  /** The Hypo tab: the CLO's kept hypos, the open one's trades and the pro forma scored for them. */
  hypo?: HypoInput;
  /** The Overrides tab: the attributes open to override and this CLO's overrides in force (cloOverrides). */
  overrides?: OverridesData | null;
}): Record<TabKey, SurfaceTabPayload> {
  const { book, vehicle: v, peers, drift, opportunities, opportunitiesOpened, model, hypo, overrides } = input;
  const ready = Boolean(book && v);
  const base = (key: TabKey, data: Record<string, unknown> | null, howToRead?: string): SurfaceTabPayload => ({ ...TAB_INFO[key], howToRead, data });
  const openClo = v ? { clo: v.name, asOf: book!.asOfDate } : {};

  return {
    model: base('model', !ready ? null : !v!.modelId ? { ...openClo, hasModel: false, note: 'This CLO has no model portfolio.' } : !model ? null : modelData(model),
      'Model: the active targets alone, at target par and target price, scored with the CLO’s booked holdings left out. Blended: what is filled plus the rest of each active target bought at today’s price (CURRENT_PRICE, else the offer price, else the target price). Filled: what is booked, the CLO fund’s positions and its warehouse fund’s. Every test is the compliance engine’s, scored on each portfolio at the As Of date. driftBetterIsPositive is Blended less Model, turned around for a maximum. slipping means a test passes in the Model but not in Blended. Before closing, coverage tests on Filled read a part-built book against the planned notes, so they are shown, not judged (filledInformational). costDrift is (fill price less target price) × filled par ÷ 100; priceDrift is (today’s price less target price) × remaining par ÷ 100; positive is over plan. Distribution figures are percent of each portfolio’s par; driftPts is Blended less Model in points. Reshaping (the Targets view) writes new target values from a date with a reason; a baseline reads the targets as known at its moment.'),

    indenture: base('indenture', !ready ? null : {
      ...openClo,
      terms: termSections(v!).map((s) => ({ section: s.section, terms: s.terms.filter((t) => t.value != null && t.value !== '').map((t) => ({ term: t.name, value: t.dataType === 'JSON' ? 'set' : t.value })) })),
      testCounts: v!.summary,
      tests: testGroups(v!).map((g) => ({ category: g.label, tests: failingFirst(g.tests).slice(0, 30).map((t) => ({ test: t.ruleName, group: t.group, value: r1(t.value), limit: r1(t.limit), cushion: r1(t.cushion), direction: t.direction, status: t.status, ...groupHoldings(v!, t) })) })),
    }, `${STATUS} A grouped test (industry, single obligor) lists its failing groups and its tightest passing one. A failing group lists the holdings in it, largest par first (holdingsTotal is how many there are). Limits come from the CLO’s own indenture terms or note triggers.`),

    collateral: base('collateral', !ready ? null : (() => {
      const industries = byIndustry(v!);
      const obligors = byObligor(v!);
      const units = new Map(v!.diversity.industries.map((i) => [i.industry, i.score]));
      return {
        ...openClo,
        views: COLLATERAL_VIEWS.map((k) => COLLATERAL_VIEW_LABEL[k]),
        totals: { ...v!.collateral, diversity: r1(v!.diversity.score, 1) },
        byIndustry: industries.slice(0, 40).map((b) => ({ industry: b.label, holdings: b.count, par: Math.round(b.par), pct: r1(b.pct, 1), diversity: r1(units.get(b.key) ?? null) })),
        industriesListed: Math.min(40, industries.length), industriesTotal: industries.length,
        byMoodysRating: byRating(v!).map((b) => ({ rating: b.label, holdings: b.count, par: Math.round(b.par), pct: r1(b.pct, 1) })),
        byMaturityYear: byMaturityYear(v!).map((b) => ({ year: b.label, holdings: b.count, par: Math.round(b.par), pct: r1(b.pct, 1) })),
        byObligor: obligors.slice(0, 40).map((b) => ({ obligor: b.label, holdings: b.count, par: Math.round(b.par), pctOfPerforming: r1(b.pct) })),
        obligorsListed: Math.min(40, obligors.length), obligorsTotal: obligors.length,
        holdings: v!.holdings.slice(0, 60).map((h) => ({ loan: h.name, obligor: h.issuer, obligorGroup: h.obligorGroup, industry: h.industry, par: Math.round(h.par), price: h.price, moodys: h.ratingMoodys, sp: h.ratingSp, moodysUsed: h.ratingMoodysUsed, spUsed: h.ratingSpUsed, factor: h.factor, spreadBps: h.spreadBps, maturity: h.maturity, flags: flagWords(h) })),
        holdingsListed: Math.min(60, v!.holdings.length), holdingsTotal: v!.holdings.length,
      };
    })(), 'The tab has a menu of five views: Holdings (every loan, with Loan, Obligor and Obligor group in separate columns), then Industry, Moody’s rating, Maturity and Obligor, each a split of the book in its own grid with a total row. Par is funded par in dollars. Shares are of collateral par, except obligors, which are of performing par (defaulted holdings left out). byObligor groups by obligor group, else the obligor, largest first. Industry diversity is the industry’s score in the Moody’s diversity table. The holdings list is the largest 60 by par. moodys and sp are the facility ratings as recorded; moodysUsed and spUsed are the ratings the tests use, worked out from the facility rating, else the corporate family rating or the other agency’s rating notched down, then one notch for a negative watch. factor is the Moody’s rating factor of the rating used.'),

    matrix: base('matrix', !ready ? null : {
      ...openClo,
      hasMatrix: Boolean(v!.matrix.grid), problem: v!.matrix.problem,
      pointInForce: v!.matrix.point,
      book: { warf: r1(v!.matrix.book.warf, 0), wasBps: r1(v!.matrix.book.was, 1), diversity: r1(v!.matrix.book.diversity, 1) },
      passingPoints: v!.matrix.passing, points: v!.matrix.cells.length,
      mostWarfRoom: v!.matrix.recommended,
      grid: v!.matrix.cells.map((c) => ({ diversity: c.diversity, spreadBps: c.spreadBps, maxWarf: c.maxWarf, passes: c.passes, warfRoom: r1(c.warfCushion, 0), spreadRoomBps: r1(c.wasCushion, 1), diversityRoom: r1(c.diversityCushion, 1), inForce: c.current })),
    }, 'Each point is a minimum diversity score (row), a minimum weighted average spread in bps (column) and the maximum WARF that goes with them (cell). A point passes when the book’s WARF is at or under the cell and its WAS and diversity are at or over the row and column. Room is how far inside each is; negative is a shortfall. The book’s measures are the compliance engine’s. Moving to a point (the Move to a point section) sets the CLO’s WARF, WAS and diversity limits from a date and needs a reason.'),

    kpis: base('kpis', !ready ? null : {
      ...openClo,
      measures: v!.kpis.map(kpiRow),
      acrossClos: peers ? orderOpenFirst(peers, v!.id).map((x) => ({ clo: x.name, ...(x.id === v!.id ? { thisClo: true } : {}), measures: x.kpis.map(kpiRow) })) : null,
      compositionAcrossClos: peers ? (['industry', 'rating', 'maturity', 'spread'] as const).map((k) => compositionAcross(orderOpenFirst(peers, v!.id), k)) : null,
      ...(peers ? {} : { acrossClosNote: 'The other CLOs are read when this tab is opened.' }),
    }, `${UNITS} ${STATUS} Every measure is the compliance engine’s, diversity included (the Moody’s diversity score against the indenture minimum). acrossClos lists the open CLO first (thisClo), shaded on screen, then the others. compositionAcrossClos is the same comparison by what each CLO holds, the Industry, Moody’s rating, Maturity and Spread views of the Across every CLO menu: each bucket’s funded par as a percent of that CLO’s collateral par, so a CLO’s buckets add to 100. Industry is largest first; rating is best first; maturity is by year; spread is in 50 bps bands, with fixed-rate loans (no spread) listed apart. A bucket a CLO does not hold reads 0. Lists are capped at 40 buckets.`),

    drift: base('drift', !ready || !drift ? null : {
      ...openClo,
      dates: drift.dates,
      series: driftSeries(drift).map((s) => ({ measure: s.label, changeBetterIsPositive: r1(improvement(s)), points: s.values.map((x, i) => ({ date: drift.points[i]?.date, value: r1(x?.value ?? null), limit: r1(x?.limit ?? null), status: x?.status ?? null })) })),
      collateral: drift.points.map((p) => ({ date: p.date, collateralPar: Math.round(p.collateralPar), defaultedPar: Math.round(p.defaultedPar), ratedNotesPar: Math.round(p.ratedNotesPar), cccPct: r1(p.cccPct), residualToEquity: Math.round(p.residualToEquity) })),
    }, `Each point is the CLO scored by the compliance engine as of that date (quarter ends, then the As Of date), as known at the Knowledge date. changeBetterIsPositive is the last value less the first, turned around for a maximum. ${UNITS}`),

    liabilities: base('liabilities', !ready ? null : {
      ...openClo,
      notes: v!.notes.map((n) => ({ class: n.cls, name: n.name, rank: n.rank, par: Math.round(n.par), originalPar: n.originalPar, sharePct: r1(n.sharePct, 1), attachmentPct: r1(n.attachmentPct, 1), spreadBps: n.spreadBps, couponPct: r1(n.couponPct), interestDue: Math.round(n.interestDue), deferredInterest: n.deferredInterest, sp: n.ratingSp, moodys: n.ratingMoodys, ocTrigger: n.ocTrigger, oc: r1(n.oc?.value), ocStatus: n.oc?.status ?? null, icTrigger: n.icTrigger, ic: r1(n.ic?.value), icStatus: n.ic?.status ?? null })),
      accounts: v!.accounts.map((a) => ({ account: a.name, type: a.type, balance: Math.round(a.balance) })),
      waterfall: {
        nextPayment: v!.nextPayment, interestCollections: Math.round(v!.waterfall.interestProceeds), paidToNotes: Math.round(v!.waterfall.paidToNotes),
        divertedToCures: Math.round(v!.waterfall.diverted), deferred: Math.round(v!.waterfall.deferred), shortfall: Math.round(v!.waterfall.shortfall),
        residualToEquity: Math.round(v!.waterfall.residualToEquity), equityCashYieldPct: r1(v!.waterfall.equityCashYieldPct), paydowns: v!.waterfall.paydowns,
        steps: v!.waterfall.steps.map((s) => ({ step: s.order, waterfall: s.waterfall, label: s.label, due: Math.round(s.due), paid: Math.round(s.paid), notPaid: Math.round(s.deferred + s.shortfall) })),
      },
    }, 'Amounts are dollars for one payment period. Attachment is the share of note par ranking below the class. The waterfall is the platform’s simplified CLO 2.0 priority of payments: it does not model the reinvestment OC test, the incentive fee, expense caps or reserve accounts. Coverage results are the compliance engine’s.'),

    opportunities: base('opportunities', !ready ? null : !opportunities ? (opportunitiesOpened ? null : { ...openClo, note: 'Offered loans are scored when this tab is opened; the figures are read then.' }) : {
      ...openClo,
      offered: opportunities.candidates, scored: opportunities.scored, ticketRule: opportunities.ticketRule, baseline: opportunities.baseline,
      ranked: opportunities.opportunities.slice(0, 30).map((o, i) => ({
        rank: i + 1, loan: o.name, obligor: o.issuer, industry: o.industry, newIndustry: o.newIndustry, moodys: o.ratingMoodys, spreadBps: o.spreadBps, offerPrice: o.offerPrice, ticket: o.ticket,
        approved: o.score?.approved ?? null, engine: o.score ? verdictLabel(o.score) : null, testsFailed: o.score ? failCount(o.score) : null, cures: o.score?.cures ?? null, newBreaches: o.score?.newBreaches ?? null, failingTestsWorse: o.score?.worsensFailing ?? null, compositionScore: r1(o.score?.compositionScore, 1),
        changes: opportunityColumns(v!).map((c) => { const m = c.pick(o); return m ? { measure: c.label, before: r1(m.before), after: r1(m.after) } : null; }).filter(Boolean),
      })),
    }, 'engine is the Engine column as the screen shows it: Approved, or N Fail(s), where testsFailed counts the tests the buy fails (newBreaches, passing tests put into breach, plus failingTestsWorse, failing tests made worse); any failed test blocks the buy. Ranked: buys the compliance engine approves first (no test pushed into breach or made worse while failing), then the most failing tests cured, then the composition score: each measure’s gain as a share of its cushion, each held to ±100, added up. A ranking is a proposal; buying goes through the allocation and pre-trade flow.'),

    hypo: base('hypo', !ready ? null : !hypo ? { ...openClo, note: 'The hypos are not loaded.' } : hypoStory(hypo),
      'A CLO can have several hypos, each kept by name and reopened as it was left (hypos lists them; open is the one on screen). Trades are typed as @Name and a signed par, with an optional price before or after it (@Name -2M at 99, @Name 99 -2M): positive buys, negative sells; max buys the most the compliance engine allows with the other trades in the package. Price is the quote typed, else the CLO’s own price, else the offer, else 100 (priceFrom). Cash is par at price: positive pays out for a buy, negative comes in from a sale. verdict is the engine’s: approved when no test is pushed into breach or made worse while failing; blocked otherwise. measures are the tracked tests before and after; gainBetterIsPositive is signed so positive is better. tests lists every test that moves or is not passing, in the screen’s order: new breach, then worse, then better (cured before improved), then unchanged (still failing first); within each, the whole-portfolio test before its groups (testsTotal is how many the engine scored); verdict per test is NEW_BREACH, DETERIORATES, CURED, IMPROVES or unchanged. industryAfter and ratingAfter are the biggest movers in share of collateral par. A trade with a problem is left out of the pro forma and says why. It is a what-if: nothing is booked. A kept hypo holds the trades as typed; its pro forma is scored again each time it is opened, at the dates then in force.'),

    overrides: base('overrides', !ready ? null : !overrides ? null : { ...openClo, ...overridesStory(v!, overrides) }, 'An override is the CLO manager’s own value for an issuer’s attribute (its Moody’s industry is open to manager discretion), for this CLO only. globalValue is what every other CLO reads and what this CLO read before; thisCloReads is what its tests, pro forma, concentration limits, diversity score and reports read from the start date. The Collateral and KPIs tabs, the Hypo and the Opportunities already show the manager’s value. parMoved is the funded par of this CLO’s holdings of the issuer, which move from one bucket to another. An override is kept as known: an earlier As Of or Knowledge date reads what stood then. The tab sets an override (issuer, value from the attribute’s list, a reason, a start date) and ends one from a date.'),
  };
}

/**
 * What the Outlook pane shows for a CLO (pane summary, docs/SURFACE_TABS.md), by tab, from the data
 * buildTabs publishes: the indenture tests, the collateral and the model portfolio's build.
 */
export const PANE: SurfacePaneSummary = {
  indenture: [
    { label: 'Tests', path: 'testCounts.tests', format: 'number' },
    { label: 'Hard breaches', path: 'testCounts.breaches', format: 'number' },
    { label: 'Warnings', path: 'testCounts.warnings', format: 'number' },
    { label: 'No data', path: 'testCounts.noData', format: 'number' },
    { label: 'Tightest test', path: 'testCounts.tightest.label' },
    { label: 'Its cushion', path: 'testCounts.tightest.cushionPct', format: 'percent' },
  ],
  collateral: [
    { label: 'Par', path: 'totals.par', format: 'amount' },
    { label: 'Defaulted par', path: 'totals.defaultedPar', format: 'amount' },
    { label: 'Holdings', path: 'totals.count', format: 'number' },
    { label: 'Obligors', path: 'totals.obligors', format: 'number' },
    { label: 'Weighted price', path: 'totals.weightedPrice', format: 'number' },
    { label: 'CCC share', path: 'totals.cccPct', format: 'percent' },
    { label: 'Largest obligor', path: 'totals.largestObligorPct', format: 'percent' },
    { label: 'Diversity score', path: 'totals.diversity', format: 'number' },
  ],
  model: [
    { label: 'Model status', path: 'model.status', format: 'label' },
    { label: 'Built', path: 'build.progressPct', format: 'percent' },
    { label: 'Target par', path: 'build.cloTargetPar', format: 'amount' },
    { label: 'Filled par', path: 'build.filledPar', format: 'amount' },
    { label: 'Remaining par', path: 'build.remainingPar', format: 'amount' },
    { label: 'Open targets', path: 'build.openTargets', format: 'number' },
  ],
};
