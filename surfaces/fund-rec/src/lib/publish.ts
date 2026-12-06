/**
 * What every tab of a fund's close tells the assistant, open or not (docs/SURFACE_TABS.md). Built
 * from the one load that feeds every tab (fundRecClose), with the dates the page reads at. The
 * page publishes it, and the server reader (packages/mcp-server/src/tools/surface-tools.ts) builds
 * the same tabs for a fund that is not on screen. No React here. Amounts are in dollars.
 */
import type { SurfaceCertification, SurfaceCertificationView, SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { RecInsight } from './data';
import { HEALTH_LABEL } from './format';
import type { FundRecBoardView, FundRecClose, RecItem } from './types';

export type TabKey = 'close' | 'breaks' | 'pack' | 'stmt' | 'roll' | 'cash' | 'integrity' | 'fees' | 'positions' | 'val' | 'drift' | 'inputs';

/** The tabs in the order the page shows them. */
export const TABS: Array<[TabKey, string]> = [
  ['close', 'Close status'],
  ['breaks', 'Breaks'],
  ['pack', 'NAV pack'],
  ['stmt', 'NAV statement'],
  ['positions', 'Positions vs administrator'],
  ['roll', 'Position roll-forward'],
  ['cash', 'Cash reconciliation'],
  ['integrity', 'Statement integrity'],
  ['fees', 'Fees'],
  ['val', 'Marks and accruals'],
  ['drift', 'Period drift'],
  ['inputs', 'Rec inputs'],
];

export const TAB_LABEL = Object.fromEntries(TABS) as Record<TabKey, string>;

const head = <T,>(rows: T[], limit: number) => rows.slice(0, limit);

/** Drops source references, which only the page's right-click uses (docs/SURFACE_TABS.md rule 7). */
export function withoutSources<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => withoutSources(item)) as unknown as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== 'sources' && !key.endsWith('Sources'))
        .map(([key, item]) => [key, withoutSources(item)]),
    ) as T;
  }
  return value;
}

/** The name, purpose and reading notes of each tab, published whether or not the close has loaded. */
export const REC_TAB_INFO = {
  close: {
    label: 'Close status',
    purpose: 'Where this period\'s NAV close stands: the steps to certify, who owns them, what blocks certification and which review items are still undecided.',
    howToRead: 'health and certifyBlock say whether the NAV can be certified now. stages are the six stages the page walks in order (inputs, NAV, positions, roll-forward, cash, sign-off): state is done, open (something to settle), blocked (an item is with the administrator), waiting (not on file yet) or ready (sign-off only); open counts what is left in the stage; current is the stage the page opens on. steps are the close steps in order. items are the review items from the fees, positions, marks and drift tabs; decision is null while undecided.',
  },
  pack: {
    label: 'NAV pack',
    purpose: 'The administrator\'s NAV pack, part by part: the NAV bridge, trial balance, financial statements, investors\' capital accounts, management fee, carry and waterfall, valuation support, calls and distributions, commitments, and FX. What is on file for the period, what each part is checked against, and where it stands.',
    howToRead: 'components lists the ten parts. status is Ties (on file and every check agrees), Breaks (a check disagrees), Open (a review item on it is undecided), Partial (on file but a figure or the notes are missing), Not on file (the fund\'s pack should hold it and it does not) or Not expected (the fund\'s terms do not call for it). required parts block certification when missing or breaking. Amounts are whole dollars. In the bridge, distributions and expenses are negative. In capital accounts, distributions are positive amounts taken off, and carry is negative for a limited partner and positive for the GP. FX rates are units of the base currency for one unit of the currency.',
  },
  breaks: {
    label: 'Breaks',
    purpose: 'Whether this period\'s NAV can be certified, and the work list that clears it: the verdict at materiality, every break and open item largest first with the agent\'s write-up and suggested decision, reported NAV walked to proposed, and the breaks already explained.',
    howToRead: 'verdict says whether the period can be certified. materiality.threshold is in dollars: the larger of $5,000 and bps basis points of reported NAV (fromFund false means the 5 bps default). Entries are ordered by exposure, the dollars of NAV at stake. material entries are at or above materiality; a break of a count or a share is always material. Each entry has the two figures it compares (reported and expected), the difference, navEffect (for an item, the change to NAV if our figure is used), the cause, action (the next step) and owner. kind is break, missing, item, gap or explained (a break a person explained, which no longer blocks certification). decision is what a person recorded (ACCEPT, ADJUST, QUERY on an item; EXPLAIN on a break), null while open, with their note. suggestion is the agent\'s write-up (why), the decision it suggests, the note it would be recorded with, its confidence and who made it: a suggestion decides nothing until a person records it. decisionId is the id a decision is recorded against (check:<id> for a break). counts.suggested is open entries with a suggestion waiting; counts.explained is breaks explained. nav.capital is contributions, distributions and other capital; nav.operations is the rest of the change, the performance, and operationsPct is that as a share of prior NAV. bridge walks reported NAV through each material item\'s navEffect to proposed; breaks are not in it. Amounts are dollars, or points for a mark. comparedWith is the date the period is compared with.',
  },
  stmt: {
    label: 'NAV statement',
    purpose: 'The administrator\'s NAV statements compared line by line with our own figures for the period.',
    howToRead: 'current is the fund administrator\'s figure, internal is ours, and variance is administrator minus internal where both are on file. Amounts are dollars, except lines whose unit is SHARES (a share count) or PER_SHARE (dollars a share). prior is the figure at the date the period is compared with.',
  },
  positions: {
    label: 'Positions vs administrator',
    purpose: 'Whether each position in our own book agrees with the administrator\'s schedule of investments at the period end, and which differences are still to decide.',
    howToRead: 'admin is the administrator\'s market value and ours is our book\'s, in dollars. difference is admin minus ours. result is Ties (within tolerance dollars), Break, Admin only (on the schedule, not in our book) or Ours only. present false means no administrator schedule is on file, so positions are compared in total only on the statements; bookOnFile false means our book has no values to compare. Each difference is a review item: effect is the NAV change if our value is used.',
  },
  roll: {
    label: 'Position roll-forward',
    purpose: 'Whether the position roll-forward from the prior period ties to the NAV statement.',
    howToRead: 'rows are positions and columns are the movements. ties compares each rolled-forward line with the statement: Ties, Break or Missing.',
  },
  cash: {
    label: 'Cash reconciliation',
    purpose: 'Whether the fund\'s cash flows agree with the bank: matched, proposed and open items and what is left unexplained.',
    howToRead: 'positionTotal is cash per our records and bankTotal is per the bank. residual is the unexplained difference. flows and transactions that are open have no match yet.',
  },
  integrity: {
    label: 'Statement integrity',
    purpose: 'Whether the statements tie to one another: each check compares two figures that must agree.',
    howToRead: 'result is Ties, Break or Missing. difference is a minus b. breaks counts the checks that do not tie.',
  },
  fees: {
    label: 'Fees',
    purpose: 'Whether the management and performance fees the administrator charged agree with our recalculation.',
    howToRead: 'admin is the administrator\'s fee and recalculated is ours. difference is the gap. mgmtFee.basis says what the rate is charged on: commitments, or average net or total assets over the months the statement covers (share). perfFee.basis WATERFALL follows the liquidation waterfall: profit over the hurdle, then catch-up and carry. INCOME is an incentive fee: profit is pre-incentive net investment income, the hurdle is the preferred return on opening net assets (nav), and carry is the recalculated fee.',
  },
  val: {
    label: 'Marks and accruals',
    purpose: 'Whether the administrator\'s valuation marks and accruals agree with our own, the effect of each difference on NAV, and whether the interest and PIK income in the statements is what the positions should have earned at their own terms.',
    howToRead: 'admin is the administrator\'s mark and agent is the agent\'s. effect is the NAV impact of the difference. flagged marks are outside tolerance. income compares expectedCash and expectedPik (each position\'s average par times its rate over the period by its day count, in dollars) with reportedCash and reportedPik from the statement of operations; difference is reported minus expected, and differencePct is that as a share of expected. A row\'s rate and index are decimals (0.1035 is 10.35%); indexFrom IMPLIED means no forward curve is on file and the index is the one the administrator\'s schedule implies. termsFrom says whose terms the rate came from: BOOK (our coupon), ADMINISTRATOR (the schedule\'s, because ours has none), SECURITY or CONTRACT. A row with a note and no expectedCash could not be worked out and is not in the total.',
  },
  drift: {
    label: 'Period drift',
    purpose: 'How each statement line moved since the prior period, and which large moves are explained.',
    howToRead: 'change is current minus prior. flagged lines moved more than the threshold; explained says why, when known.',
  },
  inputs: {
    label: 'Rec inputs',
    purpose: 'Whether everything the reconciliation needs is on file for the period.',
    howToRead: 'A required input with ok false blocks the reconciliation. readyForRec is true when none do.',
  },
} satisfies Record<TabKey, Omit<SurfaceTabPayload, 'data'>>;

/** Every tab with data: null, for while the close is still loading. */
export function pendingRecTabs(): Record<string, SurfaceTabPayload> {
  return Object.fromEntries(Object.entries(REC_TAB_INFO).map(([key, tab]) => [key, { ...tab, data: null }]));
}

/**
 * What each tab tells the assistant, built from the one load that feeds every tab,
 * so it sees all of them at once. Amounts are in dollars.
 */
export function recTabs(input: {
  close: FundRecClose;
  insights: RecInsight[] | null;
  /** The certification in force for the period read, when it has been read (the page reads it; the server reader does not). */
  certification?: SurfaceCertification | null;
  view?: SurfaceCertificationView;
  reopened?: SurfaceCertification | null;
}): Record<string, SurfaceTabPayload> {
  const { close, insights, certification = null, view = 'current', reopened = null } = input;
  const { rec, cash, breaks, stages } = close;
  const undecided = rec.items.filter((item) => item.decision == null);
  const item = (row: RecItem) => ({ title: row.title, tab: row.tab, administrator: row.admin, ours: row.ours, effect: row.effect, unit: row.unit, why: row.why, next: row.next ?? null, decision: row.decision, note: row.note });
  return withoutSources({
    close: {
      ...REC_TAB_INFO.close,
      data: {
        fund: rec.fundName, period: rec.periodLabel, periodEnd: rec.periodEnd, health: rec.health, healthNote: rec.healthNote,
        certified: rec.certified, canCertify: rec.canCertify, certifyBlock: rec.certifyBlock, targetDate: rec.targetDate, daysToTarget: rec.daysToTarget,
        navReported: rec.navReported, navProposed: rec.navProposed, navPrior: rec.navPrior, navChangePct: rec.navChangePct, netIrr: rec.netIrr,
        adjustments: rec.adjustments,
        current: stages.find((stage) => stage.key === close.current)?.label ?? null,
        stages: stages.map((stage) => ({ number: stage.number, label: stage.label, question: stage.question, state: stage.state, open: stage.open, detail: stage.detail, tabs: stage.tabs.map((key) => TAB_LABEL[key as TabKey]) })),
        stepsDone: rec.stepsDone, steps: rec.steps.map((step) => ({ name: step.name, owner: step.owner, due: step.due, state: step.state, detail: step.detail, overdue: step.overdue })),
        itemsDecided: rec.itemsDecided, itemsOpen: undecided.length, openItems: head(undecided, 40).map(item),
        insights: insights?.map((point) => point) ?? null,
        certification: certification
          ? {
            certifiedBy: certification.certifiedBy, certifiedAt: certification.certifiedAt,
            asOfDate: certification.asOfDate, knowledgeAt: certification.knowledgeAt, version: certification.version,
            showing: view === 'certified' ? 'what was certified, as known at knowledgeAt' : 'current data, not what was certified',
            priorPeriodReopenedSince: (certification.dependencies || []).filter((item) => Boolean(item.revokedAt)).map((item) => ({ periodEnd: item.periodEnd, version: item.version, reason: item.revokeReason })),
          }
          : null,
        reopened: reopened
          ? { version: reopened.version, asOfDate: reopened.asOfDate, reason: reopened.revokeReason, note: 'Reads the reopened version\'s As Of date as known now. A re-certification keeps that As Of date.' }
          : null,
        comparedWithPrior: rec.priorCertification
          ? { periodEnd: rec.priorCertification.periodEnd, version: rec.priorCertification.version, knowledgeAt: rec.priorCertification.knowledgeAt }
          : null,
      },
    },
    breaks: {
      ...REC_TAB_INFO.breaks,
      data: {
        verdict: breaks.verdict, headline: breaks.headline, period: breaks.periodLabel, periodEnd: breaks.periodEnd, comparedWith: breaks.comparedWith, spanMonths: breaks.spanMonths,
        materiality: breaks.materiality, nav: breaks.nav, counts: breaks.counts, bridge: breaks.bridge,
        entries: head(breaks.entries, 60).map(({ id: _id, ...entry }) => entry),
        tied: head(breaks.tied, 40),
        pack: breaks.pack,
      },
    },
    pack: {
      ...REC_TAB_INFO.pack,
      data: {
        period: rec.periodLabel,
        components: rec.pack.components.map(({ checks: _checks, items: _items, ...part }) => part),
        bridge: { opening: rec.pack.bridge.opening, steps: rec.pack.bridge.steps.map(({ sources: _sources, ...step }) => step), closing: rec.pack.bridge.closing, reported: rec.pack.bridge.reported, difference: rec.pack.bridge.difference },
        checks: rec.pack.checks.map((check) => ({ label: check.label, part: check.component, compared: check.compared, a: check.a, b: check.b, difference: check.difference, result: check.result })),
        trialBalance: rec.pack.trialBalance,
        capitalAccounts: rec.pack.capitalAccounts
          ? { investors: rec.pack.capitalAccounts.investors, totals: rec.pack.capitalAccounts.totals, accounts: head(rec.pack.capitalAccounts.rows, 50).map(({ id: _id, ...row }) => row) }
          : null,
        fees: rec.pack.fees,
        waterfall: rec.pack.waterfall,
        valuation: rec.pack.valuation
          ? { ...rec.pack.valuation, unsupported: head(rec.pack.valuation.unsupported, 25).map(({ id: _id, ...row }) => row), outside: head(rec.pack.valuation.outside, 25).map(({ id: _id, ...row }) => row) }
          : null,
        capitalActivity: rec.pack.capitalActivity
          ? { ...rec.pack.capitalActivity, pending: head(rec.pack.capitalActivity.pending, 20).map(({ id: _id, ...row }) => row) }
          : null,
        commitments: rec.pack.commitments,
        fx: rec.pack.fx,
      },
    },
    stmt: {
      ...REC_TAB_INFO.stmt,
      data: { period: rec.periodLabel, statements: rec.statements.map((statement) => ({ kind: statement.kind, title: statement.title, lines: head(statement.lines, 100) })) },
    },
    positions: {
      ...REC_TAB_INFO.positions,
      data: {
        period: rec.periodLabel, present: rec.holdings.present, bookOnFile: rec.holdings.bookOnFile, tolerance: rec.holdings.tolerance,
        note: rec.holdings.note, totals: rec.holdings.totals,
        differences: head(rec.holdings.rows.filter((row) => row.result !== 'Ties'), 60).map(({ id: _id, adminSources: _a, oursSources: _o, ...row }) => row),
        items: rec.items.filter((row) => row.tab === 'pos').map(item),
      },
    },
    roll: {
      ...REC_TAB_INFO.roll,
      data: { present: rec.roll.present, tied: rec.roll.tied, columns: rec.roll.columns, rows: head(rec.roll.rows, 120), total: rec.roll.total, statement: rec.roll.statement, ties: rec.roll.ties },
    },
    cash: {
      ...REC_TAB_INFO.cash,
      data: cash ? {
        summary: cash.summary,
        matches: head(cash.matches, 60),
        openFlows: head(cash.flows.filter((flow) => flow.status === 'OPEN'), 60),
        openTransactions: head(cash.transactions.filter((txn) => txn.status === 'OPEN'), 60),
        adjustments: cash.adjustments,
      } : null,
    },
    integrity: {
      ...REC_TAB_INFO.integrity,
      data: { breaks: rec.breaks, missing: rec.missing, checks: rec.checks },
    },
    fees: {
      ...REC_TAB_INFO.fees,
      data: { mgmtFee: rec.mgmtFee, perfFee: rec.perfFee, items: rec.items.filter((row) => row.tab === 'fees').map(item) },
    },
    val: {
      ...REC_TAB_INFO.val,
      data: {
        marks: head(rec.marks, 100),
        accruals: head(rec.accruals, 100),
        income: rec.income ? {
          expectedCash: rec.income.expectedCash, reportedCash: rec.income.reportedCash, difference: rec.income.cashDifference, differencePct: rec.income.cashDifferencePct,
          expectedPik: rec.income.expectedPik, reportedPik: rec.income.reportedPik, pikDifference: rec.income.pikDifference, pikDifferencePct: rec.income.pikDifferencePct,
          tolerancePct: rec.income.tolerancePct, impliedIndex: rec.income.impliedIndex, notWorkedOut: rec.income.incomplete, notInterestBearing: rec.income.notInterestBearing, assumptions: rec.income.assumptions,
          rows: head(rec.income.rows, 100).map((row) => ({
            name: row.name, averagePar: row.averagePar, kind: row.kind, rate: row.rate, pikRate: row.pikRate, index: row.index, indexFrom: row.indexFrom,
            dayCount: row.dayCount, expectedCash: row.expectedCash, expectedPik: row.expectedPik, termsFrom: row.termsFrom, note: row.note,
          })),
        } : null,
        items: rec.items.filter((row) => row.tab === 'val').map(item),
      },
    },
    drift: {
      ...REC_TAB_INFO.drift,
      data: { drift: head(rec.drift, 120), items: rec.items.filter((row) => row.tab === 'drift').map(item) },
    },
    inputs: {
      ...REC_TAB_INFO.inputs,
      data: { readyForRec: rec.readyForRec, readiness: rec.readiness },
    },
  });
}

export const BOARD_TAB_INFO = {
  label: 'Current closes',
  purpose: 'Where every fund stands in its monthly or quarterly close: its status, the six stages, breaks, items open and what is missing.',
  howToRead: 'One row per fund, for the period now closing, sorted at risk and blocked first. health is Certified, Blocked, Awaiting pack or In review. stages are the six stages in order with their state (done, open, blocked with the administrator, waiting for the pack, ready to certify). breaks counts statement checks that do not tie; itemsOpen counts review items still undecided; queries are items with the administrator. navProposed is the NAV with proposed adjustments, in dollars. gaps lists the inputs not on file.',
} as const;

/** The board's story: every fund's close, flags first. */
export function boardTabs(board: FundRecBoardView | null): Record<string, SurfaceTabPayload> {
  if (!board) return { board: { ...BOARD_TAB_INFO, data: null } };
  return {
    board: {
      ...BOARD_TAB_INFO,
      data: {
        asOfDate: board.asOfDate,
        totals: board.totals,
        funds: head(board.funds, 80).map((row) => ({
          fund: row.fundName, strategy: row.strategy, frequency: row.frequency, period: row.periodLabel, periodEnd: row.periodEnd,
          certifyBy: row.targetDate, daysToTarget: row.daysToTarget, health: HEALTH_LABEL[row.health] ?? row.health, healthNote: row.healthNote,
          atRisk: row.atRisk, priorOpen: row.priorOpen, breaks: row.breaks, missing: row.missing, itemsOpen: row.itemsOpen, itemsTotal: row.itemsTotal,
          queries: row.queries, navReported: row.navReported, navProposed: row.navProposed, navChangePct: row.navChangePct,
          stepsDone: row.stepsDone, stepsTotal: row.stepsTotal, nextStep: row.nextStep, nextDue: row.nextDue,
          stages: (row.stages ?? []).map((stage) => ({ label: stage.label, state: stage.state, open: stage.open, detail: stage.detail })),
          readyForRec: row.readyForRec, gaps: row.gaps,
        })),
      },
    },
  };
}
