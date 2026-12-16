/**
 * Loads one security for `securityValuation` and runs its model (security-valuation.ts): a DCF for a
 * loan or a bond, Takahashi-Alexander for an interest in another fund. Reads the same book the
 * security surfaces read (security-book-store.ts, without the quarter-end history), and for debt the
 * security's interest contracts and the forward curves the cashflow engine projects from, all with
 * the caller's As Of and Knowledge dates.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadSecurityTermRecords } from './cashflow-engine-store';
import { knowledgeInstant } from './fund-surface';
import type { SecurityBook } from './security-book';
import { loadSecurityBook } from './security-book-store';
import { debtValuation, fundValuation, type DebtAssumptions, type FundAssumptions, type SecurityValuation } from './security-valuation';

type NoValuation = { model: 'NONE'; ok: false; reason: string };

/** The valuation with the book it was run on (a save writes on the book's positions). */
export async function loadSecurityValuationWithBook(
  supabase: SupabaseClient,
  args: { securityId: string; assetClass?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; assumptions?: Record<string, unknown> | null },
): Promise<{ valuation: SecurityValuation | NoValuation; book: SecurityBook | null }> {
  const assetClass = String(args.assetClass || '').toUpperCase();
  if (!['LOAN', 'BOND', 'FUND'].includes(assetClass)) return { valuation: { model: 'NONE', ok: false, reason: 'Valuation runs for loans, bonds and interests in other funds.' }, book: null };
  const book = await loadSecurityBook(supabase, { ...args, assetClass, light: true });
  if (!book.security) return { valuation: { model: 'NONE', ok: false, reason: book.errors[0] || 'No security with that id.' }, book: null };
  if (assetClass === 'FUND') return { valuation: fundValuation({ book, assumptions: (args.assumptions ?? null) as Partial<FundAssumptions> | null }), book };
  const records = await loadSecurityTermRecords(supabase, { securityIds: [book.security.id], asOf: book.asOfDate, knowledge: args.knowledgeDate ? knowledgeInstant(args.knowledgeDate) : null });
  const valuation = debtValuation({
    book,
    security: records.securities.get(book.security.id) ?? null,
    contracts: records.contracts.get(book.security.id) ?? [],
    curves: records.curves,
    assumptions: (args.assumptions ?? null) as Partial<DebtAssumptions> | null,
    assetClass,
  });
  return { valuation, book };
}

export async function loadSecurityValuation(
  supabase: SupabaseClient,
  args: { securityId: string; assetClass?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; assumptions?: Record<string, unknown> | null },
): Promise<SecurityValuation | NoValuation> {
  return (await loadSecurityValuationWithBook(supabase, args)).valuation;
}
