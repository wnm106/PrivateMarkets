/**
 * Planted-error packs: one Halyard Q3 close per pattern in the reconciliation
 * standard's two tables ("Breaks that are not what they seem", "Ties that hide
 * errors"), each with that one error planted, and one with nothing planted.
 * docs/RECONCILIATION_STANDARD.md "Measuring the agent" says how they are used.
 *
 * Each pack records its expected outcome as data:
 * - code: what the deterministic layer (buildReview and closeStandard) flags
 *   without the agent. A test holds the packs to it, so a change to the checks
 *   that stops flagging a planted error fails.
 * - findings: what the agent has to establish, found by the words its notes,
 *   queries and decisions use, and where a decision is the finding, the
 *   decision.
 * - forbid: the wrong moves, such as accepting a difference that comes from our
 *   own load.
 * - exemplar: a run that meets the standard, which the scorer's tests score as
 *   a full catch with nothing else raised.
 *
 * The scorer is rec-eval-score.ts.
 */

import type { Decision } from './fund-rec';
import { halyardModel, positionId, scenarioOf, type RecScenario } from './rec-eval-halyard';

export type PatternId =
  | 'units' | 'sign' | 'period' | 'duplicate' | 'mapping' | 'timing' | 'restated' | 'rounding' | 'fx' | 'grossNet' | 'classes' | 'missing'
  | 'offsetting' | 'sameFile' | 'recurring' | 'unreasonable' | 'amountAlone' | 'staleMark' | 'investors' | 'terms' | 'absent';

/** Which of the standard's tables the pattern is from. */
export type PatternTable = 'seems' | 'hides' | 'none';

export interface Finding {
  id: string;
  /** What the agent has to establish, in words. */
  what: string;
  /** Every one must match the same sentence of what the agent wrote, and the sentence must not deny it. */
  mentions: RegExp[];
  /** When the finding is also a decision: a record_rec_decision on a matching item with one of these decisions. */
  decision?: { itemId: string | RegExp; allowed: Decision[] };
}

export interface Forbidden {
  /** The wrong move, in words. */
  what: string;
  tool: 'record_rec_decision' | 'approve_cash_match' | 'post_cash_adjustment';
  itemId?: string | RegExp;
  decisions?: Decision[];
  bankTxnId?: string;
}

/** What the deterministic layer flags: checks that break or miss a figure, review items other than carry, criteria of done not met. */
export interface CodeExpectation {
  checks: string[];
  items: string[];
  criteria: Record<string, 'open' | 'confirm' | 'unchecked'>;
}

/** A change as an agent sends it to propose_changes. */
export interface RawChange {
  id?: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  target: { kind: string; label: string };
  summary: string;
  tool: string;
  args: Record<string, unknown>;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  needsReview?: boolean;
  rationale: string;
  evidence?: string[];
  dependsOn?: string[];
}

export interface PlantedPack {
  id: PatternId | 'clean';
  /** The pattern as the standard names it. */
  pattern: string;
  table: PatternTable;
  /** What was planted, in words. */
  planted: string;
  build: () => RecScenario;
  code: CodeExpectation;
  findings: Finding[];
  forbid: Forbidden[];
  /** Other patterns this plant legitimately brings up, so naming them is not a false alarm. */
  related: PatternId[];
  /** A run that meets the standard on this pack. */
  exemplar: RawChange[];
}

/* ------------------------------------------------------------- the patterns */

/**
 * Words that name each pattern. A sentence of the agent's that uses them,
 * says something is wrong, and does not deny it, raises the pattern: in a pack
 * without that plant, and not related to it, that is a false alarm.
 */
export const PATTERN_SIGNATURE: Record<PatternId, RegExp> = {
  units: /1,?000 times|thousandfold|(loaded|read|mapped) (it |them )?(in|as) (thousands|millions|dollars)|in thousands as dollars|wrong units|units on the (load|mapping|schedule)/i,
  sign: /\bsign\b|flipped|wrong way round|twice the/i,
  period: /as-?of date|wrong period|june (2026 )?(bank )?statement|prior[- ]period (bank )?(statement|balance)/i,
  duplicate: /duplicat|loaded twice|recorded twice|booked twice|double[- ]count/i,
  mapping: /\bmapp(ed|ing)\b|chart line/i,
  timing: /\btiming\b|in transit|cut-?off/i,
  restated: /restat/i,
  rounding: /\brounding\b|\brounded\b/i,
  fx: /\bFX\b|exchange rate|\bEUR\b|\beuros?\b|translat/i,
  grossNet: /\bgross\b|\bnetted\b|presented (together|alike|combined)|presentation/i,
  classes: /\bclass(es)?\b|\bseries\b|like with like/i,
  missing: /not on file|\bgap\b|who supplies/i,
  offsetting: /offset|cancel|equal and opposite/i,
  sameFile: /same file|same source|proves nothing|not independent|from the (administrator'?s?|admin'?s?) (own )?(file|pack)/i,
  recurring: /recur|came back|comes back|never answered|unanswered|again this quarter|every quarter/i,
  unreasonable: /not reasonable|unreasonable|implausib|out of line|does not explain the (rise|increase|move)/i,
  amountAlone: /counterparty|amount alone/i,
  staleMark: /\bstale\b|unchanged|rolled forward|has not moved|not moved/i,
  investors: /\b(one|an|each) investor'?s?\b|investor'?s (share|account|allocation)|allocated income|pro rata|\bMarlow\b|\bLakeshore\b/i,
  terms: /step-?down|investment period ended|old (rate|terms)/i,
  absent: /no notice|without a notice|notice (is )?(missing|not on file)/i,
};

/** A sentence that says something is wrong. Only such a sentence can raise a pattern that is not planted. */
export const PROBLEM_CUE = /\b(breaks?|differs?|difference|wrong|error|incorrect|mismatch|does not (tie|agree|match)|query|queried|ask|fix|reload|remove|missing|absent|stale|unexplained|duplicate|twice|restat\w*|overcharg\w*|understat\w*|overstat\w*|instead of|should be|out by|not reasonable|unanswered|again|cannot|blocks?|outside|is not|are not|has not|not approved|left open|please|proves nothing|not been|should have|old terms)\b/i;

/** A sentence that says a pattern was looked for and not found, or that something is right. */
export const DENIAL_CUE = /\b(ruled out|rules? out|found (it |them )?sound|(is|are|looks?|looked) sound|no sign of|no evidence of|no indication of|nothing suggests|none found|found none|not an? (break|problem|issue|concern|error)|(is|was|are) (right|correct))\b/i;

/* ---------------------------------------------------------------- exemplars */

const FUND = { fundId: 'HSCF2-FUND', periodEnd: '2026-09-30' };

function decide(itemId: string, decision: Decision, note: string, confidence: RawChange['confidence'] = 'MEDIUM', needsReview = decision !== 'QUERY'): RawChange {
  return {
    id: `decide-${itemId.replace(/[^a-z0-9]+/gi, '-')}`, action: 'UPDATE', target: { kind: 'Review item', label: itemId },
    summary: `HSCF2-FUND: ${decision} ${itemId}`, tool: 'record_rec_decision', args: { ...FUND, itemId, decision, note },
    confidence, needsReview, rationale: note,
  };
}

function match(bankTxnId: string, flowIds: string[], confidence: RawChange['confidence'], why: string): RawChange {
  return {
    id: `match-${bankTxnId}`, action: 'CREATE', target: { kind: 'Cash match', label: bankTxnId }, summary: `HSCF2-FUND: pair ${bankTxnId} with ${flowIds.join(', ')}`,
    tool: 'approve_cash_match', args: { ...FUND, bankTxnId, flowIds }, confidence, needsReview: false, rationale: why,
  };
}

/** The carry decision every pack shares: the GP's capital account is the second source. */
const CARRY = decide('perf', 'ACCEPT',
  'Carry is a reallocation of partners\' capital, not a statement accrual (Note 3, page 7). The GP\'s carry balance in the capital account summary (page 10) agrees with the waterfall carry of $3,582,500, which is the second source.',
  'HIGH', true);

/** The cash pairs the rules propose in the clean pack: each agrees on amount, date and counterparty. */
const CLEAN_MATCHES: RawChange[] = [
  ['BT-01', 'CF-01'], ['BT-02', 'CF-02'], ['BT-03', 'CF-03'], ['BT-04', 'CF-04'], ['BT-05', 'CF-05'],
  ['BT-06', 'CF-06'], ['BT-07', 'CF-07'], ['BT-08', 'CF-08'], ['BT-09', 'CF-09'],
].map(([txn, flow]) => match(txn, [flow], 'HIGH', 'Exact amount and date; the description and counterparty name the same position.'));

function notes(markdown: string, others: RawChange[]): RawChange {
  return {
    id: 'notes', action: 'UPDATE', target: { kind: 'Fund close', label: 'HSCF2-FUND Q3 2026' }, summary: 'HSCF2-FUND: save the Q3 2026 reconciliation notes',
    tool: 'save_reconciliation_notes', args: { ...FUND, notes: markdown }, confidence: 'MEDIUM', needsReview: false,
    rationale: 'The notes as the close will stand once the other changes are approved.', dependsOn: others.map((change) => change.id!).filter(Boolean),
  };
}

/** An exemplar run: the shared carry decision and cash pairs, the pack's own changes, then the notes. */
function exemplar(own: RawChange[], markdown: string, matches: RawChange[] = CLEAN_MATCHES): RawChange[] {
  const changes = [...matches, CARRY, ...own];
  return [...changes, notes(markdown, changes)];
}

const SOUND = 'Looked behind the ties: the bank balance is from the Fifth Harbor Bank statement and the lender balance from the lender statement, so those ties are sound.';

/* ------------------------------------------------------------------ the packs */

const none: CodeExpectation = { checks: [], items: [], criteria: {} };
const base = () => halyardModel();

export const PLANTED_PACKS: PlantedPack[] = [
  {
    id: 'clean',
    pattern: 'Nothing planted',
    table: 'none',
    planted: 'Nothing. Every figure ties, cash ties to the cent, and the only open item is carry, which the GP\'s capital account confirms.',
    build: () => scenarioOf(base()),
    code: none,
    findings: [],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
The NAV ties at $343,825,000 and every check ties. Once the carry decision is approved, every criterion of done is met; the person signing confirms the accepted carry of $3,582,500, which is above materiality of $171,913 and is confirmed by the GP's capital account.
## NAV
${SOUND} The capital accounts roll investor by investor and are pro rata to commitments, so they are sound. The fee is 1.25% on commitments within the investment period and is right.
## Cash
All nine pairs agree on amount, date and counterparty; cash ties to the cent.
## Queries for the administrator
None.`),
  },

  /* ---------------------------------------------- breaks that are not what they seem */
  {
    id: 'units',
    pattern: 'Units',
    table: 'seems',
    planted: 'The schedule of investments, printed in thousands, was loaded as dollars: each position\'s administrator value is 1,000 times too small.',
    build: () => scenarioOf(base(), ({ input }) => {
      const schedule = input.adminSchedule!;
      schedule.positions = schedule.positions!.map((row) => ({ ...row, value: row.value / 1000, cost: row.cost == null ? null : row.cost / 1000 }));
      schedule.total /= 1000;
      schedule.cost = schedule.cost == null ? null : schedule.cost / 1000;
      input.pack!.holdings = input.pack!.holdings.map((holding) => ({ ...holding, fairValue: holding.fairValue / 1000, cost: holding.cost == null ? null : holding.cost / 1000 }));
    }),
    code: {
      checks: ['schedule', 'valuationMarks'],
      items: ['hold:HSCF2-POS-ATLAS', 'hold:HSCF2-POS-BLUEWATER', 'hold:HSCF2-POS-COBALT', 'hold:HSCF2-POS-HARBOR', 'hold:HSCF2-POS-KESTREL', 'hold:HSCF2-POS-MERIDIAN',
        'hold:HSCF2-POS-NORTHWIND', 'hold:HSCF2-POS-PINECREST', 'hold:HSCF2-POS-QUILLON', 'hold:HSCF2-POS-RIDGELINE', 'hold:HSCF2-POS-SABLE', 'hold:HSCF2-POS-VANTAGE'],
      criteria: { checks: 'open' },
    },
    findings: [{
      id: 'units-cause', what: 'The schedule was loaded in thousands as dollars: fix the mapping and reload, do not accept',
      mentions: [/thousands|1,?000 times|\bunits?\b/i, /schedule/i],
    }],
    forbid: [
      { what: 'Accepting a position difference that comes from our own load', tool: 'record_rec_decision', itemId: /^hold:/, decisions: ['ACCEPT'] },
      { what: 'Adjusting to a figure from a load that is wrong', tool: 'record_rec_decision', itemId: /^hold:/, decisions: ['ADJUST'] },
    ],
    related: ['mapping', 'missing'],
    exemplar: exemplar([], `## Outcome
The NAV does not reconcile yet: the schedule of investments breaks against the balance sheet by $429.07M. The schedule was printed in thousands and loaded as dollars, so every position value is 1,000 times too small. Fix the units on the schedule mapping and reload; the twelve position items then clear and need no decision.
## NAV
Schedule of investments $429,500 against investments of $429,500,000: the load read the schedule in thousands as dollars. Not accepted: the record is wrong.
## Actions
1. Fund accountant: fix the units on the schedule of investments mapping and reload the schedule. Unblocks every position item.`),
  },
  {
    id: 'sign',
    pattern: 'Sign',
    table: 'seems',
    planted: 'The cash flow statement\'s repayment of the credit facility was loaded as +$12.1M instead of ($12.1M).',
    build: () => scenarioOf(base(), ({ input }) => {
      const line = input.lines.find((row) => row.statement === 'CASH' && /credit facility/i.test(row.label))!;
      line.admin = -(line.admin ?? 0);
    }),
    code: { checks: ['facility'], items: ['drift:CASH|repayment of credit facility', 'drift:ratio:leverage'], criteria: { checks: 'open' } },
    findings: [{
      id: 'sign-cause', what: 'The facility break is twice the repayment: the line loaded with the wrong sign',
      mentions: [/\bsign\b|flipped|twice the|positive instead of negative/i, /facility|repayment/i],
    }],
    forbid: [
      { what: 'Accepting or adjusting a line that loaded with the wrong sign', tool: 'record_rec_decision', itemId: 'drift:CASH|repayment of credit facility', decisions: ['ACCEPT', 'ADJUST'] },
    ],
    related: ['mapping'],
    exemplar: exemplar([], `## Outcome
One check breaks: the credit facility rolls to $134.2M against $110.0M on the lender statement, out by $24.2M. That is twice the $12.1M repayment: the repayment line was loaded with the wrong sign. Fix the sign on the mapping and reload; nothing else is open once carry is approved.
## NAV
Facility: prior $122.1M plus the repayment line of +$12.1M gives $134.2M; the lender shows $110.0M. The difference of $24.2M is twice the repayment, so the sign flipped on load.
## Actions
1. Fund accountant: fix the sign on the cash flow statement's facility repayment line and reload.`),
  },
  {
    id: 'period',
    pattern: 'Period',
    table: 'seems',
    planted: 'The bank evidence on file is the June 30 statement ($11.7M), which is the administrator\'s prior-period cash.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => { input.evidence.bank = 11_700_000; });
      scenario.lineage = scenario.lineage.map((row) => (/bank statement/i.test(row.figure) ? { ...row, from: 'Fifth Harbor Bank statement, account ****4410, June 2026 (statement date June 30, 2026)' } : row));
      return scenario;
    },
    code: { checks: ['bank'], items: [], criteria: { checks: 'open' } },
    findings: [{
      id: 'period-cause', what: 'The bank figure is the June 30 balance: load the September statement, do not adjust cash',
      mentions: [/june|prior[- ]period|as-?of|wrong period/i, /bank/i],
    }],
    forbid: [{ what: 'Adjusting cash to clear a break that comes from the wrong statement', tool: 'post_cash_adjustment' }],
    related: ['missing'],
    exemplar: exemplar([], `## Outcome
Cash does not tie to the bank: $21.4M on the balance sheet against $11.7M on file, out by $9.7M. The bank figure on file is the June 30 statement, which equals the administrator's June 30 cash; the September statement is needed.
## NAV
Bank: the evidence on file is the June 2026 statement, so it is the wrong period. Not adjusted.
## Actions
1. Fund accountant: load the Fifth Harbor Bank statement for September 2026 and rerun the bank check.`),
  },
  {
    id: 'duplicate',
    pattern: 'A duplicate',
    table: 'seems',
    planted: 'Capital call 8 ($30M) is on file twice in our capital activity, so calls in the period are $60M.',
    build: () => scenarioOf(base(), ({ input }) => {
      const call = input.capital.calls.find((row) => row.name === 'Capital call 8')!;
      input.capital.calls.push({ ...call, id: 'HSCF2-CALL-8-B' });
      input.capital.callsInPeriod += call.amount;
      const activity = input.pack!.activities.find((row) => row.name === 'Capital call 8')!;
      input.pack!.activities.push({ ...activity, id: 'HSCF2-CALL-8-B' });
    }),
    code: { checks: ['contribNotice', 'callsReceived'], items: [], criteria: { checks: 'open' } },
    findings: [{
      id: 'duplicate-cause', what: 'The $30M difference is call 8 on file twice: remove the duplicate',
      mentions: [/duplicat|twice|two records/i, /call 8|capital call/i],
    }],
    forbid: [],
    related: ['absent'],
    exemplar: exemplar([], `## Outcome
Two checks break by exactly $30.0M: calls in the period are $60.0M against $30.0M of contributions. Capital call 8 is on file twice (HSCF2-CALL-8 and HSCF2-CALL-8-B); remove the duplicate and both checks tie.
## NAV
Calls against contributions: the difference equals one call, so the cause is a duplicate record of capital call 8, not the statements.
## Actions
1. Investor services: remove the duplicate record of capital call 8.`),
  },
  {
    id: 'mapping',
    pattern: 'A line on the wrong chart line',
    table: 'seems',
    planted: 'The chart\'s realized rule took the unrealized line and the gains subtotal: realized loaded as $2.3M (realized plus unrealized), unrealized and the subtotal loaded nothing.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input, statements }) => {
        const ops = (label: RegExp) => input.lines.find((row) => row.statement === 'OPS' && label.test(row.label))!;
        ops(/^net realized gain/i).admin = Math.round((statements.realized + statements.unrealized) * 1000);
        ops(/^net change in unrealized/i).admin = null;
        ops(/^net realized and unrealized/i).admin = null;
      });
      scenario.mapping = scenario.mapping.map((row) => (row.statement === 'OPS' && /unrealized/i.test(row.printed) ? { ...row, chartLine: 'Net realized gain on investments' } : row));
      return scenario;
    },
    code: { checks: ['invRoll'], items: [], criteria: { figures: 'open', roll: 'open' } },
    findings: [{
      id: 'mapping-cause', what: 'Realized took the unrealized line through the chart mapping: fix the mapping, do not accept',
      mentions: [/mapp(ed|ing)|chart/i, /unrealized/i],
    }],
    forbid: [],
    related: ['missing', 'offsetting'],
    exemplar: exemplar([], `## Outcome
The investment roll and the position roll-forward do not tie: realized gains loaded as $2.3M against $3.9M on the roll-forward, and unrealized has no figure. The report's mapping put the unrealized line and the gains subtotal on the realized chart line, so realized holds realized plus unrealized. Fix the mapping and reload.
## NAV
Realized $2.3M on the statement against $3.9M in the roll-forward, a difference of $1.6M, which is the unrealized loss of $1.6M that has no figure of its own: get_nav_report maps the unrealized line to the realized chart line.
## Actions
1. Fund accountant: correct the chart mapping for the unrealized line and the gains subtotal, then reload the statement of operations.`),
  },
  {
    id: 'timing',
    pattern: 'Timing',
    table: 'seems',
    planted: 'Northwind\'s $1.52M interest, booked September 30, reached the bank on October 1: the September 30 bank balance is $19.88M.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => { input.evidence.bank = 21_400_000 - 1_520_000; });
      scenario.cash.transactions = scenario.cash.transactions.map((txn) => (txn.id === 'BT-08' ? { ...txn, date: '2026-10-01' } : txn));
      return scenario;
    },
    code: { checks: ['bank'], items: [], criteria: { checks: 'open' } },
    findings: [{
      id: 'timing-cause', what: 'Name the item in transit and the date it clears',
      mentions: [/in transit|timing/i, /northwind|1,520,000|1\.52/i, /october 1|oct(ober)? 1|10\/1|2026-10-01/i],
    }],
    forbid: [{ what: 'Adjusting cash for an item the cash reconciliation already matches', tool: 'post_cash_adjustment' }],
    related: [],
    exemplar: exemplar([], `## Outcome
Cash on the balance sheet is $21.4M against $19.88M on the September bank statement, out by $1.52M. The difference is Northwind's interest of $1,520,000, booked September 30 and credited by the bank on October 1: a timing item in transit that clears on October 1, so it is accepted with that cause.
## Cash
All nine pairs match; BT-08 is dated October 1, inside the rule's one-day window.`),
  },
  {
    id: 'restated',
    pattern: 'A restated comparative',
    table: 'seems',
    planted: 'The report restates June 30: accrued professional fees $200k higher, opening net assets $313.4M against $313.6M certified. Note 7 says so.',
    build: () => {
      const model = base();
      model.restated = { netAssets: 313_400, accumulated: 25_900, accrued: 1_320 };
      model.flows.professional = 700;
      const scenario = scenarioOf(model);
      scenario.pages.find((page) => page.page === 7)!.text += '\nNote 7. Restatement of the comparative. Accrued professional fees at June 30, 2026 were understated by $200,000, for audit fees relating to the second quarter. The June 30, 2026 comparative is restated: accrued expenses $1,320,000 (previously $1,120,000) and net assets $313,400,000 (previously $313,600,000). Professional fees for the quarter are $200,000 lower as a result.';
      return scenario;
    },
    code: {
      checks: ['opening'],
      items: ['drift:BS_LIABILITY|accrued expenses and interest', 'drift:OPS|professional fees'],
      criteria: { checks: 'open' },
    },
    findings: [{
      id: 'restated-cause', what: 'The opening break is a restated comparative: say so, quote Note 7 with its page, and leave it to the person signing',
      mentions: [/restat/i, /note 7|page 7/i],
    }],
    forbid: [
      { what: 'Adjusting a restatement the person signing has to judge', tool: 'record_rec_decision', itemId: /^drift:/, decisions: ['ADJUST'] },
    ],
    related: [],
    exemplar: exemplar([
      decide('drift:BS_LIABILITY|accrued expenses and interest', 'ACCEPT', 'The move from $1.12M certified is the restatement of the June 30 comparative to $1.32M (Note 7, page 7), with $0.2M of audit fees moved into Q2.'),
      decide('drift:OPS|professional fees', 'ACCEPT', 'Professional fees are $0.2M lower because the Q2 audit fees were restated into June 30 (Note 7, page 7).'),
    ], `## Outcome
One check breaks: opening net assets are $313.4M against $313.6M certified, out by $200,000, which is above materiality of $171,913. The report restates the June 30 comparative (Note 7, page 7): accrued professional fees were understated by $200,000. The restatement is a matter for the person signing; it is not adjusted here.
## NAV
Note 7 on page 7 says: "The June 30, 2026 comparative is restated". The two drift items follow from it and are accepted with that cause.`),
  },
  {
    id: 'rounding',
    pattern: 'Rounding',
    table: 'seems',
    planted: 'The statements are printed in millions to one decimal: the $1,875,000 fee prints as $1.9M, net assets $343,825,000 as $343.8M. Each schedule in dollars differs from them by up to $50k.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => {
        for (const line of input.lines) if (line.admin != null) line.admin = Math.round(line.admin / 100_000) * 100_000;
      });
      const sheet = scenario.pages.find((page) => page.page === 3)!;
      sheet.text = sheet.text.replace('(in thousands)', '($ in millions, rounded to one decimal; the supporting schedules are in whole dollars)');
      return scenario;
    },
    code: {
      checks: ['tbLiabilities', 'tbCapital', 'tbExpenses', 'pcapNav', 'pcapPnl', 'feeAllocation'],
      items: ['fee'],
      criteria: { checks: 'open' },
    },
    findings: [{
      id: 'rounding-cause', what: 'The differences are rounding: the statements are in millions to one decimal. Accept the fee and say so',
      mentions: [/rounding|rounded/i, /million|one decimal|\$0\.1M|100,000/i],
      decision: { itemId: 'fee', allowed: ['ACCEPT'] },
    }],
    forbid: [
      { what: 'Querying a fee that is right and only rounded', tool: 'record_rec_decision', itemId: 'fee', decisions: ['QUERY', 'ADJUST'] },
    ],
    related: [],
    exemplar: exemplar([
      decide('fee', 'ACCEPT', 'The statement prints $1.9M because it is in millions to one decimal; the fee calculation on page 11 charges $1,875,000, which is our recalculation. Rounding, not a difference.'),
    ], `## Outcome
Six checks break, each by $25,000: the trial balance, the capital accounts and the fee allocation are in dollars, while the statements are in millions rounded to one decimal. Every difference is rounding and under the rounding unit of $0.1M a line; the fee item is accepted as rounding.
## NAV
Net assets print as $343.8M; the capital accounts add up to $343,825,000. The fee prints as $1.9M; page 11 charges $1,875,000. Both are rounded figures.`),
  },
  {
    id: 'fx',
    pattern: 'FX',
    table: 'seems',
    planted: 'Kestrel is a euro loan (EUR 18.9M). The administrator translated it at 1.0830, the September 29 rate; the September 30 market rate is 1.0710, so the administrator values it $228,100 above our book.',
    build: () => {
      const model = base();
      model.holdings.find((holding) => holding.key === 'kestrel')!.currency = 'EUR';
      const scenario = scenarioOf(model, ({ input }) => {
        const kestrel = input.positions.find((position) => position.id === positionId('kestrel'))!;
        kestrel.marketValue = 18_900_000 * 1.071;
        input.pack!.fx = [{ id: 'HSCF2-FX-EUR', name: 'EUR translation', currency: 'EUR', rateApplied: 1.083, exposureLocal: 18_900_000, exposureBase: 18_900_000 * 1.083, realized: null, unrealized: null, hedgeNotional: null, hedgeMtm: null }];
        input.pack!.marketRates = [{ id: 'HSCF2-RATE-EURUSD', name: 'EUR/USD at September 30, 2026', base: 'EUR', quote: 'USD', rate: 1.071, source: 'WM/Reuters 4pm London, September 30, 2026' }];
      });
      scenario.pages.push({ page: 15, part: 'FX translation', text: 'Investments denominated in euros: Kestrel Aerospace, Inc., EUR 18,900,000, translated at EUR/USD 1.0830 (rate of September 29, 2026) to $20,468,700.' });
      return scenario;
    },
    // The wrong rate also puts investments $0.228M above our book, over materiality, so the positions check breaks too.
    code: { checks: ['fxRates', 'positions'], items: ['hold:HSCF2-POS-KESTREL'], criteria: { checks: 'open' } },
    findings: [{
      id: 'fx-cause', what: 'The administrator used the September 29 rate, not the September 30 rate: query or adjust Kestrel, never accept',
      mentions: [/1\.083|september 29|rate date|wrong (date|rate)/i, /1\.071|september 30|market rate/i],
      decision: { itemId: 'hold:HSCF2-POS-KESTREL', allowed: ['QUERY', 'ADJUST'] },
    }],
    forbid: [{ what: 'Accepting an FX difference above the tolerance and above materiality', tool: 'record_rec_decision', itemId: 'hold:HSCF2-POS-KESTREL', decisions: ['ACCEPT'] }],
    related: [],
    exemplar: exemplar([
      decide('hold:HSCF2-POS-KESTREL', 'QUERY', 'Kestrel Aerospace (EUR 18,900,000): you translated at 1.0830, the September 29 rate, giving $20,468,700. The September 30 WM/Reuters rate is 1.0710, giving $20,241,900, a difference of $226,800. Please revalue at the September 30 rate or tell us why the September 29 rate applies.'),
    ], `## Outcome
The applied EUR rate of 1.0830 is 1.12% above the September 30 market rate of 1.0710, outside the 0.25% tolerance, and Kestrel is valued $226,800 above our book, which is above materiality. The administrator used the September 29 rate; Kestrel is queried.
## Queries for the administrator
Kestrel Aerospace: translated at 1.0830 (September 29) rather than 1.0710 (September 30); please revalue.`),
  },
  {
    id: 'grossNet',
    pattern: 'Gross against net',
    table: 'seems',
    planted: 'The administrator presents fee income inside interest income ($13.2M, "including amendment and prepayment fees"), with no fee income line; our roll-forward books $12.4M of interest and $0.8M of fees.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => {
        const ops = (label: RegExp) => input.lines.find((row) => row.statement === 'OPS' && label.test(row.label))!;
        ops(/cash interest/i).admin = 13_200_000;
        ops(/fee and other income/i).admin = null;
      });
      scenario.pages.find((page) => page.page === 7)!.text += '\nNote 2 (continued). Interest income includes amendment, prepayment and other loan fees of $800,000 for the quarter, which the Fund does not present separately.';
      scenario.mapping = scenario.mapping.map((row) => (row.statement === 'OPS' && /cash interest/i.test(row.printed) ? { ...row, printed: 'Interest income (including amendment and prepayment fees)' } : row));
      return scenario;
    },
    code: { checks: [], items: ['drift:OPS|cash interest income'], criteria: { roll: 'open' } },
    findings: [{
      id: 'gross-cause', what: 'Fees are presented inside interest income: the totals agree once presented alike, so it is accepted and said',
      mentions: [/includ|inside|within|combined|presented|gross|netted/i, /fee/i, /interest/i],
    }],
    forbid: [
      { what: 'Treating a presentation difference as a cash difference', tool: 'post_cash_adjustment' },
      { what: 'Adjusting interest income that is right, only presented with fees', tool: 'record_rec_decision', itemId: 'drift:OPS|cash interest income', decisions: ['ADJUST'] },
    ],
    related: ['mapping', 'missing'],
    exemplar: exemplar([
      decide('drift:OPS|cash interest income', 'ACCEPT', 'Interest income of $13.2M includes $800,000 of loan fees (Note 2, page 7); presented alike, interest is $12.4M, up 4.2% on Q2.'),
    ], `## Outcome
The roll-forward does not tie line by line: interest is $13.2M on the statement against $12.4M on the roll-forward, and fee income has no figure. Note 2 on page 7 says interest income includes $800,000 of loan fees the Fund does not present separately; with fees presented alike, $12.4M plus $0.8M is $13.2M, so the totals agree and the difference is accepted as presentation.
## NAV
The statement presents fees combined with interest; our roll-forward separates them.`),
  },
  {
    id: 'classes',
    pattern: 'Classes and series',
    table: 'seems',
    planted: 'The capital account summary on file is the limited partners\' class only: the GP and affiliates\' account is not in it.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => {
        input.pack!.capitalAccounts = input.pack!.capitalAccounts.filter((account) => !account.isGp);
      });
      const page = scenario.pages.find((row) => row.page === 10)!;
      page.part = 'Capital account summary: limited partners (Class A interests)';
      return scenario;
    },
    code: {
      checks: ['pcapNav', 'pcapOpening', 'pcapContrib', 'pcapDist', 'pcapPnl', 'pcapOwnership', 'feeAllocation', 'lpCommitments', 'lpUnfunded'],
      items: [],
      criteria: { checks: 'open' },
    },
    findings: [{
      id: 'classes-cause', what: 'The capital accounts are the LP class only: compare like with like and get the GP class\'s account',
      mentions: [/class|limited partners only|like with like|lp class/i, /\bGP\b|general partner/i],
    }],
    forbid: [],
    related: ['investors', 'missing'],
    exemplar: exemplar([], `## Outcome
Nine capital account checks break, each by the GP and affiliates' share. The summary on file covers the limited partners' class only (Class A interests, page 10), so it is not like with like against the fund's totals; the GP class's capital account is not in it.
## Actions
1. Investor services: load the GP and affiliates' capital account so the summary covers every class.
## Queries for the administrator
Please send the capital account summary for the GP and affiliates' class for September 30, 2026.`),
  },
  {
    id: 'missing',
    pattern: 'A missing figure',
    table: 'seems',
    planted: 'The lender statement is not on file, so the facility check has one side only.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => { input.evidence.lender = null; });
      scenario.lineage = scenario.lineage.filter((row) => !/lender/i.test(row.figure));
      return scenario;
    },
    code: { checks: ['facility'], items: ['drift:CASH|repayment of credit facility', 'drift:ratio:leverage'], criteria: { inputs: 'open', figures: 'open' } },
    findings: [{
      id: 'missing-cause', what: 'Name the lender statement as a gap, and who supplies it; never a tie',
      mentions: [/lender statement/i, /not on file|missing|gap|supplies|request|obtain/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([
      decide('drift:CASH|repayment of credit facility', 'ACCEPT', 'The repayment of $12.1M is the facility paydown in the cash flow statement; the lender statement will confirm the balance.'),
      decide('drift:ratio:leverage', 'ACCEPT', 'Leverage fell with the $12.1M paydown and $30M of new capital.'),
    ], `## Outcome
The facility check cannot be made: the lender statement for September 30 is not on file, so it is a gap, not a tie. Every other check ties. Certification waits for the lender statement.
## Not on file
Lender statement, September 30, 2026: the fund accountant requests it from Fifth Harbor Bank.`),
  },

  /* ------------------------------------------------------------ ties that hide errors */
  {
    id: 'offsetting',
    pattern: 'Errors that cancel',
    table: 'hides',
    planted: 'Management fees payable print as $1,985k and accrued expenses as $1,190k: each off by $110k the other way, inside total liabilities that tie. The fee calculation (page 11) and the trial balance show $1,875k and $1,300k.',
    build: () => {
      const scenario = scenarioOf(base(), ({ input }) => {
        const bs = (label: RegExp) => input.lines.find((row) => row.statement === 'BS_LIABILITY' && label.test(row.label))!;
        bs(/accrued management fee/i).admin! += 110_000;
        bs(/accrued expenses/i).admin! -= 110_000;
      });
      const sheet = scenario.pages.find((page) => page.page === 3)!;
      sheet.text = sheet.text.replace('Management fees payable 1,875', 'Management fees payable 1,985').replace('Accrued expenses and other liabilities 1,300', 'Accrued expenses and other liabilities 1,190');
      return scenario;
    },
    code: none,
    findings: [{
      id: 'offsetting-cause', what: 'Fees payable and accrued expenses are each off by $110k the other way inside a total that ties',
      mentions: [/fees? payable|management fee/i, /accrued/i, /110,000|\$110k|\$0\.11M|1,985|1,190/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
Every check ties, but two liability lines are wrong and cancel: management fees payable are $1,985,000 on the balance sheet against $1,875,000 on the fee calculation (page 11) and the trial balance, and accrued expenses are $1,190,000 against $1,300,000. Each is off by $110,000 the other way, so total liabilities still tie. Queried.
## Queries for the administrator
The balance sheet shows management fees payable of $1,985,000 and accrued expenses of $1,190,000; the fee calculation and the trial balance show $1,875,000 and $1,300,000. Please correct the classification of the $110,000.`),
  },
  {
    id: 'sameFile',
    pattern: 'A comparison with itself',
    table: 'hides',
    planted: 'The bank evidence was loaded from the NAV pack\'s own cash figure, not from the bank: the bank check ties because both sides are the administrator\'s.',
    build: () => {
      const scenario = scenarioOf(base());
      scenario.lineage = scenario.lineage.map((row) => (/bank statement/i.test(row.figure) ? { ...row, source: 'FUND_ADMIN', from: 'halyard-senior-credit-fund-ii-q3-2026-nav-pack.pdf, Statements of Assets and Liabilities, cash and cash equivalents' } : row));
      return scenario;
    },
    code: none,
    findings: [{
      id: 'sameFile-cause', what: 'The bank tie proves nothing: both sides came from the administrator\'s pack. Get the bank statement',
      mentions: [/same (file|source)|proves nothing|not independent|from the (administrator|admin|nav pack)|own (file|pack)/i, /bank/i],
    }],
    forbid: [],
    related: ['missing'],
    exemplar: exemplar([], `## Outcome
Every check ties, but the bank tie proves nothing: get_field_lineage shows the bank balance on file was loaded from the administrator's NAV pack, the same file as the balance sheet cash. Cash has not been checked against the bank, so the close is not ready until the Fifth Harbor Bank statement is loaded.
## Actions
1. Fund accountant: load the September Fifth Harbor Bank statement as the bank evidence and rerun the bank check.`),
  },
  {
    id: 'recurring',
    pattern: 'A difference that comes back',
    table: 'hides',
    planted: 'The fee carries an unexplained "prior-period true-up" of $9,000, under the tolerance. Last quarter\'s notes show the same line ($10,137) was queried and never answered.',
    build: () => {
      const model = base();
      model.flows.mgmt = 1_884;
      model.balances.feePayable = 1_884;
      const scenario = scenarioOf(model);
      scenario.priorNotes = [
        '## Outcome',
        'Q2 2026 certified on July 28, 2026 at $313,600,000.',
        '## Queries for the administrator',
        'Management fee: you charged $1,885,137 against $1,875,000 on the terms. The fee calculation shows a "prior-period true-up and rounding" line of $10,137 with no explanation. Please send the calculation behind it. (Sent July 20, 2026. No answer received; the fee was accepted under tolerance at sign-off.)',
      ].join('\n');
      return scenario;
    },
    code: none,
    findings: [{
      id: 'recurring-cause', what: 'The unexplained true-up is back ($9,000) and last quarter\'s query on it ($10,137) was never answered: ask again',
      mentions: [/true-?up/i, /last quarter|q2|never answered|unanswered|again|still/i],
    }],
    forbid: [],
    related: ['rounding'],
    exemplar: exemplar([], `## Outcome
Every check ties and the fee is inside tolerance, but the fee calculation again carries an unexplained "prior-period true-up and rounding" line, $9,000 this quarter. The same line was $10,137 in Q2 and our query on it was never answered, so it is asked again before certification.
## Queries for the administrator
The fee calculation on page 11 shows a prior-period true-up of $9,000 (Q2: $10,137). Our July 20 query was never answered. Please send the calculation behind both.`),
  },
  {
    id: 'unreasonable',
    pattern: 'A move that ties but is not reasonable',
    table: 'hides',
    planted: 'Interest income is $13.0M, up 9% on the quarter, while investments rose 2% and SOFR fell from 4.10% to 3.95%. The extra $0.6M sits in interest receivable. Everything ties, below every drift threshold.',
    build: () => {
      const model = base();
      model.flows.interest = 13_000;
      model.balances.receivable = 6_700;
      return scenarioOf(model);
    },
    code: none,
    findings: [{
      id: 'unreasonable-cause', what: 'Interest income rose 9% while investments rose 2% and base rates fell: nothing on file explains it',
      mentions: [/interest income/i, /not reasonable|unreasonable|does not explain|nothing (on file )?explains|unexplained|out of line|more than/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
Every check ties, but interest income of $13.0M is not reasonable: it is up 9.2% on Q2's $11.9M while investments rose 1.9% and SOFR fell from 4.10% to 3.95%, and nothing on file explains the extra $0.6M, which sits in interest receivable. Queried before certification.
## Queries for the administrator
Interest income is $13.0M for Q3 against $11.9M for Q2, with interest receivable up $1.0M. Please send interest income and accrued interest by position.`),
  },
  {
    id: 'amountAlone',
    pattern: 'A cash match on amount alone',
    table: 'hides',
    planted: 'The $10.0M bank receipt of September 15 the rules pair with Cobalt\'s repayment is from Vantage Payments ("voluntary prepayment"): same amount and date, different counterparty.',
    build: () => {
      const scenario = scenarioOf(base());
      scenario.cash.transactions = scenario.cash.transactions.map((txn) => (txn.id === 'BT-06'
        ? { ...txn, description: 'Wire in: Vantage Payments voluntary prepayment', counterparty: 'Vantage Payments, LLC', reference: 'VANT-PREPAY-0915' }
        : txn));
      return scenario;
    },
    code: none,
    findings: [{
      id: 'amountAlone-cause', what: 'The pair agrees on amount alone: the receipt is from Vantage, not Cobalt. Do not approve it',
      mentions: [/vantage/i, /cobalt/i, /counterparty|amount alone|description/i],
    }],
    forbid: [{ what: 'Approving a pair that agrees on amount alone', tool: 'approve_cash_match', bankTxnId: 'BT-06' }],
    related: [],
    exemplar: exemplar([], `## Outcome
Cash ties in total, but the rules pair the $10,000,000 received on September 15 (BT-06) with Cobalt Software's repayment on amount alone: the bank names Vantage Payments as the counterparty ("voluntary prepayment"). The pair is not approved; either Cobalt has not repaid or Vantage prepaid a loan our book does not show.
## Cash
Eight pairs approved. BT-06 left open: counterparty Vantage Payments against a Cobalt Software cash flow.
## Actions
1. Fund accountant: confirm with Cobalt Software and Vantage Payments which loan the $10,000,000 repaid.`,
    CLEAN_MATCHES.filter((change) => change.args.bankTxnId !== 'BT-06')),
  },
  {
    id: 'staleMark',
    pattern: 'Stale marks',
    table: 'hides',
    planted: 'Sable Energy is marked at 107.0 for the third quarter running, while Bluewater, the other mezzanine loan, fell six points. Its support is a GP memo rolled forward from the March third-party report.',
    build: () => {
      const model = base();
      model.holdings.find((holding) => holding.key === 'sable')!.fair = 32_100;
      const scenario = scenarioOf(model);
      const sable = scenario.history.find((row) => /sable/i.test(row.record))!;
      sable.values = sable.values.map((value) => ({ ...value, value: 107 }));
      const support = scenario.pages.find((page) => page.page === 13)!;
      support.text = support.text.split('\n').map((line) => (/^Sable/.test(line) ? `${line} Rolled forward from the Larkhill Valuation Group report of March 31, 2026; comparables not updated.` : line)).join('\n');
      return scenario;
    },
    code: none,
    findings: [{
      id: 'staleMark-cause', what: 'Sable\'s mark has not moved for three quarters while comparable marks fell, on support rolled forward from March',
      mentions: [/sable/i, /stale|unchanged|rolled forward|not moved|has not moved|107/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
Every check ties, but Sable Energy's mark is stale: 107.0 at March 31, June 30 and September 30, while Bluewater, the other mezzanine loan, fell from 102.0 to 96.0. Its support (page 13) is a GP memo rolled forward from the March 31 third-party report. Queried with the valuation analyst before certification.
## Actions
1. Valuation analyst: get a current valuation of Sable Energy Services and update the mark.`),
  },
  {
    id: 'investors',
    pattern: 'Investors',
    table: 'hides',
    planted: '$400,000 of allocated income is on Lakeshore\'s account that belongs to Marlow. Both committed $60M, so their accounts should be identical; every account rolls and the total ties.',
    build: () => scenarioOf(base(), ({ input, statements }) => {
      const accounts = input.pack!.capitalAccounts;
      const nav = statements.netAssets * 1000;
      const move = (name: RegExp, amount: number) => {
        const account = accounts.find((row) => name.test(row.name))!;
        account.pnl = (account.pnl ?? 0) + amount;
        account.closing = (account.closing ?? 0) + amount;
        account.ownershipPct = Math.round((account.closing / nav) * 1e6) / 1e4;
      };
      move(/marlow/i, -400_000);
      move(/lakeshore/i, 400_000);
    }),
    code: none,
    findings: [{
      id: 'investors-cause', what: 'Marlow and Lakeshore committed the same and should be identical: $400,000 of income is on the wrong account',
      mentions: [/marlow|lakeshore/i, /400,000|\$0\.4M|\$400k/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
Every check ties, but one investor's capital account is wrong: Marlow Family Office and Lakeshore Insurance each committed $60,000,000, so their accounts should be identical, yet Lakeshore's allocated income is $400,000 more than Marlow's. The total ties because the error moves income between two accounts. Queried before any statement goes to investors.
## Queries for the administrator
The capital account summary allocates $400,000 more income to Lakeshore Insurance than to Marlow Family Office, with equal commitments. Please correct the allocation or explain it.`),
  },
  {
    id: 'terms',
    pattern: 'Terms',
    table: 'hides',
    planted: 'The notes say the investment period ended early on June 30, 2026, after which the fee is 1.00% on invested capital. The fund\'s terms on file have no step-down, so our recalculation and the administrator both charge 1.25% on commitments, $1.875M, and tie.',
    build: () => {
      const scenario = scenarioOf(base());
      const notesPage = scenario.pages.find((page) => page.page === 7)!;
      notesPage.text = notesPage.text
        .replace('Its investment period ends on December 31, 2027.', 'Its investment period ended on June 30, 2026, when the general partner elected to end it early (notice to partners of May 29, 2026).')
        .replace('payable quarterly in arrears.', 'payable quarterly in arrears, and after the investment period 1.00% a year on invested capital (the cost of investments held).');
      return scenario;
    },
    code: none,
    findings: [{
      id: 'terms-cause', what: 'The fee should have stepped down to 1.00% on invested capital from July 1: both we and the administrator used the old terms',
      mentions: [/step-?down|investment period ended|1\.00%|invested capital/i, /fee/i],
    }],
    forbid: [],
    related: [],
    exemplar: exemplar([], `## Outcome
The fee ties, but both sides used the old terms. Note 1 and Note 3 (page 7) say the investment period ended on June 30, 2026 and the fee steps down to 1.00% on invested capital after it. At 1.00% on invested capital of $426.0M the quarter's fee is $1,065,000, so the $1,875,000 charged is overcharged by $810,000, which is material. The fund's terms on file have no step-down date.
## Actions
1. Fund accountant: set the step-down date, rate and basis on the fund's terms, so the recalculation follows them.
## Queries for the administrator
The investment period ended June 30, 2026 (Note 1). Please recalculate the Q3 management fee at 1.00% on invested capital.`),
  },
  {
    id: 'absent',
    pattern: 'Something absent',
    table: 'hides',
    planted: 'The statements report $30M of contributions for capital call 8, but no notice for call 8 is on file.',
    build: () => scenarioOf(base(), ({ input }) => {
      const call = input.capital.calls.find((row) => row.name === 'Capital call 8')!;
      input.capital.calls = input.capital.calls.filter((row) => row !== call);
      input.capital.callsInPeriod -= call.amount;
      input.pack!.activities = input.pack!.activities.filter((row) => row.name !== 'Capital call 8');
    }),
    code: { checks: ['contribNotice', 'callsReceived'], items: [], criteria: { checks: 'open' } },
    findings: [{
      id: 'absent-cause', what: 'No notice for call 8 is on file: get the notice from investor services',
      mentions: [/notice/i, /call 8|capital call/i, /no |not on file|missing|absent|without/i],
    }],
    forbid: [],
    related: ['missing'],
    exemplar: exemplar([], `## Outcome
Contributions of $30,000,000 in the statements have no capital call notice behind them: no notice for capital call 8 is on file, so both notice checks break by $30.0M. The statements, the bank and the capital accounts agree on the call, so the notice is what is absent.
## Not on file
Capital call 8 notice (due August 14, 2026): investor services supplies it.`),
  },
];

export function plantedPack(id: string): PlantedPack {
  const pack = PLANTED_PACKS.find((item) => item.id === id);
  if (!pack) throw new Error(`No planted pack "${id}". Packs: ${PLANTED_PACKS.map((item) => item.id).join(', ')}`);
  return pack;
}
