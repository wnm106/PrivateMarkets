import { holdsIssuer } from '@tapestrai/graphql/src/lib/brief-hierarchy';
import type { ChangeScan } from './brief-changes';
import type { RecordFindings } from './brief-focus-pass';
import type { Actor } from './workflow/engine';

/**
 * Company financials for the brief, read by the worker rather than left to the
 * model: the borrowers whose statements received values in the window, with
 * get_borrower_financials' own quarter-over-quarter and year-over-year moves,
 * sharp moves marked, and every covenant tested with its cushion.
 *
 * A statement is linked to its borrower through the record's relationships, so
 * every record a statement links to is offered and the tool keeps the ones that
 * are borrowers.
 */

export interface CreditTools {
  run(name: string, args: Record<string, unknown>, actor: Actor, need: 'read'): Promise<unknown>;
}

/** Kinds of record that are financial statements. */
export const STATEMENT_DOMAINS = ['STATEMENT_PERIOD', 'FINANCIAL_PERIOD'];
const MAX_STATEMENTS = 12;
const MAX_BORROWERS = 20;
const TEXT_LIMIT = 18_000;

export interface CreditPass {
  statements: number;
  borrowers: number;
  headline: string | null;
  /** The tool's result, for the analyst. */
  result: unknown;
  /** For each borrower, the followed funds that hold it and how much. */
  holders: Array<{ borrower: string; funds: Array<{ fund: string; amount: number }> }>;
  problem: string | null;
}

function linkedIds(entity: unknown, own: string): string[] {
  if (!entity || typeof entity !== 'object') return [];
  const row = entity as Record<string, unknown>;
  const ids: string[] = [];
  for (const link of [...(Array.isArray(row.parent_relationships) ? row.parent_relationships : []), ...(Array.isArray(row.child_relationships) ? row.child_relationships : [])]) {
    if (!link || typeof link !== 'object') continue;
    const item = link as Record<string, unknown>;
    const id = typeof item.parent_entity_id === 'string' ? item.parent_entity_id : typeof item.child_entity_id === 'string' ? item.child_entity_id : null;
    const domain = String(item.parent_domain_code || item.child_domain_code || '');
    if (id && id !== own && !STATEMENT_DOMAINS.includes(domain)) ids.push(id);
  }
  return ids;
}

export async function creditPass(tools: CreditTools, actor: Actor, scan: ChangeScan | null, funds: RecordFindings[] = []): Promise<CreditPass | null> {
  const statements = (scan?.domains || [])
    .filter((domain) => STATEMENT_DOMAINS.includes(domain.domain))
    .flatMap((domain) => domain.names.map((name) => name.id))
    .filter(Boolean)
    .slice(0, MAX_STATEMENTS);
  if (statements.length === 0) return null;
  const pass: CreditPass = { statements: statements.length, borrowers: 0, headline: null, result: null, holders: [], problem: null };
  try {
    const entities = await Promise.all(statements.map((id) => tools.run('get_entity', { entityId: id }, actor, 'read').catch(() => null)));
    const candidates = [...new Set(entities.flatMap((entity, index) => linkedIds(entity, statements[index])))].slice(0, MAX_BORROWERS);
    if (candidates.length === 0) {
      pass.problem = 'The statements recorded in the window are not linked to a borrower.';
      return pass;
    }
    const result = (await tools.run('get_borrower_financials', { entityIds: candidates, quarters: 5 }, actor, 'read')) as Record<string, unknown>;
    pass.result = result;
    pass.borrowers = Number(result?.count) || 0;
    pass.headline = typeof result?.headline === 'string' ? result.headline : null;
    const borrowers = Array.isArray(result?.borrowers) ? (result.borrowers as Array<{ borrower?: { name?: string } }>) : [];
    pass.holders = borrowers
      .map((item) => String(item.borrower?.name || ''))
      .filter(Boolean)
      .map((borrower) => ({
        borrower,
        funds: funds
          .map((fund) => ({ fund: fund.record, held: holdsIssuer(fund.issuers, borrower) }))
          .filter((item) => item.held)
          .map((item) => ({ fund: item.fund, amount: item.held!.amount })),
      }));
  } catch (error) {
    pass.problem = error instanceof Error ? error.message : String(error);
  }
  return pass;
}

export function creditText(pass: CreditPass): string {
  const lines = [
    `# Company financials: ${pass.statements} statement${pass.statements === 1 ? '' : 's'} recorded in the window, ${pass.borrowers} borrower${pass.borrowers === 1 ? '' : 's'}`,
    'From get_borrower_financials: the last five quarters of each borrower\'s key lines (oldest first), the moves on the quarter and on the year with sharp moves marked, and each covenant tested with its cushion. Write the company financials card from this: the latest quarter against the prior quarter and the same quarter a year earlier.',
  ];
  if (pass.problem) lines.push(`Not read: ${pass.problem}`);
  const millions = (amount: number) => `${(amount / 1_000_000).toFixed(1)}m`;
  for (const item of pass.holders) {
    lines.push(
      item.funds.length > 0
        ? `- ${item.borrower} is held by ${item.funds.map((fund) => `${fund.fund} (USD ${millions(fund.amount)})`).join(', ')}: review it in each of those funds' Issuer financial review.`
        : `- ${item.borrower} is not held by a followed fund: review it under "Elsewhere in the book".`,
    );
  }
  if (pass.result) {
    const text = JSON.stringify(pass.result);
    lines.push(text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}… [cut]` : text);
  }
  return lines.join('\n');
}
