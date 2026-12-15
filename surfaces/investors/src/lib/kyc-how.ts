/**
 * What each KYC value points back to. A value a record holds is bound to that record's
 * attribute; a figure the platform works out (standing, score, points, effective ownership,
 * coverage) says how and lists what it read. The KYC tab, the Parties tab and the ribbon draw
 * through these, so a figure means the same thing wherever it appears.
 */
import type { BindTarget, Derivation } from '../components/common';
import { day, pct } from './format';
import type { InvestorKyc, KycCase, KycHit, KycHitField, KycParty, KycQueueItem, KycRegisterRow, KycRiskFactor } from './kyc-types';

export const kycBind = (entityId: string, entityName: string, domainCode: string, code: string, name: string): BindTarget => (
  { entityId, entityName, domainCode, code, name }
);
export const investorKycBind = (kyc: Pick<InvestorKyc, 'investorId' | 'investorName'>, code: string, name: string) => kycBind(kyc.investorId, kyc.investorName, 'INVESTOR', code, name);
export const caseBind = (record: Pick<KycCase, 'id' | 'name'>, code: string, name: string) => kycBind(record.id, record.name, 'KYC_CASE', code, name);
export const partyBind = (party: Pick<KycParty, 'id' | 'name'>, code: string, name: string) => kycBind(party.id, party.name, 'KYC_PARTY', code, name);
export const requirementBind = (requirement: { id: string; name: string }, code: string, name: string) => kycBind(requirement.id, requirement.name, 'KYC_REQUIREMENT', code, name);
export const roleBind = (role: { id: string; name: string }, code: string, name: string) => kycBind(role.id, role.name, 'KYC_PARTY_ROLE', code, name);
export const screeningBind = (screening: { id: string; name: string }, code: string, name: string) => kycBind(screening.id, screening.name, 'SCREENING_RESULT', code, name);
export const alertBind = (alert: { id: string; name: string }, code: string, name: string) => kycBind(alert.id, alert.name, 'AML_ALERT', code, name);
export const hitBind = (hit: { id: string; name: string }, code: string, name: string) => kycBind(hit.id, hit.name, 'SCREENING_HIT', code, name);

const STANDING_WORDS: Record<string, string> = {
  CLEARED: 'Cleared: the last case was approved and nothing overrides it.',
  IN_REVIEW: 'In review: a case is open.',
  REFRESH_DUE: 'Refresh due: the investor must be reviewed again.',
  NOT_STARTED: 'Not started: no case has been decided.',
  REJECTED: 'Rejected: the last case was rejected.',
  ON_HOLD: 'On hold: calls, distributions and payments are stopped.',
};

/** Where the investor stands, and why: the stored status, and what overrides it. */
export function standingHow(kyc: InvestorKyc): Derivation {
  const s = kyc.standing!;
  const rows: NonNullable<Derivation['rows']> = [
    { label: 'Status the last decision wrote', value: s.stored.label || '—', bind: investorKycBind(kyc, 'INVESTOR_KYC_STATUS', 'KYC Status') },
    { label: 'Next review', value: day(s.nextReview) || '—', bind: investorKycBind(kyc, 'INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review') },
  ];
  if (s.holdHitId) {
    const screening = kyc.screenings.find((one) => one.hits.some((hit) => hit.id === s.holdHitId));
    const hit = screening?.hits.find((one) => one.id === s.holdHitId);
    if (hit) rows.push({ label: `Sanctions hit on ${screening!.subjectName}`, sub: hit.listSource || undefined, value: hit.disposition.label || 'Open', bind: hitBind(hit, 'SCRHIT_DISPOSITION', 'Disposition') });
  }
  if (s.caseId) {
    const record = kyc.cases.find((one) => one.id === s.caseId);
    if (record) rows.push({ label: `Administrator's case${record.fundName ? ` for ${record.fundName}` : ''}`, value: record.status.label || '—', bind: caseBind(record, 'KYCCASE_STATUS', 'Case Status') });
  }
  return {
    title: 'KYC standing',
    value: s.standing.label || '—',
    formula: `${STANDING_WORDS[s.standing.code || ''] || ''} The standing is the status the last case decision wrote, except On hold while a sanctions hit on the investor or any party is open, escalated or confirmed, and Refresh due once a cleared investor's next review date has passed. For a fund whose administrator runs KYC, the administrator's case is read for that fund, and the investor's standing is the weakest across its funds.${s.reason ? ` ${s.reason}` : ''}`,
    rows,
  };
}

const MEASURE_WORDS: Record<string, string> = {
  COUNTRY_RISK: 'The worst AML country risk, in the client\'s country risk list, among the investor\'s domicile and every party\'s residence, nationality and country of incorporation. A country with no row is Low.',
  PEP_AMONG_PARTIES: 'Whether any party of the investor is a politically exposed person (a PEP class other than Not a PEP).',
  OWNERSHIP_LAYERS: 'The longest chain of owners and controllers from the investor to a party.',
  BEARER_SHARES: 'Whether any party issues bearer shares or uses nominees.',
  CONFIRMED_ADVERSE_MEDIA: 'Whether an adverse media hit on the investor or a party has been decided a true match.',
  CONFIRMED_SANCTIONS: 'Whether a sanctions hit on the investor or a party has been decided a true match.',
};

function bandText(band: unknown): string {
  if (!band || typeof band !== 'object') return 'no band fits, so no points';
  const b = band as { value?: string; from?: number; to?: number; points?: number };
  if (b.value != null) return `the band for ${b.value} gives ${b.points ?? 0}`;
  if (b.from != null) return `the band from ${b.from}${b.to != null ? ` to ${b.to}` : ''} gives ${b.points ?? 0}`;
  return `any other value gives ${b.points ?? 0}`;
}

/** One factor's points: what it read and the band that fit. */
export function factorHow(kyc: InvestorKyc, factor: KycRiskFactor): Derivation {
  const isMeasure = factor.reads in MEASURE_WORDS;
  const rows: NonNullable<Derivation['rows']> = [];
  if (!isMeasure) {
    rows.push({ label: factor.label, value: factor.valueLabel || factor.value || '—', bind: investorKycBind(kyc, factor.reads, factor.label) });
  } else if (factor.reads === 'COUNTRY_RISK') {
    const countries = (factor.readFrom?.countries as string[] | undefined) || [];
    rows.push({ label: 'Countries read', value: countries.join(', ') || 'None on file' });
  } else if (factor.reads === 'PEP_AMONG_PARTIES') {
    for (const party of kyc.parties.filter((one) => one.pep.code && one.pep.code !== 'NOT_PEP')) {
      rows.push({ label: party.name, value: party.pep.label || '—', bind: partyBind(party, 'KYCPARTY_PEP_CLASS', 'PEP Class') });
    }
  } else if (factor.reads === 'BEARER_SHARES') {
    for (const party of kyc.parties.filter((one) => one.bearerShares)) {
      rows.push({ label: party.name, value: 'Yes', bind: partyBind(party, 'KYCPARTY_BEARER_SHARES', 'Bearer Shares or Nominees') });
    }
  } else if (factor.reads === 'CONFIRMED_SANCTIONS' || factor.reads === 'CONFIRMED_ADVERSE_MEDIA') {
    const list = factor.reads === 'CONFIRMED_SANCTIONS' ? 'SANCTIONS' : 'ADVERSE_MEDIA';
    for (const screening of kyc.screenings) {
      for (const hit of screening.hits.filter((one) => one.listType.code === list && one.disposition.code === 'TRUE_MATCH')) {
        rows.push({ label: screening.subjectName, sub: hit.listSource || undefined, value: hit.disposition.label || '—', bind: hitBind(hit, 'SCRHIT_DISPOSITION', 'Disposition') });
      }
    }
  }
  return {
    title: factor.label,
    value: `${factor.points} points`,
    formula: `${isMeasure ? MEASURE_WORDS[factor.reads] : `The investor's ${factor.label}.`} The value is ${factor.valueLabel || factor.value || 'blank'}, and ${bandText(factor.band)}.${factor.prohibits ? ' This value makes the rating Prohibited whatever the score.' : ''} The bands are the client's risk factors (its AML policy), not set by the screen.`,
    rows,
  };
}

/** The score: each factor's points added up, and the band it falls in. */
export function scoreHow(kyc: InvestorKyc): Derivation {
  const risk = kyc.risk!;
  const bands = (risk.bands || []).map((band) => `${band.from}+ ${band.rating[0]}${band.rating.slice(1).toLowerCase()}`).join(', ');
  return {
    title: 'Risk score',
    value: `${risk.score} → ${risk.ratingLabel || risk.rating}`,
    formula: `The points of each of the client's risk factors, added up (kyc.assess_risk). The rating is the band the score falls in${bands ? ` (${bands})` : ''}${risk.prohibitedBy.length ? `, except Prohibited because of ${risk.prohibitedBy.join(', ')}` : ''}. A case keeps the score it was approved on; this is the score at the As Of date.`,
    rows: risk.factors.map((factor) => ({ label: factor.label, sub: factor.valueLabel || factor.value || undefined, value: String(factor.points), how: () => factorHow(kyc, factor) })),
  };
}

/** A party's effective ownership: each chain from the investor down, multiplied out. */
export function effectiveHow(kyc: InvestorKyc, party: KycParty): Derivation {
  const roleRows = party.roles.filter((role) => role.ownershipPct != null && !role.end).map((role) => ({
    label: role.throughName ? `Direct share of ${role.throughName}` : `Direct share of ${kyc.investorName}`,
    value: pct(role.ownershipPct, 2),
    bind: roleBind(role, 'KYCROLE_OWNERSHIP_PCT', 'Direct Ownership'),
  }));
  const chains = party.chains.map((chain) => [kyc.investorName, ...chain.via, party.name].join(' → ') + ` = ${pct(chain.pct, 2)}`);
  return {
    title: 'Effective ownership',
    value: pct(party.effectivePct, 2),
    formula: `The direct shares multiplied down each chain from the investor to ${party.name}, and the chains added up. ${chains.length ? `Chains: ${chains.join('; ')}.` : 'No owning chain reaches this party.'} Roles that ended before the As Of date are left out.`,
    rows: roleRows,
  };
}

/** Why a party is, or is not, a beneficial owner. */
export function beneficialHow(kyc: InvestorKyc, party: KycParty): Derivation {
  const threshold = kyc.ownership.thresholdPct;
  const why = party.beneficialBecause === 'OWNERSHIP' ? `Effective ownership ${pct(party.effectivePct, 2)} is at or over the ${pct(threshold, 0)} threshold.`
    : party.beneficialBecause === 'CONTROL' ? 'Holds a Controller role.'
      : party.beneficialBecause === 'SENIOR_MANAGING_OFFICIAL' ? 'No natural person reaches the threshold and no one controls the investor, so the senior managing official is named.'
        : party.naturalPerson ? `Effective ownership ${pct(party.effectivePct ?? 0, 2)} is under the ${pct(threshold, 0)} threshold and the party holds no Controller role.` : 'A legal entity: beneficial owners are natural persons.';
  return {
    title: 'Beneficial owner',
    value: party.beneficialOwner ? 'Yes' : 'No',
    formula: `${why} The threshold is the client's AML policy: ${pct(kyc.policy?.uboThresholdPct ?? 25, 0)}, or ${pct(kyc.policy?.highRiskUboThresholdPct ?? 10, 0)} when the investor is rated High.`,
    rows: [{ label: 'AML Risk Rating', value: kyc.profile.rating.label || '—', bind: investorKycBind(kyc, 'INVESTOR_RISK_RATING', 'AML Risk Rating') }],
  };
}

/** Ownership identified: direct shares recorded under the investor, and any level that falls short. */
export function identifiedHow(kyc: InvestorKyc): Derivation {
  const top = kyc.ownership.tree.filter((row) => row.section === 'OWNERSHIP' && row.depth === 1 && !row.gap && row.directPct != null);
  return {
    title: 'Ownership identified',
    value: pct(kyc.ownership.identifiedPct, 1),
    formula: `The direct shares recorded on the owners directly under the investor, added up. Under 100% means some owners are not recorded.${kyc.ownership.gaps.length ? ` Gaps: ${kyc.ownership.gaps.map((gap) => `${pct(gap.missingPct, 1)} of ${gap.ofName}`).join('; ')}.` : ''}`,
    rows: top.map((row) => ({ label: row.label, value: pct(row.directPct, 2), bind: row.roleId ? roleBind({ id: row.roleId, name: `${row.label} · ${row.role.label}` }, 'KYCROLE_OWNERSHIP_PCT', 'Direct Ownership') : undefined })),
  };
}

/** A case's coverage: requirements verified or waived over all its requirements. */
export function coverageHow(record: KycCase): Derivation {
  const c = record.coverage;
  return {
    title: 'Requirements met',
    value: `${c.met} of ${c.total}`,
    formula: `Requirements Verified or Waived over all the case's requirements. ${c.outstanding} outstanding, ${c.received} received and not yet checked, ${c.expired} expired (evidence that expires before the As Of date counts as Expired, whatever was stored).`,
    rows: record.requirements.map((requirement) => ({
      label: requirement.type.label || 'Requirement',
      sub: requirement.partyName || 'Investor',
      value: requirement.status.label || '—',
      bind: requirementBind(requirement, requirement.status.code === 'EXPIRED' ? 'KYCREQ_EXPIRES_ON' : 'KYCREQ_STATUS', requirement.status.code === 'EXPIRED' ? 'Evidence Expires On' : 'Status'),
    })),
  };
}

/** Beneficial owners counted, and how many are verified. */
export function ownersHow(kyc: InvestorKyc): Derivation {
  const owners = kyc.parties.filter((party) => party.beneficialOwner);
  return {
    title: 'Beneficial owners',
    value: `${kyc.ownership.beneficialOwnersVerified} of ${kyc.ownership.beneficialOwners} verified`,
    formula: `Natural persons at or over the ${pct(kyc.ownership.thresholdPct, 0)} effective ownership threshold, and controllers${kyc.ownership.seniorOfficialNamed ? '; with none, the senior managing official' : ''}. Verified means the party's identity verification is anything other than Not verified.`,
    rows: owners.map((party) => ({ label: party.name, value: party.verified.label || 'Not recorded', bind: partyBind(party, 'KYCPARTY_VERIFIED', 'Identity Verified') })),
  };
}

/** Why a restricted field shows masked. */
export function maskedHow(name: string, hint: string | null): Derivation {
  return {
    title: name,
    value: 'Restricted',
    formula: `${name} is on file${hint ? ` (ending ${hint})` : ''} but restricted to people who hold the KYC identity data permission (kyc.pii.read). It is never sent to the assistant.`,
  };
}

const VERDICT_RULE: Record<KycHitField['field'], string> = {
  NAME: 'Each of our names (legal name and other names) is set against each of the list\'s (matched name and other names), as words with case and punctuation ignored. Agrees when some pair has the same words; partly agrees when a pair shares at least half the words of the shorter name; differs otherwise.',
  BORN: 'Our date of birth against the list\'s. A list giving only a year agrees when our year is the same; a full date must match exactly. Entities have no date of birth to compare.',
  NATIONALITY: 'Our countries against the list\'s: agrees when any country is on both, differs when none is. For an entity, its country of incorporation.',
  RESIDENCE: 'Our country of residence against the list\'s: agrees when the same, differs otherwise.',
};

/** How one field of a screening match was compared with our record. */
export function verdictHow(field: KycHitField, ours: string, theirs: string, oursBind: BindTarget | null, theirsBind: BindTarget): Derivation {
  const word = { AGREES: 'Agrees', PARTLY: 'Partly agrees', DIFFERS: 'Differs', UNKNOWN: 'Not on both records' }[field.verdict];
  return {
    title: `${field.label} compared`,
    value: word,
    formula: `${VERDICT_RULE[field.field]}${field.verdict === 'UNKNOWN' ? ' One side holds nothing, so there is nothing to compare.' : ''} Worked out by the platform when the match is read, at the As Of and Known dates.`,
    rows: [
      { label: 'Our record', value: ours || 'Not recorded', bind: oursBind || undefined },
      { label: 'List record', value: theirs || 'Not given', bind: theirsBind },
    ],
  };
}

/** How many people must approve a decision on this match: the client's policy, by list type. */
export function approvalsHow(kyc: InvestorKyc, hit: KycHit, approvals: number): Derivation {
  const byList = kyc.policy?.approvalsByHitList || null;
  return {
    title: 'Approvals needed',
    value: String(approvals),
    formula: `The client's KYC policy sets how many different people must approve a decision on a match, by list type. ${hit.listType.label || 'This list type'} needs ${approvals}. ${byList && hit.listType.code && byList[hit.listType.code] != null ? '' : 'The policy names no number for it, so one approver is enough.'} The person who started the review cannot approve it.`,
    rows: Object.entries(byList || {}).map(([list, n]) => ({ label: list.charAt(0) + list.slice(1).toLowerCase().replace(/_/g, ' '), value: String(n) })),
  };
}

/** Why an item is on the review queue. */
export function queueHow(item: KycQueueItem, noticeDays: number | null): Derivation {
  const why: Record<KycQueueItem['kind'], string> = {
    HIT: 'A screening match on the investor or one of its parties is open or escalated. A sanctions match puts the investor on hold until it is decided.',
    AML: 'A transaction-monitoring alert on the investor is open or escalated.',
    CASE: 'A KYC case on the investor is open, waiting on the investor, in review or awaiting approval.',
    REFRESH: `The investor's next review date is past or within the policy's notice${noticeDays != null ? ` of ${noticeDays} days` : ''}, and no case is open for it yet.`,
    EVIDENCE: 'Verified evidence expires within 30 days of the As Of date. The same document held on more than one case is listed once.',
  };
  return {
    title: 'On the review queue',
    value: item.detail || item.kind,
    formula: `${why[item.kind]} Read at the As Of and Known dates.`,
    rows: [
      ...(item.raisedOn ? [{ label: 'Raised', value: day(item.raisedOn) || item.raisedOn }] : []),
      ...(item.dueOn ? [{ label: item.kind === 'EVIDENCE' ? 'Expires' : item.kind === 'REFRESH' ? 'Next review' : 'Due', value: day(item.dueOn) || item.dueOn }] : []),
    ],
  };
}

/* ------------------------------------------------------------ the KYC register */

const investorOf = (row: KycRegisterRow) => ({ investorId: row.investorId, investorName: row.investor });

/** Why a register row stands where it does: the stored status, and the hold or passed review that overrides it. */
export function registerStandingHow(row: KycRegisterRow): Derivation {
  return {
    title: `KYC standing of ${row.investor}`, value: row.standing.label || '',
    formula: `Worked out by kyc.investor_standing at the As Of and Known dates: the stored KYC status, except On hold while an open, escalated or confirmed sanctions match stands on the investor or one of its parties, and Refresh due once the next review date has passed.${row.byAdministrator ? ' For a fund whose KYC the administrator runs, the administrator\'s latest case for that fund decides; the worst standing across the funds is shown.' : ''}`,
    rows: [
      { label: 'Stored status', value: row.standingReason ? 'Overridden' : row.standing.label || '', bind: investorKycBind(investorOf(row), 'INVESTOR_KYC_STATUS', 'KYC Status') },
      ...(row.standingReason ? [{ label: 'Why', value: row.standingReason }] : []),
      { label: 'Next review', value: row.nextReview || 'None', bind: investorKycBind(investorOf(row), 'INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review') },
    ],
  };
}

export function registerRatingHow(row: KycRegisterRow): Derivation {
  return {
    title: `Proposed risk rating of ${row.investor}`, value: row.rating.label || '',
    formula: 'No rating is approved yet, so this is the rating kyc.assess_risk proposes: the sum of each risk factor\'s points, turned into Low, Medium or High by the policy\'s bands. It becomes the investor\'s rating when a case is approved.',
    rows: [{ label: 'Score', value: row.score == null ? 'Not scored' : String(row.score) }],
  };
}

export function registerOwnershipHow(row: KycRegisterRow): Derivation {
  return {
    title: `Ownership identified for ${row.investor}`, value: row.identifiedPct == null ? 'None recorded' : `${row.identifiedPct}%`,
    formula: 'The direct ownership recorded under the investor, added up from its owner roles at the As Of and Known dates. A gap is a level whose owners add up to under 100%. The Parties tab shows each chain.',
    rows: [
      { label: 'Identified', value: row.identifiedPct == null ? 'None recorded' : `${row.identifiedPct}%` },
      { label: 'Levels with a gap', value: String(row.ownershipGaps) },
    ],
  };
}

export function registerOwnersHow(row: KycRegisterRow): Derivation {
  return {
    title: `Beneficial owners of ${row.investor}`, value: `${row.beneficialOwnersVerified} of ${row.beneficialOwners}`,
    formula: 'Parties that hold at least the policy threshold effectively (lower for a high-risk investor) or control the investor; when nobody does, the senior managing official. Verified counts those whose identity is verified.',
    rows: [
      { label: 'Beneficial owners', value: String(row.beneficialOwners) },
      { label: 'Identity verified', value: String(row.beneficialOwnersVerified) },
    ],
  };
}

export function registerScreenedHow(row: KycRegisterRow): Derivation {
  return {
    title: `Screening of ${row.investor}`, value: row.lastScreened ? row.lastScreened.slice(0, 10) : 'Never',
    formula: 'The newest screening on file of the investor or one of its beneficial owners, at the As Of and Known dates. Not screened counts the investor and beneficial owners with no screening at all.',
    rows: [
      { label: 'Latest screening', value: row.lastScreened ? row.lastScreened.slice(0, 10) : 'None' },
      { label: 'Not screened', value: String(row.unscreened) },
    ],
  };
}

export function registerOpenHow(row: KycRegisterRow): Derivation {
  return {
    title: `Open KYC items on ${row.investor}`, value: String(row.openItems),
    formula: 'Open or escalated screening matches, open cases, requirements not yet met on open cases, and open or escalated AML alerts, added up.',
    rows: [
      { label: 'Screening matches', value: String(row.openHits) },
      { label: 'Open cases', value: String(row.openCases) },
      { label: 'Requirements not met', value: String(row.openRequirements) },
      { label: 'AML alerts', value: String(row.openAlerts) },
    ],
  };
}

export function registerCountHow(title: string, rows: KycRegisterRow[], formula: string): Derivation {
  return {
    title, value: String(rows.length), formula,
    rows: rows.slice(0, 40).map((row) => ({ label: row.investor, value: row.standing.label || '', how: () => registerStandingHow(row) })),
    more: Math.max(0, rows.length - 40),
  };
}
