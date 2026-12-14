/**
 * The posting interpreter: turns an event's amounts into balanced journal lines
 * by the posting rules and the account map. The one place postings are decided
 * (Guardrails rule 2). Rules and maps are data; nothing here names an account. Pure.
 */

import { cents, money } from './money';
import type { Account, AccountMapRow, AccountingEvent, JournalLine, LedgerFlag, PostingRule } from './types';

export class AccountResolver {
  private accounts: Map<string, Account>;

  constructor(private map: readonly AccountMapRow[], accounts: readonly Account[]) {
    this.accounts = new Map(accounts.map((account) => [account.code, account]));
  }

  /** The account a role posts to: the basis and book's own row first, then the basis's, the book's, the shared one. */
  account(role: string, basis: string, bookId: string): Account | null {
    const rank = (row: AccountMapRow) => (row.basis === basis ? 2 : 0) + (row.bookId === bookId ? 1 : 0);
    let best: AccountMapRow | null = null;
    for (const row of this.map) {
      if (row.role !== role) continue;
      if (row.basis && row.basis !== basis) continue;
      if (row.bookId && row.bookId !== bookId) continue;
      if (!best || rank(row) > rank(best)) best = row;
    }
    return best ? this.accounts.get(best.account) || null : null;
  }

  get(code: string): Account | null {
    return this.accounts.get(code) || null;
  }
}

/** The rules for an event type on a basis: the basis's own rows when it has any, else the shared rows. */
export function rulesFor(rules: readonly PostingRule[], eventType: string, basis: string): PostingRule[] {
  const own = rules.filter((rule) => rule.eventType === eventType && rule.basis === basis);
  const chosen = own.length ? own : rules.filter((rule) => rule.eventType === eventType && rule.basis === null);
  return [...chosen].sort((a, b) => a.lineNo - b.lineNo);
}

export function balances(lines: readonly Pick<JournalLine, 'amount'>[]): boolean {
  return lines.reduce((acc, line) => acc + cents(line.amount), 0) === 0;
}

export interface Posted {
  lines: JournalLine[];
  flags: LedgerFlag[];
}

/** Lines for one event's amounts. Lines that come to nothing are left out. */
export function postAmounts(
  event: AccountingEvent,
  amounts: Record<string, number>,
  rules: readonly PostingRule[],
  resolver: AccountResolver,
  basis: string,
  lotId: string | null = null,
): Posted {
  const flags: LedgerFlag[] = [];
  const lines: JournalLine[] = [];
  for (const rule of rules) {
    const value = amounts[rule.amountKey];
    if (value == null || cents(value) === 0) continue;
    const role = event.roleSwap?.[rule.role] || rule.role;
    const account = resolver.account(role, basis, event.bookId);
    if (!account) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_ACCOUNT', message: `No account is mapped for ${role} on ${basis}.` });
      return { lines: [], flags };
    }
    lines.push({
      account: account.code,
      role,
      amount: money(rule.side === 'DEBIT' ? value : -value),
      positionId: event.positionId,
      lotId,
      cause: rule.cause,
    });
  }
  if (!balances(lines)) {
    flags.push({ eventId: event.id, positionId: event.positionId, kind: 'UNBALANCED', message: `The posting rules for ${event.typeCode} on ${basis} do not balance.` });
    return { lines: [], flags };
  }
  return { lines, flags };
}

/**
 * A manual journal's lines, as written. A control account is refused: only a subledger posts there.
 * A line kept to one basis (`basis`) is left out on every other; a journal with no line for this
 * basis posts nothing here. A position adjustment's line on a control account carries `subledger`
 * and the position whose balance it moves (a reclass names two).
 */
export function postManual(event: AccountingEvent, resolver: AccountResolver, basis: string): Posted {
  const flags: LedgerFlag[] = [];
  const lines: JournalLine[] = [];
  const kept = (event.lines || []).filter((line) => !line.basis || line.basis === basis);
  if (!kept.length) return { lines, flags };
  for (const given of kept) {
    const account = resolver.account(given.role, basis, event.bookId) || resolver.get(given.role);
    if (!account) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_ACCOUNT', message: `No account is mapped for ${given.role} on ${basis}.` });
      return { lines: [], flags };
    }
    // A position adjustment's line names its position, so the subledger still ties; the database allowed the account.
    const position = given.subledger ? given.position || event.positionId || null : null;
    if (account.isControl && !position) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_ACCOUNT', message: `${account.code} ${account.name} is a control account; only the subledger posts to it.` });
      return { lines: [], flags };
    }
    lines.push({ account: account.code, role: given.role, amount: money(given.amount), positionId: position || event.positionId || null, lotId: null, cause: 'MANUAL' });
  }
  if (!lines.length || !balances(lines)) {
    flags.push({ eventId: event.id, positionId: event.positionId, kind: 'UNBALANCED', message: 'The manual journal does not balance.' });
    return { lines: [], flags };
  }
  return { lines, flags };
}
