/**
 * The agent notice pipeline end to end on the sample notices in docs/samples/agent-notices: read the
 * file, match the facility among the ones we hold, check it, propose a workflow and plan that
 * workflow with the same planners the Workflows screen books from. The facilities are fixtures of
 * the Halyard facilities the samples are written against (figures as on the hosted database).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { noticeText } from './notice-text';
import { readNotice, numberField, textField, corrected, type NoticeReading } from './notice-reader';
import { matchFacility, type FacilityCandidate } from './notice-match';
import { allocationOf, checkNotice, contractToRoll, noticeKey, proposeFromNotice, worstLevel, type NoticeFacility } from './notice-plan';
import { planPaydown, planRestructure, planRoll, rollCandidates, type ContractOnFile, type Holding, type PaydownInput, type RestructureInput, type RollInput } from './workflows';

const SAMPLES = join(__dirname, '../../../../../docs/samples/agent-notices');
const read = async (file: string) => {
  const bytes = new Uint8Array(readFileSync(join(SAMPLES, file)));
  const mediaType = file.endsWith('.pdf') ? 'application/pdf' : file.endsWith('.html') ? 'text/html' : file.endsWith('.eml') ? 'message/rfc822' : 'text/plain';
  const text = await noticeText(file, mediaType, bytes);
  return { text, reading: readNotice(text.text, { subject: text.subject, from: text.from }) };
};

const candidate = (securityId: string, name: string, issuerName: string, ids: Partial<FacilityCandidate> = {}): FacilityCandidate => ({
  securityId, code: securityId, name, issuerName, cusip: null, isin: null, loanxId: null, books: 1, ...ids,
});
const CANDIDATES: FacilityCandidate[] = [
  candidate('HSCF2-SEC-02', 'Quillon Health loan', 'Quillon Health'),
  candidate('HSCF2-SEC-09', 'Bluewater Marine loan', 'Bluewater Marine'),
  candidate('HSCF2-SEC-12', 'Kestrel Aerospace loan', 'Kestrel Aerospace'),
  candidate('HSCF2-SEC-14', 'Osprey Cold Chain second lien term loan', 'Osprey Cold Chain Holdings', { cusip: '68778QAB2' }),
  candidate('HSCF2-SEC-15', 'Heron Ridge unitranche term loan', 'Heron Ridge Veterinary Partners', { loanxId: 'LX241887' }),
  candidate('PROJ-QUILLON', 'Project Quillon bridge', 'Quillon Capital'),
];

const holding = (securityId: string, face: number, name = securityId): Holding => ({
  bookId: 'book-hscf2', bookName: 'Halyard SCF II Cash', bookCode: 'HSCF2', positionId: `pos-${securityId}`, positionName: `${name} position`,
  securityId, securityName: name, securityCode: securityId, currency: 'USD', face,
  bases: [{ basis: 'CASH', face, cost: face, amortization: 0, unrealized: 0, interestReceivable: 0 }],
});
const facility = (securityId: string, name: string, outstanding: number | null, held: number, contracts: ContractOnFile[] = []): NoticeFacility & { holdingRows: Holding[] } => {
  const rows = [holding(securityId, held, name)];
  return { securityId, name, code: securityId, issuerName: null, outstandingOnFile: outstanding, commitmentOnFile: null, holdings: rows, contracts, lockedThrough: '2026-11-30', holdingRows: rows };
};
const quillonContract: ContractOnFile = {
  id: 'contract-quillon', name: 'Quillon SOFR + 7.50% (test)', securityId: 'HSCF2-SEC-02', securityName: 'Quillon Health loan', maturityDate: '2030-09-30', bookIds: ['book-hscf2'],
  attributes: { CONTRACT_EFFECTIVE_DATE: '2026-09-30', CONTRACT_END_DATE: '2026-12-31', CONTRACT_BASE_RATE: 'SOFR_COMPOUNDED', CONTRACT_SPREAD_BPS: '750', CONTRACT_RESET_FREQUENCY: 'QUARTERLY', CONTRACT_STATUS: 'ACTIVE' },
};
const FACILITIES: Record<string, ReturnType<typeof facility>> = {
  'HSCF2-SEC-02': facility('HSCF2-SEC-02', 'Quillon Health loan', 60_000_000, 15_000_000, [quillonContract]),
  'HSCF2-SEC-09': facility('HSCF2-SEC-09', 'Bluewater Marine loan', 40_480_000, 25_300_000),
  'HSCF2-SEC-12': facility('HSCF2-SEC-12', 'Kestrel Aerospace loan', 30_000_000, 6_000_000),
  'HSCF2-SEC-14': facility('HSCF2-SEC-14', 'Osprey Cold Chain second lien term loan', 4_122_600, 4_122_600),
  'HSCF2-SEC-15': facility('HSCF2-SEC-15', 'Heron Ridge unitranche term loan', 50_000_000, 50_000_000),
};

const said = (reading: NoticeReading) => ({
  agent: textField(reading, 'agent'), borrower: textField(reading, 'borrower'), facility: textField(reading, 'facility'),
  cusip: textField(reading, 'cusip'), isin: textField(reading, 'isin'), loanxId: textField(reading, 'loanxId'),
});
const run = async (file: string) => {
  const { text, reading } = await read(file);
  const match = matchFacility(said(reading), CANDIDATES);
  const fac = match.securityId ? FACILITIES[match.securityId] ?? null : null;
  const proposal = proposeFromNotice(reading.kind, reading, fac, text.text);
  const checks = checkNotice(reading.kind, reading, fac, { sure: match.sure, matchWhy: match.why, asOf: '2026-12-31' });
  return { text, reading, match, fac, proposal, checks };
};
const check = (checks: { key: string; level: string }[], key: string) => checks.find((row) => row.key === key)?.level;

describe('agent notice pipeline on the sample notices', () => {
  it('rate set (PDF, boxed table) matches Quillon Health and rolls the contract ending 31 Dec with the new margin', async () => {
    const { reading, match, fac, proposal, checks } = await run('01-quillon-health-rate-set.pdf');
    expect(reading.kind).toBe('RATE_SET');
    expect(match.securityId).toBe('HSCF2-SEC-02');
    expect(match.method).toBe('NAME');
    expect(match.sure).toBe(true);
    expect(proposal.workflow).toBe('CONTRACT_ROLL');
    const input = proposal.input as RollInput;
    expect(input.rolls[0].contractId).toBe('contract-quillon');
    expect(input.rolls[0].fixing).toBeCloseTo(4.125, 6);
    expect(input.rolls[0].endDate).toBe('2027-03-31');
    expect(input.rolls[0].changes?.CONTRACT_SPREAD_BPS).toBe('700');
    // The margin differs from the 750 on file: said, not blocked.
    expect(check(checks, 'margin')).toBe('warn');
    expect(worstLevel(checks)).not.toBe('stop');
    expect(contractToRoll(fac!, '2026-12-31')?.contractId).toBe('contract-quillon');
    const candidates = rollCandidates(fac!.contracts, { from: '2026-12-24', to: '2027-01-07' });
    const plan = planRoll(input, candidates, fac!.contracts, '2026-12-15');
    expect(plan.blocking).toEqual([]);
    expect(plan.effectiveDate).toBe('2026-12-31');
  });

  it('scheduled repayment (email) is a global paydown allocated to our 62.5%', async () => {
    const { reading, match, fac, proposal, checks } = await run('02-bluewater-scheduled-repayment.eml');
    expect(reading.kind).toBe('PAYDOWN');
    expect(match.securityId).toBe('HSCF2-SEC-09');
    expect(proposal.workflow).toBe('GLOBAL_PAYDOWN');
    const input = proposal.input as PaydownInput;
    expect(input).toMatchObject({ securityId: 'HSCF2-SEC-09', date: '2026-12-15', amount: 1_012_000, globalOutstanding: 40_480_000 });
    const allocation = allocationOf(input.amount ?? null, reading, fac!);
    expect(allocation.sharePct).toBeCloseTo(62.5, 4);
    expect(allocation.ours).toBe(632_500);
    expect(check(checks, 'our-share')).toBe('ok');
    expect(check(checks, 'global-on-file')).toBe('ok');
    expect(check(checks, 'arithmetic')).toBe('ok');
    const plan = planPaydown(input, fac!.holdingRows, { name: fac!.name, outstandingOnFile: fac!.outstandingOnFile });
    expect(plan.blocking).toEqual([]);
    const principal = plan.legs.reduce((sum, leg) => sum + (leg.amount ?? 0), 0);
    expect(principal).toBeCloseTo(632_500, 2);
  });

  it('early paydown (pipe text) matches by LoanX ID and pays down on the day paid', async () => {
    const { reading, match, fac, proposal, checks } = await run('03-heron-ridge-early-paydown.txt');
    expect(reading.kind).toBe('PREPAYMENT');
    expect(match.method).toBe('LOANX_ID');
    expect(match.securityId).toBe('HSCF2-SEC-15');
    const input = proposal.input as PaydownInput;
    expect(proposal.workflow).toBe('GLOBAL_PAYDOWN');
    expect(input.date).toBe('2026-12-14');
    expect(input.amount).toBe(625_000);
    expect(check(checks, 'ahead')).toBe('info');
    const plan = planPaydown(input, fac!.holdingRows, { name: fac!.name, outstandingOnFile: fac!.outstandingOnFile });
    expect(plan.blocking).toEqual([]);
  });

  it('restructuring (PDF) becomes a carry-over into two tranches at our share of each', async () => {
    const { reading, match, fac, proposal, checks } = await run('04-kestrel-aerospace-restructuring.pdf');
    expect(reading.kind).toBe('RESTRUCTURING');
    expect(reading.tranches).toHaveLength(2);
    expect(match.securityId).toBe('HSCF2-SEC-12');
    expect(proposal.workflow).toBe('RESTRUCTURING');
    const input = proposal.input as RestructureInput;
    expect(input.method).toBe('CARRYOVER');
    expect(input.carryAccrued).toBe(true);
    // We hold 6m of 30m: 20% of 18m and 12m.
    expect(input.tranches.map((row) => row.face)).toEqual([3_600_000, 2_400_000]);
    expect(input.tranches.map((row) => row.spreadBps)).toEqual([450, 775]);
    expect(check(checks, 'tranches')).toBe('ok');
    const plan = planRestructure(input, fac!.holdingRows, {
      security: { id: fac!.securityId, name: fac!.name, code: fac!.code }, securityAttributes: {}, contract: null,
      positions: new Map(), securityNames: new Map(),
    }, '2026-12-15');
    expect(plan.blocking).toEqual([]);
  });

  it('interest payment (HTML portal) matches by CUSIP, ties out and is filed, not booked', async () => {
    const { reading, match, proposal, checks } = await run('05-osprey-interest-payment.html');
    expect(reading.kind).toBe('INTEREST');
    expect(match.method).toBe('CUSIP');
    expect(numberField(reading, 'interestAmount')).toBeCloseTo(134_854.83, 2);
    expect(proposal.workflow).toBeNull();
    expect(check(checks, 'interest')).toBe('ok');
  });

  it('an exact copy reads the same and has the same event key', async () => {
    const first = await run('02-bluewater-scheduled-repayment.eml');
    const copy = await run('06-bluewater-scheduled-repayment-copy.eml');
    expect(noticeKey(copy.reading.kind, copy.match.securityId, copy.reading)).toBe(noticeKey(first.reading.kind, first.match.securityId, first.reading));
  });

  it('a revised notice names the one it replaces and its wire instructions are flagged, never taken', async () => {
    const { reading, proposal, checks } = await run('07-bluewater-revised-repayment.eml');
    expect(reading.revises).toEqual({ yes: true, reference: 'HLA-BWM-2026-12-0042' });
    expect((proposal.input as PaydownInput).amount).toBe(1_212_000);
    expect(check(checks, 'wire')).toBe('warn');
    expect(JSON.stringify(proposal.input)).not.toMatch(/ABA|account/i);
  });

  it('a notice naming a borrower we hold twice over is not matched without a person', async () => {
    const { reading, match, checks } = await run('08-quillon-holdings-rate-set.txt');
    expect(reading.kind).toBe('RATE_SET');
    expect(match.sure).toBe(false);
    expect(match.candidates.length).toBeGreaterThan(1);
    expect(worstLevel(checks)).toBe('stop');
  });

  it('a person correcting a figure changes the proposal', async () => {
    const { reading, fac, text } = await run('02-bluewater-scheduled-repayment.eml');
    const fixed = corrected(reading, { amount: 1_000_000 });
    const proposal = proposeFromNotice(fixed.kind, fixed, fac, text.text);
    expect((proposal.input as PaydownInput).amount).toBe(1_000_000);
  });
});
