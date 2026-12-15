import { describe, expect, it } from 'vitest';
import { buildKycBook, caseOrder, coverageOf, ownershipChains, ownershipGaps, ownershipLayers, requirementStatus, type KycInput, type KycRecord } from './kyc';

const rec = (id: string, name: string, values: Record<string, string | string[]>): KycRecord => ({
  id, code: id.toUpperCase(), name,
  values: Object.entries(values).flatMap(([code, value]) => (Array.isArray(value) ? value : [value]).map((one) => ({ code, value: one }))),
});

const role = (id: string, partyId: string, type: string, pct?: number, throughId: string | null = null, end?: string) => ({
  ...rec(id, `${partyId} ${type}`, { KYCROLE_TYPE: type, ...(pct != null ? { KYCROLE_OWNERSHIP_PCT: String(pct) } : {}), ...(end ? { KYCROLE_END: end } : {}) }),
  partyId, throughId,
});

function input(overrides: Partial<KycInput> = {}): KycInput {
  return {
    asOf: '2026-12-15',
    investor: rec('inv', 'Northgate Family Trust', { INVESTOR_RISK_RATING: 'MEDIUM', INVESTOR_KYC_STATUS: 'CLEARED', INVESTOR_ELIGIBILITY: ['ACCREDITED', 'QUALIFIED_PURCHASER'] }),
    labels: { INVESTOR_KYC_STATUS: { CLEARED: 'Cleared', ON_HOLD: 'On hold' }, KYC_ROLE_TYPE: { OWNER: 'Owner' }, INVESTOR_RISK_RATING: { MEDIUM: 'Medium' } },
    risk: { score: 5, rating: 'MEDIUM', prohibitedBy: [], factors: [], bands: [{ rating: 'LOW', from: 0 }], hasPolicy: true },
    standing: { standing: 'CLEARED', stored: 'CLEARED', because: null, nextReview: '2027-01-20', holdHitId: null, caseId: null, fundId: null, byAdministrator: false },
    policy: { uboThresholdPct: 25, highRiskUboThresholdPct: 10, reviewNoticeDays: 60, refreshMonths: { LOW: 36 }, approvalsByRating: { LOW: 1, MEDIUM: 1, HIGH: 2 }, approvalsByHitList: {}, dueLevelByRating: {} },
    cases: [],
    requirements: [],
    parties: [
      rec('holm', 'Holm Holdings Ltd', { KYCPARTY_KIND: 'LEGAL_ENTITY' }),
      rec('anna', 'Anna Lindqvist', { KYCPARTY_KIND: 'NATURAL_PERSON', KYCPARTY_VERIFIED: 'CERTIFIED_COPY' }),
      rec('erik', 'Erik Lindqvist', { KYCPARTY_KIND: 'NATURAL_PERSON' }),
      rec('ivan', 'Ivan Petrov', { KYCPARTY_KIND: 'NATURAL_PERSON' }),
      rec('cfo', 'Pia Moreau', { KYCPARTY_KIND: 'NATURAL_PERSON' }),
    ],
    roles: [
      role('r1', 'holm', 'OWNER', 60),
      role('r2', 'anna', 'OWNER', 53.3333, 'holm'),
      role('r3', 'erik', 'OWNER', 46.6667, 'holm'),
      role('r4', 'ivan', 'OWNER', 25),
      role('r5', 'cfo', 'SIGNATORY'),
      role('r6', 'erik', 'OWNER', 10, null, '2026-01-01'),
    ],
    screenings: [],
    hits: [],
    hidden: {},
    ...overrides,
  };
}

describe('ownership', () => {
  it('multiplies direct shares down each chain', () => {
    const book = buildKycBook(input());
    const anna = book.parties.find((party) => party.id === 'anna')!;
    expect(anna.effectivePct).toBeCloseTo(32, 3);
    expect(anna.chains).toEqual([{ via: ['Holm Holdings Ltd'], pct: expect.closeTo(32, 3) }]);
    // An ended role leaves the tree: Erik's 10% direct stake ended before the As Of date.
    expect(book.parties.find((party) => party.id === 'erik')!.effectivePct).toBeCloseTo(28, 3);
  });

  it('names beneficial owners at the threshold, and shows the gap', () => {
    const book = buildKycBook(input());
    expect(book.parties.filter((party) => party.beneficialOwner).map((party) => party.id).sort()).toEqual(['anna', 'erik', 'ivan']);
    expect(book.ownership.identifiedPct).toBe(85);
    expect(book.ownership.gaps).toEqual([{ ofId: null, ofName: 'Northgate Family Trust', missingPct: 15 }]);
    expect(book.ownership.layers).toBe(2);
    expect(book.ownership.tree.filter((row) => row.gap)).toHaveLength(1);
    expect(book.ownership.beneficialOwnersVerified).toBe(1);
  });

  it('lowers the threshold for a High investor', () => {
    const roles = [role('r1', 'anna', 'OWNER', 12), role('r2', 'erik', 'OWNER', 88)];
    const low = buildKycBook(input({ roles }));
    expect(low.parties.find((party) => party.id === 'anna')!.beneficialOwner).toBe(false);
    const high = buildKycBook(input({ roles, investor: rec('inv', 'Northgate', { INVESTOR_RISK_RATING: 'HIGH' }) }));
    expect(high.ownership.thresholdPct).toBe(10);
    expect(high.parties.find((party) => party.id === 'anna')!.beneficialOwner).toBe(true);
  });

  it('names the senior managing official when no one owns enough or controls', () => {
    const book = buildKycBook(input({ roles: [role('r1', 'anna', 'OWNER', 5), role('r2', 'cfo', 'SENIOR_MANAGING_OFFICIAL')] }));
    expect(book.ownership.seniorOfficialNamed).toBe(true);
    expect(book.parties.find((party) => party.id === 'cfo')!.beneficialBecause).toBe('SENIOR_MANAGING_OFFICIAL');
  });

  it('works out chains, layers and gaps without the book', () => {
    const edges = [
      { roleId: 'a', partyId: 'x', throughId: null, type: 'OWNER', pct: 50 },
      { roleId: 'b', partyId: 'y', throughId: 'x', type: 'OWNER', pct: 50 },
      { roleId: 'c', partyId: 'z', throughId: 'y', type: 'OWNER', pct: 100 },
    ];
    expect(ownershipChains(edges).get('z')).toEqual([{ via: ['x', 'y'], pct: 25 }]);
    expect(ownershipLayers(edges)).toBe(3);
    expect(ownershipGaps(edges).map((gap) => [gap.ofId, gap.missingPct])).toEqual([[null, 50], ['x', 50]]);
  });
});

describe('cases and requirements', () => {
  it('counts expired evidence as Expired and orders open cases first', () => {
    expect(requirementStatus('VERIFIED', '2026-12-01', '2026-12-15')).toBe('EXPIRED');
    expect(requirementStatus('VERIFIED', '2027-12-01', '2026-12-15')).toBe('VERIFIED');
    expect(requirementStatus('OUTSTANDING', '2026-12-01', '2026-12-15')).toBe('OUTSTANDING');
    const book = buildKycBook(input({
      cases: [
        { ...rec('c1', 'Onboarding', { KYCCASE_STATUS: 'APPROVED', KYCCASE_DECIDED_ON: '2025-02-01', KYCCASE_RISK_APPROVED: 'MEDIUM' }), fundId: null, fundName: null },
        { ...rec('c2', 'Refresh', { KYCCASE_STATUS: 'AWAITING_INVESTOR', KYCCASE_OPENED_ON: '2026-11-02', KYCCASE_DUE_ON: '2026-12-02', KYCCASE_RISK_PROPOSED: 'HIGH' }), fundId: null, fundName: null },
      ],
      requirements: [
        { ...rec('q1', 'ID', { KYCREQ_STATUS: 'VERIFIED', KYCREQ_EXPIRES_ON: '2026-12-18' }), caseId: 'c2', partyId: 'anna' },
        { ...rec('q2', 'W-8', { KYCREQ_STATUS: 'OUTSTANDING' }), caseId: 'c2', partyId: null },
        { ...rec('q3', 'Proof', { KYCREQ_STATUS: 'VERIFIED', KYCREQ_EXPIRES_ON: '2026-12-01' }), caseId: 'c2', partyId: 'anna' },
      ],
    }));
    expect(book.cases.map((record) => record.id)).toEqual(['c2', 'c1']);
    const open = book.cases[0];
    expect(open.overdue).toBe(true);
    expect(open.approvalsNeeded).toBe(2);
    expect(open.coverage).toMatchObject({ total: 3, met: 1, outstanding: 1, expired: 1 });
    expect(open.requirements.find((requirement) => requirement.id === 'q1')!.expiringSoon).toBe(true);
    expect(book.openItems).toEqual({ hits: 0, cases: 1, requirements: 2, alerts: 0 });
    expect(caseOrder({ open: false, openedOn: '2020-01-01', decidedOn: '2026-01-01' }, { open: false, openedOn: '2020-01-01', decidedOn: '2025-01-01' })).toBeLessThan(0);
    expect(coverageOf([]).total).toBe(0);
  });
});

describe('standing', () => {
  it('says why an investor is on hold, from the hit and its screening', () => {
    const book = buildKycBook(input({
      standing: { standing: 'ON_HOLD', stored: 'CLEARED', because: 'SANCTIONS_HIT', nextReview: '2027-01-20', holdHitId: 'h1', caseId: null, fundId: null, byAdministrator: false },
      screenings: [{ ...rec('s1', 'Screening', { SCREEN_OUTCOME: 'POTENTIAL_MATCH', SCREEN_RUN_AT: '2026-12-10T06:00:00Z' }), subjectId: 'ivan', caseId: null }],
      hits: [{ ...rec('h1', 'Hit', { SCRHIT_LIST_TYPE: 'SANCTIONS', SCRHIT_LIST_SOURCE: 'OFAC SDN', SCRHIT_DISPOSITION: 'OPEN' }), screeningId: 's1' }],
    }));
    expect(book.standing!.standing).toEqual({ code: 'ON_HOLD', label: 'On hold' });
    expect(book.standing!.reason).toBe('On hold: an open sanctions match on Ivan Petrov (OFAC SDN). Calls and distributions are stopped until it is decided.');
    expect(book.standing!.reviewState).toBe('SOON');
    expect(book.parties.find((party) => party.id === 'ivan')!.openHits).toBe(1);
    expect(book.openItems.hits).toBe(1);
  });

  it('keeps hidden identity fields out and says they are on file', () => {
    const book = buildKycBook(input({ hidden: { anna: [{ code: 'KYCPARTY_BIRTH_DATE', hint: null }] } }));
    const anna = book.parties.find((party) => party.id === 'anna')!;
    expect(anna.birthDate).toBeNull();
    expect(anna.masked).toEqual([{ code: 'KYCPARTY_BIRTH_DATE', hint: null }]);
    expect(book.profile.eligibility.map((value) => value.code)).toEqual(['ACCREDITED', 'QUALIFIED_PURCHASER']);
  });
});
