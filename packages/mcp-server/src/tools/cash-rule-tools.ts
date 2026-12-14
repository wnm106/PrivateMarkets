import type { JSONSchema7 } from 'json-schema';
import {
  backtestRule,
  candidateFrom,
  DEFAULT_FINDER_PERIODS,
  listCashRules,
  loadBreakPlan,
  MAX_FINDER_FUNDS,
  MAX_FINDER_PERIODS,
  proposeCashRule,
} from '@tapestrai/graphql/src/lib/cash-rule-store';
import { selectedIds } from '@tapestrai/graphql/src/lib/workflow-filters';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * The cash rule finder's tools (docs/CASH_RULES.md): read where cash goes unmatched, test a rule
 * against past periods, list the rules in place, and propose one. None of them changes a pairing:
 * a proposed rule waits until a controller who did not propose it approves it on the cash
 * reconciliation's Match rules tab, then runs in shadow for a close before it is turned on.
 */

const dates: Record<string, JSONSchema7> = {
  asOf: { type: 'string', description: 'As Of date, YYYY-MM-DD. Leave out for today.' },
  knowledge: { type: 'string', description: 'Known date, YYYY-MM-DD or a timestamp. Leave out for now.' },
};

const scope: Record<string, JSONSchema7> = {
  fundIds: { type: 'array', items: { type: 'string' }, description: `Funds to read, by record id, at most ${MAX_FINDER_FUNDS}. Leave out for every fund with a bank account.` },
  periods: { type: 'number', description: `Periods per fund, newest first, at most ${MAX_FINDER_PERIODS}. Default ${DEFAULT_FINDER_PERIODS}. Earlier periods are read as they stood when certified.` },
};

const ruleSchema: JSONSchema7 = {
  type: 'object',
  description: 'The rule. Every condition narrows it; leave out what does not matter.',
  properties: {
    name: { type: 'string', description: 'A short name a controller will recognise, such as "Wilmington withholding".' },
    dateDays: { type: 'number', description: 'Business days the bank date may differ from the cash flow date (0-30).' },
    amountTolerance: { type: 'number', description: 'Dollars the amounts may differ by. Default one cent.' },
    maxItems: { type: 'number', description: 'Most cash flows paired with one bank line (MANY_FLOWS, SAME_POSITION) or bank lines with one flow (SPLIT), up to 8.' },
    first: { type: 'boolean', description: 'Check this rule before the rules in place. Only for a rule that must win over a looser one, such as a pairing key where the exact rule breaks ties the wrong way.' },
    spec: {
      type: 'object',
      properties: {
        fundIds: { type: 'array', items: { type: 'string' }, description: 'Only these funds. Leave out for every fund of the client.' },
        accountIds: { type: 'array', items: { type: 'string' }, description: 'Only these bank accounts.' },
        flowTypes: { type: 'array', items: { type: 'string' }, description: 'Only these cash flow types, such as INTEREST or PRINCIPAL.' },
        positionIds: { type: 'array', items: { type: 'string' } },
        counterparties: { type: 'array', items: { type: 'string' }, description: 'Bank counterparty names, as the bank line gives them.' },
        descriptionHas: { type: 'array', items: { type: 'string' }, description: 'Words the bank description must contain (any of them).' },
        key: { type: 'string', enum: ['NONE', 'REFERENCE', 'IDENTIFIER_IN_DESCRIPTION'], description: 'Pair only where the bank line names the position: its reference equals, or its description contains, the position, security, CUSIP or ISIN code.' },
        shape: { type: 'string', enum: ['ONE', 'MANY_FLOWS', 'SAME_POSITION', 'SPLIT'], description: 'ONE: one line, one flow. MANY_FLOWS: one line pays several flows. SAME_POSITION: several flows of one position. SPLIT: one flow settled by several bank lines.' },
        bankAfterOnly: { type: 'boolean', description: 'The bank line is never before the cash flow date.' },
        amountPct: { type: 'number', description: 'Percent the amounts may differ by, on top of amountTolerance (up to 50).' },
        difference: {
          type: 'object',
          description: 'A known reason for a difference, such as withholding tax. Pairs within it book a reconciling adjustment with this reason when approved.',
          properties: {
            reason: { type: 'string' },
            side: { type: 'string', enum: ['SHORT', 'OVER', 'EITHER'] },
            maxPct: { type: 'number' },
            maxAmount: { type: 'number' },
          },
          required: ['reason'],
        },
      },
    },
  },
  required: ['name'],
};

const getBreakPlan: ToolDefinition = {
  name: 'get_cash_break_plan',
  description:
    'Where cash goes unmatched, grouped by what the lines have in common, for each fund\'s last few periods. Groups: HAND_PAIRS (pairs people made by hand that no rule makes, the best evidence for a rule), OPEN_PAIRS (open lines that look alike), NO_CASH_FLOW (bank cash with nothing on our side: a missing booking, not a rule) and NO_BANK_CASH (expected cash that has not arrived). Each group gives counts, amounts, periods and funds, a signature (counterparties, description words, shape, lag in business days, how far amounts differ, how often the line names the position) and, where one fits, a draft rule with samples. Read this first; then try a draft with backtest_cash_rule.',
  category: 'reconciliation',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: { ...scope, ...dates, limit: { type: 'number', description: 'Most groups returned. Default 12.' } },
  },
  execute: async (args, supabase) =>
    loadBreakPlan(supabase, { fundIds: selectedIds(args.fundIds), periods: args.periods ?? null, asOf: args.asOf, knowledge: args.knowledge, limit: args.limit ?? null }),
};

const backtest: ToolDefinition = {
  name: 'backtest_cash_rule',
  description:
    'Replay a rule over each fund\'s last few periods and score it against what people decided. A period already certified is replayed as it stood then. Per pair: handReproduced (a pair a person made by hand, the rule makes too), agreesWithApproved, wrong (it differs from an approved pair, or repeats a pair someone unmatched), unverified (nothing approved touches it), takenFromOthers (another rule would have made it), ambiguous (it stood down on two equally good candidates). verdict.meetsBar is true only with no wrong pair, pairs in at least two periods and at least three cleared. The same backtest runs again when a rule is proposed and when it is turned on; its result is not taken from the caller.',
  category: 'reconciliation',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: { rule: ruleSchema, ...scope, ...dates },
    required: ['rule'],
  },
  execute: async (args, supabase) => {
    const candidate = candidateFrom((args.rule && typeof args.rule === 'object' ? args.rule : {}) as Record<string, unknown>);
    return backtestRule(supabase, candidate, { fundIds: selectedIds(args.fundIds), periods: args.periods ?? null, asOf: args.asOf, knowledge: args.knowledge });
  },
};

const listRules: ToolDefinition = {
  name: 'list_cash_rules',
  description:
    'The matching rules one fund runs, in the order they run: each with its state (Proposed, Shadow, On, Off, Retired), whether it is the fund\'s own or the client\'s, the rule in plain words, the first period it applies to, a pending change awaiting approval, and this period\'s counts (proposed, approved, would pair in shadow, stood down, unmatched by people). retired lists rules a controller rejected or retired, with why. Read it before proposing, so a rule already in place or already turned down is not proposed again.',
  category: 'reconciliation',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: { fundId: { type: 'string', description: 'The fund record id.' }, ...dates },
    required: ['fundId'],
  },
  execute: async (args, supabase) => {
    const fundId = String(args.fundId || '').trim();
    if (!fundId) throw new Error('fundId is required.');
    return listCashRules(supabase, fundId, args.asOf ?? null, args.knowledge ?? null);
  },
};

const propose: ToolDefinition = {
  name: 'propose_cash_rule',
  description:
    'Propose a new matching rule for the client, or a change to one of a fund\'s rules (ruleId). Changes no pairing: a new rule is saved as Proposed and a change is saved as the rule\'s pending change, for a controller who did not propose it to approve on the Match rules tab. An approved rule runs in shadow for a close before it is turned on; a change that loosens a rule needs two approvers. The backtest is run again here and kept on the rule as its evidence. Standard rules (exact, date delay and the rest) take only a new window, tolerance or item count. reason says what the rule is for in a sentence a controller can check.',
  category: 'reconciliation',
  effect: 'stage',
  writeUp: true,
  inputSchema: {
    type: 'object',
    properties: {
      fundId: { type: 'string', description: 'The fund the rule is proposed from. A new rule belongs to that fund\'s client.' },
      ruleId: { type: 'string', description: 'The rule to change. Leave out for a new rule.' },
      rule: ruleSchema,
      backtestFundIds: { type: 'array', items: { type: 'string' }, description: 'Funds the backtest reads. Leave out for this fund.' },
      periods: scope.periods,
      reason: { type: 'string', description: 'Why the rule is wanted, in a sentence.' },
      madeBy: { type: 'string', description: 'Who proposed it, as the rule should say.' },
      ...dates,
    },
    required: ['fundId', 'rule', 'reason'],
  },
  execute: async (args, supabase) => {
    const fundId = String(args.fundId || '').trim();
    if (!fundId) throw new Error('fundId is required.');
    return proposeCashRule(supabase, {
      fundId,
      ruleId: args.ruleId ? String(args.ruleId) : null,
      rule: (args.rule && typeof args.rule === 'object' ? args.rule : {}) as Record<string, unknown>,
      backtestFundIds: selectedIds(args.backtestFundIds),
      periods: args.periods ?? null,
      reason: args.reason ? String(args.reason) : null,
      madeBy: args.madeBy ? String(args.madeBy) : null,
    }, args.asOf ? String(args.asOf).slice(0, 10) : undefined, args.knowledge ?? null);
  },
};

export const CASH_RULE_TOOLS = [getBreakPlan, backtest, listRules, propose];

export function registerCashRuleTools(registry: ToolRegistry) {
  for (const tool of CASH_RULE_TOOLS) registry.registerTool(tool);
}
