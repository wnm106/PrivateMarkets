import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildReBook, constructionSummary, covenantTest, dealRollup, investmentGrade, periodFigures, rentRollSummary,
  reportFlags, tenantSummary, type ReNode,
} from './re-credit';

const deal = 'deal-1';
const link = (code: string, id: string) => [{ childEntityId: id, relationshipCode: code }];
const node = (id: string, name: string, attributes: Record<string, unknown>, rel: ReNode['childRelationships']): ReNode => ({ id, entityName: name, attributes, childRelationships: rel });

const nodes = {
  properties: [
    node('p1', 'Warehouse A', { RE_RENTABLE_SF: '100000', RE_ALLOCATED_LOAN: '60000000', RE_APPRAISED_VALUE: { value: '100000000' }, RE_TOTAL_COST: '90000000', RE_INSURANCE_EXPIRY: '2027-01-15', RE_APPRAISAL_DATE: '2025-06-30', RE_FLOOD_ZONE: 'AE', RE_PHASE1_FINDING: 'None' }, link('RE_PROPERTY_DEAL', deal)),
    node('p2', 'Warehouse B', { RE_RENTABLE_SF: '50000', RE_ALLOCATED_LOAN: '40000000', RE_APPRAISED_VALUE: '60000000', RE_TOTAL_COST: '70000000', RE_OUTSIDE_COMPLETION_DATE: '2028-09-30' }, link('RE_PROPERTY_DEAL', deal)),
    node('p3', 'Someone else', { RE_ALLOCATED_LOAN: '1' }, link('RE_PROPERTY_DEAL', 'other-deal')),
  ],
  periods: [
    node('q1', 'A T12 Jun', { RE_PERIOD_END: '2026-06-30', RE_PERIOD_BASIS: 'ACTUAL', RE_GROSS_POTENTIAL_RENT: '5000000', RE_VACANCY_LOSS: '0', RE_OTHER_INCOME: '1000000', RE_OPERATING_EXPENSES: '1000000', RE_CAPITAL_RESERVES: '100000', RE_DEBT_SERVICE: '4000000', RE_REPORTED_OCCUPANCY: '100' }, link('RE_PERIOD_PROPERTY', 'p1')),
    node('q2', 'A T12 Sep', { RE_PERIOD_END: '2026-09-30', RE_PERIOD_BASIS: 'ACTUAL', RE_GROSS_POTENTIAL_RENT: '6000000', RE_VACANCY_LOSS: '0', RE_OTHER_INCOME: '1000000', RE_OPERATING_EXPENSES: '1000000', RE_CAPITAL_RESERVES: '100000', RE_DEBT_SERVICE: '4000000', RE_REPORTED_OCCUPANCY: '100' }, link('RE_PERIOD_PROPERTY', 'p1')),
    node('q3', 'B T12 Sep', { RE_PERIOD_END: '2026-09-30', RE_PERIOD_BASIS: 'ACTUAL', RE_GROSS_POTENTIAL_RENT: '3000000', RE_VACANCY_LOSS: '300000', RE_OTHER_INCOME: '0', RE_OPERATING_EXPENSES: '700000', RE_CAPITAL_RESERVES: '0', RE_DEBT_SERVICE: '2000000', RE_REPORTED_OCCUPANCY: '70' }, link('RE_PERIOD_PROPERTY', 'p2')),
  ],
  leases: [
    node('l1', 'Big Tenant', { RE_LEASE_STATUS: 'OCCUPIED', RE_LEASE_TYPE: 'NNN', RE_LEASE_SF: '100000', RE_LEASE_ANNUAL_RENT: '6000000', RE_LEASE_MARKET_RENT: '6600000', RE_LEASE_EXPIRY: '2031-09-30', RE_LEASE_TENANT_RATING: 'BBB' }, link('RE_LEASE_PROPERTY', 'p1')),
    node('l2', 'Small Tenant', { RE_LEASE_STATUS: 'NOTICE', RE_LEASE_TYPE: 'NNN', RE_LEASE_SF: '35000', RE_LEASE_ANNUAL_RENT: '2000000', RE_LEASE_MARKET_RENT: '2000000', RE_LEASE_EXPIRY: '2027-06-30', RE_LEASE_TENANT_RATING: 'NR' }, link('RE_LEASE_PROPERTY', 'p2')),
    node('l3', 'Vacant', { RE_LEASE_STATUS: 'VACANT', RE_LEASE_TYPE: 'NNN', RE_LEASE_SF: '15000', RE_LEASE_ANNUAL_RENT: '0', RE_LEASE_MARKET_RENT: '900000', RE_LEASE_OCCUPIED_UNITS: '0' }, link('RE_LEASE_PROPERTY', 'p2')),
  ],
  milestones: [
    node('m1', 'Foundations', { RE_MS_ORDER: '1', RE_MS_STATUS: 'COMPLETE', RE_MS_PLANNED_DATE: '2026-10-31', RE_MS_FORECAST_DATE: '2026-11-20', RE_MS_PCT_COMPLETE: '100', RE_MS_BUDGET: '20000000', RE_MS_COST_TO_DATE: '20000000', RE_MS_DRAWN: '0' }, link('RE_MILESTONE_PROPERTY', 'p2')),
    node('m2', 'Vertical', { RE_MS_ORDER: '2', RE_MS_STATUS: 'IN_PROGRESS', RE_MS_PLANNED_DATE: '2028-06-30', RE_MS_FORECAST_DATE: '2028-08-31', RE_MS_PCT_COMPLETE: '10', RE_MS_BUDGET: '50000000', RE_MS_COST_TO_DATE: '5000000', RE_MS_DRAWN: '5000000' }, link('RE_MILESTONE_PROPERTY', 'p2')),
  ],
  covenants: [
    node('c1', 'Min DSCR', { RE_COV_METRIC: 'DSCR', RE_COV_DIRECTION: 'MIN', RE_COV_LEVEL: '1.20', RE_COV_TRIGGER_LEVEL: '1.25', RE_COV_FIRST_TEST: '2026-09-30' }, link('RE_COVENANT_DEAL', deal)),
    node('c2', 'Max LTV', { RE_COV_METRIC: 'LTV', RE_COV_DIRECTION: 'MAX', RE_COV_LEVEL: '62.5', RE_COV_FIRST_TEST: '2027-03-31' }, link('RE_COVENANT_DEAL', deal)),
  ],
  reserves: [],
};

describe('real estate credit book', () => {
  const book = buildReBook(deal, nodes);

  it('keeps only this deal\'s records and links children to their property', () => {
    assert.deepEqual(book.properties.map((p) => p.id), ['p1', 'p2']);
    assert.equal(book.properties[0].periods.length, 2);
    assert.equal(book.properties[1].leases.length, 2);
    assert.equal(book.covenants.length, 2);
  });

  it('works out NOI, cash flow and coverage from the statement lines', () => {
    const figures = periodFigures(book.properties[0].periods[1], 60_000_000);
    assert.equal(figures.egi, 7_000_000);
    assert.equal(figures.noi, 6_000_000);
    assert.equal(figures.ncf, 5_900_000);
    assert.equal(figures.dscr, 5_900_000 / 4_000_000);
    assert.equal(figures.debtYield, 10);
  });

  it('rolls up the latest actual statement on or before As Of', () => {
    const now = dealRollup(book, '2026-11-29');
    assert.equal(now.loan, 100_000_000);
    assert.equal(now.ltv, 62.5);
    assert.equal(now.noi, 6_000_000 + 2_000_000);
    assert.equal(now.dscr, (5_900_000 + 2_000_000) / 6_000_000);
    assert.equal(now.occupancy, (100 * 100_000 + 70 * 50_000) / 150_000);
    const earlier = dealRollup(book, '2026-07-31');
    assert.equal(earlier.tested.find((row) => row.property.id === 'p1')?.figures.period.end, '2026-06-30');
  });

  it('passes a covenant at its level and breaches only past it', () => {
    const rollup = dealRollup(book, '2026-11-29');
    const [dscr, ltv] = book.covenants.map((covenant) => covenantTest(covenant, rollup, '2026-11-29'));
    assert.equal(dscr.status, 'PASS');
    assert.equal(ltv.status, 'NOT_TESTED');
    assert.equal(ltv.wouldBe, 'PASS');
    assert.equal(ltv.cushion, 0);
    const tighter = covenantTest({ ...book.covenants[0], level: 1.4, trigger: 1.5 }, rollup, '2026-11-29');
    assert.equal(tighter.status, 'BREACH');
    const trig = covenantTest({ ...book.covenants[0], level: 1.2, trigger: 1.4 }, rollup, '2026-11-29');
    assert.equal(trig.status, 'TRIGGER');
  });

  it('reads occupancy and loss to lease from the rent roll', () => {
    const roll = rentRollSummary(book.properties[1].leases);
    assert.equal(roll.sf, 50_000);
    assert.equal(roll.occupiedSf, 35_000);
    assert.equal(roll.physicalOccupancy, 70);
    assert.equal(roll.lossToLease, 0);
  });

  it('ranks tenants by rent and buckets their rollover by year', () => {
    const tenants = tenantSummary(book, '2026-11-29');
    assert.equal(tenants.tenants[0].lease.tenant, 'Big Tenant');
    assert.equal(tenants.topTenantShare, 75);
    assert.equal(tenants.investmentGradeShare, 75);
    assert.equal(tenants.rollover.find((bucket) => bucket.year === '2027')?.rent, 2_000_000);
    assert.equal(tenants.rollover.find((bucket) => bucket.year === '2031')?.rent, 6_000_000);
    assert.ok(investmentGrade('Baa2') && !investmentGrade('BB+') && !investmentGrade('NR'));
  });

  it('keeps a construction budget in balance and measures the completion cushion', () => {
    const summary = constructionSummary(book.properties[1]);
    assert.ok(summary);
    assert.equal(summary.budget, 70_000_000);
    assert.equal(summary.equityRequired, 30_000_000);
    assert.equal(summary.equityIn, 20_000_000);
    assert.equal(summary.balanceGap, 0);
    assert.equal(summary.cushionDays, 30);
    assert.equal(summary.lateMilestones, 1);
  });

  it('flags stale appraisals, insurance due and flood zones', () => {
    const flags = reportFlags(book.properties[0], '2026-11-29');
    assert.equal(flags.appraisalStale, true);
    assert.equal(flags.insuranceDue, true);
    assert.equal(flags.floodHazard, true);
    assert.equal(flags.environmental, false);
  });
});
