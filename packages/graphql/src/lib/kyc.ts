/**
 * Investor KYC and AML, as the investor surface's KYC and Parties tabs and its
 * ribbon read it (docs/INVESTOR_KYC_AML.md, 3.7 and 5.2 to 5.6).
 *
 * Two figures are the database's and are only passed through: the risk score
 * (kyc.assess_risk) and where the investor stands (kyc.investor_standing). The
 * rest is worked out here from the records, so the surface and read_surface
 * give the same answer:
 *
 *   effective ownership   the product of direct shares down each chain from the
 *                         investor to the party, summed across chains
 *   beneficial owner      a natural person at or over the policy's threshold (the
 *                         high-risk threshold when the investor is High), or a
 *                         controller; when there is none, the senior managing official
 *   ownership layers      the longest chain from the investor to a natural person
 *   ownership identified  direct ownership recorded at each level; under 100% shows a gap
 *   requirement coverage  verified or waived over the requirements of the case; evidence
 *                         that expires before the As Of date counts as Expired
 *
 * buildKycBook is arithmetic on plain records and is tested without a database.
 * loadInvestorKyc reads the records with the caller's As Of and Knowledge dates.
 * Values restricted to a permission the caller lacks do not come back; the
 * party says which are on file but hidden, so the screen can mask them.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, type EntityRow, type Rel } from './fund-surface';

/* ------------------------------------------------------------------ inputs */

export interface KycValue { code: string; value: string }
/** A record and every value it holds, multi-valued ones as several entries. */
export interface KycRecord { id: string; code: string; name: string; values: KycValue[] }

export interface KycRiskFactor {
  factor: string;
  label: string;
  reads: string;
  value: string | null;
  points: number;
  band: unknown;
  readFrom: unknown;
  prohibits: boolean;
}
export interface KycRisk {
  score: number;
  rating: string;
  prohibitedBy: string[];
  factors: KycRiskFactor[];
  bands: Array<{ rating: string; from: number }>;
  hasPolicy: boolean;
}
export interface KycStandingRow {
  standing: string;
  stored: string;
  because: string | null;
  nextReview: string | null;
  holdHitId: string | null;
  caseId: string | null;
  fundId: string | null;
  byAdministrator: boolean;
}
export interface KycPolicy {
  uboThresholdPct: number;
  highRiskUboThresholdPct: number;
  reviewNoticeDays: number;
  refreshMonths: Record<string, number>;
  approvalsByRating: Record<string, number>;
  approvalsByHitList: Record<string, number>;
  dueLevelByRating: Record<string, string>;
}

export interface KycInput {
  asOf: string;
  investor: KycRecord;
  /** Labels by list code, then value code. */
  labels: Record<string, Record<string, string>>;
  risk: KycRisk | null;
  standing: KycStandingRow | null;
  policy: KycPolicy | null;
  cases: Array<KycRecord & { fundId: string | null; fundName: string | null }>;
  requirements: Array<KycRecord & { caseId: string; partyId: string | null }>;
  parties: KycRecord[];
  roles: Array<KycRecord & { partyId: string; throughId: string | null }>;
  screenings: Array<KycRecord & { subjectId: string; caseId: string | null }>;
  hits: Array<KycRecord & { screeningId: string }>;
  /** AML alerts on the investor; SAR fields are never read here. */
  alerts?: KycRecord[];
  /** Restricted values on file that the caller may not read: record id → attribute codes. */
  hidden: Record<string, Array<{ code: string; hint: string | null }>>;
}

/* ----------------------------------------------------------------- outputs */

export interface KycLabelled { code: string | null; label: string | null }

export interface KycRequirementView {
  id: string;
  name: string;
  type: KycLabelled;
  /** The status as stored, except Expired once the evidence has expired by the As Of date. */
  status: KycLabelled;
  storedStatus: string | null;
  rule: string | null;
  partyId: string | null;
  partyName: string | null;
  requestedOn: string | null;
  receivedOn: string | null;
  verifiedOn: string | null;
  verifiedBy: string | null;
  expiresOn: string | null;
  /** Expires within 30 days of the As Of date and not yet expired. */
  expiringSoon: boolean;
  waiverReason: string | null;
}

export interface KycCoverage { total: number; met: number; outstanding: number; received: number; expired: number; blocked: number }

export interface KycCaseView {
  id: string;
  code: string;
  name: string;
  type: KycLabelled;
  trigger: KycLabelled;
  status: KycLabelled;
  open: boolean;
  level: KycLabelled;
  openedOn: string | null;
  dueOn: string | null;
  overdue: boolean;
  decidedOn: string | null;
  decidedBy: string | null;
  score: number | null;
  proposedRating: KycLabelled;
  approvedRating: KycLabelled;
  overrideReason: string | null;
  decisionNote: string | null;
  conditions: string | null;
  sourceOfFunds: string | null;
  runId: string | null;
  fundId: string | null;
  fundName: string | null;
  /** Approvals the policy asks for at the case's rating. */
  approvalsNeeded: number | null;
  requirements: KycRequirementView[];
  coverage: KycCoverage;
}

export interface KycHitView {
  id: string;
  name: string;
  matchedName: string | null;
  listType: KycLabelled;
  listSource: string | null;
  score: number | null;
  matchedOn: string[];
  details: string | null;
  disposition: KycLabelled;
  reason: string | null;
  decidedBy: string | null;
  decidedOn: string | null;
  /** The list record's own profile, for comparing with our record. */
  listBorn: string | null;
  listNationalities: KycLabelled[];
  listResidence: KycLabelled;
  listOtherNames: string[];
  programme: string | null;
}

export interface KycAlertView {
  id: string;
  name: string;
  type: KycLabelled;
  raisedOn: string | null;
  amount: number | null;
  detail: string | null;
  status: KycLabelled;
  reason: string | null;
  open: boolean;
}

export interface KycScreeningView {
  id: string;
  name: string;
  subjectId: string;
  subjectName: string;
  provider: KycLabelled;
  providerRef: string | null;
  kind: KycLabelled;
  runAt: string | null;
  lists: string[];
  outcome: KycLabelled;
  hitCount: number | null;
  caseId: string | null;
  hits: KycHitView[];
}

export interface KycRoleView {
  id: string;
  name: string;
  type: KycLabelled;
  ownershipPct: number | null;
  throughId: string | null;
  throughName: string | null;
  controlBasis: string | null;
  start: string | null;
  end: string | null;
}

export interface KycPartyView {
  id: string;
  code: string;
  name: string;
  kind: KycLabelled;
  naturalPerson: boolean;
  legalName: string | null;
  otherNames: string[];
  /** Residence for a person, incorporation for an entity. */
  country: KycLabelled;
  nationalities: KycLabelled[];
  pep: KycLabelled;
  pepPosition: string | null;
  bearerShares: boolean | null;
  verified: KycLabelled;
  idType: KycLabelled;
  idExpiresOn: string | null;
  /** Restricted identity fields; null when not on file or not readable (see masked). */
  birthDate: string | null;
  address: string | null;
  idNumber: string | null;
  taxId: string | null;
  /** Restricted fields on file the caller may not read, with the platform's hint (last characters). */
  masked: Array<{ code: string; hint: string | null }>;
  effectivePct: number | null;
  /** How the effective share is made: one line per chain, e.g. ["60% of Holm Holdings Ltd × 53.3%"]. */
  chains: Array<{ via: string[]; pct: number }>;
  beneficialOwner: boolean;
  /** Why a beneficial owner: OWNERSHIP, CONTROL or SENIOR_MANAGING_OFFICIAL. */
  beneficialBecause: string | null;
  roles: KycRoleView[];
  latestScreening: { id: string; runAt: string | null; outcome: KycLabelled; provider: KycLabelled } | null;
  openHits: number;
}

/** One row of the ownership and control tree. */
export interface KycTreeRow {
  key: string;
  section: 'OWNERSHIP' | 'CONTROL' | 'SIGNATORIES';
  parentKey: string | null;
  depth: number;
  /** Null on a gap row and on the investor's own row. */
  partyId: string | null;
  roleId: string | null;
  label: string;
  role: KycLabelled;
  directPct: number | null;
  effectivePct: number | null;
  gap: boolean;
}

export interface KycOwnership {
  /** Direct ownership recorded directly under the investor, a percent. */
  identifiedPct: number | null;
  /** Every level that adds up to under 100%: the record above and what is missing. */
  gaps: Array<{ ofId: string | null; ofName: string; missingPct: number }>;
  layers: number;
  thresholdPct: number;
  /** True when no owner reaches the threshold and no one controls, so the senior managing official is named. */
  seniorOfficialNamed: boolean;
  beneficialOwners: number;
  beneficialOwnersVerified: number;
  tree: KycTreeRow[];
}

export interface KycStandingView {
  standing: KycLabelled;
  stored: KycLabelled;
  because: string | null;
  /** One sentence on why, for the ribbon's banner and its how. */
  reason: string | null;
  nextReview: string | null;
  /** Within the policy's notice days of the next review, or past it. */
  reviewState: 'OK' | 'SOON' | 'PAST' | 'NONE';
  holdHitId: string | null;
  holdSubject: string | null;
  holdList: string | null;
  caseId: string | null;
  fundId: string | null;
  fundName: string | null;
  byAdministrator: boolean;
}

export interface KycProfile {
  rating: KycLabelled;
  approvedOn: string | null;
  nextReview: string | null;
  legalForm: KycLabelled;
  fatca: KycLabelled;
  crs: KycLabelled;
  giin: string | null;
  lei: string | null;
  registrationNo: string | null;
  eligibility: KycLabelled[];
  ongoingMonitoring: boolean | null;
  sourceOfWealth: string | null;
}

export interface KycBook {
  asOf: string;
  investorId: string;
  investorName: string;
  profile: KycProfile;
  standing: KycStandingView | null;
  risk: (KycRisk & { ratingLabel: string | null; factors: Array<KycRiskFactor & { valueLabel: string | null }> }) | null;
  policy: KycPolicy | null;
  cases: KycCaseView[];
  parties: KycPartyView[];
  ownership: KycOwnership;
  screenings: KycScreeningView[];
  alerts: KycAlertView[];
  /** Open hits, open cases, outstanding requirements on open cases, and open or escalated AML alerts. */
  openItems: { hits: number; cases: number; requirements: number; alerts: number };
}

/* ------------------------------------------------------------- the lists */

/** Which list labels each coded field. */
export const KYC_LISTS: Record<string, string> = {
  INVESTOR_KYC_STATUS: 'INVESTOR_KYC_STATUS',
  INVESTOR_RISK_RATING: 'INVESTOR_RISK_RATING',
  INVESTOR_LEGAL_FORM: 'INVESTOR_LEGAL_FORM',
  INVESTOR_FATCA_CLASS: 'FATCA_CLASS',
  INVESTOR_CRS_CLASS: 'CRS_CLASS',
  INVESTOR_ELIGIBILITY: 'INVESTOR_ELIGIBILITY',
  KYCCASE_TYPE: 'KYC_CASE_TYPE',
  KYCCASE_TRIGGER: 'KYC_CASE_TRIGGER',
  KYCCASE_STATUS: 'KYC_CASE_STATUS',
  KYCCASE_DUE_LEVEL: 'KYC_DUE_LEVEL',
  KYCCASE_RISK_PROPOSED: 'INVESTOR_RISK_RATING',
  KYCCASE_RISK_APPROVED: 'INVESTOR_RISK_RATING',
  KYCREQ_TYPE: 'KYC_REQUIREMENT_TYPE',
  KYCREQ_STATUS: 'KYC_REQUIREMENT_STATUS',
  KYCPARTY_KIND: 'KYC_PARTY_KIND',
  KYCPARTY_RESIDENCE: 'COUNTRY',
  KYCPARTY_INCORPORATED_IN: 'COUNTRY',
  KYCPARTY_NATIONALITY: 'COUNTRY',
  KYCPARTY_ID_TYPE: 'KYC_ID_TYPE',
  KYCPARTY_PEP_CLASS: 'PEP_CLASS',
  KYCPARTY_VERIFIED: 'KYC_VERIFICATION',
  KYCROLE_TYPE: 'KYC_ROLE_TYPE',
  SCREEN_PROVIDER: 'SCREENING_PROVIDER',
  SCREEN_LISTS: 'SCREENING_LIST_TYPE',
  SCREEN_KIND: 'SCREENING_KIND',
  SCREEN_OUTCOME: 'SCREENING_OUTCOME',
  SCRHIT_LIST_TYPE: 'SCREENING_LIST_TYPE',
  SCRHIT_DISPOSITION: 'SCREENING_DISPOSITION',
  SCRHIT_LIST_NATIONALITY: 'COUNTRY',
  SCRHIT_LIST_RESIDENCE: 'COUNTRY',
  AMLALERT_TYPE: 'AML_ALERT_TYPE',
  AMLALERT_STATUS: 'AML_ALERT_STATUS',
};

/** The KYC attributes the loader reads, on the investor and on each KYC record. */
export const KYC_CODES = [
  'INVESTOR_KYC_STATUS', 'INVESTOR_RISK_RATING', 'INVESTOR_KYC_APPROVED_ON', 'INVESTOR_KYC_NEXT_REVIEW', 'INVESTOR_LEGAL_FORM',
  'INVESTOR_REGISTRATION_NO', 'INVESTOR_LEI', 'INVESTOR_FATCA_CLASS', 'INVESTOR_CRS_CLASS', 'INVESTOR_GIIN', 'INVESTOR_ELIGIBILITY',
  'INVESTOR_SOURCE_OF_WEALTH', 'INVESTOR_ONGOING_MONITORING',
  'KYCCASE_TYPE', 'KYCCASE_TRIGGER', 'KYCCASE_STATUS', 'KYCCASE_DUE_LEVEL', 'KYCCASE_OPENED_ON', 'KYCCASE_DUE_ON', 'KYCCASE_RISK_SCORE',
  'KYCCASE_RISK_PROPOSED', 'KYCCASE_RISK_APPROVED', 'KYCCASE_OVERRIDE_REASON', 'KYCCASE_SOURCE_OF_FUNDS', 'KYCCASE_DECISION_NOTE',
  'KYCCASE_CONDITIONS', 'KYCCASE_DECIDED_ON', 'KYCCASE_DECIDED_BY', 'KYCCASE_RUN_ID',
  'KYCREQ_TYPE', 'KYCREQ_STATUS', 'KYCREQ_REQUESTED_ON', 'KYCREQ_RECEIVED_ON', 'KYCREQ_VERIFIED_ON', 'KYCREQ_VERIFIED_BY',
  'KYCREQ_EXPIRES_ON', 'KYCREQ_WAIVER_REASON', 'KYCREQ_RULE',
  'KYCPARTY_KIND', 'KYCPARTY_LEGAL_NAME', 'KYCPARTY_OTHER_NAMES', 'KYCPARTY_BIRTH_DATE', 'KYCPARTY_NATIONALITY', 'KYCPARTY_RESIDENCE',
  'KYCPARTY_INCORPORATED_IN', 'KYCPARTY_ADDRESS', 'KYCPARTY_ID_TYPE', 'KYCPARTY_ID_NUMBER', 'KYCPARTY_ID_EXPIRES_ON', 'KYCPARTY_TAX_ID',
  'KYCPARTY_PEP_CLASS', 'KYCPARTY_PEP_POSITION', 'KYCPARTY_BEARER_SHARES', 'KYCPARTY_VERIFIED',
  'KYCROLE_TYPE', 'KYCROLE_OWNERSHIP_PCT', 'KYCROLE_CONTROL_BASIS', 'KYCROLE_START', 'KYCROLE_END',
  'SCREEN_PROVIDER', 'SCREEN_PROVIDER_REF', 'SCREEN_LISTS', 'SCREEN_RUN_AT', 'SCREEN_KIND', 'SCREEN_NAME_USED', 'SCREEN_HIT_COUNT', 'SCREEN_OUTCOME',
  'SCRHIT_MATCHED_NAME', 'SCRHIT_LIST_TYPE', 'SCRHIT_LIST_SOURCE', 'SCRHIT_SCORE', 'SCRHIT_MATCHED_ON', 'SCRHIT_DETAILS', 'SCRHIT_DISPOSITION',
  'SCRHIT_REASON', 'SCRHIT_DECIDED_BY', 'SCRHIT_DECIDED_ON',
  'SCRHIT_LIST_BORN', 'SCRHIT_LIST_NATIONALITY', 'SCRHIT_LIST_RESIDENCE', 'SCRHIT_LIST_OTHER_NAMES', 'SCRHIT_PROGRAMME',
  // AML alerts: never the SAR fields (kyc.sar only).
  'AMLALERT_TYPE', 'AMLALERT_RAISED_ON', 'AMLALERT_AMOUNT', 'AMLALERT_DETAIL', 'AMLALERT_STATUS', 'AMLALERT_REASON',
] as const;

/* ------------------------------------------------------------- arithmetic */

const OPEN_CASE = new Set(['OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL']);
const MET = new Set(['VERIFIED', 'WAIVED']);
const OWNING = new Set(['OWNER', 'GENERAL_PARTNER']);
const CONTROL = new Set(['CONTROLLER', 'DIRECTOR', 'SENIOR_MANAGING_OFFICIAL', 'TRUSTEE', 'SETTLOR', 'PROTECTOR', 'BENEFICIARY', 'INVESTMENT_ADVISER']);
const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;

function firstOf(record: { values: KycValue[] }, code: string): string | null {
  const hit = record.values.find((value) => value.code === code && value.value !== '');
  return hit ? hit.value : null;
}
function allOf(record: { values: KycValue[] }, code: string): string[] {
  return [...new Set(record.values.filter((value) => value.code === code && value.value !== '').map((value) => value.value))].sort();
}
function numberOf(record: { values: KycValue[] }, code: string): number | null {
  const raw = firstOf(record, code);
  if (raw == null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}
function boolOf(record: { values: KycValue[] }, code: string): boolean | null {
  const raw = firstOf(record, code);
  if (raw == null) return null;
  return ['true', 't', '1', 'yes'].includes(raw.toLowerCase());
}
const dayOf = (value: string | null) => (value ? value.slice(0, 10) : null);

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A coded value with its list label; the code stands in when the list has no label for it. */
export function labelled(labels: KycInput['labels'], fieldCode: string, code: string | null): KycLabelled {
  if (!code) return { code: null, label: null };
  const list = KYC_LISTS[fieldCode];
  return { code, label: (list && labels[list]?.[code]) || code };
}

/** A requirement's status at the As Of date: Expired once its evidence has expired, whatever is stored. */
export function requirementStatus(stored: string | null, expiresOn: string | null, asOf: string): string | null {
  if (expiresOn && expiresOn < asOf && stored && MET.has(stored)) return 'EXPIRED';
  if (expiresOn && expiresOn < asOf && stored === 'RECEIVED') return 'EXPIRED';
  return stored;
}

export function coverageOf(requirements: Array<Pick<KycRequirementView, 'status'>>, blocking: (index: number) => boolean = () => true): KycCoverage {
  const out: KycCoverage = { total: requirements.length, met: 0, outstanding: 0, received: 0, expired: 0, blocked: 0 };
  requirements.forEach((requirement, index) => {
    const status = requirement.status.code;
    if (status && MET.has(status)) out.met += 1;
    else {
      if (status === 'RECEIVED') out.received += 1;
      else if (status === 'EXPIRED') out.expired += 1;
      else out.outstanding += 1;
      if (blocking(index)) out.blocked += 1;
    }
  });
  return out;
}

/** Cases open first, then the latest first. */
export function caseOrder(a: Pick<KycCaseView, 'open' | 'openedOn' | 'decidedOn'>, b: Pick<KycCaseView, 'open' | 'openedOn' | 'decidedOn'>): number {
  if (a.open !== b.open) return a.open ? -1 : 1;
  const left = a.decidedOn || a.openedOn || '';
  const right = b.decidedOn || b.openedOn || '';
  return right.localeCompare(left);
}

interface RoleEdge { roleId: string; partyId: string; throughId: string | null; type: string | null; pct: number | null }

/**
 * Every owning chain from the investor to each party: the parties passed through and the
 * product of the direct shares. A chain stops at a cycle and at twelve levels.
 */
export function ownershipChains(edges: readonly RoleEdge[]): Map<string, Array<{ via: string[]; pct: number }>> {
  const owning = edges.filter((edge) => edge.type && OWNING.has(edge.type) && edge.pct != null);
  const out = new Map<string, Array<{ via: string[]; pct: number }>>();
  const walk = (holder: string | null, share: number, via: string[]) => {
    if (via.length >= 12) return;
    for (const edge of owning.filter((candidate) => candidate.throughId === holder)) {
      if (via.includes(edge.partyId)) continue;
      const pct = share * (edge.pct as number) / 100;
      const list = out.get(edge.partyId) || [];
      list.push({ via, pct: round(pct * 100) });
      out.set(edge.partyId, list);
      walk(edge.partyId, pct, [...via, edge.partyId]);
    }
  };
  walk(null, 1, []);
  return out;
}

/** The longest owning or controlling chain from the investor to a party. */
export function ownershipLayers(edges: readonly RoleEdge[]): number {
  const chain = edges.filter((edge) => edge.type && (OWNING.has(edge.type) || edge.type === 'CONTROLLER'));
  let deepest = 0;
  const walk = (holder: string | null, depth: number, seen: string[]) => {
    if (depth >= 12) return;
    for (const edge of chain.filter((candidate) => candidate.throughId === holder)) {
      if (seen.includes(edge.partyId)) continue;
      deepest = Math.max(deepest, depth + 1);
      walk(edge.partyId, depth + 1, [...seen, edge.partyId]);
    }
  };
  walk(null, 0, []);
  return deepest;
}

/** Each level whose recorded direct ownership is under 100%: the investor (null) or an owning party. */
export function ownershipGaps(edges: readonly RoleEdge[]): Array<{ ofId: string | null; recordedPct: number; missingPct: number }> {
  const owning = edges.filter((edge) => edge.type && OWNING.has(edge.type) && edge.pct != null);
  if (!owning.length) return [];
  const holders = new Set<string | null>([null, ...owning.filter((edge) => owning.some((child) => child.throughId === edge.partyId)).map((edge) => edge.partyId)]);
  const out: Array<{ ofId: string | null; recordedPct: number; missingPct: number }> = [];
  for (const holder of holders) {
    const recorded = owning.filter((edge) => edge.throughId === holder).reduce((total, edge) => total + (edge.pct as number), 0);
    if (recorded < 100 - 0.0001) out.push({ ofId: holder, recordedPct: round(recorded, 4), missingPct: round(100 - recorded, 4) });
  }
  return out;
}

/* ----------------------------------------------------------------- the book */

export function buildKycBook(input: KycInput): KycBook {
  const { asOf, labels } = input;
  const lab = (field: string, code: string | null) => labelled(labels, field, code);
  const inv = input.investor;
  const partyName = new Map(input.parties.map((party) => [party.id, party.name]));

  /* policy threshold: the high-risk one when the investor is rated High or Prohibited */
  const rating = firstOf(inv, 'INVESTOR_RISK_RATING');
  const highRisk = rating === 'HIGH' || rating === 'PROHIBITED';
  const thresholdPct = input.policy ? (highRisk ? input.policy.highRiskUboThresholdPct : input.policy.uboThresholdPct) : 25;

  /* roles in force at the As Of date: an ended role leaves the tree at its end date */
  const roles = input.roles.filter((role) => {
    const end = dayOf(firstOf(role, 'KYCROLE_END'));
    return !end || end >= asOf;
  });
  const edges: RoleEdge[] = roles.map((role) => ({
    roleId: role.id, partyId: role.partyId, throughId: role.throughId,
    type: firstOf(role, 'KYCROLE_TYPE'), pct: numberOf(role, 'KYCROLE_OWNERSHIP_PCT'),
  }));
  const chains = ownershipChains(edges);
  const effective = new Map([...chains.entries()].map(([id, list]) => [id, round(list.reduce((total, chain) => total + chain.pct, 0))]));

  /* beneficial owners */
  const natural = (id: string) => firstOf(input.parties.find((party) => party.id === id) || { values: [] }, 'KYCPARTY_KIND') === 'NATURAL_PERSON';
  const because = new Map<string, string>();
  for (const party of input.parties) {
    if (!natural(party.id)) continue;
    const share = effective.get(party.id) ?? 0;
    if (share >= thresholdPct - 0.00005) because.set(party.id, 'OWNERSHIP');
    else if (edges.some((edge) => edge.partyId === party.id && edge.type === 'CONTROLLER')) because.set(party.id, 'CONTROL');
  }
  // A controlling entity still counts as control for whether an official is named.
  const anyControl = because.size > 0 || edges.some((edge) => edge.type === 'CONTROLLER');
  const seniorOfficialNamed = !anyControl && edges.some((edge) => edge.type === 'SENIOR_MANAGING_OFFICIAL');
  if (seniorOfficialNamed) {
    for (const edge of edges) if (edge.type === 'SENIOR_MANAGING_OFFICIAL') because.set(edge.partyId, 'SENIOR_MANAGING_OFFICIAL');
  }

  /* screenings and hits */
  const screenings: KycScreeningView[] = input.screenings.map((screening) => ({
    id: screening.id,
    name: screening.name,
    subjectId: screening.subjectId,
    subjectName: screening.subjectId === inv.id ? inv.name : partyName.get(screening.subjectId) || firstOf(screening, 'SCREEN_NAME_USED') || 'Name',
    provider: lab('SCREEN_PROVIDER', firstOf(screening, 'SCREEN_PROVIDER')),
    providerRef: firstOf(screening, 'SCREEN_PROVIDER_REF'),
    kind: lab('SCREEN_KIND', firstOf(screening, 'SCREEN_KIND')),
    runAt: firstOf(screening, 'SCREEN_RUN_AT'),
    lists: allOf(screening, 'SCREEN_LISTS').map((code) => lab('SCREEN_LISTS', code).label || code),
    outcome: lab('SCREEN_OUTCOME', firstOf(screening, 'SCREEN_OUTCOME')),
    hitCount: numberOf(screening, 'SCREEN_HIT_COUNT'),
    caseId: screening.caseId,
    hits: input.hits.filter((hit) => hit.screeningId === screening.id).map((hit) => ({
      id: hit.id,
      name: hit.name,
      matchedName: firstOf(hit, 'SCRHIT_MATCHED_NAME'),
      listType: lab('SCRHIT_LIST_TYPE', firstOf(hit, 'SCRHIT_LIST_TYPE')),
      listSource: firstOf(hit, 'SCRHIT_LIST_SOURCE'),
      score: numberOf(hit, 'SCRHIT_SCORE'),
      matchedOn: allOf(hit, 'SCRHIT_MATCHED_ON'),
      details: firstOf(hit, 'SCRHIT_DETAILS'),
      disposition: lab('SCRHIT_DISPOSITION', firstOf(hit, 'SCRHIT_DISPOSITION') || 'OPEN'),
      reason: firstOf(hit, 'SCRHIT_REASON'),
      decidedBy: firstOf(hit, 'SCRHIT_DECIDED_BY'),
      decidedOn: dayOf(firstOf(hit, 'SCRHIT_DECIDED_ON')),
      listBorn: firstOf(hit, 'SCRHIT_LIST_BORN'),
      listNationalities: allOf(hit, 'SCRHIT_LIST_NATIONALITY').map((code) => lab('SCRHIT_LIST_NATIONALITY', code)),
      listResidence: lab('SCRHIT_LIST_RESIDENCE', firstOf(hit, 'SCRHIT_LIST_RESIDENCE')),
      listOtherNames: allOf(hit, 'SCRHIT_LIST_OTHER_NAMES'),
      programme: firstOf(hit, 'SCRHIT_PROGRAMME'),
    })),
  })).sort((a, b) => (b.runAt || '').localeCompare(a.runAt || ''));
  const openHit = (hit: KycHitView) => hit.disposition.code === 'OPEN' || hit.disposition.code === 'ESCALATED';

  /* AML alerts */
  const alerts: KycAlertView[] = (input.alerts || []).map((alert) => {
    const status = firstOf(alert, 'AMLALERT_STATUS') || 'OPEN';
    return {
      id: alert.id,
      name: alert.name,
      type: lab('AMLALERT_TYPE', firstOf(alert, 'AMLALERT_TYPE')),
      raisedOn: dayOf(firstOf(alert, 'AMLALERT_RAISED_ON')),
      amount: numberOf(alert, 'AMLALERT_AMOUNT'),
      detail: firstOf(alert, 'AMLALERT_DETAIL'),
      status: lab('AMLALERT_STATUS', status),
      reason: firstOf(alert, 'AMLALERT_REASON'),
      open: status === 'OPEN' || status === 'ESCALATED',
    };
  }).sort((a, b) => Number(b.open) - Number(a.open) || (b.raisedOn || '').localeCompare(a.raisedOn || ''));

  /* parties */
  const parties: KycPartyView[] = input.parties.map((party) => {
    const kind = firstOf(party, 'KYCPARTY_KIND');
    const person = kind === 'NATURAL_PERSON';
    const countryField = person ? 'KYCPARTY_RESIDENCE' : 'KYCPARTY_INCORPORATED_IN';
    const own = screenings.filter((screening) => screening.subjectId === party.id);
    const latest = own[0];
    const partyRoles: KycRoleView[] = input.roles.filter((role) => role.partyId === party.id).map((role) => ({
      id: role.id,
      name: role.name,
      type: lab('KYCROLE_TYPE', firstOf(role, 'KYCROLE_TYPE')),
      ownershipPct: numberOf(role, 'KYCROLE_OWNERSHIP_PCT'),
      throughId: role.throughId,
      throughName: role.throughId ? partyName.get(role.throughId) || null : null,
      controlBasis: firstOf(role, 'KYCROLE_CONTROL_BASIS'),
      start: dayOf(firstOf(role, 'KYCROLE_START')),
      end: dayOf(firstOf(role, 'KYCROLE_END')),
    })).sort((a, b) => (a.end ? 1 : 0) - (b.end ? 1 : 0) || (b.start || '').localeCompare(a.start || ''));
    return {
      id: party.id,
      code: party.code,
      name: party.name,
      kind: lab('KYCPARTY_KIND', kind),
      naturalPerson: person,
      legalName: firstOf(party, 'KYCPARTY_LEGAL_NAME'),
      otherNames: allOf(party, 'KYCPARTY_OTHER_NAMES'),
      country: lab(countryField, firstOf(party, countryField)),
      nationalities: allOf(party, 'KYCPARTY_NATIONALITY').map((code) => lab('KYCPARTY_NATIONALITY', code)),
      pep: lab('KYCPARTY_PEP_CLASS', firstOf(party, 'KYCPARTY_PEP_CLASS')),
      pepPosition: firstOf(party, 'KYCPARTY_PEP_POSITION'),
      bearerShares: boolOf(party, 'KYCPARTY_BEARER_SHARES'),
      verified: lab('KYCPARTY_VERIFIED', firstOf(party, 'KYCPARTY_VERIFIED')),
      idType: lab('KYCPARTY_ID_TYPE', firstOf(party, 'KYCPARTY_ID_TYPE')),
      idExpiresOn: dayOf(firstOf(party, 'KYCPARTY_ID_EXPIRES_ON')),
      birthDate: dayOf(firstOf(party, 'KYCPARTY_BIRTH_DATE')),
      address: firstOf(party, 'KYCPARTY_ADDRESS'),
      idNumber: firstOf(party, 'KYCPARTY_ID_NUMBER'),
      taxId: firstOf(party, 'KYCPARTY_TAX_ID'),
      masked: input.hidden[party.id] || [],
      effectivePct: effective.get(party.id) ?? null,
      chains: (chains.get(party.id) || []).map((chain) => ({ via: chain.via.map((id) => partyName.get(id) || 'Party'), pct: chain.pct })),
      beneficialOwner: because.has(party.id),
      beneficialBecause: because.get(party.id) || null,
      roles: partyRoles,
      latestScreening: latest ? { id: latest.id, runAt: latest.runAt, outcome: latest.outcome, provider: latest.provider } : null,
      openHits: own.reduce((total, screening) => total + screening.hits.filter(openHit).length, 0),
    };
  }).sort((a, b) => (b.effectivePct ?? -1) - (a.effectivePct ?? -1) || a.name.localeCompare(b.name));

  /* the ownership and control tree */
  const tree: KycTreeRow[] = [];
  const gaps = ownershipGaps(edges);
  const addOwners = (holder: string | null, parentKey: string, depth: number, seen: string[]) => {
    const under = edges.filter((edge) => edge.type && OWNING.has(edge.type) && edge.throughId === holder && !seen.includes(edge.partyId))
      .sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));
    for (const edge of under) {
      const key = `own:${edge.roleId}`;
      tree.push({
        key, section: 'OWNERSHIP', parentKey, depth, partyId: edge.partyId, roleId: edge.roleId, label: partyName.get(edge.partyId) || 'Party',
        role: lab('KYCROLE_TYPE', edge.type), directPct: edge.pct, effectivePct: effective.get(edge.partyId) ?? null, gap: false,
      });
      addOwners(edge.partyId, key, depth + 1, [...seen, edge.partyId]);
    }
    const gap = gaps.find((candidate) => candidate.ofId === holder);
    if (gap) {
      tree.push({
        key: `gap:${holder || 'investor'}`, section: 'OWNERSHIP', parentKey, depth, partyId: null, roleId: null, label: 'Owners not identified',
        role: { code: null, label: null }, directPct: gap.missingPct, effectivePct: null, gap: true,
      });
    }
  };
  tree.push({ key: 'investor', section: 'OWNERSHIP', parentKey: null, depth: 0, partyId: null, roleId: null, label: inv.name, role: { code: null, label: null }, directPct: null, effectivePct: 100, gap: false });
  addOwners(null, 'investor', 1, []);
  for (const edge of edges.filter((candidate) => candidate.type && CONTROL.has(candidate.type))) {
    tree.push({ key: `ctl:${edge.roleId}`, section: 'CONTROL', parentKey: null, depth: 1, partyId: edge.partyId, roleId: edge.roleId, label: partyName.get(edge.partyId) || 'Party', role: lab('KYCROLE_TYPE', edge.type), directPct: edge.pct, effectivePct: null, gap: false });
  }
  for (const edge of edges.filter((candidate) => candidate.type === 'SIGNATORY')) {
    tree.push({ key: `sig:${edge.roleId}`, section: 'SIGNATORIES', parentKey: null, depth: 1, partyId: edge.partyId, roleId: edge.roleId, label: partyName.get(edge.partyId) || 'Party', role: lab('KYCROLE_TYPE', edge.type), directPct: null, effectivePct: null, gap: false });
  }
  const direct = edges.filter((edge) => edge.type && OWNING.has(edge.type) && edge.throughId == null && edge.pct != null);
  const owners = parties.filter((party) => party.beneficialOwner);

  /* cases and their requirements */
  const cases: KycCaseView[] = input.cases.map((record) => {
    const status = firstOf(record, 'KYCCASE_STATUS');
    const open = !!status && OPEN_CASE.has(status);
    const dueOn = dayOf(firstOf(record, 'KYCCASE_DUE_ON'));
    const proposed = firstOf(record, 'KYCCASE_RISK_PROPOSED');
    const approved = firstOf(record, 'KYCCASE_RISK_APPROVED');
    const caseRating = approved || proposed;
    const requirements: KycRequirementView[] = input.requirements.filter((requirement) => requirement.caseId === record.id).map((requirement) => {
      const stored = firstOf(requirement, 'KYCREQ_STATUS');
      const expiresOn = dayOf(firstOf(requirement, 'KYCREQ_EXPIRES_ON'));
      const effectiveStatus = requirementStatus(stored, expiresOn, asOf);
      return {
        id: requirement.id,
        name: requirement.name,
        type: lab('KYCREQ_TYPE', firstOf(requirement, 'KYCREQ_TYPE')),
        status: lab('KYCREQ_STATUS', effectiveStatus),
        storedStatus: stored,
        rule: firstOf(requirement, 'KYCREQ_RULE'),
        partyId: requirement.partyId,
        partyName: requirement.partyId ? partyName.get(requirement.partyId) || null : null,
        requestedOn: dayOf(firstOf(requirement, 'KYCREQ_REQUESTED_ON')),
        receivedOn: dayOf(firstOf(requirement, 'KYCREQ_RECEIVED_ON')),
        verifiedOn: dayOf(firstOf(requirement, 'KYCREQ_VERIFIED_ON')),
        verifiedBy: firstOf(requirement, 'KYCREQ_VERIFIED_BY'),
        expiresOn,
        expiringSoon: !!expiresOn && expiresOn >= asOf && expiresOn <= addDays(asOf, 30),
        waiverReason: firstOf(requirement, 'KYCREQ_WAIVER_REASON'),
      };
    }).sort((a, b) => (a.partyName ? 1 : 0) - (b.partyName ? 1 : 0) || (a.type.label || '').localeCompare(b.type.label || '') || (a.partyName || '').localeCompare(b.partyName || ''));
    return {
      id: record.id,
      code: record.code,
      name: record.name,
      type: lab('KYCCASE_TYPE', firstOf(record, 'KYCCASE_TYPE')),
      trigger: lab('KYCCASE_TRIGGER', firstOf(record, 'KYCCASE_TRIGGER')),
      status: lab('KYCCASE_STATUS', status),
      open,
      level: lab('KYCCASE_DUE_LEVEL', firstOf(record, 'KYCCASE_DUE_LEVEL')),
      openedOn: dayOf(firstOf(record, 'KYCCASE_OPENED_ON')),
      dueOn,
      overdue: open && !!dueOn && dueOn < asOf,
      decidedOn: dayOf(firstOf(record, 'KYCCASE_DECIDED_ON')),
      decidedBy: firstOf(record, 'KYCCASE_DECIDED_BY'),
      score: numberOf(record, 'KYCCASE_RISK_SCORE'),
      proposedRating: lab('KYCCASE_RISK_PROPOSED', proposed),
      approvedRating: lab('KYCCASE_RISK_APPROVED', approved),
      overrideReason: firstOf(record, 'KYCCASE_OVERRIDE_REASON'),
      decisionNote: firstOf(record, 'KYCCASE_DECISION_NOTE'),
      conditions: firstOf(record, 'KYCCASE_CONDITIONS'),
      sourceOfFunds: firstOf(record, 'KYCCASE_SOURCE_OF_FUNDS'),
      runId: firstOf(record, 'KYCCASE_RUN_ID'),
      fundId: record.fundId,
      fundName: record.fundName,
      approvalsNeeded: caseRating && input.policy ? input.policy.approvalsByRating[caseRating] ?? null : null,
      requirements,
      coverage: coverageOf(requirements),
    };
  }).sort(caseOrder);

  /* standing */
  let standing: KycStandingView | null = null;
  if (input.standing) {
    const s = input.standing;
    const notice = input.policy?.reviewNoticeDays ?? 60;
    const next = dayOf(s.nextReview);
    const reviewState: KycStandingView['reviewState'] = !next ? 'NONE' : next < asOf ? 'PAST' : next <= addDays(asOf, notice) ? 'SOON' : 'OK';
    const holdHit = s.holdHitId ? input.hits.find((hit) => hit.id === s.holdHitId) : undefined;
    const holdScreening = holdHit ? screenings.find((screening) => screening.id === holdHit.screeningId) : undefined;
    const holdList = holdHit ? firstOf(holdHit, 'SCRHIT_LIST_SOURCE') : null;
    const holdDisposition = holdHit ? firstOf(holdHit, 'SCRHIT_DISPOSITION') || 'OPEN' : null;
    const fundName = s.fundId ? input.cases.find((record) => record.fundId === s.fundId)?.fundName || null : null;
    let reason: string | null = null;
    if (s.standing === 'ON_HOLD') {
      const who = holdScreening?.subjectName || 'a party';
      reason = holdDisposition === 'TRUE_MATCH'
        ? `On hold: a confirmed sanctions match on ${who}${holdList ? ` (${holdList})` : ''}. Calls and distributions are stopped until the relationship is decided.`
        : `On hold: an open sanctions match on ${who}${holdList ? ` (${holdList})` : ''}. Calls and distributions are stopped until it is decided.`;
    } else if (s.because === 'REVIEW_PAST') {
      reason = `Refresh due: the next review was ${next}, before the As Of date.`;
    } else if (s.byAdministrator && s.fundId) {
      reason = `The administrator's result for ${fundName || 'one of its funds'} is the investor's weakest standing.`;
    }
    standing = {
      standing: lab('INVESTOR_KYC_STATUS', s.standing),
      stored: lab('INVESTOR_KYC_STATUS', s.stored),
      because: s.because,
      reason,
      nextReview: next,
      reviewState,
      holdHitId: s.holdHitId,
      holdSubject: holdScreening?.subjectName || null,
      holdList,
      caseId: s.caseId,
      fundId: s.fundId,
      fundName,
      byAdministrator: s.byAdministrator,
    };
  }

  const risk = input.risk ? {
    ...input.risk,
    ratingLabel: labelled(labels, 'INVESTOR_RISK_RATING', input.risk.rating).label,
    factors: input.risk.factors.map((factor) => ({
      ...factor,
      valueLabel: factor.value == null ? null : (labels.INVESTOR_TYPE?.[factor.value] || labels.INVESTOR_RISK_RATING?.[factor.value] || (factor.value === 'YES' ? 'Yes' : factor.value === 'NO' ? 'No' : factor.value)),
    })),
  } : null;

  const openCases = cases.filter((record) => record.open);
  return {
    asOf,
    investorId: inv.id,
    investorName: inv.name,
    profile: {
      rating: lab('INVESTOR_RISK_RATING', rating),
      approvedOn: dayOf(firstOf(inv, 'INVESTOR_KYC_APPROVED_ON')),
      nextReview: dayOf(firstOf(inv, 'INVESTOR_KYC_NEXT_REVIEW')),
      legalForm: lab('INVESTOR_LEGAL_FORM', firstOf(inv, 'INVESTOR_LEGAL_FORM')),
      fatca: lab('INVESTOR_FATCA_CLASS', firstOf(inv, 'INVESTOR_FATCA_CLASS')),
      crs: lab('INVESTOR_CRS_CLASS', firstOf(inv, 'INVESTOR_CRS_CLASS')),
      giin: firstOf(inv, 'INVESTOR_GIIN'),
      lei: firstOf(inv, 'INVESTOR_LEI'),
      registrationNo: firstOf(inv, 'INVESTOR_REGISTRATION_NO'),
      eligibility: allOf(inv, 'INVESTOR_ELIGIBILITY').map((code) => lab('INVESTOR_ELIGIBILITY', code)),
      ongoingMonitoring: boolOf(inv, 'INVESTOR_ONGOING_MONITORING'),
      sourceOfWealth: firstOf(inv, 'INVESTOR_SOURCE_OF_WEALTH'),
    },
    standing,
    risk,
    policy: input.policy,
    cases,
    parties,
    ownership: {
      identifiedPct: direct.length ? round(direct.reduce((total, edge) => total + (edge.pct as number), 0)) : null,
      gaps: gaps.map((gap) => ({ ofId: gap.ofId, ofName: gap.ofId ? partyName.get(gap.ofId) || 'Party' : inv.name, missingPct: gap.missingPct })),
      layers: ownershipLayers(edges),
      thresholdPct,
      seniorOfficialNamed,
      beneficialOwners: owners.length,
      beneficialOwnersVerified: owners.filter((party) => party.verified.code && party.verified.code !== 'NOT_VERIFIED').length,
      tree,
    },
    screenings,
    alerts,
    openItems: {
      alerts: alerts.filter((alert) => alert.open).length,
      hits: screenings.reduce((total, screening) => total + screening.hits.filter(openHit).length, 0),
      cases: openCases.length,
      requirements: openCases.reduce((total, record) => total + record.coverage.outstanding + record.coverage.expired, 0),
    },
  };
}

/* ------------------------------------------------------------------ loading */

type RawValue = { entity_id: string; attribute_id: string; golden_value: string | null; golden_value_numeric: number | null };

/** Every winning value of the KYC attributes on the records, multi-valued ones in full. */
async function readValues(supabase: SupabaseClient, ids: string[], asOf: string, knowledge: string): Promise<Map<string, KycValue[]>> {
  const out = new Map<string, KycValue[]>();
  if (!ids.length) return out;
  const { data: defs, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...KYC_CODES]);
  if (error) throw new Error(error.message);
  const codeOf = new Map((defs || []).map((row) => [row.id as string, row.attribute_code as string]));
  if (!codeOf.size) return out;
  const unique = [...new Set(ids)];
  for (let index = 0; index < unique.length; index += 1000) {
    const { data, error: readError } = await supabase.schema('golden_master').rpc('winning_attribute_values_json', {
      p_entity_ids: unique.slice(index, index + 1000),
      p_attribute_ids: [...codeOf.keys()],
      p_as_of: asOf,
      p_knowledge: knowledge,
      p_require_text: false,
    });
    if (readError) throw new Error(readError.message);
    for (const row of (Array.isArray(data) ? data : []) as RawValue[]) {
      const code = codeOf.get(row.attribute_id);
      if (!code) continue;
      const value = row.golden_value ?? (row.golden_value_numeric == null ? null : String(row.golden_value_numeric));
      if (value == null) continue;
      const list = out.get(row.entity_id) || [];
      list.push({ code, value });
      out.set(row.entity_id, list);
    }
  }
  return out;
}

export async function readLabels(supabase: SupabaseClient): Promise<KycInput['labels']> {
  const codes = [...new Set([...Object.values(KYC_LISTS), 'INVESTOR_TYPE'])];
  const { data: lists, error } = await supabase.from('reference_lists').select('id, list_code').in('list_code', codes);
  if (error) throw new Error(error.message);
  const out: KycInput['labels'] = {};
  const codeOf = new Map((lists || []).map((row) => [row.id as string, row.list_code as string]));
  if (!codeOf.size) return out;
  const { data: values, error: valueError } = await supabase
    .from('reference_list_values').select('list_id, value_code, value_label').in('list_id', [...codeOf.keys()]).limit(5000);
  if (valueError) throw new Error(valueError.message);
  for (const row of values || []) {
    const list = codeOf.get(row.list_id as string);
    if (!list) continue;
    (out[list] ||= {})[row.value_code as string] = row.value_label as string;
  }
  return out;
}

/** The parent of each link whose child is one of the ids: (child → parents). */
const parentsOf = (rels: Rel[]) => {
  const out = new Map<string, string[]>();
  for (const rel of rels) out.set(rel.child_entity_id, [...(out.get(rel.child_entity_id) || []), rel.parent_entity_id]);
  return out;
};
const childOf = (rels: Rel[]) => new Map(rels.map((rel) => [rel.parent_entity_id, rel.child_entity_id]));

function asJson<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return null; }
  }
  return value as T;
}

/** One investor's KYC: standing, risk, cases, parties and their screenings, at the caller's dates. */
export async function loadInvestorKyc(
  supabase: SupabaseClient, investorId: string, asOfInput: string | null | undefined, knowledgeInput?: string | null,
): Promise<KycBook> {
  const investorRow = (await loadEntities(supabase, [investorId])).find((row) => row.domain_code === 'INVESTOR' || row.domain_code == null);
  if (!investorRow) throw new Error('Investor not found');
  const books = await loadInvestorKycBooks(supabase, [investorRow], asOfInput, knowledgeInput);
  return books.get(investorRow.id)!;
}

/**
 * Many investors' KYC books in one pass: every link and value is read for all of them at once, and
 * each book is built from the records reachable from its investor. The register reads this; the
 * investor page reads it for one.
 */
export async function loadInvestorKycBooks(
  supabase: SupabaseClient, investors: EntityRow[], asOfInput: string | null | undefined, knowledgeInput?: string | null,
): Promise<Map<string, KycBook>> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const tie = [asOf, knowledge] as const;
  const investorIds = investors.map((row) => row.id);
  const out = new Map<string, KycBook>();
  if (!investorIds.length) return out;

  const [overview, labels, caseLinks, roleLinks, investorScreenLinks, alertLinks] = await Promise.all([
    supabase.rpc('kyc_investor_overviews', { p_investors: investorIds, p_as_of: asOf, p_knowledge: knowledge }),
    readLabels(supabase),
    links(supabase, 'KYCCASE_INVESTOR', 'child_entity_id', investorIds, ...tie),
    links(supabase, 'KYCROLE_INVESTOR', 'child_entity_id', investorIds, ...tie),
    links(supabase, 'SCREEN_SUBJECT_INVESTOR', 'child_entity_id', investorIds, ...tie),
    links(supabase, 'AMLALERT_INVESTOR', 'child_entity_id', investorIds, ...tie),
  ]);
  if (overview.error) throw new Error(overview.error.message);
  const caseIds = caseLinks.map((rel) => rel.parent_entity_id);
  const roleIds = roleLinks.map((rel) => rel.parent_entity_id);
  const alertIds = alertLinks.map((rel) => rel.parent_entity_id);

  const [rolePartyLinks, roleThroughLinks, requirementLinks, caseFundLinks] = await Promise.all([
    links(supabase, 'KYCROLE_PARTY', 'parent_entity_id', roleIds, ...tie),
    links(supabase, 'KYCROLE_THROUGH', 'parent_entity_id', roleIds, ...tie),
    links(supabase, 'KYCREQ_CASE', 'child_entity_id', caseIds, ...tie),
    links(supabase, 'KYCCASE_FUND', 'parent_entity_id', caseIds, ...tie),
  ]);
  const partyOfRole = childOf(rolePartyLinks);
  const throughOfRole = childOf(roleThroughLinks);
  const partyIds = [...new Set([...partyOfRole.values(), ...throughOfRole.values()])];
  const requirementIds = requirementLinks.map((rel) => rel.parent_entity_id);

  const [requirementPartyLinks, partyScreenLinks] = await Promise.all([
    links(supabase, 'KYCREQ_PARTY', 'parent_entity_id', requirementIds, ...tie),
    links(supabase, 'SCREEN_SUBJECT_PARTY', 'child_entity_id', partyIds, ...tie),
  ]);
  const screeningIds = [...new Set([...investorScreenLinks, ...partyScreenLinks].map((rel) => rel.parent_entity_id))];
  const [hitLinks, screeningCaseLinks] = await Promise.all([
    links(supabase, 'SCRHIT_RESULT', 'child_entity_id', screeningIds, ...tie),
    links(supabase, 'SCREEN_CASE', 'parent_entity_id', screeningIds, ...tie),
  ]);
  const hitIds = hitLinks.map((rel) => rel.parent_entity_id);
  const fundIds = [...new Set(caseFundLinks.map((rel) => rel.child_entity_id))];

  const recordIds = [...new Set([...investorIds, ...caseIds, ...roleIds, ...partyIds, ...requirementIds, ...screeningIds, ...hitIds, ...alertIds])];
  const [rows, values, hidden] = await Promise.all([
    loadEntities(supabase, [...recordIds, ...fundIds]),
    readValues(supabase, recordIds, asOf, knowledge),
    partyIds.length
      ? supabase.rpc('restricted_values', { p_entity_ids: partyIds, p_as_of: asOf, p_knowledge: knowledge })
      : Promise.resolve({ data: [], error: null }),
  ]);
  const named = new Map<string, EntityRow>([...investors, ...rows].map((row) => [row.id, row]));
  const record = (id: string): KycRecord => ({
    id, code: named.get(id)?.entity_code || '', name: named.get(id)?.entity_name || '', values: values.get(id) || [],
  });

  const hiddenOut: KycInput['hidden'] = {};
  for (const row of ((hidden as { data: unknown }).data || []) as Array<{ entity_id: string; attribute_code: string; has_value: boolean; hint: string | null }>) {
    if (!row.has_value) continue;
    (hiddenOut[row.entity_id] ||= []).push({ code: row.attribute_code, hint: row.hint });
  }

  const subjectOf = childOf([...investorScreenLinks, ...partyScreenLinks]);
  const screeningsOfSubject = parentsOf([...investorScreenLinks, ...partyScreenLinks]);
  const caseOfScreening = childOf(screeningCaseLinks);
  const fundOfCase = childOf(caseFundLinks);
  const requirementsOf = parentsOf(requirementLinks);
  const partyOfRequirement = childOf(requirementPartyLinks);
  const hitsOf = parentsOf(hitLinks);
  const casesOfInvestor = parentsOf(caseLinks);
  const rolesOfInvestor = parentsOf(roleLinks);
  const alertsOfInvestor = parentsOf(alertLinks);
  const overviews = asJson<Record<string, { risk: KycRisk | null; standing: KycStandingRow | null; policy: KycPolicy | null }>>(overview.data) || {};

  for (const investor of investors) {
    const id = investor.id;
    const cases = casesOfInvestor.get(id) || [];
    const roles = (rolesOfInvestor.get(id) || []).filter((roleId) => partyOfRole.has(roleId));
    const parties = [...new Set(roles.flatMap((roleId) => [partyOfRole.get(roleId), throughOfRole.get(roleId)]).filter((one): one is string => !!one))];
    const screenings = [...new Set([id, ...parties].flatMap((subject) => screeningsOfSubject.get(subject) || []))];
    const hidden_: KycInput['hidden'] = {};
    for (const party of parties) if (hiddenOut[party]) hidden_[party] = hiddenOut[party];
    const data = overviews[id] || { risk: null, standing: null, policy: null };
    out.set(id, buildKycBook({
      asOf,
      investor: record(id),
      labels,
      risk: data.risk,
      standing: data.standing,
      policy: data.policy,
      cases: cases.map((caseId) => ({ ...record(caseId), fundId: fundOfCase.get(caseId) || null, fundName: fundOfCase.get(caseId) ? named.get(fundOfCase.get(caseId)!)?.entity_name || null : null })),
      requirements: cases.flatMap((caseId) => (requirementsOf.get(caseId) || []).map((reqId) => ({ ...record(reqId), caseId, partyId: partyOfRequirement.get(reqId) || null }))),
      parties: parties.map(record),
      roles: roles.map((roleId) => ({ ...record(roleId), partyId: partyOfRole.get(roleId)!, throughId: throughOfRole.get(roleId) || null })),
      screenings: screenings.map((screeningId) => ({ ...record(screeningId), subjectId: subjectOf.get(screeningId)!, caseId: caseOfScreening.get(screeningId) || null })),
      hits: screenings.flatMap((screeningId) => (hitsOf.get(screeningId) || []).map((hitId) => ({ ...record(hitId), screeningId }))),
      alerts: (alertsOfInvestor.get(id) || []).map(record),
      hidden: hidden_,
    }));
  }
  return out;
}
