/**
 * The KYC register (docs/INVESTOR_KYC_AML.md 5.4): every investor's KYC standing for an audit or a
 * regulator. Each row is read off the investor's KYC book (loadInvestorKycBooks), the same book the
 * investor's KYC tab draws, so the register adds no figure of its own.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, loadEntitiesOfDomain } from './fund-surface';
import { loadInvestorKycBooks, type KycBook, type KycLabelled } from './kyc';

export interface KycRegisterRow {
  investorId: string;
  investor: string;
  standing: KycLabelled;
  /** One sentence on why the standing is what it is, when it is not the stored status. */
  standingReason: string | null;
  byAdministrator: boolean;
  /** The approved rating; the rating the score proposes when none is approved yet. */
  rating: KycLabelled;
  ratingApproved: boolean;
  score: number | null;
  approvedOn: string | null;
  nextReview: string | null;
  reviewState: 'OK' | 'SOON' | 'PAST' | 'NONE';
  identifiedPct: number | null;
  ownershipGaps: number;
  beneficialOwners: number;
  beneficialOwnersVerified: number;
  /** The newest screening of the investor or one of its beneficial owners. */
  lastScreened: string | null;
  /** Beneficial owners (and the investor itself) with no screening on file. */
  unscreened: number;
  openHits: number;
  openCases: number;
  openRequirements: number;
  openAlerts: number;
  openItems: number;
  fatca: KycLabelled;
  crs: KycLabelled;
  eligibility: KycLabelled[];
}

export interface KycCount { code: string; label: string; count: number }

export interface KycRegister {
  asOf: string;
  investors: number;
  standings: KycCount[];
  ratings: KycCount[];
  rows: KycRegisterRow[];
}

/** One investor's register row, from its KYC book. */
export function registerRow(book: KycBook): KycRegisterRow {
  const owners = book.parties.filter((party) => party.beneficialOwner);
  const screenedOn = [
    ...book.screenings.filter((screening) => screening.subjectId === book.investorId).map((screening) => screening.runAt),
    ...owners.map((party) => party.latestScreening?.runAt ?? null),
  ].filter((day): day is string => !!day).sort();
  const investorScreened = book.screenings.some((screening) => screening.subjectId === book.investorId);
  const approved = !!book.profile.rating.code;
  const proposed: KycLabelled = book.risk ? { code: book.risk.rating, label: book.risk.ratingLabel } : { code: null, label: null };
  const items = book.openItems;
  const standing = book.standing;
  return {
    investorId: book.investorId,
    investor: book.investorName,
    standing: standing?.standing ?? { code: 'NOT_STARTED', label: 'Not started' },
    standingReason: standing && standing.standing.code !== standing.stored.code ? standing.reason : null,
    byAdministrator: !!standing?.byAdministrator,
    rating: approved ? book.profile.rating : proposed,
    ratingApproved: approved,
    score: book.risk?.score ?? null,
    approvedOn: book.profile.approvedOn,
    nextReview: standing?.nextReview ?? book.profile.nextReview,
    reviewState: standing?.reviewState ?? 'NONE',
    identifiedPct: book.ownership.identifiedPct,
    ownershipGaps: book.ownership.gaps.length,
    beneficialOwners: book.ownership.beneficialOwners,
    beneficialOwnersVerified: book.ownership.beneficialOwnersVerified,
    lastScreened: screenedOn.length ? screenedOn[screenedOn.length - 1] : null,
    unscreened: owners.filter((party) => !party.latestScreening).length + (investorScreened ? 0 : 1),
    openHits: items.hits,
    openCases: items.cases,
    openRequirements: items.requirements,
    openAlerts: items.alerts,
    openItems: items.hits + items.cases + items.requirements + items.alerts,
    fatca: book.profile.fatca,
    crs: book.profile.crs,
    eligibility: book.profile.eligibility,
  };
}

/** How many rows fall under each value, in the order first seen after sorting by the given order. */
function countBy(rows: KycRegisterRow[], pick: (row: KycRegisterRow) => KycLabelled, order: string[]): KycCount[] {
  const counts = new Map<string, KycCount>();
  for (const row of rows) {
    const value = pick(row);
    const code = value.code || 'NONE';
    const found = counts.get(code) || { code, label: value.label || (code === 'NONE' ? 'Not rated' : code), count: 0 };
    found.count += 1;
    counts.set(code, found);
  }
  const rank = (code: string) => (order.indexOf(code) < 0 ? order.length : order.indexOf(code));
  return [...counts.values()].sort((a, b) => rank(a.code) - rank(b.code) || a.label.localeCompare(b.label));
}

/** Worst first, as kyc.standing_rank orders them. */
const STANDING_ORDER = ['ON_HOLD', 'REJECTED', 'NOT_STARTED', 'REFRESH_DUE', 'IN_REVIEW', 'CLEARED'];
const RATING_ORDER = ['PROHIBITED', 'HIGH', 'MEDIUM', 'LOW', 'NONE'];

/** Every investor the caller can see, with its KYC standing, at the caller's dates. */
export async function loadKycRegister(supabase: SupabaseClient, asOf?: string | null, knowledge?: string | null): Promise<KycRegister> {
  const investors = await loadEntitiesOfDomain(supabase, 'INVESTOR');
  const books = await loadInvestorKycBooks(supabase, investors, asOf, knowledge);
  const rows = [...books.values()].map(registerRow).sort((a, b) =>
    (STANDING_ORDER.indexOf(a.standing.code || '') - STANDING_ORDER.indexOf(b.standing.code || ''))
    || a.investor.localeCompare(b.investor));
  return {
    asOf: asOfDate(asOf),
    investors: rows.length,
    standings: countBy(rows, (row) => row.standing, STANDING_ORDER),
    ratings: countBy(rows, (row) => row.rating, RATING_ORDER),
    rows,
  };
}
