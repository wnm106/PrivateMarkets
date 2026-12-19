/**
 * Reference points for a stronger term: clauses that earned a better tier on the same criterion.
 *
 * Two kinds:
 *   DEAL     the client's own analyzed agreements, scored the same way, cited by their own words;
 *   LIBRARY  the clause library: model clauses a client keeps, and public filings seeded for everyone
 *            (supabase/seed/clause_library.sql), each with where it was taken from.
 * A client's own deals come first: they are terms its counterparties have accepted. Then the
 * client's own model clauses, then public filings. Within that, the stronger tier, the clause
 * nearest in wording to the agreement's own, and the more recent.
 */
import { tierRank } from './improve';
import type { Tier } from './types';

export interface PrecedentCandidate {
  kind: 'DEAL' | 'LIBRARY';
  id: string;
  /** The deal's document, or the library entry. */
  title: string;
  /** Where the words come from: the deal's citation, or the filing. */
  source: string;
  sourceUrl: string | null;
  /** A deal's document id and offset, to open it at the clause. */
  documentId: string | null;
  charStart: number | null;
  date: string | null;
  tier: Tier;
  tierLabel: string;
  text: string;
  section: string | null;
  page: number | null;
  /** A library clause shared with every client (a public filing), or the client's own. */
  shared: boolean;
  /** What the clause sets, in words: "Serta blocker: Each affected lender must consent". */
  sets: string[];
  /** The tier the criterion would reach here if the agreement took this clause's terms. */
  tierHere: Tier | null;
  /** The deal's score, for a deal. */
  score: number | null;
}

export interface RankedPrecedent extends PrecedentCandidate {
  similarity: number;
  rank: number;
  why: string;
}

const STOP = new Set(['the', 'and', 'of', 'to', 'in', 'or', 'any', 'such', 'shall', 'that', 'by', 'for', 'with', 'be', 'as', 'is', 'on', 'its', 'which', 'this', 'other', 'than', 'each', 'all', 'not', 'are', 'from', 'under', 'have', 'has']);

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((word) => word.length > 2 && !STOP.has(word)));
}

/** How alike two clauses are in their words, 0 to 1. */
export function wordSimilarity(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

function yearsAgo(date: string | null, today: string): number {
  if (!date) return 10;
  return Math.max(0, (Date.parse(today) - Date.parse(date)) / (365.25 * 86400000));
}

/**
 * Precedents for lifting a criterion to `target`, best first. Only those that reach at least the
 * target are kept; a library clause whose terms would not reach it here (tierHere) goes after the rest.
 */
export function rankPrecedents(
  candidates: PrecedentCandidate[], target: Tier, ownClause: string | null, options: { today?: string; limit?: number } = {},
): RankedPrecedent[] {
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const kindWeight = (candidate: PrecedentCandidate) => (candidate.kind === 'DEAL' ? 3 : candidate.shared ? 1 : 2);
  return candidates
    .filter((candidate) => tierRank(candidate.tier) >= tierRank(target))
    .map((candidate) => {
      const similarity = ownClause ? wordSimilarity(ownClause, candidate.text) : 0;
      const fits = candidate.tierHere === null || tierRank(candidate.tierHere) >= tierRank(target);
      const rank = (fits ? 100 : 0) + kindWeight(candidate) * 10 + tierRank(candidate.tier) * 3 + similarity * 10 - Math.min(yearsAgo(candidate.date, today), 10) * 0.5;
      const why = [
        candidate.kind === 'DEAL' ? 'One of your own deals' : candidate.shared ? 'Public filing' : 'Your model clause',
        `${candidate.tierLabel.toLowerCase()} (${candidate.tier.toLowerCase()})`,
        candidate.tierHere && !fits ? `its terms read as ${candidate.tierHere.toLowerCase()} here` : null,
        ownClause && similarity >= 0.2 ? `close to this agreement's wording (${Math.round(similarity * 100)}% of words shared)` : null,
        candidate.date ? `dated ${candidate.date.slice(0, 10)}` : null,
      ].filter(Boolean).join('; ');
      return { ...candidate, similarity: Math.round(similarity * 1000) / 1000, rank: Math.round(rank * 100) / 100, why };
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, options.limit ?? 8);
}
