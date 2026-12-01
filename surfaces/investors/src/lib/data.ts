/**
 * Reads and writes for the investor surface, through the public GraphQL schema and with the
 * user's As Of and Knowledge dates. The platform works out the figures (investorPipeline and
 * investorSurface); the surface draws them.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { DocumentRow, Investor, ListValue, Pipeline } from './types';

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
      quarters { periodEnd label contributions distributions net cumulativeCalled cumulativeDistributed statementNav statements estimated }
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
