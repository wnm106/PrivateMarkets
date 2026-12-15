/**
 * The journal entries a workflow's cash flows will book, worked out before anything is written: each cash
 * flow through the posting rules and the account map on each basis its book keeps, the way the ledger
 * posts it (posting.ts, the one interpreter). Pure.
 *
 * It covers the cash flows whose amounts the plan already holds: a purchase or draw (cost), income
 * received (interest, a fee) and a principal repayment (proceeds, the cost and amortization relieved and
 * the gain, from the plan's effect on the basis). Carries and exchanges are the run's to work out, and so
 * are the accruals of the days after: both are named in the notes, never guessed.
 */
import { cashTypeKey } from '../cash-rec';
import { typeForCashFlow } from './cash-events';
import { cents, money } from './money';
import { AccountResolver, postAmounts, rulesFor } from './posting';
import type { Setup } from './run';
import type { AccountingEvent } from './types';
import type { WorkflowPlan } from './workflows';

export interface PlanJournalLine {
  account: string;
  accountName: string;
  role: string;
  debit: number;
  credit: number;
}

/** One entry: one cash flow on one basis of one book. */
export interface PlanJournalEntry {
  key: string;
  leg: string;
  bookId: string;
  bookName: string;
  positionName: string;
  basis: string;
  date: string;
  description: string;
  lines: PlanJournalLine[];
}

export interface PlanJournal {
  entries: PlanJournalEntry[];
  /** What the entries leave out or could not post, said beside them. */
  notes: string[];
}

type JournalSetup = Pick<Setup, 'eventTypes' | 'rules' | 'accountMap' | 'accounts'>;

/** The amounts the ledger hands the posting rules for a cash flow, by its event's effect; null when the run works them out. */
function amountsOf(effect: string, flow: WorkflowPlan['flows'][number], moved: WorkflowPlan['effects'][number] | undefined): Record<string, number> | null {
  switch (effect) {
    case 'BUY':
      return { COST: flow.amount };
    case 'INCOME':
    case 'PIK':
      return { INCOME: flow.amount };
    case 'PAYDOWN':
      if (!moved) return null;
      return {
        PROCEEDS: moved.proceeds, COST_RELIEVED: money(-moved.cost), AMORTIZATION_RELIEVED: money(-moved.amortization),
        GAIN: moved.gain, UNREALIZED_REVERSAL: money(-moved.unrealized),
      };
    default:
      return null;
  }
}

/**
 * The entries a plan's cash flows book. bookBases: the bases each book keeps; a book not listed takes the
 * bases its legs have effects on.
 */
export function planJournal(plan: WorkflowPlan, setup: JournalSetup, bookBases: ReadonlyMap<string, readonly string[]> = new Map()): PlanJournal {
  const byFlow = typeForCashFlow(setup.eventTypes);
  const resolver = new AccountResolver(setup.accountMap, setup.accounts);
  const nameOf = new Map(setup.accounts.map((account) => [account.code, account.name]));
  const entries: PlanJournalEntry[] = [];
  const notes = new Set<string>();
  for (const flow of plan.flows) {
    const type = byFlow.get(cashTypeKey(flow.type || ''));
    const leg = plan.legs.find((item) => item.key === flow.key);
    if (!type) {
      notes.add(`No event type takes cash flow type ${flow.type}: it would not post.`);
      continue;
    }
    const moved = plan.effects.filter((effect) => effect.leg === flow.key);
    const bases = bookBases.get(flow.bookId)?.length ? bookBases.get(flow.bookId)! : [...new Set(moved.map((effect) => effect.basis))];
    for (const basis of bases) {
      const amounts = amountsOf(type.effect, flow, moved.find((effect) => effect.basis === basis));
      if (!amounts) {
        notes.add(`${type.label}: the run works its entries out from the lots and what they carry on the day.`);
        continue;
      }
      const rules = rulesFor(setup.rules, type.code, basis);
      if (!rules.length) {
        // A basis with no rule for the event books nothing for it (a cash basis and a write-off, say).
        notes.add(`${type.label} posts nothing on ${basis}: no posting rule.`);
        continue;
      }
      const event: AccountingEvent = {
        id: flow.key, typeCode: type.code, bookId: flow.bookId, positionId: 'id' in flow.position ? flow.position.id : flow.position.key,
        effectiveDate: flow.date, settleDate: flow.date, amount: flow.amount, face: flow.face, currency: flow.currency,
        source: { kind: 'WORKFLOW_PLAN', id: null, label: flow.label },
      };
      const posted = postAmounts(event, amounts, rules, resolver, basis);
      for (const flag of posted.flags) notes.add(flag.message);
      if (!posted.lines.length) continue;
      entries.push({
        key: `${flow.key}|${basis}`, leg: flow.key, bookId: flow.bookId, bookName: leg?.bookName || flow.bookId, positionName: leg?.positionName || '',
        basis, date: flow.date, description: type.label,
        lines: posted.lines.map((line) => ({
          account: line.account, accountName: nameOf.get(line.account) || line.account, role: line.role,
          debit: cents(line.amount) > 0 ? line.amount : 0, credit: cents(line.amount) < 0 ? money(-line.amount) : 0,
        })),
      });
    }
  }
  if (entries.length) notes.add('Interest and amortization of the days after are worked out again when the books run.');
  return { entries, notes: [...notes] };
}

/** Each basis's debits and credits by account, over every entry: what the trial balance moves by. */
export function journalTotals(journal: PlanJournal): Array<{ basis: string; account: string; accountName: string; debit: number; credit: number }> {
  const rows = new Map<string, { basis: string; account: string; accountName: string; debit: number; credit: number }>();
  for (const entry of journal.entries) {
    for (const line of entry.lines) {
      const key = `${entry.basis}|${line.account}`;
      const row = rows.get(key) || { basis: entry.basis, account: line.account, accountName: line.accountName, debit: 0, credit: 0 };
      row.debit = money(row.debit + line.debit);
      row.credit = money(row.credit + line.credit);
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => a.basis.localeCompare(b.basis) || a.account.localeCompare(b.account));
}
