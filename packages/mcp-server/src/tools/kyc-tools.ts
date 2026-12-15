import type { JSONSchema7 } from 'json-schema';
import { decideHit, DISPOSITIONS, recordScreening, SCREENING_FEED_MAPS, screeningReviewPlan } from '@tapestrai/graphql/src/lib/kyc-screening';
import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { selectedIds } from '@tapestrai/graphql/src/lib/workflow-filters';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * Investor screening (docs/INVESTOR_KYC_AML.md 4.2): read the hits a Screening alert review
 * covers, compared with our records; decide a hit; record a provider's result. Deciding is a
 * write: in a workflow the agent proposes it and the Apply step makes it once the review has
 * the approvals the client's policy asks for (two for any sanctions hit).
 */

const dates: Record<string, JSONSchema7> = {
  asOf: { type: 'string', description: 'As Of date, YYYY-MM-DD. Leave out for today.' },
  knowledge: { type: 'string', description: 'Known date, YYYY-MM-DD or a timestamp. Leave out for now.' },
};

const plan: ToolDefinition = {
  name: 'get_screening_review_plan',
  description:
    'The open screening hits of the screening results given (or the hits given), each compared with our record of the person or company screened: for name (with other names), born, nationality and residence, whether the list record AGREES, PARTLY agrees (names), DIFFERS or is UNKNOWN, with the list\'s own values. Our identity values are never returned, only whether they agree. Each hit gives the list type and source, score, what the provider matched on, the programme, the investors behind the name, and the approvals the policy needs (approvalsNeeded is the most of any). Read this first.',
  category: 'compliance',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      resultIds: { type: 'array', items: { type: 'string' }, description: 'Screening results, by record id.' },
      hitIds: { type: 'array', items: { type: 'string' }, description: 'Hits, by record id.' },
      includeDecided: { type: 'boolean', description: 'Also hits already decided. Default false.' },
      ...dates,
    },
  },
  execute: async (args, supabase) => screeningReviewPlan(supabase, {
    resultIds: selectedIds(args.resultIds), hitIds: selectedIds(args.hitIds), includeDecided: args.includeDecided === true, asOf: args.asOf, knowledge: args.knowledge,
  }),
};

const decide: ToolDefinition = {
  name: 'decide_screening_hit',
  description:
    'Decide one screening hit: FALSE_POSITIVE (not the same person or company), TRUE_MATCH (the same), or ESCALATED (cannot tell; for a senior compliance officer). reason is required: name the fields that agree and differ, in plain words ("born 1981 on the list, 1975 on his passport; nationality agrees"). Writes the disposition, reason, who and when, and the result\'s outcome. A true match on a sanctions list keeps the investor On hold until a case decides it.',
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      hitId: { type: 'string', description: 'The hit, by record id.' },
      disposition: { type: 'string', enum: [...DISPOSITIONS] },
      reason: { type: 'string', description: 'Why, with the fields that agree and differ.' },
      decidedBy: { type: 'string', description: 'Who decided, as the record should say. Leave out for the person signed in.' },
    },
    required: ['hitId', 'disposition', 'reason'],
  },
  review: async (args, supabase) => {
    const [hit] = await loadEntities(supabase, [String(args.hitId || '')]);
    if (!hit) throw new Error('The hit was not found.');
    return {
      title: 'Decide a screening hit',
      items: [{ heading: hit.entity_name, facts: [
        { label: 'Disposition', value: String(args.disposition || '').replace(/_/g, ' ').toLowerCase() },
        { label: 'Reason', value: String(args.reason || '') },
      ] }],
      warnings: String(args.disposition).toUpperCase() === 'TRUE_MATCH' ? ['A true match on a sanctions list keeps the investor On hold.'] : [],
    };
  },
  execute: async (args, supabase) => decideHit(supabase, {
    hitId: String(args.hitId || ''), disposition: String(args.disposition || ''), reason: String(args.reason || ''), decidedBy: args.decidedBy ? String(args.decidedBy) : null,
  }),
};

const record: ToolDefinition = {
  name: 'record_screening_result',
  description:
    `Record a screening provider's result for an investor or one of its parties, read through the provider's feed map (${Object.keys(SCREENING_FEED_MAPS).join(', ')}), as a screening result with its hits, all Open. The same provider reference twice is recorded once. When the result has hits and the client has a Screening alert review, one starts for it. payload is the provider's own result; SANDBOX takes { providerRef, runAt, hits: [{ matchedName, listType, listSource, score, matchedOn, details, born, nationalities, residence, otherNames, programme }] }.`,
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'The investor or party screened, by record id.' },
      caseId: { type: 'string', description: 'The KYC case the screening was run for, if any.' },
      provider: { type: 'string', enum: Object.keys(SCREENING_FEED_MAPS) },
      kind: { type: 'string', enum: ['INITIAL', 'RESCREEN', 'MONITORING'] },
      payload: { type: 'object', description: 'The provider\'s result.' },
    },
    required: ['subjectId', 'provider', 'payload'],
  },
  execute: async (args, supabase) => recordScreening(supabase, {
    subjectId: String(args.subjectId || ''), caseId: args.caseId ? String(args.caseId) : null, provider: String(args.provider || ''),
    payload: args.payload, kind: (String(args.kind || 'INITIAL').toUpperCase() as 'INITIAL' | 'RESCREEN' | 'MONITORING'),
  }),
};

export const KYC_TOOLS = [plan, decide, record];

export function registerKycTools(registry: ToolRegistry) {
  for (const tool of KYC_TOOLS) registry.registerTool(tool);
}
