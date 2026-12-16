import { describe, expect, it } from 'vitest';
import { capTableStory, type CapTableInput, type CapTableOwner } from './cap-table';

// A holdco that borrowed 60 against a 100 deal: 40 of equity.
const sheet = { assets: 100_000_000, borrowings: 60_000_000, payables: 0, nav: 40_000_000 };
const facility = { facilityId: 'f1', facility: 'Holdco term loan', closing: 60_000_000, commitment: 60_000_000, rate: { allIn: 0.09 } };
const owner = (over: Partial<CapTableOwner> & { code: string; capital: number }): CapTableOwner => ({
  owner: over.code, ownerId: null, ownerKind: 'INVESTOR', ownerKindLabel: 'Investor', classCode: 'ORD', className: 'Ordinary', units: null, commitment: 0, unfunded: 0, ...over,
});
const story = (over: Partial<CapTableInput> = {}) => capTableStory({ to: '2026-12-31', sheet, facilities: [facility], owners: [], heldBy: [], sellDowns: null, ...over })!;

describe('capTableStory', () => {
  it('is nothing until the balance sheet is read', () => {
    expect(capTableStory({ to: '2026-12-31', sheet: null, facilities: [], owners: [], heldBy: [], sellDowns: null })).toBeNull();
  });

  it('lays the capital out most senior first with each layer\'s share', () => {
    const t = story();
    expect(t.layers.map((row) => [row.label, row.amount, row.sharePercent])).toEqual([
      ['Holdco term loan', 60_000_000, 60],
      ['Equity (net assets)', 40_000_000, 40],
    ]);
    expect(t.totals).toMatchObject({ capitalization: 100_000_000, debtPercent: 60, equityPercent: 40, debtToEquity: 1.5 });
  });

  it('shows borrowings no facility explains', () => {
    const t = story({ facilities: [{ ...facility, closing: 50_000_000 }] });
    expect(t.layers.map((row) => row.key)).toEqual(['facility:f1', 'otherBorrowings', 'equity']);
    expect(t.layers[1].amount).toBe(10_000_000);
    expect(t.flags.some((flag) => flag.key === 'otherBorrowings')).toBe(true);
  });

  it('splits the equity by capital account, names each kind of owner and looks through to the assets', () => {
    const t = story({
      owners: [
        owner({ code: 'FUND', owner: 'Fund I', ownerId: 'fund-1', ownerKind: 'AFFILIATE', ownerKindLabel: 'Affiliate', capital: 28_000_000 }),
        owner({ code: 'COINV', owner: 'Co-invest LP', ownerKind: 'CO_INVEST', ownerKindLabel: 'Co-invest vehicle', capital: 10_000_000 }),
        owner({ code: 'EMP', owner: 'Employee plan', ownerKind: 'EMPLOYEE', ownerKindLabel: 'Employee co-invest', capital: 2_000_000 }),
      ],
      heldBy: [{ holderId: 'fund-1', holder: 'Fund I', sharePercent: 70, methodLabel: 'Equity pickup' }],
    });
    const fund = t.equity.find((row) => row.interest === 'FUND')!;
    expect(fund).toMatchObject({ sharePercent: 70, methodLabel: 'Equity pickup', holdingSharePercent: null, basis: 'CAPITAL_ACCOUNT' });
    // 70% of the equity is 70% of the deal and of the loan in front of it.
    expect(fund.attributable).toEqual({ assets: 70_000_000, debt: 42_000_000, netAssets: 28_000_000 });
    expect(t.equity.map((row) => row.kind)).toEqual(['AFFILIATE', 'CO_INVEST', 'EMPLOYEE']);
    expect(t.byKind.map((row) => [row.kind, row.sharePercent])).toEqual([['AFFILIATE', 70], ['CO_INVEST', 25], ['EMPLOYEE', 5]]);
    expect(t.totals.holders).toBe(3);
    expect(t.flags).toEqual([]);
  });

  it('flags a holding whose share disagrees with the capital account, and a holder with no interest', () => {
    const t = story({
      owners: [owner({ code: 'FUND', owner: 'Fund I', ownerId: 'fund-1', capital: 30_000_000 }), owner({ code: 'LP', capital: 10_000_000 })],
      heldBy: [{ holderId: 'fund-1', holder: 'Fund I', sharePercent: 80, methodLabel: 'Equity pickup' }, { holderId: 'fund-2', holder: 'Fund II', sharePercent: 10, methodLabel: 'Fair value' }],
    });
    expect(t.equity.find((row) => row.interest === 'FUND')!.holdingSharePercent).toBe(80);
    expect(t.flags.filter((flag) => flag.severity === 'warn')).toHaveLength(2);
  });

  it('falls back to the holdings when no owner is on file, and names what is left', () => {
    const t = story({ heldBy: [{ holderId: 'fund-1', holder: 'Fund I', sharePercent: 80, methodLabel: 'Equity pickup' }] });
    expect(t.equity.map((row) => [row.holder, row.sharePercent, row.equity, row.basis])).toEqual([
      ['Fund I', 80, 32_000_000, 'HOLDING'],
      ['Owners not recorded here', 20, 8_000_000, 'REMAINDER'],
    ]);
    expect(t.totals.holders).toBe(1);
    expect(t.interests).toEqual([]);
  });

  it('shows a bridge still to sell down, the equity after it, and when it is overdue', () => {
    const t = story({
      owners: [
        owner({ code: 'FUND', owner: 'Fund I', ownerKind: 'AFFILIATE', ownerKindLabel: 'Affiliate', capital: 36_000_000 }),
        owner({ code: 'COINV', owner: 'Co-invest LP', ownerKind: 'CO_INVEST', ownerKindLabel: 'Co-invest vehicle', capital: 4_000_000 }),
      ],
      sellDowns: { canManage: true, plans: [{ interest: 'FUND', fraction: 0.25, dueOn: '2026-11-30', toName: 'Co-invest LP', bridge: true, note: null, setAt: '2026-10-01T00:00:00Z', setByName: null }] },
    });
    const fund = t.equity.find((row) => row.interest === 'FUND')!;
    expect(fund.sellDown).toMatchObject({ bridge: true, fractionPercent: 25, amount: 9_000_000, overdue: true, sharePercentAfter: 67.5 });
    expect(t.totals).toMatchObject({ toSellDown: 9_000_000, bridge: 9_000_000, overdue: 1 });
    expect(t.byKind.find((row) => row.kind === 'AFFILIATE')).toMatchObject({ sharePercent: 90, sharePercentAfter: 67.5 });
    expect(t.flags[0].severity).toBe('warn');
    expect(t.canPlan).toBe(true);
    expect(t.interests.map((row) => row.code)).toEqual(['FUND', 'COINV']);
  });
});
