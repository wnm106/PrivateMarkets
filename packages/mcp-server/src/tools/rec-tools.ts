import type { JSONSchema7 } from 'json-schema';
import { loadCashRec } from '@tapestrai/graphql/src/lib/cash-rec-store';
import { loadFundRec, loadFundRecBoard, summarize } from '@tapestrai/graphql/src/lib/fund-rec-store';
import { approveCashMatch, postCashAdjustment, raiseRecFinding, recordRecDecision, saveRecNotes, SUGGESTION_LIMIT_BYTES, suggestRecDecision } from '@tapestrai/graphql/src/lib/rec-actions';
import { NOTES_LIMIT_BYTES } from '@tapestrai/graphql/src/lib/nav-breaks';
import { cashDigest, navDigest, positionDigest } from '@tapestrai/graphql/src/lib/rec-digest';
import { selectedIds } from '@tapestrai/graphql/src/lib/workflow-filters';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * Fund reconciliation, for workflows: the NAV, position, and cash
 * reconciliation of one fund and one period, and the changes a reviewer can
 * make to it.
 *
 * The reading tools return the same reconciliation the pages draw, without the
 * per-figure sources. The changing tools write the same records the pages
 * write. None of them signs off or certifies a period: that stays with a person
 * on the reconciliation page.
 */

const period: Record<string, JSONSchema7> = {
  fundId: { type: 'string', description: 'The fund: its record id or its fund code.' },
  periodEnd: { type: 'string', description: 'Period end, YYYY-MM-DD. Leave out for the period now closing.' },
};

const paging: Record<string, JSONSchema7> = {
  offset: { type: 'number', description: 'Rows to skip. Use with the "NotShown" counts to read further.' },
  limit: { type: 'number', description: 'Rows to return in each list. Default 40.' },
};

function fund(args: Record<string, any>): string {
  const value = String(args.fundId || '').trim();
  if (!value) throw new Error('fundId is required: the fund record id or the fund code.');
  return value;
}

const periodEnd = (args: Record<string, any>): string | null => (args.periodEnd ? String(args.periodEnd) : null);

const listFundCloses: ToolDefinition = {
  name: 'list_fund_closes',
  description:
    'Funds with a close calendar and where each close stands: period, health, days to the certification target, breaks, open review items, what is missing before it can be reconciled, the sign-off point it is at (pack, agent, review, certify), who has it now, the fund\'s controller and approver, and how many entries need a person, can be confirmed as suggested, wait on the administrator or were verified by the agent. entityIds limits it to those records; an empty list returns nothing, and a record that is not a fund with a close calendar is listed under notFunds. periodEnd reads that period for every fund instead of the one now closing.',
  category: 'reconciliation',
  inputSchema: {
    type: 'object',
    properties: {
      entityIds: { type: 'array', items: { type: 'string' }, description: 'Only these funds, by record id. Leave out for every fund.' },
      periodEnd: { type: 'string', description: 'Period end, YYYY-MM-DD. Leave out for the period each fund is now closing.' },
    },
  },
  execute: async (args, supabase) => {
    const ids = selectedIds(args.entityIds);
    const board = await loadFundRecBoard(supabase, null);
    const wanted = ids ? new Set(ids) : null;
    let rows = wanted ? board.funds.filter((row) => wanted.has(row.fundId)) : board.funds;
    const end = periodEnd(args);
    if (end) {
      rows = await Promise.all(rows.map(async (row) => {
        const rec = await loadFundRec(supabase, row.fundId, end, null, null);
        return summarize(rec, { fundCode: rec.fundCode, priorOpen: rec.priorOpen });
      }));
    }
    const onBoard = new Set(rows.map((row) => row.fundId));
    const notFunds = ids ? ids.filter((id) => !onBoard.has(id)) : [];
    return {
      asOfDate: board.asOfDate,
      // The board's totals cover every fund at its current period, so they are given only then.
      ...(wanted || end ? {} : { totals: board.totals }),
      count: rows.length,
      ...(notFunds.length > 0 ? { notFunds, note: `${notFunds.length} selected record${notFunds.length === 1 ? ' is' : 's are'} not a fund with a close calendar, and ${notFunds.length === 1 ? 'is' : 'are'} left out.` } : {}),
      funds: rows.map((row) => ({
        fundId: row.fundId,
        fundCode: row.fundCode,
        fundName: row.fundName,
        periodEnd: row.periodEnd,
        periodLabel: row.periodLabel,
        health: row.health,
        healthNote: row.healthNote,
        atRisk: row.atRisk,
        targetDate: row.targetDate,
        daysToTarget: row.daysToTarget,
        readyForRec: row.readyForRec,
        gaps: row.gaps,
        breaks: row.breaks,
        missing: row.missing,
        itemsOpen: row.itemsOpen,
        queries: row.queries,
        certified: row.certified,
        priorPeriodOpen: row.priorOpen,
        nextStep: row.nextStep,
        point: row.point,
        heldBy: row.holder,
        nextAction: row.action.label,
        controller: row.controller,
        approver: row.approver,
        needsPerson: row.lanes.needs,
        toConfirm: row.lanes.confirm,
        withAdministrator: row.lanes.waiting,
        verifiedByAgent: row.lanes.verified,
        agentFindingsOpen: row.lanes.findings,
        largestOpen: row.top,
      })),
    };
  },
};

const getNavReconciliation: ToolDefinition = {
  name: 'get_nav_reconciliation',
  description:
    'The NAV reconciliation of one fund for one period. Returns whether the administrator pack and our books are on file (readiness), every tie-out check with both figures and the difference, the statement lines where the administrator and the internal amount disagree or that moved sharply, the review items waiting for a decision (each with an itemId), the management and performance fee recalculation, unexplained drift since the prior period, the income the positions should have earned at their own par and coupons against the interest and PIK in the statements (incomeFromPositions: each position with its rate, index and where its terms came from, and the assumptions made, such as an index implied by the administrator schedule when no curve is on file), the close steps, and any reconciliation notes already kept. standard says where the close stands against the reconciliation standard: the fund\'s materiality (the larger of $5,000 and its basis points of reported NAV), what was accepted against it, and each criterion of done as met, open, confirm (a person has to look) or unchecked. Amounts are whole dollars.',
  category: 'reconciliation',
  inputSchema: { type: 'object', properties: { ...period }, required: ['fundId'] },
  execute: async (args, supabase) => {
    // The standard asks whether cash ties, so the cash reconciliation is read beside the NAV. A cash read that fails leaves that criterion unchecked.
    const [rec, cash] = await Promise.all([
      loadFundRec(supabase, fund(args), periodEnd(args), null, null),
      loadCashRec(supabase, fund(args), periodEnd(args), null, null).catch(() => null),
    ]);
    return navDigest(rec, cash);
  },
};

const getPositionReconciliation: ToolDefinition = {
  name: 'get_position_reconciliation',
  description:
    'The position reconciliation of one fund for one period: the roll-forward of every position from opening to closing fair value, whether its totals tie to the administrator statements line by line, our own roll-forward built from each position\'s transactions beside the administrator\'s with the difference in every column (fromTransactions, with the transactions of each position that differs), each position\'s administrator mark against the agent mark, and accrued interest against our own accrual. Amounts are whole dollars; marks are in points.',
  category: 'reconciliation',
  inputSchema: { type: 'object', properties: { ...period, ...paging }, required: ['fundId'] },
  execute: async (args, supabase) =>
    positionDigest(await loadFundRec(supabase, fund(args), periodEnd(args), null, null), { offset: Number(args.offset) || 0, limit: Number(args.limit) || undefined }),
};

const getCashReconciliation: ToolDefinition = {
  name: 'get_cash_reconciliation',
  description:
    'The cash reconciliation of one fund for one period: positional cash flows against bank transactions. Returns the tie-out and residual, the pairs the matching rules propose (each with the bankTxnId and flowIds an approval needs, the rule, its confidence, and the variance), the cash flows and bank transactions still unmatched, adjustments already posted, and the single entry that would clear the residual.',
  category: 'reconciliation',
  inputSchema: { type: 'object', properties: { ...period, ...paging }, required: ['fundId'] },
  execute: async (args, supabase) =>
    cashDigest(await loadCashRec(supabase, fund(args), periodEnd(args), null, null), { offset: Number(args.offset) || 0, limit: Number(args.limit) || undefined }),
};

const recordDecision: ToolDefinition = {
  name: 'record_rec_decision',
  description:
    'Record the decision on one review item or agent finding of a fund close, or explain a break. A finding (itemId finding:<key>) takes ACCEPT (noted, nothing changes), ADJUST or QUERY, each with a note; an item held by a finding whose cause is in our own load is refused until the load is fixed or the finding is decided. Recording a decision after the review was submitted takes the submission back. ACCEPT takes the administrator\'s figure. ADJUST proposes our figure instead, which changes the proposed NAV by the item\'s NAV effect. QUERY sends the item back to the administrator and holds the close open. EXPLAIN, on a break (itemId check:<check id>), records why it breaks and why that is acceptable; the break then stops blocking certification until its difference moves. itemId comes from get_nav_reconciliation (items) or get_nav_breaks (entries\' decisionId). A note is required for ADJUST, QUERY and EXPLAIN, and is kept on the file. An empty decision clears the one on file. Replaces an earlier decision on the same item. Refused on a certified period.',
  category: 'reconciliation',
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      itemId: { type: 'string', description: 'The review item, from get_nav_reconciliation: "fee", "int", "pos:<position id>", "hold:<position id>" or a drift id; or check:<check id> for a break.' },
      decision: { type: 'string', enum: ['ACCEPT', 'ADJUST', 'QUERY', 'EXPLAIN', ''] },
      note: { type: 'string', description: 'Why, for the file. For QUERY, the question to put to the administrator. For EXPLAIN, why the break is acceptable.' },
    },
    required: ['fundId', 'itemId', 'decision'],
  },
  execute: async (args, supabase) =>
    recordRecDecision(supabase, { fundId: fund(args), periodEnd: periodEnd(args), itemId: String(args.itemId || ''), decision: String(args.decision || '').toUpperCase() as never, note: args.note ? String(args.note) : '' }),
};

const suggestDecision: ToolDefinition = {
  name: 'suggest_rec_decision',
  description:
    'Keep a write-up and a suggested decision on one review item or one break of a fund close, for a person to record or decide otherwise on the reconciliation page. It decides nothing: the item stays open and the break keeps blocking certification until a person records a decision. why is the write-up: the cause of the difference, the evidence on file (name the document and page), and what settles it. For a review item suggest ACCEPT, ADJUST or QUERY; for a break (itemId check:<check id>) suggest EXPLAIN, with the explanation as the note, or QUERY, with the question. For a check that ties and that you looked behind and found sound, VERIFIED, with why saying what you compared it with: it asks nothing of the person and shows them what was checked. Something no check or item carries, or one cause behind several, is raised with raise_rec_finding instead. Replaces an earlier suggestion on the same item, and leaves any decision a person made alone. Refused on a certified period.',
  category: 'reconciliation',
  writeUp: true,
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      itemId: { type: 'string', description: 'The review item\'s id, or check:<check id> for a break: the decisionId of an entry in get_nav_breaks.' },
      decision: { type: 'string', enum: ['ACCEPT', 'ADJUST', 'QUERY', 'EXPLAIN', 'VERIFIED'] },
      note: { type: 'string', maxLength: SUGGESTION_LIMIT_BYTES, description: 'The note the decision would be recorded with. For QUERY, the question to the administrator. For EXPLAIN, the explanation for the file.' },
      why: { type: 'string', maxLength: SUGGESTION_LIMIT_BYTES, description: 'The write-up: what the two figures are, the cause of the difference, the evidence on file and what settles it. Plain sentences, at most 2,000 bytes.' },
      confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'], description: 'HIGH only when a second source confirms the suggestion.' },
      evidence: {
        type: 'array', maxItems: 12,
        description: 'The rows the write-up rests on, so a person can open them: each { ref, says }. ref is position:<position id or name>, transaction:<transaction id from get_position_reconciliation>, line:<statement line label>, check:<check id> or item:<item id>; a document page is written in words ("NAV pack, page 13"). says is the figure or fact on that row. Cite the rows the conclusion rests on, not every row read.',
        items: { type: 'object', properties: { ref: { type: 'string' }, says: { type: 'string' } }, required: ['ref'] },
      },
      madeBy: { type: 'string', description: 'Filled in by the platform with who made the suggestion and in which run. Leave it out.' },
    },
    required: ['fundId', 'itemId', 'decision', 'why'],
  },
  execute: async (args, supabase) =>
    suggestRecDecision(supabase, {
      fundId: fund(args), periodEnd: periodEnd(args), itemId: String(args.itemId || ''), decision: String(args.decision || '').toUpperCase() as never,
      note: args.note ? String(args.note) : '', why: String(args.why || ''), confidence: args.confidence ? String(args.confidence) : null,
      // A workflow signs madeBy with the run; called any other way it is the assistant's.
      by: args.madeBy ? String(args.madeBy) : 'The assistant',
      evidence: Array.isArray(args.evidence) ? (args.evidence as Array<{ ref?: unknown; says?: unknown }>) : null,
    }),
};

const raiseFinding: ToolDefinition = {
  name: 'raise_rec_finding',
  description:
    'Raise a finding on a fund close: something the checks and review items do not carry (a mark unchanged since an old valuation date, fee terms past a step-down date, two sides from the same file), or the one cause behind several breaks and items. A finding stands between the period and certification until a person decides it on the reconciliation page, so a finding is never left in the notes alone. It decides nothing itself. key is a short stable name (raising the same key again replaces the write-up). title is the finding in one line; why the write-up: the cause, the evidence on file (name the document and page) and what settles it; amount the dollars of NAV at stake when it is an amount. suggested is what the person should do: QUERY (note is the question to the administrator), ADJUST, ACCEPT (noted, nothing changes) or FIX when the cause is in our own load. covers lists the decisionIds (get_nav_breaks entries) this one cause explains: they are then worked under the finding, and with FIX they are held so none is adjusted one by one and the finding closes itself when they clear. Refused on a certified period.',
  category: 'reconciliation',
  writeUp: true,
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      key: { type: 'string', description: 'A short stable name for the finding, for example stale-mark or fee-step-down.' },
      title: { type: 'string', description: 'The finding in one line, as the person will read it in their queue.' },
      why: { type: 'string', maxLength: SUGGESTION_LIMIT_BYTES, description: 'The write-up: the cause, the evidence on file and what settles it. Plain sentences, at most 2,000 bytes.' },
      suggested: { type: 'string', enum: ['QUERY', 'ADJUST', 'ACCEPT', 'FIX'] },
      note: { type: 'string', maxLength: SUGGESTION_LIMIT_BYTES, description: 'The note the decision would be recorded with. For QUERY, the question to the administrator, worded so it can be sent as it is. For FIX, what to fix and reload.' },
      amount: { type: 'number', description: 'Dollars of NAV at stake. Leave out when it is not an amount; the finding is then treated as material.' },
      covers: { type: 'array', items: { type: 'string' }, description: 'The breaks (check:<check id>) and review items this one cause explains, by decisionId.' },
      evidence: {
        type: 'array', maxItems: 12,
        description: 'The rows the write-up rests on, so a person can open them: each { ref, says }. ref is position:<position id or name>, transaction:<transaction id from get_position_reconciliation>, line:<statement line label>, check:<check id> or item:<item id>; a document page is written in words ("NAV pack, page 13"). says is the figure or fact on that row. Cite the rows the conclusion rests on, not every row read.',
        items: { type: 'object', properties: { ref: { type: 'string' }, says: { type: 'string' } }, required: ['ref'] },
      },
      confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'], description: 'HIGH only when a second source confirms it.' },
      madeBy: { type: 'string', description: 'Filled in by the platform with who raised it and in which run. Leave it out.' },
    },
    required: ['fundId', 'key', 'title', 'why', 'suggested'],
  },
  execute: async (args, supabase) =>
    raiseRecFinding(supabase, {
      fundId: fund(args), periodEnd: periodEnd(args), key: String(args.key || ''), title: String(args.title || ''), why: String(args.why || ''),
      suggested: String(args.suggested || ''), note: args.note ? String(args.note) : '', amount: args.amount == null || args.amount === '' ? null : Number(args.amount),
      covers: Array.isArray(args.covers) ? args.covers.map(String) : [], confidence: args.confidence ? String(args.confidence) : null,
      evidence: Array.isArray(args.evidence) ? (args.evidence as Array<{ ref?: unknown; says?: unknown }>) : null,
      by: args.madeBy ? String(args.madeBy) : 'The assistant',
    }),
};

const approveMatch: ToolDefinition = {
  name: 'approve_cash_match',
  description:
    'Pair one bank transaction with the positional cash flows it settled, and lock the pair. bankTxnId and flowIds come from get_cash_reconciliation. A pair the matching rules already propose keeps that rule and its confidence; any other pair is recorded as a manual match with the variance between the two sides. Refused when either side is already paired.',
  category: 'reconciliation',
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      bankTxnId: { type: 'string', description: 'The bank transaction record id.' },
      flowIds: { type: 'array', items: { type: 'string' }, description: 'The cash flow record ids paired to it.' },
      bankTxnIds: { type: 'array', items: { type: 'string' }, description: 'For one cash flow settled in several bank transactions: the others, besides bankTxnId.' },
    },
    required: ['fundId', 'bankTxnId', 'flowIds'],
  },
  execute: async (args, supabase) =>
    approveCashMatch(supabase, {
      fundId: fund(args), periodEnd: periodEnd(args), bankTxnId: String(args.bankTxnId || ''),
      flowIds: Array.isArray(args.flowIds) ? args.flowIds.map(String) : [],
      bankTxnIds: Array.isArray(args.bankTxnIds) ? args.bankTxnIds.map(String) : [],
    }),
};

const postAdjustment: ToolDefinition = {
  name: 'post_cash_adjustment',
  description:
    'Post a reconciling entry to one side of the cash reconciliation, for a difference that is understood and will not be matched: a bank fee not yet booked, a timing item. side is POSITION (our books) or BANK. amount is signed dollars. A reason is required. An adjustment does not explain a difference, it records one, so post it only for a difference whose cause is established.',
  category: 'reconciliation',
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      amount: { type: 'number', description: 'Signed dollars. Money leaving the fund is negative.' },
      side: { type: 'string', enum: ['POSITION', 'BANK'] },
      reason: { type: 'string', description: 'What the difference is and why it is adjusted rather than matched.' },
    },
    required: ['fundId', 'amount', 'side', 'reason'],
  },
  execute: async (args, supabase) =>
    postCashAdjustment(supabase, { fundId: fund(args), periodEnd: periodEnd(args), amount: Number(args.amount), side: String(args.side || '').toUpperCase() as never, reason: String(args.reason || '') }),
};

const saveNotes: ToolDefinition = {
  name: 'save_reconciliation_notes',
  description:
    'Keep the reconciliation notes for one fund and one period on its close record, where the reconciliation page shows them. notes is the full write-up in Markdown. Replaces notes saved earlier for the same period; earlier versions stay in the record\'s history. Beside the notes the platform stores a one-line outcome that it reads from the reconciliation itself at the moment of saving, so make this the last change applied. The notes hold at most 4,000 bytes (about 550 words); longer notes are refused.',
  category: 'reconciliation',
  writeUp: true,
  inputSchema: {
    type: 'object',
    properties: {
      ...period,
      notes: { type: 'string', maxLength: NOTES_LIMIT_BYTES, description: 'The notes, in Markdown. At most 4,000 bytes.' },
    },
    required: ['fundId', 'notes'],
  },
  execute: async (args, supabase) => saveRecNotes(supabase, { fundId: fund(args), periodEnd: periodEnd(args), notes: String(args.notes || '') }),
};

export function registerRecTools(registry: ToolRegistry) {
  registry.registerTool(listFundCloses);
  registry.registerTool(getNavReconciliation);
  registry.registerTool(getPositionReconciliation);
  registry.registerTool(getCashReconciliation);
  registry.registerTool(recordDecision);
  registry.registerTool(suggestDecision);
  registry.registerTool(raiseFinding);
  registry.registerTool(approveMatch);
  registry.registerTool(postAdjustment);
  registry.registerTool(saveNotes);
}
