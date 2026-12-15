import type { JSONSchema7 } from 'json-schema';
import { decideHit, DISPOSITIONS, recordScreening, SCREENING_FEED_MAPS, screeningReviewPlan } from '@tapestrai/graphql/src/lib/kyc-screening';
import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import {
  addRequirements, ALERT_DECISIONS, amlAlertPlan, assessCase, CASE_OUTCOMES, CASE_TYPES, caseReviewPlan, caseScreeningStatus, decideAmlAlert,
  decideCase, openCase, openRefreshCases, recordAdminReport, REQUIREMENT_STATUSES, setRequirement, type AdminReportLine,
} from '@tapestrai/graphql/src/lib/kyc-cases';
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

/* ---------------------------------------------- cases (4.1, 4.3, 4.6) */

const words = (code: unknown) => String(code || '').replace(/_/g, ' ').toLowerCase();
const named = async (supabase: Parameters<ToolDefinition['execute']>[1], id: unknown) => (await loadEntities(supabase, [String(id || '')]))[0]?.entity_name || 'Record';

const casePlan: ToolDefinition = {
  name: 'get_kyc_case_plan',
  description:
    'One KYC case as its reviewer needs it: the investor\'s standing, rating and risk score by factor; the case\'s type, status, level, dates and each requirement (requirementId, what, for whom, status, rule, received, verified, expires); the documents filed on the investor and the case (documentId, title, type); the parties with roles, effective ownership, beneficial owner, identity verified, PEP and latest screening; ownership gaps; open screening matches; and what still blocks approval. Identity values (birth dates, identity and tax numbers, addresses) are never returned. Read this first.',
  category: 'compliance',
  effect: 'read',
  inputSchema: { type: 'object', properties: { caseId: { type: 'string', description: 'The KYC case, by record id.' }, ...dates }, required: ['caseId'] },
  execute: async (args, supabase) => caseReviewPlan(supabase, { caseId: String(args.caseId || ''), asOf: args.asOf, knowledge: args.knowledge }),
};

const screeningStatus: ToolDefinition = {
  name: 'get_kyc_screening_status',
  description: 'For a KYC case: which names (the investor and its parties) have never been screened, how many screening matches are still open, and ready: true when everyone is screened and no match waits.',
  category: 'compliance',
  effect: 'read',
  inputSchema: { type: 'object', properties: { caseId: { type: 'string' } }, required: ['caseId'] },
  execute: async (args, supabase) => caseScreeningStatus(supabase, { caseId: String(args.caseId || '') }),
};

const open: ToolDefinition = {
  name: 'open_kyc_case',
  description: `Open a KYC case on an investor (${CASE_TYPES.join(', ')}); a trigger event says its trigger. Due date and due diligence level come from the client's policy. An open case of the same type (and fund) is returned instead of a second. Returns caseId.`,
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      investorId: { type: 'string' }, caseType: { type: 'string', enum: [...CASE_TYPES] },
      trigger: { type: 'string', description: 'For a trigger event: OWNERSHIP_CHANGE, SCREENING_MATCH, ADVERSE_MEDIA, TRANSFER_OF_INTEREST, BANK_DETAILS_CHANGE, REGULATOR_REQUEST or OTHER.' },
      fundId: { type: 'string', description: 'The fund, for a new subscription.' }, commitmentId: { type: 'string', description: 'The commitment that opened a new subscription.' },
      runId: { type: 'string' },
    },
    required: ['investorId', 'caseType'],
  },
  execute: async (args, supabase) => openCase(supabase, { investorId: args.investorId, caseType: String(args.caseType || ''), trigger: args.trigger, fundId: args.fundId, commitmentId: args.commitmentId, runId: args.runId }),
};

const requirements: ToolDefinition = {
  name: 'add_kyc_requirements',
  description: 'Add a KYC case\'s requirements from the client\'s requirement rules at the case\'s due diligence level, for the investor and each party the rules name. Evidence verified on an earlier case and not expired carries and is not asked for again. Returns added, carried and the requirement ids.',
  category: 'compliance',
  effect: 'write',
  inputSchema: { type: 'object', properties: { caseId: { type: 'string' } }, required: ['caseId'] },
  execute: async (args, supabase) => addRequirements(supabase, String(args.caseId || '')),
};

const requirement: ToolDefinition = {
  name: 'set_kyc_requirement',
  description: `Set one requirement's status (${REQUIREMENT_STATUSES.join(', ')}). VERIFIED records who and when, and the evidence's expiry (expiresOn, else the rule's validity from the day received). WAIVED and REJECTED need note, the reason. Propose VERIFIED only when the document is for that party, legible, in date and says what the requirement asks.`,
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      requirementId: { type: 'string' }, status: { type: 'string', enum: [...REQUIREMENT_STATUSES] },
      note: { type: 'string', description: 'Why: required for WAIVED and REJECTED. Name the document read.' },
      expiresOn: { type: 'string', description: 'YYYY-MM-DD: the identity document\'s own expiry, when it has one.' },
      verifiedBy: { type: 'string' },
    },
    required: ['requirementId', 'status'],
  },
  review: async (args, supabase) => ({
    title: 'Set a KYC requirement',
    items: [{ heading: await named(supabase, args.requirementId), facts: [
      { label: 'Status', value: words(args.status) },
      ...(args.expiresOn ? [{ label: 'Expires', value: String(args.expiresOn) }] : []),
      ...(args.note ? [{ label: 'Note', value: String(args.note) }] : []),
    ] }],
    warnings: [],
  }),
  execute: async (args, supabase) => setRequirement(supabase, { requirementId: String(args.requirementId || ''), status: String(args.status || ''), note: args.note, verifiedBy: args.verifiedBy, expiresOn: args.expiresOn }),
};

const assess: ToolDefinition = {
  name: 'assess_kyc_case',
  description: 'Score a KYC case\'s investor with the client\'s risk factors and keep the score and proposed rating on the case. A rating that calls for enhanced due diligence raises the case\'s level and adds what it asks for. Returns score, rating, factors, approvalsNeeded (by the policy, two for High), blockingRequirements, openSanctionsHits and ready.',
  category: 'compliance',
  effect: 'write',
  inputSchema: { type: 'object', properties: { caseId: { type: 'string' } }, required: ['caseId'] },
  execute: async (args, supabase) => assessCase(supabase, String(args.caseId || '')),
};

const decideKyc: ToolDefinition = {
  name: 'decide_kyc_case',
  description: `Decide a KYC case: ${CASE_OUTCOMES.join(', ')}. rationale is required. APPROVED needs every blocking requirement met and no open sanctions match; rating defaults to the proposed one, and a different rating needs overrideReason. APPROVED_WITH_CONDITIONS needs conditions. Writes the decision and, for the manager's own case, the investor's KYC status, risk rating, approval date and next review. An administrator's case writes only itself.`,
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      caseId: { type: 'string' }, outcome: { type: 'string', enum: [...CASE_OUTCOMES] },
      rationale: { type: 'string', description: 'Why, in plain words: what was checked and what it showed.' },
      rating: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] }, overrideReason: { type: 'string' }, conditions: { type: 'string' }, decidedBy: { type: 'string' },
    },
    required: ['caseId', 'outcome', 'rationale'],
  },
  review: async (args, supabase) => ({
    title: 'Decide a KYC case',
    items: [{ heading: await named(supabase, args.caseId), facts: [
      { label: 'Decision', value: words(args.outcome) },
      ...(args.rating ? [{ label: 'Rating', value: words(args.rating) }] : []),
      { label: 'Rationale', value: String(args.rationale || '') },
      ...(args.conditions ? [{ label: 'Conditions', value: String(args.conditions) }] : []),
      ...(args.overrideReason ? [{ label: 'Override', value: String(args.overrideReason) }] : []),
    ] }],
    warnings: String(args.outcome).toUpperCase() === 'REJECTED' ? ['A rejected investor stays On hold until the relationship is wound up.'] : [],
  }),
  execute: async (args, supabase) => decideCase(supabase, {
    caseId: String(args.caseId || ''), outcome: String(args.outcome || ''), rationale: String(args.rationale || ''),
    rating: args.rating, overrideReason: args.overrideReason, conditions: args.conditions, decidedBy: args.decidedBy,
  }),
};

const adminReport: ToolDefinition = {
  name: 'record_administrator_report',
  description: 'Record a fund administrator\'s KYC report: each line (investorId, fundId, status, rating, approvedOn, nextReview, reportRef, reportedOn, note) becomes an Administrator report case on that fund awaiting one person\'s acceptance. Only for funds whose KYC the administrator runs. A line that cannot be recorded says why; the others are kept. Returns caseIds.',
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { lines: { type: 'array', items: { type: 'object' }, description: 'The report\'s lines, one per investor and fund.' } },
    required: ['lines'],
  },
  execute: async (args, supabase) => recordAdminReport(supabase, (Array.isArray(args.lines) ? args.lines : []) as AdminReportLine[]),
};

const refresh: ToolDefinition = {
  name: 'open_kyc_refresh_cases',
  description: 'The daily KYC refresh: for every investor whose next review is past or within the policy\'s notice and that has no open case, opens a Periodic refresh case and starts the client\'s Investor KYC review for it. Returns what was opened.',
  category: 'compliance',
  effect: 'write',
  inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Most investors in one run. Default 50.' } } },
  execute: async (args, supabase) => openRefreshCases(supabase, { limit: args.limit }),
};

/* ------------------------------------------------------ AML alerts (4.5) */

const alertPlan: ToolDefinition = {
  name: 'get_aml_alert_plan',
  description: 'AML alerts as their reviewer needs them: what was flagged and seen, the amount, the call, distribution or bank movement flagged, the investor\'s standing and rating, its parties (no identity values) and its earlier alerts and how they were decided. Never SAR fields.',
  category: 'compliance',
  effect: 'read',
  inputSchema: { type: 'object', properties: { alertIds: { type: 'array', items: { type: 'string' } }, ...dates }, required: ['alertIds'] },
  execute: async (args, supabase) => amlAlertPlan(supabase, { alertIds: selectedIds(args.alertIds) || [], asOf: args.asOf, knowledge: args.knowledge }),
};

const decideAlert: ToolDefinition = {
  name: 'decide_aml_alert',
  description: `Decide an AML alert: CLEARED (explained, with the evidence), ESCALATED (for the MLRO to decide whether to report) or REPORTED (a suspicious activity report was filed: needs sarFiledOn and sarRef, and the SAR permission). reason is required.`,
  category: 'compliance',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      alertId: { type: 'string' }, status: { type: 'string', enum: [...ALERT_DECISIONS] }, reason: { type: 'string' },
      sarFiledOn: { type: 'string' }, sarRef: { type: 'string' },
    },
    required: ['alertId', 'status', 'reason'],
  },
  review: async (args, supabase) => ({
    title: 'Decide an AML alert',
    items: [{ heading: await named(supabase, args.alertId), facts: [{ label: 'Decision', value: words(args.status) }, { label: 'Reason', value: String(args.reason || '') }] }],
    warnings: [],
  }),
  execute: async (args, supabase) => decideAmlAlert(supabase, { alertId: String(args.alertId || ''), status: String(args.status || ''), reason: String(args.reason || ''), sarFiledOn: args.sarFiledOn, sarRef: args.sarRef }),
};

export const KYC_TOOLS = [plan, decide, record, casePlan, screeningStatus, open, requirements, requirement, assess, decideKyc, adminReport, refresh, alertPlan, decideAlert];

export function registerKycTools(registry: ToolRegistry) {
  for (const tool of KYC_TOOLS) registry.registerTool(tool);
}
