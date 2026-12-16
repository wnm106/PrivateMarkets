/**
 * What every tab of a fund's close tells the assistant, open or not (docs/SURFACE_TABS.md). Built
 * from the one load that feeds every tab (fundRecClose), with the dates the page reads at. The
 * page publishes it, and the server reader (packages/mcp-server/src/tools/surface-tools.ts) builds
 * the same tabs for a fund that is not on screen. No React here. Amounts are in dollars.
 */
import type { SurfaceCertification, SurfaceCertificationView, SurfaceTabPayload } from '@tapestrai/surface-sdk';
import { HEALTH_LABEL } from './format';
import type { FundRec, FundRecBoardView, FundRecClose, PackIntake, RecItem } from './types';

export type TabKey = 'close' | 'agent' | 'breaks' | 'pack' | 'stmt' | 'roll' | 'integrity' | 'fees' | 'positions' | 'val' | 'drift' | 'inputs';

/** The tabs in the order the page shows them. */
export const TABS: Array<[TabKey, string]> = [
  ['inputs', 'Rec inputs'],
  ['agent', 'Agent review'],
  ['breaks', 'Decision desk'],
  ['pack', 'NAV pack'],
  ['stmt', 'NAV statement'],
  ['positions', 'Positions vs administrator'],
  ['roll', 'Position roll-forward'],
  ['integrity', 'Statement integrity'],
  ['fees', 'Fees'],
  ['val', 'Marks and accruals'],
  ['drift', 'Period drift'],
  ['close', 'Certification'],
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
    label: 'Certification',
    purpose: 'Whether this period\'s NAV can be certified, who is accountable, and what a certifier reads first: the four sign-off points, each thing the standard asks for, and what was decided on the way (agent findings, adjustments, material items, queries, explained breaks).',
    howToRead: 'health and certifyBlock say whether the NAV can be certified now. points are the four sign-off points in order: Pack in and Agent review are done by the agent, Controller review and Certify by a person (owner names who, from the fund\'s controller and approver, or the role when the fund names none). A point\'s state is done, open (something to do), blocked (waiting on the administrator), waiting (an earlier point or the pack comes first) or ready (its act can be taken now: submit the review, or certify). gate.criteria lists what the standard asks: met false with blocks true holds certification; blocks false is shown for the certifier to note. gate.submitted is who submitted the review and when; certification needs it, and changing any decision afterwards takes it back. gate.twoPerson true means whoever submitted cannot certify. decided lists findings, adjustments, material items, queries and breaks with the decision and note; acceptedBelowMateriality is what was accepted in total against materiality. steps is the close calendar behind the points.',
  },
  agent: {
    label: 'Agent review',
    purpose: 'What the reconciling agent did before a person looked: what it raised beyond the checks (findings), the decision it suggests on each break and open item, the ties it looked behind and found sound, and its notes.',
    howToRead: 'reviewed false means the agent has not been over the period, so nothing was looked behind. findings are things no check or item carries (a stale mark, fee terms past a step-down) or the one cause behind several entries: each holds certification until a person decides it; state is open, waiting (queried) or resolved; suggested FIX means the cause is in our own load and the entries it covers are held until the load is fixed. suggestions are the agent\'s suggested decisions on breaks and items, with lane saying who has each now: needs (a person decides), confirm (below materiality, confirmed by a second source, safe to confirm with others), waiting (with the administrator). verified are ties the agent looked behind, with what it compared each with: nothing is asked of a person on these. The agent decides nothing and certifies nothing.',
  },
  pack: {
    label: 'NAV pack',
    purpose: 'The administrator\'s NAV pack, part by part: the NAV bridge, trial balance, financial statements, investors\' capital accounts, management fee, carry and waterfall, valuation support, calls and distributions, commitments, and FX. What is on file for the period, what each part is checked against, and where it stands.',
    howToRead: 'components lists the ten parts. status is Ties (on file and every check agrees), Breaks (a check disagrees), Open (a review item on it is undecided), Partial (on file but a figure or the notes are missing), Not on file (the fund\'s pack should hold it and it does not) or Not expected (the fund\'s terms do not call for it). required parts block certification when missing or breaking. Amounts are whole dollars. In the bridge, distributions and expenses are negative. In capital accounts, distributions are positive amounts taken off, and carry is negative for a limited partner and positive for the GP. FX rates are units of the base currency for one unit of the currency.',
  },
  breaks: {
    label: 'Decision desk',
    purpose: 'Everything on this period a person decides, by who has it now: what needs the controller, what can be confirmed in a batch as the agent suggested, and what waits on the administrator. The only place a decision is recorded. Also the verdict at materiality and reported NAV walked to proposed.',
    howToRead: 'verdict says whether the review can be submitted or the period certified. counts.needs, counts.confirm and counts.waiting are the lanes; counts.findings is agent findings not settled; counts.verified is ties the agent looked behind. Each entry has lane: needs (a person decides it), confirm (below materiality, the agent\'s suggestion confirmed by a second source, nothing moves in NAV), waiting (queried with the administrator), gap (a figure or document not on file: it does not hold certification) or done. kind is finding (raised by the agent), break, item, missing, gap or explained. An entry with group is explained by that finding and is worked under it; held true means the cause is in our own load, so it clears when the load is fixed and is not decided on its own. materiality.threshold is in dollars: the larger of $5,000 and bps basis points of reported NAV. Entries are ordered findings first, then by exposure, the dollars of NAV at stake. decision is what a person recorded (ACCEPT, ADJUST, QUERY on an item or finding; EXPLAIN on a break), null while open. suggestion is the agent\'s write-up (why) and the decision it suggests: it decides nothing until a person records it. bridge walks reported NAV through each material item\'s navEffect to proposed; breaks and held items are not in it. Amounts are dollars, or points for a mark.',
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
    purpose: 'Each position rolled forward from the prior period twice, built from the transactions on file and as the administrator presents it, with the difference in every column, and whether the roll-forward ties to the NAV statement.',
    howToRead: 'fromTransactions compares the two build-ups: ours is the opening value at the prior certification plus the period\'s transactions on the position by kind, whichever ledger loaded them; administrator is their roll-forward as presented; difference is ours less theirs, in dollars. state is Ties (every column within tolerance), Differs (furthestApart names the column), Ending not built (missing says which closing balance of ours is not on file; never a tie), No transactions (nothing of ours to compare: a gap, never a tie) or No administrator roll-forward. unexplained is what our transactions leave of our own book\'s ending value: a transaction never loaded. A transaction with column null is of a type the roll-forward does not know. flags on a position are what has been said about it. rows, total, statement and ties are the roll-forward the statement ties are run on: Ties, Break or Missing per line.',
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
    howToRead: 'admin is the administrator\'s mark and agent is the agent\'s; adminByHand or agentByHand true means that mark was entered by hand on Rec inputs because the file had none. effect is the NAV impact of the difference. flagged marks are outside tolerance. income compares expectedCash and expectedPik (each position\'s average par times its rate over the period by its day count, in dollars) with reportedCash and reportedPik from the statement of operations; difference is reported minus expected, and differencePct is that as a share of expected. A row\'s rate and index are decimals (0.1035 is 10.35%); indexFrom IMPLIED means no forward curve is on file and the index is the one the administrator\'s schedule implies. termsFrom says whose terms the rate came from: BOOK (our coupon), ADMINISTRATOR (the schedule\'s, because ours has none), SECURITY or CONTRACT. A row with a note and no expectedCash could not be worked out and is not in the total.',
  },
  drift: {
    label: 'Period drift',
    purpose: 'How each statement line moved since the prior period, and which large moves are explained.',
    howToRead: 'change is current minus prior. flagged lines moved more than the threshold; explained says why, when known.',
  },
  inputs: {
    label: 'Rec inputs',
    purpose: 'Sign-off point 1, Pack in: submitting the administrator\'s pack to start the review, how the review runs on the fund stand and the file each one processed (viewable and downloadable), whether everything the reconciliation reads is on file for the period, and filling in by hand a value the pack left out.',
    howToRead: 'A required input with ok false is a record to load or a pack to chase, not a break; the checks that need it cannot run, and the certifier sees it noted. readyForRec is true when none is missing. packIntake is the pack submitted on the page: startsWorkflow is the workflow a submitted pack starts (problem says why none can be), and runs are this fund\'s review runs, newest first, each with its status (QUEUED, RUNNING, WAITING for a person, SUCCEEDED, FAILED, CANCELLED) and where it stands in words. packIntake null means it has not been read yet. A readiness row\'s gaps are the values it still lacks that a person may enter by hand (record, attribute code, label, how to type it); its fills are values entered by hand (Manual Entry source), each with enteredBy, enteredAt (the Known it is visible from), validFrom (the As Of it is dated at, the period end), reason, and replacedBy: null while the entry is used, or the file\'s own value once the file supplied one, which the close then uses instead.',
  },
} satisfies Record<TabKey, Omit<SurfaceTabPayload, 'data'>>;

/** Every tab with data: null, for while the close is still loading. */
export function pendingRecTabs(): Record<string, SurfaceTabPayload> {
  return Object.fromEntries(Object.entries(REC_TAB_INFO).map(([key, tab]) => [key, { ...tab, data: null }]));
}

/** The rows a write-up rests on, as the assistant reads them: the row, what it shows and its figures. */
function evidenceData(rec: FundRec, id: string) {
  return (rec.evidence?.[id] ?? []).map((row) => ({
    row: row.label, kind: row.kind, says: row.says, onTab: row.tab ? TAB_LABEL[row.tab as TabKey] : null, found: row.found,
    figures: row.figures.map((figure) => ({ label: figure.label, value: figure.value, unit: figure.unit })),
  }));
}

/** The two roll-forwards, positions that differ first, each with the transactions ours is built from. */
function rollCompareData(rec: FundRec) {
  const compare = rec.rollCompare;
  if (!compare?.present) return { onFile: false, note: compare?.note ?? null };
  const keys = compare.columns.map((column) => column.key);
  const named = (values: Array<number | null>) => Object.fromEntries(keys.map((key, index) => [key, values[index]]));
  return {
    onFile: true, note: compare.note, counts: compare.counts, tolerance: compare.tolerance,
    columns: compare.columns.map((column) => ({ key: column.key, label: column.label })),
    positions: head(compare.rows, 60).map((row) => ({
      name: row.name, group: row.group, state: row.state,
      furthestApart: row.worst ? { column: row.worst.label, ours: row.worst.ours, administrator: row.worst.admin, difference: row.worst.difference } : null,
      missing: row.missing ?? null,
      ours: named(row.ours), administrator: named(row.admin), difference: named(row.diff),
      ourBookEnding: row.bookEnding, unexplained: row.unexplained, unrealizedFromBalances: row.unrealizedFromBalances,
      transactionCount: row.transactions.length, unmapped: row.unmapped,
      transactions: row.state === 'Ties' ? undefined : head(row.transactions, 30).map((txn) => ({ date: txn.date, name: txn.name, type: txn.type, column: txn.column, amount: txn.amount })),
      flags: (rec.rowFlags?.[`position:${row.id}`] ?? []).map((flag) => ({ kind: flag.kind, title: flag.title, state: flag.state })),
    })),
    total: { ours: named(compare.total.ours), administrator: named(compare.total.admin), difference: named(compare.total.diff) },
  };
}

/**
 * What each tab tells the assistant, built from the one load that feeds every tab,
 * so it sees all of them at once. Amounts are in dollars.
 */
export function recTabs(input: {
  close: FundRecClose;
  /** The certification in force for the period read, when it has been read (the page reads it; the server reader does not). */
  certification?: SurfaceCertification | null;
  view?: SurfaceCertificationView;
  reopened?: SurfaceCertification | null;
  /** What a submitted pack starts and how the fund's review runs stand. Null until it has been read. */
  intake?: PackIntake | null;
}): Record<string, SurfaceTabPayload> {
  const { close, certification = null, view = 'current', reopened = null } = input;
  const { rec, breaks, stages } = close;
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
        points: stages.map((stage) => ({ number: stage.number, label: stage.label, question: stage.question, who: stage.who, owner: stage.owner, due: stage.due, overdue: stage.overdue, state: stage.state, open: stage.open, detail: stage.detail, tabs: stage.tabs.map((key) => TAB_LABEL[key as TabKey]) })),
        gate: rec.gate,
        decided: [
          ...rec.findings.map((finding) => ({ kind: 'finding', what: finding.title, state: finding.state, decision: finding.decision, note: finding.note, amount: finding.amount })),
          ...rec.items.filter((row) => row.decision && (row.decision !== 'ACCEPT' || Math.abs(row.effect) >= breaks.materiality.threshold)).map((row) => ({ kind: 'item', what: row.title, state: row.decision === 'QUERY' ? 'waiting' : 'resolved', decision: row.decision, note: row.note, amount: row.effect })),
          ...rec.checks.filter((check) => check.result === 'Break').map((check) => ({ kind: 'break', what: check.label, state: check.explained && !check.explained.lapsed ? 'resolved' : 'open', decision: check.explained && !check.explained.lapsed ? 'EXPLAIN' : null, note: check.explained?.note ?? '', amount: check.difference })),
        ],
        acceptedBelowMateriality: (() => {
          const minor = rec.items.filter((row) => row.decision === 'ACCEPT' && Math.abs(row.effect) < breaks.materiality.threshold);
          return { count: minor.length, total: minor.reduce((total, row) => total + Math.abs(row.effect), 0), materiality: breaks.materiality.threshold };
        })(),
        steps: rec.steps.map((step) => ({ name: step.name, owner: step.owner, due: step.due, state: step.state, detail: step.detail, overdue: step.overdue })),
        itemsDecided: rec.itemsDecided, itemsOpen: undecided.length, openItems: head(undecided, 40).map(item),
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
    agent: {
      ...REC_TAB_INFO.agent,
      data: {
        period: rec.periodLabel, reviewed: rec.agentReviewed,
        lanes: { needs: breaks.counts.needs, confirm: breaks.counts.confirm, waiting: breaks.counts.waiting, verified: breaks.counts.verified, findingsOpen: breaks.counts.findings },
        findings: rec.findings.map((finding) => ({
          title: finding.title, why: finding.why, amount: finding.amount, material: finding.material, suggested: finding.suggested, suggestedNote: finding.suggestedNote,
          confidence: finding.confidence, state: finding.state, decision: finding.decision, note: finding.note, covers: finding.covers.length, coversOpen: finding.coversOpen.length,
          evidence: evidenceData(rec, finding.id),
        })),
        suggestions: head(breaks.entries.filter((entry) => entry.kind !== 'finding' && entry.kind !== 'explained' && entry.suggestion && entry.lane !== 'done'), 60)
          .map((entry) => ({ title: entry.title, kind: entry.kind, lane: entry.lane, held: Boolean(entry.held), underFinding: Boolean(entry.group), exposure: entry.exposure, suggests: entry.suggestion!.decision, confidence: entry.suggestion!.confidence, why: entry.suggestion!.why, evidence: evidenceData(rec, entry.decisionId ?? entry.id) })),
        verified: rec.checks.filter((check) => check.verified).map((check) => ({ check: check.label, a: check.a, b: check.b, comparedWith: check.verified!.why })),
        notes: rec.closeNotes?.notes ?? null, notesOutcome: rec.closeNotes?.outcome ?? null,
      },
    },
    breaks: {
      ...REC_TAB_INFO.breaks,
      data: {
        verdict: breaks.verdict, headline: breaks.headline, period: breaks.periodLabel, periodEnd: breaks.periodEnd, comparedWith: breaks.comparedWith, spanMonths: breaks.spanMonths,
        materiality: breaks.materiality, nav: breaks.nav, counts: breaks.counts, agentReviewed: breaks.agentReviewed, bridge: breaks.bridge,
        entries: head(breaks.entries, 60).map(({ id, ...entry }) => ({ ...entry, evidence: evidenceData(rec, entry.decisionId ?? id) })),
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
      data: {
        present: rec.roll.present, tied: rec.roll.tied, columns: rec.roll.columns, rows: head(rec.roll.rows, 120), total: rec.roll.total, statement: rec.roll.statement, ties: rec.roll.ties,
        fromTransactions: rollCompareData(rec),
      },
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
      data: {
        readyForRec: rec.readyForRec, readiness: rec.readiness,
        // Read once Pack in has been opened on the page, and by the assistant when it reads the page itself.
        packIntake: input.intake
          ? {
            startsWorkflow: input.intake.workflow?.name ?? null, problem: input.intake.problem, reviewUnderWay: input.intake.running,
            alsoStartsOnItsOwn: input.intake.triggers.map((trigger) => trigger.name),
            runs: input.intake.runs.map((run) => ({ started: run.startedAt, finished: run.finishedAt, pack: run.fileName, periodEnd: run.periodEnd, status: run.status, standing: run.standing, startedBy: run.startedBy })),
          }
          : null,
      },
    },
  });
}

export const BOARD_TAB_INFO = {
  label: 'Close work queue',
  purpose: 'Every fund in its monthly or quarterly close as a work queue: which funds are the signed-in person\'s (they are its controller or approver), where each stands at the four sign-off points, who has it now, what needs a person, what can be confirmed in a batch, what waits on the administrator and what the agent verified.',
  howToRead: 'One row per fund, for the period now closing. Funds a person has to act on come first (most NAV at stake first), then funds with the administrator, then the agent, then certified. mine true means the fund names the signed-in person as controller or approver; viewer is their sign-in and totals.mine counts their funds. points are the four sign-off points (Pack in, Agent review, Controller review, Certify) with state done, open, blocked (with the administrator), waiting or ready. heldBy says who has the close now: controller, approver, admin (the administrator), agent or none (certified). needsYou counts entries a person decides; toConfirm entries safe to confirm as the agent suggested; withAdmin entries queried or a pack not received; verifiedByAgent ties the agent looked behind. largestOpen is the biggest thing needing a person and atStake the dollars of NAV across all of them. next is the one thing to do now. agentReviewed false means nothing was looked behind yet. navProposed is the NAV with proposed adjustments, in dollars. gaps lists the inputs not on file.',
} as const;

/** The queue's story: every fund's close, the viewer's funds marked, what needs a person first. */
export function boardTabs(board: FundRecBoardView | null): Record<string, SurfaceTabPayload> {
  if (!board) return { board: { ...BOARD_TAB_INFO, data: null } };
  const viewer = board.viewer;
  const mine = (row: FundRecBoardView['funds'][number]) => Boolean(viewer) && [row.controller, row.approver].some((name) => name?.trim().toLowerCase() === viewer);
  return {
    board: {
      ...BOARD_TAB_INFO,
      data: {
        asOfDate: board.asOfDate,
        viewer,
        totals: { ...board.totals, mine: board.mine },
        funds: head(board.funds, 80).map((row) => ({
          fund: row.fundName, strategy: row.strategy, frequency: row.frequency, period: row.periodLabel, periodEnd: row.periodEnd,
          certifyBy: row.targetDate, daysToTarget: row.daysToTarget, health: HEALTH_LABEL[row.health] ?? row.health, healthNote: row.healthNote,
          atRisk: row.atRisk, priorOpen: row.priorOpen,
          mine: mine(row), controller: row.controller, approver: row.approver, secondPersonCertifies: row.twoPerson, submittedBy: row.submittedBy,
          heldBy: row.holder, next: row.action.label,
          needsYou: row.lanes.needs, toConfirm: row.lanes.confirm, withAdmin: row.lanes.waiting, verifiedByAgent: row.lanes.verified, findingsOpen: row.lanes.findings,
          agentReviewed: row.agentReviewed, largestOpen: row.top, atStake: row.atStake,
          breaks: row.breaks, missing: row.missing, itemsOpen: row.itemsOpen, itemsTotal: row.itemsTotal,
          navReported: row.navReported, navProposed: row.navProposed, navChangePct: row.navChangePct,
          points: (row.stages ?? []).map((stage) => ({ label: stage.label, state: stage.state, open: stage.open, detail: stage.detail, owner: stage.owner, due: stage.due })),
          readyForRec: row.readyForRec, gaps: row.gaps,
        })),
      },
    },
  };
}
