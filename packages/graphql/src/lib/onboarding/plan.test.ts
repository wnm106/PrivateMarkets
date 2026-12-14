import { describe, expect, it } from 'vitest';
import { requiredParentRules } from '../required-parents';
import { FLOWS, flowNodes, flowWithSteps, type ClientStep } from './flows';
import { nodeLayout, planOnboarding, planSummary, type CatalogDomain, type CatalogField, type OnboardingCatalog, type OnFile, type PlanContext } from './plan';
import { draftTitle, inputWithIds, inputWithValuesOnFile, madeIds, runRecords, statusAfterWrite, unfinishedStory, type OnboardingRun } from './runs';
import { onboardingTab, onboardingTabs } from './tabs';

const field = (code: string, dataType = 'STRING', required = false, section: string | null = null, order = 0): CatalogField => ({ code, name: code.toLowerCase().replace(/_/g, ' '), dataType, required, section, order, description: null });

const RELATIONSHIPS = [
  { relationship_code: 'SECURITY_ISSUER', parent_domain_code: 'SECURITY', child_domain_code: 'ISSUER', is_required: true },
  { relationship_code: 'TRANCHE_DEAL', parent_domain_code: 'DEAL_TRANCHE', child_domain_code: 'DEAL', is_required: true },
  { relationship_code: 'TRANCHE_SECURITY', parent_domain_code: 'DEAL_TRANCHE', child_domain_code: 'SECURITY', is_required: true },
  { relationship_code: 'COMMITMENT_FUND', parent_domain_code: 'INVESTOR_COMMITMENT', child_domain_code: 'FUND', is_required: true },
  { relationship_code: 'COMMITMENT_INVESTOR', parent_domain_code: 'INVESTOR_COMMITMENT', child_domain_code: 'INVESTOR', is_required: true },
  { relationship_code: 'FACILITY_FUND', parent_domain_code: 'CREDIT_FACILITY', child_domain_code: 'FUND', is_required: true },
];

const domain = (code: string, name: string, fields: CatalogField[]): CatalogDomain => ({
  domain: code, name, templates: [{ code: `${code}_STANDARD`, name: `${name} standard`, fields }], defaultTemplate: `${code}_STANDARD`,
  requiredParents: requiredParentRules(RELATIONSHIPS, code),
});

const DOMAINS: Record<string, CatalogDomain> = {
  SECURITY: domain('SECURITY', 'Security', [field('CURRENCY', 'STRING', true), field('MATURITY_DATE', 'DATE'), field('SPREAD_BPS', 'DECIMAL'), field('CUSIP', 'STRING', false, 'Identifiers', 5), field('ISIN', 'STRING', false, 'Identifiers', 6), field('PRICE_SOURCE', 'STRING', false, 'Pricing', 9)]),
  ISSUER: domain('ISSUER', 'Issuer', [field('LEI', 'STRING', true), field('COUNTRY', 'STRING', true), field('ISSUER_INDUSTRY_SECTOR', 'STRING'), field('MARKET_CAP', 'NUMBER', false, 'Market')]),
  DEAL: domain('DEAL', 'Deal', [field('DEAL_STAGE'), field('DEAL_TARGET_CLOSE_DATE', 'DATE'), field('DEAL_VALUE', 'NUMBER', false, 'Economics')]),
  SPONSOR: domain('SPONSOR', 'Sponsor', [field('SPONSOR_TYPE')]),
  DEAL_TRANCHE: domain('DEAL_TRANCHE', 'Deal Tranche', [field('TRANCHE_SIZE', 'CURRENCY', true), field('TRANCHE_RANK', 'INTEGER', true), field('TRANCHE_PRICING'), field('TRANCHE_IS_UNFUNDED', 'BOOLEAN', true)]),
  FUND: domain('FUND', 'Fund', [field('FUND_TYPE'), field('FUND_BASE_CURRENCY'), field('NAV', 'NUMBER', false, 'NAV')]),
  CREDIT_FACILITY: domain('CREDIT_FACILITY', 'Credit Facility', [field('FACILITY_COMMITMENT', 'CURRENCY'), field('FACILITY_LENDER')]),
  INVESTOR: domain('INVESTOR', 'Investor', [field('INVESTOR_TYPE'), field('INVESTOR_KYC_STATUS')]),
  INVESTOR_COMMITMENT: domain('INVESTOR_COMMITMENT', 'Investor Commitment', [field('COMMITMENT_AMOUNT', 'CURRENCY'), field('COMMITMENT_DATE', 'DATE'), field('COMMITMENT_STATUS')]),
};

const catalog = (flow: OnboardingCatalog['flow']): OnboardingCatalog => ({
  flow, domains: DOMAINS,
  relationships: Object.fromEntries(RELATIONSHIPS.map((row) => [row.relationship_code, row.relationship_code.replace(/_/g, ' ').toLowerCase()])),
  bases: [{ code: 'GAAP', label: 'GAAP', engineReady: true }, { code: 'CASH', label: 'Cash', engineReady: true }],
});

const onFile: OnFile[] = [
  { id: '00000000-0000-0000-0000-00000000000a', name: 'Osprey Cold Chain Holdings', code: 'HSCF2-ISS-14', domain: 'ISSUER' },
  { id: '00000000-0000-0000-0000-00000000000b', name: 'Osprey second lien TL', code: 'HSCF2-SEC-14', domain: 'SECURITY' },
  { id: '00000000-0000-0000-0000-00000000000c', name: 'Halyard Senior Credit Fund II', code: 'HSCF2-FUND', domain: 'FUND' },
  { id: '00000000-0000-0000-0000-00000000000d', name: 'Cascade Pension', code: 'INV-CASCADE', domain: 'INVESTOR' },
];
const context = (flow: OnboardingCatalog['flow'], takenCodes: string[] = []): PlanContext => ({
  catalog: catalog(flow), existing: new Map(onFile.map((row) => [row.id, row])), takenCodes: new Set(takenCodes), today: '2026-12-07',
});
const [ISSUER, SECURITY, FUND, INVESTOR] = onFile.map((row) => row.id);

describe('nodeLayout', () => {
  it('puts the required fields and the flow essentials up front and groups the rest by section', () => {
    const layout = nodeLayout(FLOWS.SECURITY.root, DOMAINS.SECURITY);
    expect(layout.upFront.map((row) => [row.code, row.mustFill])).toEqual([['CURRENCY', true], ['MATURITY_DATE', false], ['SPREAD_BPS', false], ['CUSIP', false], ['ISIN', false]]);
    expect(layout.more).toEqual([{ section: 'Pricing', fields: [expect.objectContaining({ code: 'PRICE_SOURCE', mustFill: false })] }]);
  });

  it("marks the flow's needs as must fill though the template does not", () => {
    const commitment = FLOWS.INVESTOR.root.children![0];
    const layout = nodeLayout(commitment, DOMAINS.INVESTOR_COMMITMENT);
    expect(layout.upFront.filter((row) => row.mustFill).map((row) => row.code)).toEqual(['COMMITMENT_AMOUNT', 'COMMITMENT_DATE']);
  });
});

describe('planOnboarding: security', () => {
  it('links a new security to an issuer on file and makes its code from its name', () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Osprey first lien TL', attributes: { CURRENCY: 'USD', MATURITY_DATE: '2031-04-07' }, children: { issuer: [{ existingId: ISSUER }] } } }, context('SECURITY'));
    expect(plan.blocking).toEqual([]);
    expect(plan.records.map((row) => [row.label, row.name, row.isNew, row.code])).toEqual([
      ['Security', 'Osprey first lien TL', true, 'SECURITY-OSPREY-FIRST-LIEN-TL'],
      ['Issuer', 'Osprey Cold Chain Holdings', false, 'HSCF2-ISS-14'],
    ]);
    expect(plan.links).toEqual([expect.objectContaining({ code: 'SECURITY_ISSUER', parentRef: 'security', childRef: 'security/issuer' })]);
    expect(planSummary(plan)).toMatchObject({ newRecords: 1, linkedOnFile: 1, links: 1, values: 2, ready: true });
  });

  it("asks for a new issuer's required fields, and for the security's", () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Kestrel TL', children: { issuer: [{ name: 'Kestrel Foods', attributes: { LEI: '5493001KJTIIGC8Y1R12' } }] } } }, context('SECURITY'));
    expect(plan.blocking).toEqual([]);
    expect(plan.gaps.map((row) => row.text)).toEqual(['Security: give currency.', 'Issuer: give country.']);
    expect(planSummary(plan)).toMatchObject({ ready: true, complete: false, toFinish: 2 });
  });

  it('leaves a security with no issuer, which its type must have, to finish later', () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Orphan note', attributes: { CURRENCY: 'USD' } } }, context('SECURITY'));
    expect(plan.blocking).toEqual([]);
    expect(plan.gaps).toEqual([{ ref: 'security', record: 'Security Orphan note', text: 'Security: pick the issuer on file, or set up a new one.', count: 1 }]);
  });

  it('takes the next free code, refuses a given one in use, and checks types', () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Osprey first lien TL', attributes: { CURRENCY: 'USD', MATURITY_DATE: 'soon', SPREAD_BPS: 'wide' }, children: { issuer: [{ name: 'Osprey Foods', code: 'HSCF2-ISS-14', attributes: { LEI: 'X', COUNTRY: 'US' } }] } } }, context('SECURITY', ['SECURITY-OSPREY-FIRST-LIEN-TL', 'HSCF2-ISS-14']));
    expect(plan.records[0].code).toBe('SECURITY-OSPREY-FIRST-LIEN-TL-2');
    expect(plan.blocking).toEqual([
      'Security: maturity date must be a date.',
      'Security: spread bps must be a number.',
      'Issuer Osprey Foods: the code HSCF2-ISS-14 is already on file. Give another, or leave it blank to make one.',
    ]);
  });

  it('refuses a record picked that is of another type', () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Note', attributes: { CURRENCY: 'USD' }, children: { issuer: [{ existingId: FUND }] } } }, context('SECURITY'));
    expect(plan.blocking).toContain('Issuer: Halyard Senior Credit Fund II is not an Issuer.');
  });
});

describe('planOnboarding: deal', () => {
  const input = {
    root: {
      name: 'Kestrel Foods 2026 financing', attributes: { DEAL_STAGE: 'SOURCING' },
      children: {
        issuer: [{ name: 'Kestrel Foods', attributes: { LEI: 'L', COUNTRY: 'US' } }],
        sponsor: [{}],
        tranche: [
          { attributes: { TRANCHE_SIZE: '250000000', TRANCHE_RANK: '1' }, children: { security: [{ name: 'Kestrel first lien TL', attributes: { CURRENCY: 'USD' } }] } },
          { name: 'Osprey add-on', attributes: { TRANCHE_SIZE: '40000000', TRANCHE_RANK: '2' }, children: { security: [{ existingId: SECURITY }] } },
        ],
      },
    },
  };

  it("issues a new tranche security by the deal's company and links an existing one without touching its issuer", () => {
    const plan = planOnboarding('DEAL', input, context('DEAL'));
    expect(plan.blocking).toEqual([]);
    expect(plan.records.map((row) => [row.ref, row.name, row.isNew])).toEqual([
      ['deal', 'Kestrel Foods 2026 financing', true],
      ['deal/issuer', 'Kestrel Foods', true],
      ['deal/tranche[0]', 'Kestrel Foods 2026 financing tranche 1', true],
      ['deal/tranche[0]/security', 'Kestrel first lien TL', true],
      ['deal/tranche[1]', 'Osprey add-on', true],
      ['deal/tranche[1]/security', 'Osprey second lien TL', false],
    ]);
    expect(plan.links.map((link) => `${link.code} ${link.parentRef} > ${link.childRef}`)).toEqual([
      'DEAL_ISSUER deal > deal/issuer',
      'TRANCHE_DEAL deal/tranche[0] > deal',
      'TRANCHE_SECURITY deal/tranche[0] > deal/tranche[0]/security',
      'SECURITY_ISSUER deal/tranche[0]/security > deal/issuer',
      'DEAL_SECURITY deal > deal/tranche[0]/security',
      'TRANCHE_DEAL deal/tranche[1] > deal',
      'TRANCHE_SECURITY deal/tranche[1] > deal/tranche[1]/security',
      'DEAL_SECURITY deal > deal/tranche[1]/security',
    ]);
  });

  it('takes a required yes/no left blank as no', () => {
    const plan = planOnboarding('DEAL', input, context('DEAL'));
    expect(plan.records[2].fields).toContainEqual({ code: 'TRANCHE_IS_UNFUNDED', name: 'tranche is unfunded', value: 'false' });
  });

  it('needs the stage, the company and each tranche security', () => {
    const plan = planOnboarding('DEAL', { root: { name: 'Thin deal', children: { tranche: [{ attributes: { TRANCHE_SIZE: '1', TRANCHE_RANK: '1' } }] } } }, context('DEAL'));
    expect(plan.blocking).toEqual([]);
    expect(plan.gaps.map((row) => row.text)).toEqual([
      'Deal: give deal stage.',
      'Deal: pick the company on file, or set up a new one.',
      'Tranche 1: pick the tranche security on file, or set up a new one.',
    ]);
  });
});

describe('planOnboarding: fund and investor', () => {
  it('names commitments after the investor and fund, and sets up the books', () => {
    const plan = planOnboarding('FUND', {
      valuesFrom: '2026-10-01',
      root: {
        name: 'Halyard Senior Credit Fund III', attributes: { FUND_TYPE: 'CLOSED_END' },
        children: {
          facility: [{ attributes: { FACILITY_COMMITMENT: '150000000', FACILITY_LENDER: 'Wells Fargo' } }],
          commitment: [
            { attributes: { COMMITMENT_AMOUNT: '50000000', COMMITMENT_DATE: '2026-10-01' }, children: { investor: [{ existingId: INVESTOR }] } },
            { attributes: { COMMITMENT_AMOUNT: '25000000', COMMITMENT_DATE: '2026-10-01' }, children: { investor: [{ name: 'Granite State Retirement', attributes: { INVESTOR_TYPE: 'PENSION' } }] } },
          ],
        },
      },
      books: [{ basis: 'GAAP', mode: 'SHADOW', startsOn: '2026-10-01' }],
    }, context('FUND'));
    expect(plan.blocking).toEqual([]);
    expect(plan.valuesFrom).toBe('2026-10-01');
    expect(plan.records.filter((row) => row.domain === 'INVESTOR_COMMITMENT').map((row) => row.name)).toEqual(['Cascade Pension in Halyard Senior Credit Fund III', 'Granite State Retirement in Halyard Senior Credit Fund III']);
    expect(plan.records.find((row) => row.domain === 'CREDIT_FACILITY')!.name).toBe('Halyard Senior Credit Fund III credit facility 1');
    expect(plan.books).toEqual([{ basis: 'GAAP', mode: 'SHADOW', startsOn: '2026-10-01', basisLabel: 'GAAP', modeLabel: 'Shadow' }]);
    expect(plan.links.filter((link) => link.code === 'COMMITMENT_INVESTOR')).toHaveLength(2);
  });

  it("needs a commitment's amount and date and its fund", () => {
    const plan = planOnboarding('INVESTOR', { root: { name: 'Granite State Retirement', children: { commitment: [{ attributes: { COMMITMENT_STATUS: 'ACTIVE' } }] } } }, context('INVESTOR'));
    expect(plan.gaps.map((row) => row.text)).toEqual([
      'Commitment 1: give commitment amount, commitment date.',
      'Commitment 1: pick the fund on file, or set up a new one.',
    ]);
    expect(planSummary(plan).toFinish).toBe(3);
  });

  it('commits a new investor to a fund on file', () => {
    const plan = planOnboarding('INVESTOR', { root: { name: 'Granite State Retirement', children: { commitment: [{ attributes: { COMMITMENT_AMOUNT: '10,000,000', COMMITMENT_DATE: '2026-11-01' }, children: { fund: [{ existingId: FUND }] } }] } } }, context('INVESTOR'));
    expect(plan.blocking).toEqual([]);
    expect(plan.links.map((link) => link.code).sort()).toEqual(['COMMITMENT_FUND', 'COMMITMENT_INVESTOR']);
    expect(plan.warnings).toContain('Halyard Senior Credit Fund II is on file: linked, not changed.');
  });
});

const step = (patch: Partial<ClientStep>): ClientStep => ({
  stepKey: 'targets', action: 'ADD', underKey: null, label: 'Target', help: 'An allocation target.', domain: 'OCIO_TARGET',
  relationship: 'OCIO_TARGET_FUND', recordEnd: 'PARENT', many: true, optional: true,
  fields: ['OCIO_TARGET_HIERARCHY', 'OCIO_TARGET_LEVEL', 'OCIO_TARGET_USD'], needs: [], defaultName: '{up} target {n}', order: 10, ...patch,
});

describe('client steps', () => {
  it('adds rows of new records under the root, linked by the relationship given', () => {
    const flow = flowWithSteps(FLOWS.FUND, [step({})]);
    const targets = flow.root.children!.find((node) => node.key === 'targets')!;
    expect(targets).toMatchObject({ domain: 'OCIO_TARGET', mode: 'NEW', many: true, links: [{ code: 'OCIO_TARGET_FUND', parent: 'self', child: 'up' }] });
    // The shared flow is not changed.
    expect(FLOWS.FUND.root.children!.some((node) => node.key === 'targets')).toBe(false);
  });

  it('shows more fields up front, hides only what the flow can do without, and skips steps that do not fit', () => {
    const flow = flowWithSteps(FLOWS.DEAL, [
      step({ stepKey: 'deal', action: 'FIELDS', fields: ['DEAL_VALUE'], needs: ['DEAL_TARGET_CLOSE_DATE'] }),
      step({ stepKey: 'sponsor', action: 'HIDE' }),
      step({ stepKey: 'issuer', action: 'HIDE' }),
      step({ stepKey: 'tranche', action: 'ADD' }),
      step({ stepKey: 'extra', action: 'ADD', domain: null }),
    ]);
    const keys = flowNodes(flow).map(({ node }) => node.key);
    expect(keys).not.toContain('sponsor');
    expect(keys).toContain('issuer');
    expect(keys).not.toContain('extra');
    expect(keys.filter((key) => key === 'tranche')).toHaveLength(1);
    expect(flow.root.essentials).toEqual(expect.arrayContaining(['DEAL_VALUE', 'DEAL_TARGET_CLOSE_DATE']));
    expect(flow.root.needs).toContain('DEAL_TARGET_CLOSE_DATE');
  });

  it("plans a client's targets with a new fund: required fields, names and the link to the fund", () => {
    const base = context('FUND');
    const withTargets: PlanContext = {
      ...base,
      catalog: {
        ...base.catalog,
        steps: [step({})],
        domains: { ...base.catalog.domains, OCIO_TARGET: domain('OCIO_TARGET', 'Allocation Target', [field('OCIO_TARGET_HIERARCHY', 'STRING', true), field('OCIO_TARGET_LEVEL', 'STRING', true), field('OCIO_TARGET_USD', 'CURRENCY')]) },
        relationships: { ...base.catalog.relationships, OCIO_TARGET_FUND: 'Target of fund' },
      },
    };
    const plan = planOnboarding('FUND', { root: { name: 'Cascade Program', children: { targets: [
      { attributes: { OCIO_TARGET_HIERARCHY: 'PROGRAM', OCIO_TARGET_LEVEL: 'TOTAL', OCIO_TARGET_USD: '250000000' } },
      { attributes: { OCIO_TARGET_HIERARCHY: 'STRATEGY' } },
    ] } } }, withTargets);
    expect(plan.records.filter((row) => row.domain === 'OCIO_TARGET').map((row) => row.name)).toEqual(['Cascade Program target 1', 'Cascade Program target 2']);
    expect(plan.links.filter((link) => link.code === 'OCIO_TARGET_FUND')).toHaveLength(2);
    expect(plan.gaps.map((row) => row.text)).toEqual([expect.stringMatching(/Target 2.*ocio target level/i)]);
  });
});

describe('onboardingTabs', () => {
  it('publishes every flow, unloaded ones as null, with the check story of the one checked', () => {
    const plan = planOnboarding('SECURITY', { root: { name: 'Osprey first lien TL', attributes: { CURRENCY: 'USD' }, children: { issuer: [{ existingId: ISSUER }] } } }, context('SECURITY'));
    const tabs = onboardingTabs({ SECURITY: { catalog: catalog('SECURITY'), plan } });
    expect(Object.keys(tabs)).toEqual(['security', 'deal', 'fund', 'investor', 'unfinished']);
    expect(tabs.deal.data).toBeNull();
    expect(tabs.unfinished.data).toBeNull();
    const data = (tabs.security as ReturnType<typeof onboardingTab>).data!;
    expect(data.records[0]).toMatchObject({ record: 'Security', mustFill: ['currency'], moreFields: 1, moreSections: ['Pricing'] });
    expect(data.records[1]).toMatchObject({ record: 'Issuer', how: 'One on file, or a new one', linksItMustHave: [] });
    expect(data.check).toMatchObject({ ready: true, links: ['Osprey first lien TL → Osprey Cold Chain Holdings (security issuer)'] });
  });
});

describe('finishing an onboarding later', () => {
  const MADE_SECURITY = '00000000-0000-0000-0000-0000000000e1';
  const MADE_ISSUER = '00000000-0000-0000-0000-0000000000e2';
  const made: OnFile[] = [
    { id: MADE_SECURITY, name: 'Kestrel TL', code: 'SECURITY-KESTREL-TL', domain: 'SECURITY', template: 'SECURITY_STANDARD' },
    { id: MADE_ISSUER, name: 'Kestrel Foods', code: 'ISSUER-KESTREL-FOODS', domain: 'ISSUER', template: 'ISSUER_STANDARD' },
  ];
  const finishing = (current: Record<string, Record<string, string>>, linked: Record<string, string[]> = {}): PlanContext => ({
    ...context('SECURITY'),
    existing: new Map([...onFile, ...made].map((row) => [row.id, row])),
    current: new Map(Object.entries(current)),
    linkedOnFile: new Map(Object.entries(linked)),
  });

  it('creates with gaps, then keeps the ids so the flow reopens on the records it made', () => {
    const input = { root: { name: 'Kestrel TL', children: { issuer: [{ name: 'Kestrel Foods', attributes: { LEI: 'X' } }], nothing: [{}] } } };
    const plan = planOnboarding('SECURITY', input, context('SECURITY'));
    expect(plan.blocking).toEqual([]);
    expect(statusAfterWrite(plan)).toBe('OPEN');
    const ids = new Map([['security', MADE_SECURITY], ['security/issuer', MADE_ISSUER]]);
    const kept = inputWithIds('SECURITY', null, input, ids);
    expect(kept.root).toEqual({ id: MADE_SECURITY, attributes: undefined, children: { issuer: [{ id: MADE_ISSUER, attributes: { LEI: 'X' }, children: {} }] } });
    expect(madeIds(kept.root)).toEqual([MADE_SECURITY, MADE_ISSUER]);
    expect(runRecords(plan, [{ ref: 'security', id: MADE_SECURITY, code: 'SECURITY-KESTREL-TL', name: 'Kestrel TL' }]))
      .toEqual([{ ref: 'security', id: MADE_SECURITY, domain: 'SECURITY', code: 'SECURITY-KESTREL-TL', name: 'Kestrel TL', label: 'Security' }]);
  });

  it('reopens on the records made: values on file count, only what changes is written, gaps close', () => {
    const current = { [MADE_SECURITY]: { SPREAD_BPS: '450' }, [MADE_ISSUER]: { LEI: 'X' } };
    const linked = { [MADE_SECURITY]: ['ISSUER'] };
    const reopened = inputWithValuesOnFile({ root: { id: MADE_SECURITY, attributes: { SPREAD_BPS: '999' }, children: { issuer: [{ id: MADE_ISSUER }] } } }, new Map(Object.entries(current)));
    expect(reopened.root.attributes).toEqual({ SPREAD_BPS: '450' });

    const before = planOnboarding('SECURITY', reopened, finishing(current, linked));
    expect(before.title).toBe('Finish security: Kestrel TL');
    expect(before.records.map((row) => [row.label, row.edited, row.fields.length, row.missing])).toEqual([['Security', true, 0, ['currency']], ['Issuer', true, 0, ['country']]]);
    expect(before.gaps.map((row) => row.text)).toEqual(['Security: give currency.', 'Issuer: give country.']);
    expect(planSummary(before)).toMatchObject({ finishing: 2, newRecords: 0, linkedOnFile: 0, toFinish: 2, complete: false });

    const filled = { root: { ...reopened.root, attributes: { SPREAD_BPS: '450.00', CURRENCY: 'USD' }, children: { issuer: [{ id: MADE_ISSUER, attributes: { LEI: 'X', COUNTRY: 'US' } }] } } };
    const after = planOnboarding('SECURITY', filled, finishing(current, linked));
    expect(after.blocking).toEqual([]);
    expect(after.gaps).toEqual([]);
    expect(after.records.map((row) => row.fields)).toEqual([[{ code: 'CURRENCY', name: 'currency', value: 'USD' }], [{ code: 'COUNTRY', name: 'country', value: 'US' }]]);
    // The link between two records it made is planned; the store does not write it twice.
    expect(after.links).toEqual([expect.objectContaining({ code: 'SECURITY_ISSUER', parentRef: 'security', childRef: 'security/issuer' })]);
    expect(statusAfterWrite(after)).toBe('DONE');
  });

  it('links an issuer picked on reopening to the security made earlier', () => {
    const plan = planOnboarding('SECURITY', { root: { id: MADE_SECURITY, attributes: { CURRENCY: 'USD' }, children: { issuer: [{ existingId: ISSUER }] } } }, finishing({ [MADE_SECURITY]: { CURRENCY: 'USD' } }));
    expect(plan.blocking).toEqual([]);
    expect(plan.gaps).toEqual([]);
    expect(plan.records[0].fields).toEqual([]);
    expect(plan.links).toEqual([expect.objectContaining({ code: 'SECURITY_ISSUER', childRef: 'security/issuer' })]);
  });

  it('refuses a record made earlier that is no longer on file', () => {
    const plan = planOnboarding('SECURITY', { root: { id: '00000000-0000-0000-0000-0000000000ff' } }, finishing({}));
    expect(plan.blocking).toEqual(['Security: the record made earlier is not on file any more, or you cannot see it.']);
  });

  it('lists drafts and open runs for the Unfinished tab', () => {
    const run = (status: OnboardingRun['status'], gaps: OnboardingRun['gaps']): OnboardingRun => ({
      id: status, flow: 'SECURITY', status, title: `New security: ${status}`, input: { root: {} }, records: [], gaps, toFinish: gaps.reduce((sum, row) => sum + row.count, 0),
      rootEntityId: null, createdBy: null, createdByName: 'Bill', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z', completedAt: null,
    });
    const story = unfinishedStory([run('OPEN', [{ ref: 'security', record: 'Security', text: 'Security: give currency, maturity date.', count: 2 }]), run('DRAFT', [])], '2026-12-14');
    expect(story).toMatchObject({ openCount: 1, draftCount: 1, fieldsToFinish: 2 });
    expect(story.open[0]).toMatchObject({ status: 'Created, to finish', startedBy: 'Bill', ageDays: 13, toFinish: 2, left: ['Security: give currency, maturity date.'] });
    expect(story.drafts[0]).toMatchObject({ status: 'Draft', toFinish: null });
    expect(draftTitle('DEAL', { root: { name: ' Osprey refi ' } })).toBe('New deal: Osprey refi');
  });
});
