/** What the investorKyc query returns (packages/graphql/src/lib/kyc.ts). The figures are the platform's. */

export interface KycLabel { code: string | null; label: string | null }

export interface KycRiskFactor {
  factor: string; label: string; reads: string; value: string | null; valueLabel: string | null; points: number;
  band: unknown; readFrom: Record<string, unknown> | null; prohibits: boolean;
}
export interface KycRisk {
  score: number; rating: string; ratingLabel: string | null; prohibitedBy: string[]; factors: KycRiskFactor[];
  bands: Array<{ rating: string; from: number }> | null; hasPolicy: boolean;
}
export interface KycStanding {
  standing: KycLabel; stored: KycLabel; because: string | null; reason: string | null; nextReview: string | null;
  reviewState: 'OK' | 'SOON' | 'PAST' | 'NONE'; holdHitId: string | null; holdSubject: string | null; holdList: string | null;
  caseId: string | null; fundId: string | null; fundName: string | null; byAdministrator: boolean;
}
export interface KycPolicy {
  uboThresholdPct: number; highRiskUboThresholdPct: number; reviewNoticeDays: number;
  refreshMonths: Record<string, number> | null; approvalsByRating: Record<string, number> | null;
  approvalsByHitList: Record<string, number> | null; dueLevelByRating: Record<string, string> | null;
}
export interface KycProfile {
  rating: KycLabel; approvedOn: string | null; nextReview: string | null; legalForm: KycLabel; fatca: KycLabel; crs: KycLabel;
  giin: string | null; lei: string | null; registrationNo: string | null; eligibility: KycLabel[]; ongoingMonitoring: boolean | null; sourceOfWealth: string | null;
}
export interface KycRequirement {
  id: string; name: string; type: KycLabel; status: KycLabel; storedStatus: string | null; rule: string | null;
  partyId: string | null; partyName: string | null; requestedOn: string | null; receivedOn: string | null; verifiedOn: string | null;
  verifiedBy: string | null; expiresOn: string | null; expiringSoon: boolean; waiverReason: string | null;
}
export interface KycCoverage { total: number; met: number; outstanding: number; received: number; expired: number; blocked: number }
export interface KycCase {
  id: string; code: string; name: string; type: KycLabel; trigger: KycLabel; status: KycLabel; open: boolean; level: KycLabel;
  openedOn: string | null; dueOn: string | null; overdue: boolean; decidedOn: string | null; decidedBy: string | null; score: number | null;
  proposedRating: KycLabel; approvedRating: KycLabel; overrideReason: string | null; decisionNote: string | null; conditions: string | null;
  sourceOfFunds: string | null; runId: string | null; fundId: string | null; fundName: string | null; approvalsNeeded: number | null;
  requirements: KycRequirement[]; coverage: KycCoverage;
}
export interface KycHit {
  id: string; name: string; matchedName: string | null; listType: KycLabel; listSource: string | null; score: number | null;
  matchedOn: string[]; details: string | null; disposition: KycLabel; reason: string | null; decidedBy: string | null; decidedOn: string | null;
}
export interface KycScreening {
  id: string; name: string; subjectId: string; subjectName: string; provider: KycLabel; providerRef: string | null; kind: KycLabel;
  runAt: string | null; lists: string[]; outcome: KycLabel; hitCount: number | null; caseId: string | null; hits: KycHit[];
}
export interface KycRole {
  id: string; name: string; type: KycLabel; ownershipPct: number | null; throughId: string | null; throughName: string | null;
  controlBasis: string | null; start: string | null; end: string | null;
}
export interface KycParty {
  id: string; code: string; name: string; kind: KycLabel; naturalPerson: boolean; legalName: string | null; otherNames: string[];
  country: KycLabel; nationalities: KycLabel[]; pep: KycLabel; pepPosition: string | null; bearerShares: boolean | null;
  verified: KycLabel; idType: KycLabel; idExpiresOn: string | null; birthDate: string | null; address: string | null;
  idNumber: string | null; taxId: string | null; masked: Array<{ code: string; hint: string | null }>;
  effectivePct: number | null; chains: Array<{ via: string[]; pct: number }>; beneficialOwner: boolean; beneficialBecause: string | null;
  roles: KycRole[]; latestScreening: { id: string; runAt: string | null; outcome: KycLabel; provider: KycLabel } | null; openHits: number;
}
export interface KycTreeRow {
  key: string; section: 'OWNERSHIP' | 'CONTROL' | 'SIGNATORIES'; parentKey: string | null; depth: number; partyId: string | null;
  roleId: string | null; label: string; role: KycLabel; directPct: number | null; effectivePct: number | null; gap: boolean;
}
export interface KycOwnership {
  identifiedPct: number | null; gaps: Array<{ ofId: string | null; ofName: string; missingPct: number }>; layers: number;
  thresholdPct: number; seniorOfficialNamed: boolean; beneficialOwners: number; beneficialOwnersVerified: number; tree: KycTreeRow[];
}
export interface InvestorKyc {
  asOf: string; investorId: string; investorName: string; profile: KycProfile; standing: KycStanding | null; risk: KycRisk | null;
  policy: KycPolicy | null; cases: KycCase[]; parties: KycParty[]; ownership: KycOwnership; screenings: KycScreening[];
  openItems: { hits: number; cases: number; requirements: number };
}
