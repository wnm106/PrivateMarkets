import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CrmBook, CrmListValue } from '@surfaces/crm/src/lib/data';
import { BORROWERS, buildTree, companyDealDashboards, Ctx, groupDealDashboard, lensRows, LENDERS, SPONSORS } from '@surfaces/crm/src/lib/view';

const lv = (code: string, label: string, metadata: Record<string, unknown> = {}): CrmListValue => ({ code, label, order: 100, metadata });

function book(): CrmBook {
  return {
    asOf: '2026-12-18', knowledge: '2026-12-18T23:59:59Z', activityFrom: '2025-11-14',
    lists: {
      CRM_LENS: [
        lv('SPONSORS', 'Sponsors', { story: 'deals' }),
        lv('DEAL_SOURCES', 'Deal sources', { story: 'deals' }),
        lv('INVESTORS', 'Investors', { story: 'raises' }),
        lv('LENDERS', 'Lenders and capital markets', { story: 'exposure' }),
      ],
      CRM_COMPANY_ROLE: [
        lv('SPONSOR', 'Sponsor', { lens: 'SPONSORS' }),
        lv('INVESTOR', 'Investor', { lens: 'INVESTORS' }),
        lv('LENDER', 'Lender', { lens: 'LENDERS' }),
        lv('DEAL_SOURCE', 'Deal source', { lens: 'DEAL_SOURCES' }),
        lv('ADVISER', 'Adviser'),
      ],
      CRM_RAISE_STAGE: [],
      CRM_RAISE_STATUS: [lv('OPEN', 'Open'), lv('CLOSED', 'Closed', { done: true })],
      SYNDICATE_ROLE: [lv('PARTICIPANT', 'Participant'), lv('ADMINISTRATIVE_AGENT', 'Administrative agent')],
      ASSIGNMENT_STATUS: [lv('EXECUTED', 'Executed')],
      SYNDICATE_STATUS: [lv('CLOSED', 'Closed')],
      DEAL_STAGE: [lv('CLOSED', 'Closed')],
    },
    attributes: {},
    companies: [
      { id: 'c1', code: 'CO-1', name: 'Sponsor Co', values: { COMPANY_ROLES: 'SPONSOR' } },
      { id: 'c2', code: 'CO-2', name: 'Investor Co', values: { COMPANY_ROLES: 'INVESTOR' } },
      { id: 'c3', code: 'CO-3', name: 'Source Co', values: { COMPANY_ROLES: 'DEAL_SOURCE' } },
      { id: 'c4', code: 'CO-4', name: 'Adviser Co', values: { COMPANY_ROLES: 'ADVISER' } },
      { id: 'c5', code: 'CO-5', name: 'Borrower Co', values: { COMPANY_ROLES: 'BORROWER' } },
    ],
    contacts: [], affiliations: [], roleLinks: [], unlinked: {}, interactions: [], lastTouches: [], staged: [], internalDomains: [],
    team: [], deals: [], dealSeats: [], raises: [], raiseInvestors: [], signalDecisions: [], excluded: [], canWrite: false, userId: null,
  };
}

function dealBook(): CrmBook {
  const b = book();
  b.companies.push({ id: 'c6', code: 'CO-6', name: 'Lender Bank', values: { COMPANY_ROLES: 'LENDER' } });
  b.deals = [
    {
      id: 'd1', code: 'DEAL-1', name: 'Project One',
      values: { DEAL_STAGE: 'CLOSED', DEAL_FACILITY_SIZE: '50000000', DEAL_TYPE: 'Financing', DEAL_TEAM: 'Bill McMahon', SYNDICATE_STATUS: 'CLOSED' },
      companyIds: ['c5', 'c1', 'c6'], borrowerCompanyIds: ['c5'], sponsorCompanyIds: ['c1'], lenderCompanyIds: ['c6'],
    },
    {
      id: 'd2', code: 'DEAL-2', name: 'Project Two',
      values: { DEAL_FACILITY_SIZE: '25000000', DEAL_TYPE: 'Refinancing' },
      companyIds: ['c5'], borrowerCompanyIds: ['c5'], sponsorCompanyIds: [], lenderCompanyIds: [],
    },
  ];
  b.dealSeats = [
    { id: 's1', code: 'SEAT-1', name: 'Lender Bank - Project One', dealId: 'd1', lenderId: 'l1', lenderCompanyId: 'c6', lenderName: 'Lender Bank', role: 'ADMINISTRATIVE_AGENT', isHouse: false, assignmentStatus: 'EXECUTED' },
  ];
  return b;
}

describe('CRM tree', () => {
  it('lists only companies under tracked lenses and reference data, not people, deals, campaigns or deal sources', () => {
    const ctx = new Ctx(book());
    const tree = buildTree(ctx);
    assert.equal(tree.label, 'All relationships');
    const labels = tree.children.map((n) => n.label);
    assert.deepEqual(labels, ['Issuers / borrowers', 'Sponsors', 'Investors', 'Reference data']);
    for (const label of ['Deal sources', 'Internal coverage', 'Deals', 'Fundraising']) {
      assert.equal(labels.includes(label), false, `${label} is not a tree row`);
    }
    // Issuers and borrowers are their own group, even when they are reference data for scoring.
    assert.deepEqual(tree.children.find((n) => n.label === 'Issuers / borrowers')?.children.map((n) => n.label), ['Borrower Co']);
    assert.equal(ctx.row('c5').reference, true);
    // A deal source company is reference data: the lens is a source tag, not a coverage group.
    assert.deepEqual(ctx.lenses('c3'), []);
    assert.deepEqual(tree.children.find((n) => n.label === 'Reference data')?.children.map((n) => n.label), ['Source Co', 'Adviser Co']);
    // Every leaf is a company; no tree row opens a person, deal or campaign.
    const leaves = tree.children.flatMap((n) => n.children);
    assert.ok(leaves.every((n) => n.kind === 'company' && n.key?.startsWith('company:')));
  });

  it('leaves an empty lens out of the tree and coverage by lens', () => {
    const ctx = new Ctx(book());
    const tree = buildTree(ctx);
    assert.deepEqual(tree.children.map((n) => n.label), ['Issuers / borrowers', 'Sponsors', 'Investors', 'Reference data']);
    assert.deepEqual(lensRows(ctx).map((r) => r.label), ['Issuers / borrowers', 'Sponsors', 'Investors']);
  });

  it('tailors the deal dashboard to each relationship type, for a company and a group', () => {
    const ctx = new Ctx(dealBook());
    // Borrower: the entire universe of deals where it is the borrower, not only open ones.
    const borrower = companyDealDashboards(ctx, 'c5');
    assert.deepEqual(borrower.map((d) => d.role), ['borrower']);
    assert.deepEqual(borrower[0].deals.map((r) => r.deal.name), ['Project Two', 'Project One']);
    assert.equal(borrower[0].dealCount, 2);
    // Sponsor: the deals where it was showing the deal.
    const sponsor = companyDealDashboards(ctx, 'c1');
    assert.deepEqual(sponsor.map((d) => d.role), ['sponsor']);
    assert.deepEqual(sponsor[0].deals.map((r) => r.deal.name), ['Project One']);
    // Bank/lender: facilities where it holds a syndicate seat, with agent bank roles counted.
    const lender = companyDealDashboards(ctx, 'c6');
    assert.deepEqual(lender.map((d) => d.role), ['lender']);
    assert.equal(lender[0].dealCount, 1);
    assert.equal(lender[0].agentRoles, 1);
    assert.equal(lender[0].seats[0].roleLabel, 'Administrative agent');
    // The same tailoring on a tree group.
    assert.equal(groupDealDashboard(ctx, { lens: BORROWERS, owner: null })?.deals.length, 2);
    assert.equal(groupDealDashboard(ctx, { lens: SPONSORS, owner: null })?.deals.length, 1);
    assert.equal(groupDealDashboard(ctx, { lens: LENDERS, owner: null })?.seats.length, 1);
    assert.equal(groupDealDashboard(ctx, { lens: null, owner: null }), null);
  });

  it('builds the fundraising closes pipeline from open campaigns, earliest future close first', () => {
    const b = book();
    b.raises = [
      { id: 'r1', code: 'FR-1', name: 'Fund II top-up', values: { RAISE_STATUS: 'OPEN', RAISE_FIRST_CLOSE: '2026-09-30', RAISE_TARGET: '100' }, fundId: null, fundName: null },
      { id: 'r2', code: 'FR-2', name: 'Fund III', values: { RAISE_STATUS: 'OPEN', RAISE_FIRST_CLOSE: '2027-03-31', RAISE_TARGET: '500' }, fundId: null, fundName: null },
      { id: 'r3', code: 'FR-3', name: 'Fund I', values: { RAISE_STATUS: 'CLOSED', RAISE_FIRST_CLOSE: '2026-01-31', RAISE_TARGET: '250' }, fundId: null, fundName: null },
    ];
    const ctx = new Ctx(b);
    const p = ctx.raisePipeline();
    assert.deepEqual(p.open.map((r) => r.raise.name), ['Fund II top-up', 'Fund III']);
    assert.deepEqual(p.done.map((r) => r.raise.name), ['Fund I']);
    assert.equal(p.next?.raise.name, 'Fund III');
    assert.equal(p.target, 600);
  });
});
