import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { extractPdfFragments } from './import-intake/pdf-text';
import { investorKey, mergeReading, partsRead, readNavPack, type PackReading } from './nav-pack-reader';

const sample = (name: string) => fileURLToPath(new URL(`../../../../docs/samples/nav-packs/${name}`, import.meta.url));
const read = async (name: string) => readNavPack(await extractPdfFragments(new Uint8Array(readFileSync(sample(name)))));

describe('readNavPack on the Halyard Q3 sample pack', async () => {
  const reading = await read('halyard-senior-credit-fund-ii-q3-2026-nav-pack.pdf');

  it('finds each part by its title and reads its figures', () => {
    expect(partsRead(reading)).toEqual(expect.arrayContaining(['TRIAL_BALANCE', 'CAPITAL_ACCOUNTS', 'MANAGEMENT_FEE', 'CARRIED_INTEREST', 'VALUATION', 'CAPITAL_ACTIVITY', 'COMMITMENTS']));
    expect(reading.notApplicable).toContain('FX');
  });

  it('reads the trial balance with debits and credits in their own columns', () => {
    const tb = reading.trialBalance!;
    expect(tb.asOf).toBe('2026-09-30');
    expect(tb.incomeFrom).toBe('2026-07-01');
    expect(tb.lines).toHaveLength(25);
    const line = (account: string) => tb.lines.find((item) => item.account === account)!;
    expect(line('3300').debit?.value).toBe(9_500_000);
    expect(line('3300').credit).toBeNull();
    expect(line('6200').debit?.value).toBe(1_600_000);
    expect(line('2100').credit?.value).toBe(110_000_000);
    expect(line('6100').accountClass).toBe('Gain/loss');
    const debits = tb.lines.reduce((total, item) => total + (item.debit?.value ?? 0), 0);
    const credits = tb.lines.reduce((total, item) => total + (item.credit?.value ?? 0), 0);
    expect(Math.round(debits)).toBe(Math.round(credits));
  });

  it('makes one account per investor across the PCAP, the fee and the commitments schedule', () => {
    expect(reading.investors).toHaveLength(12);
    const gp = reading.investors.find((item) => item.isGp)!;
    expect(gp.investor).toBe('GP and affiliates');
    const brandt = reading.investors.find((item) => /brandt/i.test(item.investor))!;
    for (const field of ['opening', 'contributions', 'closing', 'commitment', 'unfunded', 'mgmtFee', 'feeRatePct'] as const) expect(brandt.figures[field]).toBeTruthy();
    // Distributions are kept as positive amounts, whatever the brackets.
    expect(brandt.figures.distributions!.value).toBeGreaterThan(0);
    // The balance the GP holds at the period end, and the quarter's reallocation to it (3.58M less 2.61M).
    expect(reading.gpCarryBalance?.value).toBe(3_580_000);
    expect(gp.figures.carry?.value).toBe(970_000);
  });

  it('reads the fee calculation with its day count and true-up', () => {
    const fee = reading.fee!;
    expect(fee.basis?.value).toBe(600_000_000);
    expect(fee.ratePct).toBe(1.25);
    expect(fee.days).toBe(92);
    expect(fee.dayCount).toBe('ACT/365');
    expect(fee.calculated?.value).toBe(1_890_411);
    expect(fee.adjustments).toEqual([expect.objectContaining({ label: 'Prior-period true-up and rounding', amount: expect.objectContaining({ value: 9_589 }) })]);
    expect(fee.charged?.value).toBe(1_900_000);
  });

  it('reads the waterfall, the valuations, the calls, the distributions and the subsequent events', () => {
    expect(reading.waterfall?.gpCarry?.value).toBe(3_580_000);
    expect(reading.valuations).toHaveLength(12);
    expect(reading.valuations.every((item) => item.fairValue && item.source && item.date)).toBe(true);
    expect(reading.calls).toEqual([expect.objectContaining({ called: expect.objectContaining({ value: 30_000_000 }), outstanding: expect.objectContaining({ value: 0 }) })]);
    expect(reading.distributions[0]).toEqual(expect.objectContaining({ date: '2026-09-25', amount: expect.objectContaining({ value: 9_500_000 }) }));
    expect(reading.keyFigures.totalCommitments?.value).toBe(600_000_000);
    expect(reading.keyFigures.unfunded?.value).toBe(240_000_000);
    expect(reading.subsequentEvents?.call?.value).toBe(30_000_000);
    expect(reading.subsequentEvents?.distribution?.value).toBe(9_500_000);
  });

  it('keeps the box each figure was read from', () => {
    const box = reading.trialBalance!.lines[0].debit!.box!;
    expect(box.page).toBeGreaterThan(0);
    expect(box.w).toBeGreaterThan(0);
  });
});

describe('readNavPack on the Q2 sample pack', () => {
  it('reads the same parts from the earlier quarter', async () => {
    const reading = await read('halyard-senior-credit-fund-ii-q2-2026-nav-pack.pdf');
    expect(reading.trialBalance?.asOf).toBe('2026-06-30');
    expect(reading.investors.length).toBeGreaterThan(0);
    expect(partsRead(reading)).toEqual(expect.arrayContaining(['TRIAL_BALANCE', 'CAPITAL_ACCOUNTS']));
  });
});

describe('mergeReading', () => {
  const empty = (): PackReading => ({
    parts: [], listed: [], notApplicable: [], trialBalance: null, investors: [], gpCarryBalance: null, fee: null, waterfall: null,
    valuations: [], calls: [], distributions: [], keyFigures: { totalCommitments: null, contributed: null, unfunded: null, distributed: null }, subsequentEvents: null,
  });

  it('takes only the parts the report lacks, without boxes, and names the document', () => {
    const main = { ...empty(), parts: [{ key: 'TRIAL_BALANCE' as const, title: 'Trial balance', pages: [3], read: true }], trialBalance: { asOf: '2026-09-30', incomeFrom: null, lines: [] } };
    const other = {
      ...empty(),
      parts: [
        { key: 'TRIAL_BALANCE' as const, title: 'Trial balance', pages: [1], read: true },
        { key: 'CAPITAL_ACCOUNTS' as const, title: 'Capital account summary', pages: [2], read: true },
      ],
      trialBalance: { asOf: '2026-09-30', incomeFrom: null, lines: [{ account: '1', name: 'Cash', accountClass: 'Asset', debit: { value: 5, box: { page: 1, x: 0, y: 0, w: 1, h: 1 } }, credit: null, balance: null }] },
      investors: [{ investor: 'Brandt Holdings', isGp: false, nameBox: { page: 2, x: 0, y: 0, w: 1, h: 1 }, figures: { closing: { value: 10, box: { page: 2, x: 1, y: 1, w: 1, h: 1 } } } }],
    };
    const { reading, taken } = mergeReading(main, other, 'pcap.pdf');
    expect(taken).toEqual(['CAPITAL_ACCOUNTS']);
    expect(reading.trialBalance!.lines).toHaveLength(0);
    expect(reading.parts.find((part) => part.key === 'CAPITAL_ACCOUNTS')?.document).toBe('pcap.pdf');
    expect(reading.investors[0].figures.closing).toEqual({ value: 10, box: null });
    expect(reading.investors[0].nameBox).toBeNull();
  });

  it('fills an investor\'s missing figures and keeps the report\'s', () => {
    const main = { ...empty(), investors: [{ investor: 'Brandt Holdings', isGp: false, nameBox: null, figures: { closing: { value: 10, box: null } } }] };
    const other = { ...empty(), parts: [{ key: 'COMMITMENTS' as const, title: 'Commitments', pages: [1], read: true }], investors: [{ investor: 'Brandt Holdings, LLC', isGp: false, nameBox: null, figures: { closing: { value: 99, box: null }, unfunded: { value: 4, box: null } } }] };
    expect(investorKey('Brandt Holdings, LLC')).toBe(investorKey('Brandt Holdings'));
    const { reading } = mergeReading(main, other, 'commitments.pdf');
    expect(reading.investors).toHaveLength(1);
    expect(reading.investors[0].figures.closing?.value).toBe(10);
    expect(reading.investors[0].figures.unfunded?.value).toBe(4);
  });
});
