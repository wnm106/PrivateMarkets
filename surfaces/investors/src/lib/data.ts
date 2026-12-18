/**
 * Reads and writes for the investor surface, through the public GraphQL schema and with the
 * user's As Of and Knowledge dates. The platform works out the figures (investorPipeline and
 * investorSurface); the surface draws them.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { DocumentRow, Investor, ListValue, Pipeline } from './types';
import type { InvestorKyc, KycHitReview, KycQueue, KycRegister, KycWorkflowSetup } from './kyc-types';

const PROFILE = 'id code name typeCode typeLabel domicileCode domicileLabel taxStatusCode taxStatusLabel aum pmTargetPct since kycStatusCode kycStatusLabel consultant commitmentPctOfAum gaps';
const TOTALS = 'investments funds commitment called distributed nav unfunded gain dpi rvpi tvpi netIrr irrNote calledPct estimatedPct estimatedInvestments pastDue lastStatementDate missingStatements coInvestCommitment';
/** The cash flows behind an IRR, for the open investor only: the pipeline does not draw them. */
const IRR_FLOWS = 'irrFlows { date amount kind fundId recordId estimated }';
const GROUP = 'code label investments commitment called distributed nav unfunded sharePct dpi tvpi';
const BAR = 'key label entityId amount pctOfTotal holdings funds';

const PIPELINE = `query InvestorPipeline($asOfDate: Date, $knowledgeDate: DateTime) {
  investorPipeline(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    pipeline {
      asOf
      investors { profile { ${PROFILE} } totals { ${TOTALS} } strategies { ${GROUP} } roles { ${GROUP} } gaps }
      strategies { code label }
      totals { investors commitment called distributed nav unfunded tvpi dpi estimatedPct missingStatements }
    }
    errors { message }
  }
}`;

const INVESTOR = `query InvestorSurface($investorId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  investorSurface(investorId: $investorId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    investor {
      asOf
      profile { ${PROFILE} }
      totals { ${TOTALS} ${IRR_FLOWS} }
      holdings {
        ${IRR_FLOWS}
        commitmentId commitmentName fundId fundCode fundName programId programName roleCode roleLabel strategyCode strategyLabel
        vintage commitmentDate status statusLabel pastDue commitment called distributed nav unfunded gain dpi rvpi tvpi netIrr irrNote
        source statementDate statementId statementCount missingPeriods fundCommitments sharePct ownershipPct fundCalled fundDistributed fundNav gaps
      }
      byStrategy { ${GROUP} }
      byRole { ${GROUP} }
      statements {
        id name fundId fundName periodEnd periodLabel opening contributions distributions pnl mgmtFee carry other closing
        commitment contributedItd distributedItd unfunded ownershipPct rolls difference
      }
      quarters { periodEnd label contributions distributions net cumulativeCalled cumulativeDistributed statementNav statements estimated funds { fundId fundName contributions distributions statementNav statements estimated } }
      lookthrough {
        total positions issuers more
        funds { fundId fundName roleLabel commitment fundCommitments sharePct positions fundFairValue amount fundNav coveragePct note }
        byIssuer { ${BAR} } bySector { ${BAR} } byInstrument { ${BAR} }
        rows { positionId positionName fundId fundName issuerId issuerName sector instrument sharePct fundFairValue amount pctOfTotal }
      }
    }
    errors { message }
  }
}`;

const DOCUMENTS = `query InvestorDocuments($entityId: ID) {
  documents(entityId: $entityId, first: 200) { id title typeCode typeName documentDate status entities { entityId role } }
}`;

const OWNERS = `query InvestorOwners { responsibilities(domainCode: "INVESTOR") { entityId userName roleName isBackup activityName } }`;

const LISTS = `query InvestorLists {
  type: referenceList(listCode: "INVESTOR_TYPE") { values { valueCode valueLabel displayOrder isActive } }
  tax: referenceList(listCode: "INVESTOR_TAX_STATUS") { values { valueCode valueLabel displayOrder isActive } }
  kyc: referenceList(listCode: "INVESTOR_KYC_STATUS") { values { valueCode valueLabel displayOrder isActive } }
  country: referenceList(listCode: "COUNTRY") { values { valueCode valueLabel displayOrder isActive } }
}`;

/**
 * The Knowledge date as the API reads it. A bare day means what was known by the end of that
 * day; today (or later) means now. A datetime passes through.
 */
export function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const text = (knowledgeDate || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const today = new Date().toISOString().slice(0, 10);
    return text >= today ? null : `${text}T23:59:59.999Z`;
  }
  return text;
}

const dates = (host: SurfaceHost) => ({ asOfDate: host.asOfDate, knowledgeDate: knowledgeArg(host.knowledgeDate) });

export async function loadPipeline(host: SurfaceHost): Promise<{ data: Pipeline | null; error: string | null }> {
  const result = await host.query<{ investorPipeline: { pipeline: Pipeline | null; errors: Array<{ message: string }> } }>(PIPELINE, dates(host), 'network-only');
  const failed = result.error?.message || result.data?.investorPipeline.errors[0]?.message;
  if (failed || !result.data?.investorPipeline.pipeline) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.investorPipeline.pipeline, error: null };
}

export async function loadInvestor(host: SurfaceHost, investorId: string): Promise<{ data: Investor | null; error: string | null }> {
  const result = await host.query<{ investorSurface: { investor: Investor | null; errors: Array<{ message: string }> } }>(INVESTOR, { investorId, ...dates(host) }, 'network-only');
  const failed = result.error?.message || result.data?.investorSurface.errors[0]?.message;
  if (failed || !result.data?.investorSurface.investor) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.investorSurface.investor, error: null };
}

const L = 'code label';
const KYC = `query InvestorKyc($investorId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  investorKyc(investorId: $investorId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    kyc {
      asOf investorId investorName
      profile { rating { ${L} } approvedOn nextReview legalForm { ${L} } fatca { ${L} } crs { ${L} } giin lei registrationNo eligibility { ${L} } ongoingMonitoring sourceOfWealth }
      standing { standing { ${L} } stored { ${L} } because reason nextReview reviewState holdHitId holdSubject holdList caseId fundId fundName byAdministrator }
      risk { score rating ratingLabel prohibitedBy factors { factor label reads value valueLabel points band readFrom prohibits } bands hasPolicy }
      policy { uboThresholdPct highRiskUboThresholdPct reviewNoticeDays refreshMonths approvalsByRating approvalsByHitList dueLevelByRating }
      cases {
        id code name type { ${L} } trigger { ${L} } status { ${L} } open level { ${L} } openedOn dueOn overdue decidedOn decidedBy score
        proposedRating { ${L} } approvedRating { ${L} } overrideReason decisionNote conditions sourceOfFunds runId fundId fundName approvalsNeeded
        requirements { id name type { ${L} } status { ${L} } storedStatus rule partyId partyName requestedOn receivedOn verifiedOn verifiedBy expiresOn expiringSoon waiverReason }
        coverage { total met outstanding received expired blocked }
      }
      parties {
        id code name kind { ${L} } naturalPerson legalName otherNames country { ${L} } nationalities { ${L} } pep { ${L} } pepPosition bearerShares
        verified { ${L} } idType { ${L} } idExpiresOn birthDate address idNumber taxId masked { code hint } effectivePct chains { via pct }
        beneficialOwner beneficialBecause roles { id name type { ${L} } ownershipPct throughId throughName controlBasis start end }
        latestScreening { id runAt outcome { ${L} } provider { ${L} } } openHits
      }
      ownership { identifiedPct gaps { ofId ofName missingPct } layers thresholdPct seniorOfficialNamed beneficialOwners beneficialOwnersVerified
        tree { key section parentKey depth partyId roleId label role { ${L} } directPct effectivePct gap } }
      screenings { id name subjectId subjectName provider { ${L} } providerRef kind { ${L} } runAt lists outcome { ${L} } hitCount caseId
        hits { id name matchedName listType { ${L} } listSource score matchedOn details disposition { ${L} } reason decidedBy decidedOn listBorn listNationalities { ${L} } listResidence { ${L} } listOtherNames programme } }
      alerts { id name type { ${L} } raisedOn amount detail status { ${L} } reason open }
      openItems { hits cases requirements alerts }
    }
    errors { message }
  }
}`;

/** One investor's KYC, for holders of kyc.read. Identity fields come back only for kyc.pii.read. */
export async function loadKyc(host: SurfaceHost, investorId: string): Promise<{ data: InvestorKyc | null; error: string | null }> {
  const result = await host.query<{ investorKyc: { kyc: InvestorKyc | null; errors: Array<{ message: string }> } }>(KYC, { investorId, ...dates(host) }, 'network-only');
  const failed = result.error?.message || result.data?.investorKyc.errors[0]?.message;
  if (failed || !result.data?.investorKyc.kyc) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.investorKyc.kyc, error: null };
}

/** The documents linked to the investor. A failure reads as none on file, with the reason. */
export async function loadDocuments(host: SurfaceHost, investorId: string): Promise<{ documents: DocumentRow[]; error: string | null }> {
  const result = await host.query<{ documents: DocumentRow[] }>(DOCUMENTS, { entityId: investorId }, 'network-only');
  return { documents: result.data?.documents || [], error: result.error?.message || null };
}

/** Who covers each investor: the people named on the record, by investor id. */
export async function loadOwners(host: SurfaceHost): Promise<Record<string, string>> {
  const result = await host.query<{ responsibilities: Array<{ entityId: string | null; userName: string | null; roleName: string | null; isBackup: boolean }> }>(OWNERS, {}, 'cache-first');
  const out: Record<string, string[]> = {};
  for (const row of result.data?.responsibilities || []) {
    const name = row.userName || row.roleName;
    if (!row.entityId || !name || row.isBackup) continue;
    out[row.entityId] = [...new Set([...(out[row.entityId] || []), name])];
  }
  return Object.fromEntries(Object.entries(out).map(([id, names]) => [id, names.join(', ')]));
}

export interface ProfileLists { type: ListValue[]; tax: ListValue[]; kyc: ListValue[]; country: ListValue[] }

export async function loadLists(host: SurfaceHost): Promise<ProfileLists> {
  type Raw = { values: Array<{ valueCode: string; valueLabel: string; displayOrder: number; isActive: boolean }> } | null;
  const result = await host.query<Record<keyof ProfileLists, Raw>>(LISTS, {}, 'cache-first');
  const values = (raw: Raw | undefined): ListValue[] => (raw?.values || [])
    .filter((value) => value.isActive !== false)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((value) => ({ code: value.valueCode, label: value.valueLabel }));
  return { type: values(result.data?.type), tax: values(result.data?.tax), kyc: values(result.data?.kyc), country: values(result.data?.country) };
}

const OVERRIDE = `mutation InvestorOverride($input: ManualOverrideInput!) {
  submitManualOverride(input: $input) { success errors { message } }
}`;

/** Store one attribute as a manual entry, effective from the user's As Of date. Returns what went wrong, or null. */
export async function writeAttribute(host: SurfaceHost, entityId: string, attributeCode: string, value: string, reason: string): Promise<string | null> {
  const result = await host.mutate<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(OVERRIDE, {
    input: { entityId, attributeCode, value, validFrom: host.asOfDate, overrideReason: reason.slice(0, 900) },
  });
  if (result.error) return result.error.message;
  const out = result.data?.submitManualOverride;
  return out?.success ? null : out?.errors?.[0]?.message || 'The change was not saved.';
}

const QUEUE = `query KycReviewQueue($asOfDate: Date, $knowledgeDate: DateTime) {
  kycReviewQueue(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    queue { asOf onHold investors items { kind investorId investor itemId aboutId about detailCode detail raisedOn dueOn rating ratingLabel extra } }
    errors { message }
  }
}`;

/** Everything across the investors that waits on a compliance decision, for holders of kyc.read. */
export async function loadQueue(host: SurfaceHost): Promise<{ data: KycQueue | null; error: string | null }> {
  const result = await host.query<{ kycReviewQueue: { queue: KycQueue | null; errors: Array<{ message: string }> } }>(QUEUE, dates(host), 'network-only');
  const failed = result.error?.message || result.data?.kycReviewQueue.errors[0]?.message;
  if (failed || !result.data?.kycReviewQueue.queue) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.kycReviewQueue.queue, error: null };
}

const HIT_REVIEW = `query KycHitReview($hitId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  kycHitReview(hitId: $hitId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    hitReview {
      workflowReady
      plan { hitId hit resultId subjectId subject subjectIsParty investors { id name } matchedName listType listSource score matchedOn details programme disposition
        fields { field label verdict list } agrees differs approvals }
      review { reviewId runId status itemId proposedDisposition proposedReason confidence approvalsRequired approvals canReview blocker }
    }
    errors { message }
  }
}`;

/** One hit set beside our record, field by field, and the review deciding it when one is open. */
export async function loadHitReview(host: SurfaceHost, hitId: string): Promise<{ data: KycHitReview | null; error: string | null }> {
  const result = await host.query<{ kycHitReview: { hitReview: KycHitReview | null; errors: Array<{ message: string }> } }>(HIT_REVIEW, { hitId, ...dates(host) }, 'network-only');
  const failed = result.error?.message || result.data?.kycHitReview.errors[0]?.message;
  if (failed || !result.data?.kycHitReview.hitReview) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.kycHitReview.hitReview, error: null };
}

const CHOOSE = `mutation KycChoose($reviewId: ID!, $items: JSON!) {
  chooseWorkflowReviewItems(reviewId: $reviewId, items: $items) { review { id status draft proposal } errors { message } }
}`;
const DECIDE = `mutation KycDecide($input: DecideWorkflowReviewInput!) {
  decideWorkflowReview(input: $input) { review { id status approvals approvalsRequired } errors { message } }
}`;

type Choice = { decision: 'APPROVE' | 'REJECT'; args?: Record<string, unknown>; note?: string };

/**
 * Record a reviewer's choice on one hit of a review. Once every hit in the review has a choice the
 * review is decided with them: approved when any change is approved, else rejected. A review that
 * needs two approvers stays open after the first. Returns what went wrong, or null.
 */
export async function chooseOnReview(host: SurfaceHost, reviewId: string, itemId: string, choice: Choice): Promise<{ error: string | null; decided: boolean; waiting: number }> {
  const chosen = await host.mutate<{ chooseWorkflowReviewItems: { review: { status: string; draft: Record<string, Choice> | null; proposal: { items?: Array<{ id: string }> } | null } | null; errors: Array<{ message: string }> } }>(CHOOSE, { reviewId, items: { [itemId]: choice } });
  const failed = chosen.error?.message || chosen.data?.chooseWorkflowReviewItems.errors[0]?.message;
  const review = chosen.data?.chooseWorkflowReviewItems.review;
  if (failed || !review) return { error: failed || 'The choice was not saved.', decided: false, waiting: 0 };
  const draft = review.draft || {};
  const items = review.proposal?.items || [];
  const waiting = items.filter((item) => !draft[item.id]).length;
  if (waiting) return { error: null, decided: false, waiting };
  const choices = Object.fromEntries(items.map((item) => [item.id, { decision: draft[item.id].decision, args: draft[item.id].args, note: draft[item.id].note }]));
  const anyApproved = Object.values(choices).some((one) => one.decision === 'APPROVE');
  const decided = await host.mutate<{ decideWorkflowReview: { review: { status: string } | null; errors: Array<{ message: string }> } }>(DECIDE, {
    input: { reviewId, outcome: anyApproved ? 'APPROVED' : 'REJECTED', decision: { items: choices } },
  });
  const decideFailed = decided.error?.message || decided.data?.decideWorkflowReview.errors[0]?.message;
  return { error: decideFailed || null, decided: !decideFailed, waiting: 0 };
}

const SET_UP = `mutation KycSetUpReview { setUpScreeningReview }`;
const START = `mutation KycStartReview($resultIds: [ID!], $hitIds: [ID!]) { startScreeningReview(resultIds: $resultIds, hitIds: $hitIds) }`;

/** Set up the client's KYC workflows (screening, KYC review, refresh, AML, administrator report) and their agents from the templates. Returns what went wrong, or null. */
export async function setUpScreeningReview(host: SurfaceHost): Promise<string | null> {
  const result = await host.mutate<{ setUpScreeningReview: unknown }>(SET_UP, {});
  return result.error?.message || null;
}

/** Start a review of one screening result's hits. Returns what went wrong, or null. */
export async function startScreeningReview(host: SurfaceHost, resultId: string): Promise<string | null> {
  const result = await host.mutate<{ startScreeningReview: unknown }>(START, { resultIds: [resultId] });
  return result.error?.message || null;
}

const AML_START = `mutation KycStartAmlReview($alertIds: [ID!]!) { startAmlAlertReview(alertIds: $alertIds) }`;
const SETUP_STATE = `query KycWorkflowSetup { kycWorkflowSetup }`;

/** Start an AML alert review of one alert. Returns what went wrong, or null. */
export async function startAmlAlertReview(host: SurfaceHost, alertId: string): Promise<string | null> {
  const result = await host.mutate<{ startAmlAlertReview: unknown }>(AML_START, { alertIds: [alertId] });
  return result.error?.message || null;
}

/** Whether the client's KYC workflows and agents are set up. */
export async function loadWorkflowSetup(host: SurfaceHost): Promise<{ data: KycWorkflowSetup | null; error: string | null }> {
  const result = await host.query<{ kycWorkflowSetup: KycWorkflowSetup }>(SETUP_STATE, {}, 'network-only');
  if (result.error || !result.data) return { data: null, error: result.error?.message || 'Nothing came back.' };
  return { data: result.data.kycWorkflowSetup, error: null };
}

const REGISTER = `query KycRegister($asOfDate: Date, $knowledgeDate: DateTime) {
  kycRegister(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    register {
      asOf investors standings { code label count } ratings { code label count }
      rows { investorId investor standing { code label } standingReason byAdministrator rating { code label } ratingApproved score approvedOn nextReview reviewState
        identifiedPct ownershipGaps beneficialOwners beneficialOwnersVerified lastScreened unscreened openHits openCases openRequirements openAlerts openItems
        fatca { code label } crs { code label } eligibility { code label } }
    }
    errors { message }
  }
}`;

/** Every investor's KYC standing, for holders of kyc.read. */
export async function loadRegister(host: SurfaceHost): Promise<{ data: KycRegister | null; error: string | null }> {
  const result = await host.query<{ kycRegister: { register: KycRegister | null; errors: Array<{ message: string }> } }>(REGISTER, dates(host), 'network-only');
  const failed = result.error?.message || result.data?.kycRegister.errors[0]?.message;
  if (failed || !result.data?.kycRegister.register) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.kycRegister.register, error: null };
}
