import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildReBook, constructionSummary, covenantTest, dealRollup, investmentGrade, latestActual, lineAmount, linesFor, periodFigures,
  readPeriod, rentRollSummary, reportFlags, shownPeriods, statementComparison, tenantSummary, totalChecks, variance, statementLine,
  type ReNode,
} from './re-credit';
import { reTabs, reView, RE_PANEL_KEYS } from './deal-tabs/re-credit';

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

describe('a full operating statement', () => {
  const lines = {
    RE_PERIOD_END: '2026-09-30', RE_PERIOD_BASIS: 'ACTUAL',
    RE_GROSS_POTENTIAL_RENT: '1000', RE_VACANCY_LOSS: '50', RE_CONCESSIONS: '20', RE_CREDIT_LOSS: '10',
    RE_EXPENSE_RECOVERIES: '100', RE_PARKING_INCOME: '30', RE_OTHER_INCOME: '20',
    RE_EXP_TAXES: '200', RE_EXP_MANAGEMENT: '43', RE_EXP_OTHER: '57', RE_OPERATING_EXPENSES: '300',
    RE_REPLACEMENT_RESERVES: '20', RE_TENANT_IMPROVEMENTS: '15', RE_LEASING_COMMISSIONS: '5', RE_CAPITAL_RESERVES: '40',
    RE_DEBT_INTEREST: '500', RE_DEBT_PRINCIPAL: '0', RE_DEBT_SERVICE: '500', RE_CAPEX_NONRECURRING: '75',
  };

  it('adds the lines up to income, NOI and cash flow, and keeps one-off capital out of cash flow', () => {
    const figures = periodFigures(readPeriod({ id: 's', entityName: 'S', attributes: lines }), 10_000);
    assert.equal(figures.netRental, 920);
    assert.equal(figures.egi, 1070);
    assert.equal(figures.noi, 770);
    assert.equal(figures.ncf, 730);
    assert.equal(figures.dscrNoi, 770 / 500);
    assert.equal(figures.dscr, 730 / 500);
    assert.equal(figures.managementFee, (43 / 1070) * 100);
    assert.equal(lineAmount(figures, 'vacancy'), -50);
    assert.equal(lineAmount(figures, 'capex'), 75);
    assert.deepEqual(totalChecks(figures.period), []);
  });

  it('uses the lines over a reported total that disagrees, and says so', () => {
    const period = readPeriod({ id: 's', entityName: 'S', attributes: { ...lines, RE_OPERATING_EXPENSES: '310' } });
    assert.equal(period.opex, 300);
    assert.deepEqual(totalChecks(period), [{ key: 'opex', name: 'Total operating expenses', lines: 300, reported: 310 }]);
  });

  it('reads a statement with only totals the way it did before, and leaves out the lines it lacks', () => {
    const period = readPeriod({ id: 'o', entityName: 'O', attributes: { RE_PERIOD_END: '2026-09-30', RE_GROSS_POTENTIAL_RENT: '1000', RE_VACANCY_LOSS: '80', RE_OTHER_INCOME: '150', RE_OPERATING_EXPENSES: '300', RE_CAPITAL_RESERVES: '40', RE_DEBT_SERVICE: '500' } });
    const figures = periodFigures(period, 10_000);
    assert.equal(figures.egi, 1070);
    assert.equal(figures.noi, 770);
    assert.equal(period.months, 12);
    const keys = linesFor([period]).map((line) => line.key);
    assert.ok(keys.includes('opex') && keys.includes('vacancy'));
    assert.ok(!keys.includes('taxes') && !keys.includes('concessions') && !keys.includes('managementFee'));
  });

  it('annualizes a year to date for debt yield, and keeps it out of the trend and the roll-up', () => {
    const ytd = readPeriod({ id: 'y', entityName: 'Y', attributes: { ...lines, RE_PERIOD_MONTHS: '9' } });
    assert.equal(periodFigures(ytd, 10_000).debtYield?.toFixed(6), (((770 * 12) / 9 / 10_000) * 100).toFixed(6));
    const property = { ...buildReBook(deal, nodes).properties[0] };
    property.periods = [...property.periods, ytd];
    assert.equal(latestActual(property, '2026-11-29')?.id, 'q2');
    assert.ok(!shownPeriods(property, '2026-11-29').some((period) => period.id === 'y'));
  });

  it('compares actual with underwriting and a budget prorated to the year to date', () => {
    const property = { ...buildReBook(deal, nodes).properties[0] };
    const at = (attributes: Record<string, unknown>, id: string) => readPeriod({ id, entityName: id, attributes: { ...lines, ...attributes } });
    property.periods = [
      at({}, 't12'),
      at({ RE_PERIOD_BASIS: 'UNDERWRITTEN', RE_PERIOD_END: '2027-12-31', RE_EXP_TAXES: '260' }, 'uw'),
      at({ RE_PERIOD_BASIS: 'BUDGET', RE_PERIOD_END: '2026-12-31' }, 'bud'),
      at({ RE_PERIOD_MONTHS: '9' }, 'ytd'),
    ];
    const compared = statementComparison(property, '2026-11-29');
    assert.equal(compared.latest?.period.id, 't12');
    assert.equal(compared.underwritten?.period.id, 'uw');
    assert.equal(compared.ytd?.period.id, 'ytd');
    assert.equal(compared.budgetToDate?.period.gpr, 750);
    const taxes = statementLine('taxes')!;
    const taxVariance = variance(taxes, lineAmount(compared.latest!, 'taxes'), lineAmount(compared.underwritten!, 'taxes'));
    assert.equal(taxVariance.amount, -60);
    assert.equal(taxVariance.favorable, true);
    const vacancy = variance(statementLine('vacancy')!, -50, -80);
    assert.equal(vacancy.favorable, true);
  });
});

describe('the real estate tabs told to the assistant', () => {
  it('publishes every tab, with no figures until the book loads', () => {
    const tabs = reTabs(null, '2026-11-29');
    assert.deepEqual(Object.keys(tabs), RE_PANEL_KEYS);
    assert.ok(Object.values(tabs).every((tab) => tab.data === null && tab.label && tab.purpose));
  });

  it('tells the full statement for each property, as the tab draws it', () => {
    const book = buildReBook(deal, nodes);
    const story = reTabs(reView(book, '2026-11-29'), '2026-11-29', ['re_financials']).re_financials;
    const first = (story.data?.byProperty as Array<Record<string, any>>)[0];
    assert.equal(first.name, 'Warehouse A');
    assert.equal(first.latest.end, '2026-09-30');
    assert.equal(first.latest.lines['Net operating income'], 6_000_000);
    assert.equal(first.latest.lines['Vacancy'], 0);
    assert.equal(first.underwritten, null);
    assert.equal(first.trend.length, 2);
    assert.ok(story.howToRead?.includes('DSCR on NCF'));
  });
});
