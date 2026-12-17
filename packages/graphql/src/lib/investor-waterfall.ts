/**
 * How one investor gets its capital back, fund by fund, for the investor surface's Waterfall tab
 * (surfaces/investors). It runs nothing of its own: for each fund the investor has a commitment to
 * whose owners are kept in that fund's book, it reads the book the way Fund > Waterfall reads it
 * (accounting_capital, accounting_fees_and_carry and accounting_owner_allocations, at the book's own
 * basis, as known at Knowledge through the book's as-known run) and takes the investor's own rows
 * from the one waterfall build (feesAndCarryStory, which calls waterfallStory). So the figures here
 * are the figures on Fund > Waterfall > Investor for the same investor, period end and Known.
 *
 * An investor is matched to an owner by the owner's record (ownerId is the INVESTOR record). A fund
 * with no book, no owners kept, no owner on this investor's record, no carry terms or a class that
 * pays no carry is listed with why, so a fund is never silently missing.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, links, loadEntities } from './fund-surface';
import { knownBooksFor, knownOf, loadAccountingBooks, periodFor } from './accounting/read';
import { capitalStory, type CapitalRead } from './fund-accounting/capital';
import { capitalAccountsStory, type OwnerAllocationsRead } from './fund-accounting/capital-accounts';
import { feesAndCarryStory, type FeesCarryRead } from './fund-accounting/fees';
import type { WaterfallStory } from './fund-accounting/waterfall-story';

export type FundWaterfallStatus = 'RUN' | 'NO_BOOK' | 'NO_OWNERS' | 'NOT_AN_OWNER' | 'PAYS_NO_CARRY' | 'WAITING' | 'PENDING' | 'UNAVAILABLE' | 'FAILED';

export const STATUS_NOTE: Record<FundWaterfallStatus, string> = {
  RUN: 'Run through the fund\'s waterfall.',
  NO_BOOK: 'The fund has no accounting book here, so its waterfall is not run.',
  NO_OWNERS: 'The fund\'s book keeps no owners yet (Fund > Capital), so there is no waterfall to run.',
  NOT_AN_OWNER: 'The fund keeps owners, but none is on this investor\'s record. Link the owner to the investor under Fund > Capital.',
  PAYS_NO_CARRY: 'The investor is in a class that pays no carry, so the waterfall leaves it out and it receives its whole share.',
  WAITING: 'The waterfall cannot run yet.',
  PENDING: 'The books as known at the Known date are being worked out.',
  UNAVAILABLE: 'The books as known at the Known date are not available.',
  FAILED: 'The fund\'s books could not be read.',
};

type Owner = WaterfallStory['owners'][number];

export interface FundWaterfallRow {
  fundId: string;
  fundName: string;
  fundCode: string | null;
  status: FundWaterfallStatus;
  note: string;
  basis: string | null;
  /** The investor's commitment records to the fund, from its commitment records (not the book). */
  commitments: number;
  terms: WaterfallStory['terms'] | null;
  waterfallBasis: string | null;
  /** The investor's interests in the fund that pay carry, each told through the tiers. */
  owners: Owner[];
  /** Interests of this investor that pay no carry. */
  notPaying: WaterfallStory['notPaying'];
  /** The investor's rows added up, when it holds more than one interest. */
  investor: { commitment: number; contributed: number; returned: number; capital: number; preferredOutstanding: number; distributable: number; profit: number; carry: number; toInvestor: number; netMultiple: number | null; tiers: Array<{ key: string; label: string; total: number; gp: number; lp: number }> } | null;
  fund: { payingOwners: number; distributable: number; earned: number; profit: number; carryPercentOfProfit: number; closes: number } | null;
  shareOfFundCarry: number | null;
  flags: string[];
}

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100 + 0;

/** One fund's row for the investor, from the fund's waterfall (pure). */
export function fundRowFor(investorId: string, fund: { id: string; name: string; code: string | null; commitments: number; basis: string | null }, read: { capital: CapitalRead | null; fees: FeesCarryRead | null; allocations: OwnerAllocationsRead | null }): FundWaterfallRow {
  const base = { fundId: fund.id, fundName: fund.name, fundCode: fund.code, basis: fund.basis, commitments: fund.commitments, terms: null, waterfallBasis: null, owners: [], notPaying: [], investor: null, fund: null, shareOfFundCarry: null, flags: [] };
  const capital = capitalStory(read.capital);
  if (!capital || !capital.interests.length) return { ...base, status: 'NO_OWNERS', note: STATUS_NOTE.NO_OWNERS };
  const mine = new Set(capital.interests.filter((row) => row.ownerId === investorId).map((row) => row.code));
  if (!mine.size) return { ...base, status: 'NOT_AN_OWNER', note: STATUS_NOTE.NOT_AN_OWNER };
  const accounts = read.allocations ? capitalAccountsStory(read.capital, read.allocations) : null;
  const story = feesAndCarryStory(read.fees, read.capital, accounts);
  const waterfall = story?.waterfall ?? null;
  if (!waterfall) return { ...base, status: 'WAITING', note: 'The fund\'s fees and carry could not be read.' };
  const owners = waterfall.owners.filter((row) => mine.has(row.code));
  const notPaying = waterfall.notPaying.filter((row) => mine.has(row.code));
  const fundPart = { payingOwners: waterfall.fund.payingOwners, distributable: waterfall.fund.distributable, earned: waterfall.fund.earned, profit: waterfall.fund.profit, carryPercentOfProfit: waterfall.fund.carryPercentOfProfit, closes: waterfall.closes.length };
  const common = { ...base, terms: waterfall.terms, waterfallBasis: waterfall.basis, notPaying, fund: fundPart, flags: waterfall.flags.filter((flag) => !owners.length || owners.some((row) => flag.startsWith(`${row.owner}:`)) || !flag.includes(':')) };
  if (waterfall.waitingOn) return { ...common, status: 'WAITING', note: `${STATUS_NOTE.WAITING} ${waterfall.waitingOn}` };
  if (!owners.length) return { ...common, status: 'PAYS_NO_CARRY', note: STATUS_NOTE.PAYS_NO_CARRY };
  const sum = (pick: (row: Owner) => number) => round(owners.reduce((total, row) => total + pick(row), 0));
  const contributed = sum((row) => row.contributed);
  const returned = sum((row) => row.returned);
  const toInvestor = sum((row) => row.toInvestor);
  const tiers = (owners[0]?.tiers || []).map((tier, index) => ({
    key: tier.key, label: tier.label,
    total: sum((row) => row.tiers[index]?.total || 0), gp: sum((row) => row.tiers[index]?.gp || 0), lp: sum((row) => row.tiers[index]?.lp || 0),
  }));
  const carry = sum((row) => row.carry);
  return {
    ...common, status: 'RUN', note: STATUS_NOTE.RUN, owners,
    investor: {
      commitment: sum((row) => row.commitment), contributed, returned, capital: sum((row) => row.capital), preferredOutstanding: sum((row) => row.preferredOutstanding),
      distributable: sum((row) => row.distributable), profit: sum((row) => row.profit), carry, toInvestor,
      netMultiple: contributed > 0 ? Math.round(((toInvestor + returned) / contributed) * 10000) / 10000 : null, tiers,
    },
    shareOfFundCarry: waterfall.fund.earned > 0 ? carry / waterfall.fund.earned : null,
  };
}

/** Every fund the investor is in, with how it would get its capital back through each fund's waterfall. */
export function investorWaterfallStory(asOf: string, investorId: string, investorName: string, funds: FundWaterfallRow[]) {
  const run = funds.filter((row) => row.status === 'RUN' && row.investor);
  const sum = (pick: (row: NonNullable<FundWaterfallRow['investor']>) => number) => round(run.reduce((total, row) => total + pick(row.investor!), 0));
  const contributed = sum((row) => row.contributed);
  const returned = sum((row) => row.returned);
  const toInvestor = sum((row) => row.toInvestor);
  return {
    asOf, investorId, investorName,
    funds: [...funds].sort((a, b) => Number(b.status === 'RUN') - Number(a.status === 'RUN') || a.fundName.localeCompare(b.fundName)),
    totals: {
      funds: funds.length, run: run.length,
      contributed, returned, capital: sum((row) => row.capital), preferredOutstanding: sum((row) => row.preferredOutstanding),
      distributable: sum((row) => row.distributable), carry: sum((row) => row.carry), toInvestor, profit: sum((row) => row.profit),
      netMultiple: contributed > 0 ? Math.round(((toInvestor + returned) / contributed) * 10000) / 10000 : null,
    },
  };
}
export type InvestorWaterfall = ReturnType<typeof investorWaterfallStory>;

/** Read the investor's funds and run each fund's waterfall as of the As Of date and as known at Knowledge. */
export async function loadInvestorWaterfall(supabase: SupabaseClient, investorId: string, asOfInput?: string | null, knowledgeInput?: string | null): Promise<InvestorWaterfall> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knownOf(knowledgeInput ?? null);
  const tieKnowledge = knowledge || new Date().toISOString();
  const [investor] = await loadEntities(supabase, [investorId]);
  if (!investor || investor.domain_code !== 'INVESTOR') throw new Error('No such investor.');
  const commitmentLinks = await links(supabase, 'COMMITMENT_INVESTOR', 'child_entity_id', [investorId], asOf, tieKnowledge);
  const commitmentIds = [...new Set(commitmentLinks.map((row) => row.parent_entity_id))];
  const [fundLinks, books] = await Promise.all([
    links(supabase, 'COMMITMENT_FUND', 'parent_entity_id', commitmentIds, asOf, tieKnowledge),
    loadAccountingBooks(supabase).catch(() => []),
  ]);
  const commitmentsByFund = new Map<string, number>();
  for (const row of fundLinks) commitmentsByFund.set(row.child_entity_id, (commitmentsByFund.get(row.child_entity_id) || 0) + 1);
  const fundIds = [...commitmentsByFund.keys()];
  const fundRecords = new Map((await loadEntities(supabase, fundIds)).map((row) => [row.id, row]));
  const bookOf = new Map(books.map((book) => [book.bookId, book]));
  const period = periodFor(null, asOf, asOf);

  const rows = await Promise.all(fundIds.map(async (fundId): Promise<FundWaterfallRow> => {
    const record = fundRecords.get(fundId);
    const book = bookOf.get(fundId);
    const fund = { id: fundId, name: record?.entity_name || 'Fund', code: record?.entity_code || null, commitments: commitmentsByFund.get(fundId) || 0, basis: book?.basis || null };
    const bare = (status: FundWaterfallStatus, note = STATUS_NOTE[status]): FundWaterfallRow => ({
      fundId, fundName: fund.name, fundCode: fund.code, status, note, basis: fund.basis, commitments: fund.commitments,
      terms: null, waterfallBasis: null, owners: [], notPaying: [], investor: null, fund: null, shareOfFundCarry: null, flags: [],
    });
    if (!book) return bare('NO_BOOK');
    try {
      const known = await knownBooksFor(supabase, fundId, book.basis, knowledge);
      if (known.status === 'PENDING') return bare('PENDING');
      if (known.status === 'NONE' || known.status === 'FAILED') return bare('UNAVAILABLE', `${STATUS_NOTE.UNAVAILABLE} ${known.reason}`);
      const run = known.status === 'READY' ? { p_run_id: known.runId } : {};
      const args = { p_book_id: fundId, p_basis_code: book.basis, p_from: period.from, p_to: period.to, ...run };
      const [capital, fees, allocations] = await Promise.all([
        supabase.rpc('accounting_capital', args),
        supabase.rpc('accounting_fees_and_carry', args),
        supabase.rpc('accounting_owner_allocations', args),
      ]);
      if (capital.error) return bare('FAILED', `${STATUS_NOTE.FAILED} ${capital.error.message}`);
      return fundRowFor(investorId, fund, {
        capital: (capital.data as CapitalRead | null) ?? null,
        fees: fees.error ? null : ((fees.data as FeesCarryRead | null) ?? null),
        allocations: allocations.error ? null : ((allocations.data as OwnerAllocationsRead | null) ?? null),
      });
    } catch (error) {
      return bare('FAILED', `${STATUS_NOTE.FAILED} ${error instanceof Error ? error.message : ''}`.trim());
    }
  }));
  return investorWaterfallStory(asOf, investorId, investor.entity_name, rows);
}

