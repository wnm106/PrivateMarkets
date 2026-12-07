/**
 * The Accounting page's Workflows branch: Global paydown, Contract roll, Cross transfer and Restructuring,
 * each with New, Preview and Booked tabs, and Booked batches with Booked and Rolled back. One builder: the
 * page publishes it for the item open, and read_surface calls it for every item (docs/SURFACE_TABS.md).
 */
import { money } from './money';
import type { WorkflowBatch } from './workflow-store';
import { WORKFLOW_LABELS, type BatchKind, type RollCandidate, type WorkflowKind, type WorkflowPlan } from './workflows';

export type WorkflowItem = WorkflowKind | 'BATCHES';
export const WORKFLOW_ITEMS: WorkflowItem[] = ['GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'BATCHES'];
export const WORKFLOW_ITEM_LABELS: Record<WorkflowItem, string> = {
  GLOBAL_PAYDOWN: WORKFLOW_LABELS.GLOBAL_PAYDOWN,
  CONTRACT_ROLL: WORKFLOW_LABELS.CONTRACT_ROLL,
  CROSS_TRANSFER: WORKFLOW_LABELS.CROSS_TRANSFER,
  RESTRUCTURING: WORKFLOW_LABELS.RESTRUCTURING,
  BATCHES: 'Booked batches',
};
/** The item's key in the URL (?workflow=). */
export const WORKFLOW_SLUGS: Record<WorkflowItem, string> = {
  GLOBAL_PAYDOWN: 'paydown', CONTRACT_ROLL: 'roll', CROSS_TRANSFER: 'transfer', RESTRUCTURING: 'restructure', BATCHES: 'batches',
};
export const workflowOfSlug = (slug: string | null): WorkflowItem | null => (WORKFLOW_ITEMS.find((item) => WORKFLOW_SLUGS[item] === slug) || null);

/** What the Workflows items read: what can be picked, and the bookings so far. */
export interface WorkflowsView {
  /** The As Of day the holdings and contracts are read on. */
  date: string;
  books: Array<{ bookId: string; bookCode: string; bookName: string; bases: string[]; canManage: boolean; lockedThrough: string | null }>;
  facilities: Array<{ securityId: string; code: string; name: string; books: number }>;
  rolls: RollCandidate[];
  window: { from: string; to: string };
  batches: WorkflowBatch[];
}

const WHAT: Record<WorkflowKind, { purpose: string; howToRead: string }> = {
  GLOBAL_PAYDOWN: {
    purpose: 'A principal repayment on a whole facility, split over every fund that holds it by its share of the global outstanding.',
    howToRead: "Each holder's share is its face over the facility's global outstanding (entered, else the facility's Current Outstanding Amount, else what the platform holds), so the platform takes only its part of a paydown made to all lenders. Cents go to the largest holders. Each holder gets a Principal repayment cash flow at par; each basis relieves face from its lots by its paydown relief policy and realizes the difference from what that face carries.",
  },
  CONTRACT_ROLL: {
    purpose: 'The floating rate contracts whose period ends in the window, rolled into the next period on the same terms with a new base rate fixing, or into a new version with terms changed.',
    howToRead: "A contract is up for roll when it is live, floating, ends inside the window, ends before the facility matures, and has no later contract in its currency. The new version starts on the old end (the end is exclusive) and runs one reset period, keeping the day count, spread, floor, PIK and every other term; only the fixing is new. With no fixing given the accrual reads the base rate curve at the reset. The old contract is marked Rolled from the new start.",
  },
  CROSS_TRANSFER: {
    purpose: 'Positions moved from one fund to another at carrying value: a transfer out of each position and a transfer into the receiving fund, the lots keeping their trade dates.',
    howToRead: "Each basis moves its own carrying value: face, cost, unamortized discount, premium and fees, unrealized, and the accrued interest given. The fund sending books no gain; both sides go through Transfers and exchanges clearing (1190), which nets to nil. A fund that holds none of the facility gets a new position.",
  },
  RESTRUCTURING: {
    purpose: 'A note restructured into one or more tranches: the old holding goes out and the tranches come in, in every fund that holds it, carried over at carrying value or exchanged at fair value.',
    howToRead: "Carried over, each basis splits the old note's carrying value over the tranches by new face, with no gain, and the lots keep their trade dates. At fair value, the old note is sold at what the tranches are worth (face times price), the difference from its carrying value is realized, and the tranches open at fair value; the sale and the purchases settle through clearing, not cash. A tranche with Facility left blank is created from the old note's terms and contract, with its own pricing. Price is fair value in percent of face.",
  },
};

export const WORKFLOW_TAB_INFO = {
  new: {
    label: 'New',
    purpose: 'What the workflow can be booked on today: the facilities, funds or contracts to pick from, read on the As Of day.',
    howToRead: 'Nothing is written until Book is chosen on the Preview tab. Holdings are each basis\'s carrying value from the roll-forward through the As Of day; contracts are the facilities\' interest contracts as on file now.',
  },
  preview: {
    label: 'Preview',
    purpose: 'What booking will write, worked out before anything is written: each holder\'s leg, what each basis carries, relieves and realizes, and anything that stops the booking.',
    howToRead: 'Out legs show negative face and carrying value; in legs positive. Gain is realized gain on the basis (a loss is negative). The preview is worked pro rata over each position\'s lots; the books\' run relieves lots by each basis\'s own method, so a gain can differ by cents. Booking works the plan out again from what is on file, so a stale preview cannot be booked.',
  },
  booked: {
    label: 'Booked',
    purpose: 'The bookings of this workflow: when, by whom, what they wrote, and any rollback with its reason.',
    howToRead: 'A booking that stopped part way is Failed and lists what it wrote; roll it back before booking again. A rolled back booking stays listed: its cash flows are marked Rolled back and its contracts Cancelled, from the same days, so the books as known before still show it.',
  },
  rolledBack: {
    label: 'Rolled back',
    purpose: 'Every booking rolled back, and every single transaction rolled back on its own, with the reason given.',
    howToRead: 'Nothing is deleted. A rollback writes each cash flow\'s Payment Status as Rolled back (the ledger reads none), cancels the contracts the booking added, and puts back each value it changed, as current knowledge. A locked day takes it as a prior-day adjustment at the next run.',
  },
} as const;
export type WorkflowTabKey = keyof typeof WORKFLOW_TAB_INFO;
export const WORKFLOW_TAB_KEYS_OF = (item: WorkflowItem): WorkflowTabKey[] => (item === 'BATCHES' ? ['booked', 'rolledBack'] : ['new', 'preview', 'booked']);

const STATUS_LABELS: Record<WorkflowBatch['status'], string> = { BOOKING: 'Booking', BOOKED: 'Booked', FAILED: 'Failed part way', ROLLED_BACK: 'Rolled back' };

/** One booking as the tabs show it. */
export function batchRow(batch: WorkflowBatch) {
  const created = batch.records?.created || [];
  const count = (domain: string) => created.filter((row) => row.domain === domain && !row.reused).length;
  return {
    id: batch.id,
    kind: WORKFLOW_LABELS[batch.kind] || batch.kind,
    title: batch.title,
    effectiveDate: batch.effectiveDate,
    status: STATUS_LABELS[batch.status] || batch.status,
    rollable: (batch.status === 'BOOKED' || batch.status === 'FAILED') && batch.kind !== 'TRANSACTION_ROLLBACK',
    bookedBy: batch.createdByName,
    bookedAt: batch.bookedAt || batch.createdAt,
    books: batch.bookIds.length,
    cashFlows: count('CASH_FLOW'),
    contracts: count('INTEREST_CONTRACT'),
    positions: count('POSITION'),
    tranches: count('SECURITY'),
    valuesChanged: (batch.records?.changed || []).length,
    error: batch.error,
    rolledBackBy: batch.rolledBackByName,
    rolledBackAt: batch.rolledBackAt,
    reason: batch.rollbackReason || (batch.kind === 'TRANSACTION_ROLLBACK' ? String(batch.params?.reason || '') || null : null),
    records: created.map((row) => ({ id: row.id, domain: row.domain, code: row.code, name: row.name, reused: Boolean(row.reused) })),
    changes: (batch.records?.changed || []).map((row) => ({ record: row.entityName || row.entityId, attribute: row.attributeCode, before: row.before, after: row.after, from: row.validFrom })),
  };
}

/** The plan as the Preview tab shows it: legs, each basis's totals, and what blocks or is worth knowing. */
export function previewOf(plan: WorkflowPlan) {
  const bases = [...new Set(plan.effects.map((effect) => effect.basis))];
  return {
    title: plan.title,
    effectiveDate: plan.effectiveDate,
    books: plan.bookIds.length,
    legs: plan.legs.map((leg) => ({
      ...leg,
      byBasis: Object.fromEntries(plan.effects.filter((effect) => effect.leg === leg.key).map((effect) => [effect.basis, effect])),
    })),
    totals: bases.map((basis) => {
      const rows = plan.effects.filter((effect) => effect.basis === basis);
      const sum = (pick: (row: (typeof rows)[number]) => number) => money(rows.reduce((total, row) => total + pick(row), 0));
      return {
        basis,
        face: sum((row) => row.face), cost: sum((row) => row.cost), amortization: sum((row) => row.amortization),
        unrealized: sum((row) => row.unrealized), accruedInterest: sum((row) => row.accruedInterest), proceeds: sum((row) => row.proceeds), gain: sum((row) => row.gain),
      };
    }),
    writes: {
      cashFlows: plan.flows.length,
      positions: plan.positions.length,
      tranches: plan.securities.length,
      contracts: plan.contracts.length,
      valuesChanged: plan.changes.length,
    },
    flows: plan.flows.map((flow) => ({ key: flow.key, type: flow.type, date: flow.date, amount: flow.amount, face: flow.face, accruedInterest: flow.accruedInterest, carryFrom: flow.carryFrom, carryShare: flow.carryShare, label: flow.label })),
    contracts: plan.contracts.map((contract) => ({ name: contract.name, attributes: contract.attributes })),
    warnings: plan.warnings,
    blocking: plan.blocking,
  };
}

const ofKind = (batches: readonly WorkflowBatch[], kind: BatchKind) => batches.filter((batch) => batch.kind === kind).map(batchRow);

type TabData = Record<string, unknown> | null;
export interface WorkflowTab { label: string; purpose: string; howToRead: string; data: TabData }

function newData(view: WorkflowsView, kind: WorkflowKind): TabData {
  switch (kind) {
    case 'GLOBAL_PAYDOWN':
    case 'RESTRUCTURING':
      return { date: view.date, facilities: view.facilities };
    case 'CONTRACT_ROLL':
      return { date: view.date, window: view.window, upForRoll: view.rolls };
    case 'CROSS_TRANSFER':
      return { date: view.date, funds: view.books };
    default:
      return null;
  }
}

/**
 * One Workflows item's tabs. view null: every tab with data null while it loads. plan: the preview worked
 * out on screen, if any (read_surface has none).
 */
export function workflowTabs(view: WorkflowsView | null, item: WorkflowItem, plan: WorkflowPlan | null = null) {
  const keys = WORKFLOW_TAB_KEYS_OF(item);
  const info = (key: WorkflowTabKey) => (item !== 'BATCHES' && key !== 'booked'
    ? { ...WORKFLOW_TAB_INFO[key], purpose: `${WHAT[item].purpose} ${WORKFLOW_TAB_INFO[key].purpose}`, howToRead: `${WHAT[item].howToRead} ${WORKFLOW_TAB_INFO[key].howToRead}` }
    : WORKFLOW_TAB_INFO[key]);
  const out: Partial<Record<WorkflowTabKey, WorkflowTab>> = {};
  for (const key of keys) {
    let data: TabData = null;
    if (view) {
      if (key === 'new' && item !== 'BATCHES') data = newData(view, item);
      if (key === 'preview') data = plan && plan.kind === item ? previewOf(plan) : { planned: false, note: 'Nothing is planned yet: fill in the New tab and choose Preview.' };
      if (key === 'booked') data = { bookings: item === 'BATCHES' ? view.batches.filter((batch) => batch.status !== 'ROLLED_BACK' && batch.kind !== 'TRANSACTION_ROLLBACK').map(batchRow) : ofKind(view.batches, item) };
      if (key === 'rolledBack') data = { rolledBack: view.batches.filter((batch) => batch.status === 'ROLLED_BACK' || batch.kind === 'TRANSACTION_ROLLBACK').map(batchRow) };
    }
    out[key] = { ...info(key), data };
  }
  return out as Record<string, WorkflowTab>;
}
export type WorkflowTabs = ReturnType<typeof workflowTabs>;

/**
 * read_surface for the Workflows branch: every item's tabs from the one builder, by tab and then item
 * (newGlobalPaydown, bookedContractRoll, ...), read on the As Of day.
 */
export function allWorkflowTabs(view: WorkflowsView | null) {
  const out: Record<string, WorkflowTab> = {};
  for (const item of WORKFLOW_ITEMS) {
    const tabs = workflowTabs(view, item);
    for (const [key, tab] of Object.entries(tabs)) {
      if (!tab) continue;
      out[`${key}${item.split('_').map((part) => part[0] + part.slice(1).toLowerCase()).join('')}`] = { ...tab, label: `${WORKFLOW_ITEM_LABELS[item]}: ${tab.label}` };
    }
  }
  return out;
}

/** Every tab read_surface can give for the Workflows branch, for the tool's description. */
export const ALL_WORKFLOW_TAB_INFO = Object.fromEntries(Object.entries(allWorkflowTabs(null)).map(([key, tab]) => [key, { label: tab.label, purpose: tab.purpose, howToRead: tab.howToRead }]));
