import { describe, expect, it } from 'vitest';
import { initialState, runPlan, waterfall, NO_OVERRIDES, type ClassInput, type HolderInput, type PlanLine } from './engine';
import { buildPeInvestment, classKind, planKind } from './investment';

const cls = (over: Partial<ClassInput> & Pick<ClassInput, 'id' | 'kind' | 'rank'>): ClassInput => ({
  code: over.id, name: over.id, principal: null, couponPct: null, pik: false, maturity: null, units: null, issuePrice: null, prefRatePct: null,
  accrualStart: null, liqPrefMultiple: null, participating: false, conversionRatio: null, strikePrice: null, vestedPct: null, price: null, ...over,
});
const holder = (id: string, classId: string, units: number, fundId: string | null = null, kind: HolderInput['kind'] = fundId ? 'FUND' : 'OTHER'): HolderInput => ({
  id, source: fundId ? 'POSITION' : 'HOLDING', classId, name: id, kind, fundId, fundName: fundId, units, cost: null, fairValue: null, hypothetical: false,
});

const CLASSES: ClassInput[] = [
  cls({ id: 'TLB', kind: 'SENIOR_DEBT', rank: 1, principal: 400 }),
  cls({ id: 'BRIDGE', kind: 'BRIDGE', rank: 2, principal: 50, couponPct: 10, pik: true, maturity: '2027-12-31' }),
  cls({ id: 'PREF', kind: 'PREFERRED', rank: 3, units: 100, issuePrice: 1, prefRatePct: 8, accrualStart: '2026-01-01', liqPrefMultiple: 1, conversionRatio: 1 }),
  cls({ id: 'COMMON', kind: 'COMMON', rank: 4, units: 300 }),
  cls({ id: 'MIP', kind: 'INCENTIVE', rank: 4, units: 40, strikePrice: 1, vestedPct: 50 }),
];
const HOLDERS: HolderInput[] = [
  holder('lenders', 'TLB', 400, null, 'LENDER'),
  holder('fundA-bridge', 'BRIDGE', 30, 'A'), holder('fundB-bridge', 'BRIDGE', 20, 'B'),
  holder('fundA-pref', 'PREF', 100, 'A'),
  holder('fundA-common', 'COMMON', 200, 'A'), holder('fundB-common', 'COMMON', 60, 'B'), holder('mgmt', 'COMMON', 40, null, 'MANAGEMENT'),
  holder('mip', 'MIP', 40, null, 'MANAGEMENT'),
];

describe('waterfall', () => {
  it('pays debt, then the preference, then shares the rest at one common value', () => {
    const s = initialState('2027-01-01', CLASSES, HOLDERS);
    const w = waterfall(s, 800, 0, '2027-01-01');
    expect(w.paidTo.get('TLB')).toBe(400);
    expect(w.paidTo.get('BRIDGE')).toBe(50);
    expect(w.paidTo.get('PREF')).toBeCloseTo(108, 6); // 100 paid in, 8% for a year
    const left = 800 - 400 - 50 - 108;
    // common 300 units at p plus 20 vested MIP units at (p - 1)
    const p = w.commonPerUnit;
    expect(300 * p + 20 * Math.max(0, p - 1)).toBeCloseTo(left, 4);
    expect((w.paidTo.get('COMMON') ?? 0) + (w.paidTo.get('MIP') ?? 0)).toBeCloseTo(left, 4);
  });

  it('a non-participating preferred converts when converting pays it more', () => {
    const s = initialState('2027-01-01', CLASSES, HOLDERS);
    const w = waterfall(s, 5000, 0, '2027-01-01');
    const step = w.steps.find((x) => x.classId === 'PREF')!;
    expect(step.converted).toBe(true);
    expect(step.paid).toBeGreaterThan(108);
  });

  it('a short value leaves the common with nothing', () => {
    const s = initialState('2027-01-01', CLASSES, HOLDERS);
    const w = waterfall(s, 500, 0, '2027-01-01');
    expect(w.paidTo.get('TLB')).toBe(400);
    expect(w.paidTo.get('BRIDGE')).toBe(50);
    expect(w.paidTo.get('PREF')).toBeCloseTo(50, 6);
    expect(w.paidTo.get('COMMON')).toBeCloseTo(0, 6);
  });
});

const plan: PlanLine[] = [
    { id: 'L1', name: 'Follow-on', date: '2027-06-30', kind: 'FOLLOW_ON', amount: 50, classId: 'PREF', enterpriseValue: null, ebitda: null, multiple: null, soldPct: null, note: null },
    { id: 'L2', name: 'Takeout', date: '2027-07-01', kind: 'BRIDGE_REPAY', amount: null, classId: 'BRIDGE', enterpriseValue: null, ebitda: null, multiple: null, soldPct: null, note: null },
    { id: 'L3', name: 'Partial', date: '2028-06-30', kind: 'PARTIAL_REALIZATION', amount: null, classId: null, enterpriseValue: 1200, ebitda: null, multiple: null, soldPct: 40, note: null },
    { id: 'L4', name: 'Exit', date: '2030-06-30', kind: 'FULL_EXIT', amount: null, classId: null, enterpriseValue: null, ebitda: 120, multiple: 12, soldPct: null, note: null },
  ];

describe('the plan', () => {
  it('funds pro rata, repays the PIK bridge with its interest, sells a share, then exits', () => {
    const s = initialState('2027-01-01', CLASSES, HOLDERS);
    const events = runPlan(s, plan, { ltmEbitda: 100, evMultiple: 10, enterpriseValue: null, cash: 0 }, NO_OVERRIDES);
    const follow = events[0].flows;
    expect(follow.reduce((t, f) => t + f.amount, 0)).toBeCloseTo(-50, 6);
    const repay = events[1];
    expect(repay.amount).toBeGreaterThan(50); // PIK accreted half a year
    expect(repay.flows.find((f) => f.holderId === 'fundA-bridge')!.amount).toBeCloseTo(repay.amount * 0.6, 6);
    const partial = events[2];
    expect(partial.flows.every((f) => f.amount >= 0)).toBe(true);
    expect(s.classes.get('BRIDGE')!.repaid).toBe(true);
    const exit = events[3];
    expect(exit.enterpriseValue).toBe(1440);
    expect(s.classes.get('TLB')!.repaid).toBe(true);
  });

  it('builds funds, projected multiples and a sensitivity', () => {
    const pe = buildPeInvestment({
      asOfDate: '2027-01-01', securityId: 'COMMON',
      company: { id: 'CO', code: 'CO', name: 'Co', sector: null, country: null, currency: 'USD', entryDate: '2024-01-01', entryEnterpriseValue: 800, ebitdaGrowthPct: null, ltmEbitda: 100, evMultiple: 10, enterpriseValue: null, cash: 0 },
      deal: null, classes: CLASSES, holders: HOLDERS, plan, funds: [{ id: 'A', name: 'Fund A', role: 'MAIN_FUND' }, { id: 'B', name: 'Fund B', role: 'CO_INVEST' }],
      actual: [{ id: 'c1', name: 'Purchase', positionId: 'fundA-common', date: '2024-01-15', type: 'PURCHASE', signed: -200 }, { id: 'c2', name: 'Purchase', positionId: 'fundA-pref', date: '2024-01-15', type: 'PURCHASE', signed: -100 }],
      page: NO_OVERRIDES,
    });
    expect(pe.ok).toBe(true);
    expect(pe.classes.map((c) => c.id)).toEqual(['TLB', 'BRIDGE', 'PREF', 'COMMON', 'MIP']);
    expect(pe.funds.map((f) => f.fundId)).toEqual(expect.arrayContaining(['A', 'B']));
    const a = pe.funds.find((f) => f.fundId === 'A')!;
    expect(a.projected.distributions).toBeGreaterThan(0);
    expect(a.moicProjected).toBeGreaterThan(1);
    expect(pe.exit?.sensitivity.length).toBe(5);
    expect(pe.exit!.sensitivity[0].toUs).toBeLessThan(pe.exit!.sensitivity[4].toUs);
    expect(pe.ownership.ourFdPct).toBeGreaterThan(50);
  });
});

describe('pro forma', () => {
  it('shows proposals on a deal not yet closed as if they closed on the target date', () => {
    const proposals = HOLDERS.map((h) => (h.fundId ? { ...h, hypothetical: true, cost: h.units } : h));
    const pe = buildPeInvestment({
      asOfDate: '2027-01-01', securityId: null,
      company: { id: 'CO', code: 'CO', name: 'Co', sector: null, country: null, currency: 'USD', entryDate: null, entryEnterpriseValue: null, ebitdaGrowthPct: null, ltmEbitda: 100, evMultiple: 10, enterpriseValue: null, cash: 0 },
      deal: { id: 'D', name: 'Deal', stage: 'ALLOCATION', strategy: 'PRIVATE_EQUITY', targetClose: '2027-03-31' },
      classes: CLASSES, holders: proposals, plan, funds: [{ id: 'A', name: 'Fund A', role: 'MAIN_FUND' }, { id: 'B', name: 'Fund B', role: 'CO_INVEST' }], actual: [], page: NO_OVERRIDES,
    });
    expect(pe.proForma).toEqual({ closeDate: '2027-03-31' });
    const a = pe.funds.find((f) => f.fundId === 'A')!;
    expect(a.actual.paidIn).toBeCloseTo(0, 6);
    expect(a.projected.calls).toBeGreaterThanOrEqual(330); // 30 bridge + 100 pref + 200 common at close
    expect(pe.ours.nextFlow?.date).toBe('2027-03-31');
    const closed = buildPeInvestment({ ...{ asOfDate: '2027-01-01', securityId: null, company: pe.company, classes: CLASSES, holders: proposals, plan, funds: [], actual: [], page: NO_OVERRIDES }, deal: { id: 'D', name: 'Deal', stage: 'CLOSED', strategy: null, targetClose: null } } as never);
    expect(closed.proForma).toBeNull();
  });
});

describe('codes', () => {
  it('reads class and plan kinds from what records say', () => {
    expect(classKind(null, 'PREFERRED_EQUITY')).toBe('PREFERRED');
    expect(classKind('bridge', null)).toBe('BRIDGE');
    expect(classKind(null, 'TERM_LOAN')).toBe('SENIOR_DEBT');
    expect(planKind('Partial sale')).toBe('PARTIAL_REALIZATION');
    expect(planKind('exit')).toBe('FULL_EXIT');
  });
});

describe('the deal story', () => {
  const company = { id: 'CO', code: 'CO', name: 'Co', sector: null, country: null, currency: 'USD', entryDate: '2024-01-01', entryEnterpriseValue: 800, ebitdaGrowthPct: null, ltmEbitda: 100, evMultiple: 10, enterpriseValue: null, cash: 0 };
  const funds = [{ id: 'A', name: 'Fund A', role: 'MAIN_FUND' }, { id: 'B', name: 'Fund B', role: 'CO_INVEST' }, { id: 'C', name: 'Credit Fund', role: null }];
  // The term loan takes the bridge out, and a credit fund holds part of the term loan.
  const takeout = plan.map((l) => (l.id === 'L2' ? { ...l, fundedById: 'TLB' } : l));
  const holders = [...HOLDERS.filter((h) => h.id !== 'lenders'), holder('lenders', 'TLB', 300, null, 'LENDER'), holder('credit-tlb', 'TLB', 100, 'C')];

  it('a takeout borrows the bridge payoff in the term loan, and each line leaves every class balance', () => {
    const s = initialState('2027-01-01', CLASSES, holders);
    const events = runPlan(s, takeout, { ltmEbitda: 100, evMultiple: 10, enterpriseValue: null, cash: 0 }, NO_OVERRIDES);
    const repay = events[1];
    expect(repay.raised?.classId).toBe('TLB');
    expect(repay.raised!.amount).toBeCloseTo(repay.amount, 6);
    expect(repay.after.BRIDGE).toBe(0);
    expect(repay.after.TLB).toBeCloseTo(400 + repay.amount, 6);
    expect(events[0].after.PREF).toBeGreaterThan(100); // the follow-on issued preferred units
    expect(events[3].after.COMMON).toBe(0); // sold at the exit
  });

  it('equity flows count only the equity and bridge stakes; the exit waterfall says who was paid', () => {
    const pe = buildPeInvestment({ asOfDate: '2027-01-01', securityId: 'COMMON', company, deal: null, classes: CLASSES, holders, plan: takeout, funds, actual: [], page: NO_OVERRIDES });
    expect(pe.funds.map((f) => f.fundId)).not.toContain('C'); // a credit fund's term loan is not an equity stake
    const exit = pe.exit!;
    expect(exit.waterfall!.byHolder.find((h) => h.fundId === 'A')!.amount).toBeGreaterThan(0);
    expect(exit.waterfall!.steps.find((x) => x.classId === 'COMMON')!.toUs).toBeGreaterThan(0);
    expect(exit.sensitivity[0].byClass.find((c) => c.classId === 'COMMON')!.paid).toBeLessThan(exit.sensitivity[4].byClass.find((c) => c.classId === 'COMMON')!.paid);
    const takeoutRow = pe.events.find((e) => e.lineId === 'L2')!;
    expect(takeoutRow.raised?.className).toBe('TLB');
    expect(takeoutRow.after.find((a) => a.classId === 'BRIDGE')!.balance).toBe(0);
  });

  it('separates equity and all-funds returns on the same basis in the KPI, sensitivity table and grid', () => {
    const priced = holders.map((h) => (h.fundId ? { ...h, cost: h.units } : h));
    const actual = priced.filter((h) => h.fundId).map((h) => ({ id: `pay-${h.id}`, name: 'Purchase', positionId: h.id, date: '2027-01-01', type: 'PURCHASE', signed: -h.units }));
    const pe = buildPeInvestment({ asOfDate: '2027-01-01', securityId: 'COMMON', company, deal: null, classes: CLASSES, holders: priced, plan: takeout, funds, actual, page: NO_OVERRIDES });
    const exit = pe.exit!;
    const base = exit.sensitivity.find((s) => s.multiple === exit.multiple && Math.abs(s.ebitda - (exit.ebitda ?? 0)) < 1e-6)!;
    expect(base.toUs).toBeCloseTo(exit.toUs, 6);
    expect(base.equityMoic).toBeCloseTo(pe.ours.moicProjected!, 10);
    expect(base.equityIrr).toBeCloseTo(pe.ours.irrProjected!, 10);
    expect(base.allFundsMoic).toBeCloseTo(pe.ours.allFundsMoic!, 10);
    expect(base.allFundsIrr).toBeCloseTo(pe.ours.allFundsIrr!, 10);
    // Our credit fund holds 100 of the term loan, so the all-funds returns include its debt flows and differ from the equity-only returns.
    expect(base.allFundsMoic).not.toBeCloseTo(base.equityMoic!, 4);

    const grid = exit.sensitivityGrid!;
    expect(grid.multiples).toHaveLength(5);
    expect(grid.ebitdas).toHaveLength(5);
    expect(grid.ebitdas[2]).toBe(exit.ebitda);
    expect(grid.cells).toHaveLength(25);
    const gridBase = grid.cells.find((c) => c.multiple === exit.multiple && c.ebitda === exit.ebitda)!;
    expect(gridBase.equityMoic).toBeCloseTo(base.equityMoic!, 10);
    expect(gridBase.allFundsMoic).toBeCloseTo(base.allFundsMoic!, 10);
    expect(grid.cells.find((c) => c.multiple === exit.multiple && c.ebitda === grid.ebitdas[4])!.equityMoic).toBeGreaterThan(base.equityMoic!);

    // Exit holders carry their cost basis, interim proceeds and total MOIC.
    const byHolder = exit.waterfall!.byHolder;
    const credit = byHolder.find((h) => h.fundId === 'C')!;
    expect(credit.costBasis).toBeCloseTo(100, 6);
    expect(credit.interimProceeds).toBe(0);
    expect(credit.amount).toBeGreaterThan(100);
    expect(credit.moic).toBeCloseTo(credit.amount / 100, 10);
    const fundA = byHolder.find((h) => h.fundId === 'A')!;
    expect(fundA.costOnFile).toBeCloseTo(330, 6); // bridge 30 + preferred 100 + common 200
    expect(fundA.plannedCalls).toBeCloseTo(50, 6); // the follow-on into preferred
    expect(fundA.costBasis).toBeCloseTo(380, 6);
    expect(fundA.interimProceeds).toBeGreaterThan(0);
    expect(fundA.amount).toBeGreaterThan(0);
    expect(fundA.moic).toBeCloseTo((fundA.amount + fundA.interimProceeds) / fundA.costBasis!, 10);
  });

  it('ties the reported balance sheet to the cap table', () => {
    const statements = {
      columns: [{ end: '2026-12-31', statementId: 'S1', statementName: 'Q4' }],
      lines: [
        { code: 'STATEMENT_CASH', name: 'Cash', section: 'Assets' as const, role: 'line', indent: true, derived: false, values: [0] },
        { code: 'STATEMENT_DEBT', name: 'Debt', section: 'Liabilities' as const, role: 'line', indent: true, derived: false, values: [450] },
      ],
      ltm: { end: '2026-12-31', revenue: 300, ebitda: 100 },
    };
    const pe = buildPeInvestment({ asOfDate: '2027-01-01', securityId: 'COMMON', company, deal: null, classes: CLASSES, holders, plan: takeout, funds, actual: [], page: NO_OVERRIDES, statements });
    const debt = pe.balanceSheet!.ties.find((t) => t.key === 'debt')!;
    expect(debt.capTable).toBeCloseTo(450, 6); // term loan 400 + bridge 50
    expect(debt.diff).toBeCloseTo(0, 6);
    expect(pe.balanceSheet!.beforeClose).toBeNull();
  });
});
