import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyPlan, type WorkflowPlan } from '@tapestrai/graphql/src/lib/accounting/workflows';
import type { CheckedWorkflow, WorkflowBatch } from '@tapestrai/graphql/src/lib/accounting/workflow-store';
import { isCategoryAllowed } from '../lib/context-profiles';
import { ToolRegistry } from '../lib/tool-registry';
import { ACCOUNTING_TOOLS, registerAccountingTools } from './accounting-tools';

/**
 * The tools call the functions the Accounting page's resolvers call. Those are stood in for here
 * (vi.mock is hoisted above the imports), so what is tested is the tools' own part: which function
 * each calls, what stops a booking before anything is written, and what the person is shown.
 */
const store = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: unknown[] }>,
  checked: null as unknown,
  rollbackRefusal: null as string | null,
  batch: null as unknown,
  books: [] as unknown[],
  desk: null as unknown,
  engineOff: null as string | null,
  posted: { id: 'j1', key: 'MJ-1', status: 'ACTIVE', debits: 100, reversesOn: null } as Record<string, unknown>,
}));
const called = (fn: string) => store.calls.filter((call) => call.fn === fn);
const record = (fn: string, args: unknown[]) => { store.calls.push({ fn, args }); };

vi.mock('@tapestrai/graphql/src/lib/accounting/workflow-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/accounting/workflow-store')>()),
  checkWorkflow: async (...args: unknown[]) => { record('checkWorkflow', args.slice(1)); return store.checked; },
  bookWorkflow: async (...args: unknown[]) => { record('bookWorkflow', args.slice(1)); return { batch: store.batch, plan: (store.checked as CheckedWorkflow).plan }; },
  requestWorkflowApproval: async (...args: unknown[]) => { record('requestWorkflowApproval', args.slice(1)); return { ...(store.batch as WorkflowBatch), status: 'AWAITING_APPROVAL' }; },
  checkRollback: async (...args: unknown[]) => {
    record('checkRollback', args.slice(1));
    if (store.rollbackRefusal) throw new Error(store.rollbackRefusal);
    return store.batch;
  },
  rollBackWorkflow: async (...args: unknown[]) => { record('rollBackWorkflow', args.slice(1)); return { ...(store.batch as WorkflowBatch), status: 'ROLLED_BACK' }; },
  loadWorkflowBatches: async (...args: unknown[]) => { record('loadWorkflowBatches', args.slice(1)); return [store.batch]; },
  loadWorkflowChoices: async (...args: unknown[]) => { record('loadWorkflowChoices', args.slice(1)); return { books: [{ bookId: 'b1' }], facilities: [{ securityId: 's1' }], rolls: [], window: args[2] }; },
  loadHoldings: async (...args: unknown[]) => { record('loadHoldings', args.slice(1)); return [{ positionId: 'p1' }]; },
}));

vi.mock('@tapestrai/graphql/src/lib/accounting/read', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/accounting/read')>()),
  loadAccountingBooks: async () => store.books,
}));

vi.mock('@tapestrai/graphql/src/lib/accounting/journal-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/accounting/journal-store')>()),
  loadJournalDesk: async () => store.desk,
}));

vi.mock('@tapestrai/graphql/src/lib/accounting/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/accounting/actions')>()),
  runRefusal: async () => store.engineOff,
  requestBooksRun: async (...args: unknown[]) => { record('requestBooksRun', args.slice(1)); return 'run-1'; },
  postManualJournal: async (...args: unknown[]) => { record('postManualJournal', args.slice(1)); return store.posted; },
}));

vi.mock('../agent/harness', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agent/harness')>()),
  userIdOf: async () => 'user-1',
}));

const client = {} as never;

function registry() {
  const r = new ToolRegistry();
  registerAccountingTools(r);
  return r;
}

/** An interest payment on one bond position, as the planner hands it to the Check step. */
function interestPlan(): WorkflowPlan & { journal: CheckedWorkflow['plan']['journal'] } {
  const plan = emptyPlan('GLOBAL_PAYDOWN', 'Interest of 30,000.00 on Test Bond 6% 2030', '2026-12-15', { securityId: 's1', activity: 'INTEREST', amount: 30000 });
  plan.bookIds = ['b1'];
  plan.legs = [{ key: 'l1', bookId: 'b1', bookName: 'Bond Test Fund', positionId: 'p1', positionName: 'Test Bond 6% 2030', securityName: 'Test Bond 6% 2030', what: 'Interest received', face: 1_000_000, amount: 30000, sharePct: 100, detail: null }];
  plan.flows = [{ key: 'f1', position: { id: 'p1' }, bookId: 'b1', type: 'INTEREST', date: '2026-12-15', amount: 30000, face: null, currency: 'USD', accruedInterest: null, carryFrom: null, carryShare: null, label: 'Interest received' }];
  plan.effects = [{ leg: 'l1', basis: 'GAAP', face: 0, cost: 0, amortization: 0, unrealized: 0, accruedInterest: -30000, proceeds: 30000, gain: 0, income: 0 }];
  return {
    ...plan,
    journal: {
      entries: [{
        key: 'f1|GAAP', leg: 'l1', bookId: 'b1', bookName: 'Bond Test Fund', positionName: 'Test Bond 6% 2030', basis: 'GAAP', date: '2026-12-15', description: 'Interest received',
        lines: [
          { account: '1000', accountName: 'Cash', role: 'CASH', debit: 30000, credit: 0 },
          { account: '1300', accountName: 'Interest receivable', role: 'INTEREST_RECEIVABLE', debit: 0, credit: 30000 },
        ],
      }],
      notes: [],
    },
  };
}

function checkedOf(change: Partial<CheckedWorkflow> = {}): CheckedWorkflow {
  return {
    plan: interestPlan(),
    checks: [{ level: 'ok', text: 'Period open: GAAP is not locked on 2026-12-15.' }],
    summary: { approver: 'Not needed: maker-checker is off', rollback: 'Open until 2026-12-15 locks' } as CheckedWorkflow['summary'],
    approvalRequired: false,
    approvers: [],
    cannotManage: [],
    ...change,
  };
}

const batchOf = (change: Partial<WorkflowBatch> = {}): WorkflowBatch => ({
  id: 'batch-1', kind: 'GLOBAL_PAYDOWN', title: 'Interest of 30,000.00 on Test Bond 6% 2030', effectiveDate: '2026-12-15', params: {}, legs: [],
  records: { created: [{ id: 'cf1', domain: 'CASH_FLOW', code: 'CF-1', name: 'Interest received', valuesFrom: '2026-12-15' }], changed: [] },
  bookIds: ['b1'], status: 'BOOKED', error: null, createdBy: 'user-1', createdByName: 'A. Maker', createdAt: '2026-12-15T10:00:00Z', bookedAt: '2026-12-15T10:00:05Z',
  rolledBackBy: null, rolledBackByName: null, rolledBackAt: null, rollbackReason: null, rollbackRecords: null, ...change,
});

const posting = { kind: 'GLOBAL_PAYDOWN', input: { securityId: 's1', date: '2026-12-15', activity: 'INTEREST', amount: 30000 } };

beforeEach(() => {
  store.calls.length = 0;
  store.checked = checkedOf();
  store.rollbackRefusal = null;
  store.batch = batchOf();
  store.engineOff = null;
  store.posted = { id: 'j1', key: 'MJ-1', status: 'ACTIVE', debits: 100, reversesOn: null };
  store.books = [
    { bookId: 'b1', bookCode: 'BTF', bookName: 'Bond Test Fund', basis: 'GAAP', mode: 'ENGINE', startsOn: '2026-01-01', lockedThrough: '2026-11-30', positionOverrides: 0, lastRun: { finishedAt: '2026-12-14T08:00:00Z', events: 4, entries: 9, adjustments: 0, flags: 0 }, eventsSinceRun: 2, canManage: true },
    { bookId: 'b1', bookCode: 'BTF', bookName: 'Bond Test Fund', basis: 'TAX', mode: 'ENGINE', startsOn: '2026-01-01', lockedThrough: null, positionOverrides: 0, lastRun: null, eventsSinceRun: 0, canManage: true },
  ];
  store.desk = {
    date: '2026-12-15', schedules: null, pending: null, names: { b1: 'Bond Test Fund' }, currencies: { b1: 'USD' },
    accounts: [
      { code: '1000', name: 'Cash', isControl: false, isHeader: false },
      { code: '1200', name: 'Investments at cost', isControl: true, isHeader: false },
      { code: '6000', name: 'Expenses', isControl: false, isHeader: true },
      { code: '6100', name: 'Audit fees', isControl: false, isHeader: false },
    ],
    desk: {
      to: '2026-12-15', knowledge: null, me: 'user-1', adjustable: [], count: 0, journals: [], scheduled: [], drafts: [], templates: [],
      settings: [{ clientId: 'c1', approvalRequired: false, journalApprovalOver: null, canChange: true }],
      books: [{ bookId: 'b1', clientId: 'c1', canManage: true, canApprove: false, bases: ['GAAP', 'TAX'], startsOn: '2026-01-01', lockedThrough: '2026-11-30', positions: [] }],
    },
  };
});

describe('accounting tools: who may run what', () => {
  it('lets the reads run and holds every change for the person to confirm', () => {
    const r = registry();
    for (const name of ['list_accounting_posting_choices', 'check_accounting_posting', 'list_accounting_postings']) expect(r.effectOf(name), name).toBe('read');
    for (const name of ['book_accounting_posting', 'roll_back_accounting_posting', 'run_accounting_books', 'post_manual_journal']) expect(r.effectOf(name), name).toBe('write');
  });

  it('gives every change a review, so the person is shown what it will do and not the raw call', () => {
    for (const tool of ACCOUNTING_TOOLS.filter((row) => row.effect === 'write')) expect(typeof tool.review, tool.name).toBe('function');
  });

  it('says in each description what it writes and that the person is asked first', () => {
    for (const tool of ACCOUNTING_TOOLS.filter((row) => row.effect === 'write')) {
      expect(tool.description, tool.name).toMatch(/Writes|Marks/);
      expect(tool.description, tool.name).toMatch(/go-ahead/);
      expect(tool.description, tool.name).toMatch(/accounting\.manage/);
    }
    expect(ACCOUNTING_TOOLS.find((row) => row.name === 'book_accounting_posting')?.description).toMatch(/check_accounting_posting/);
  });

  it('is listed to the general assistant, and to no profile that only reads records', () => {
    expect(isCategoryAllowed('accounting', 'general')).toBe(true);
    expect(isCategoryAllowed('accounting', 'entity-explorer')).toBe(false);
    expect(registry().listToolsForClaude().map((tool) => tool.name)).toEqual(expect.arrayContaining(ACCOUNTING_TOOLS.map((tool) => tool.name)));
  });
});

describe('check_accounting_posting', () => {
  it('returns the legs, the journal entries and the checks, and books nothing', async () => {
    const result = await registry().executeTool('check_accounting_posting', posting, client) as Record<string, any>;
    expect(called('checkWorkflow')[0].args[0]).toEqual(posting);
    expect(result.legs[0]).toMatchObject({ bookName: 'Bond Test Fund', amount: 30000, byBasis: { GAAP: { proceeds: 30000 } } });
    expect(result.journal.entries[0].lines).toHaveLength(2);
    expect(result.journalByAccount).toEqual(expect.arrayContaining([expect.objectContaining({ basis: 'GAAP', account: '1000', debit: 30000 })]));
    expect(result.checks).toEqual([{ level: 'ok', text: expect.stringContaining('Period open') }]);
    expect(result).toMatchObject({ canBook: true, cannotBookBecause: [], approvalRequired: false });
    expect(result.next).toMatch(/ask whether to go ahead/);
    expect(called('bookWorkflow')).toHaveLength(0);
    expect(called('requestWorkflowApproval')).toHaveLength(0);
  });

  it('says why a plan cannot be booked: a stop, or a book the person does not manage', async () => {
    store.checked = checkedOf({ checks: [{ level: 'stop', text: 'No book holds Test Bond 6% 2030 on 2026-12-15.' }] });
    const stopped = await registry().executeTool('check_accounting_posting', posting, client) as Record<string, any>;
    expect(stopped).toMatchObject({ canBook: false, cannotBookBecause: ['No book holds Test Bond 6% 2030 on 2026-12-15.'] });
    store.checked = checkedOf({ cannotManage: ['Bond Test Fund'] });
    const unmanaged = await registry().executeTool('check_accounting_posting', posting, client) as Record<string, any>;
    expect(unmanaged.canBook).toBe(false);
    expect(unmanaged.cannotBookBecause[0]).toMatch(/accounting\.manage.*Bond Test Fund/);
  });

  it('names the approvers when maker-checker is on', async () => {
    store.checked = checkedOf({ approvalRequired: true, approvers: [{ userId: 'u2', name: 'B. Checker', clientId: 'c1' }] });
    const result = await registry().executeTool('check_accounting_posting', posting, client) as Record<string, any>;
    expect(result.approvers).toEqual([{ userId: 'u2', name: 'B. Checker' }]);
    expect(result.next).toMatch(/second person/);
  });

  it('refuses a workflow that does not exist, or one given no input', async () => {
    await expect(registry().executeTool('check_accounting_posting', { kind: 'MAGIC', input: {} }, client)).rejects.toThrow(/no workflow MAGIC/);
    await expect(registry().executeTool('check_accounting_posting', { kind: 'GLOBAL_PAYDOWN' }, client)).rejects.toThrow(/input/);
    expect(called('checkWorkflow')).toHaveLength(0);
  });
});

describe('book_accounting_posting', () => {
  it('shows the person what it books: the legs, the journal entries and the warnings', async () => {
    store.checked = checkedOf({ checks: [{ level: 'warn', text: '2026-12-15 is already computed in Bond Test Fund: its accrual re-runs from 2026-12-15 once this is booked.' }] });
    const card = await registry().reviewChange('book_accounting_posting', posting, client);
    expect(card?.title).toBe('Book: Interest of 30,000.00 on Test Bond 6% 2030');
    expect(card?.items[0].facts).toEqual(expect.arrayContaining([{ label: 'Effective date', value: '2026-12-15' }, { label: 'Cash flows', value: '1' }]));
    expect(card?.items[1]).toMatchObject({ heading: 'Bond Test Fund, Test Bond 6% 2030', facts: expect.arrayContaining([{ label: 'Amount', value: '30,000.00' }]) });
    expect(card?.items[2]).toMatchObject({ heading: 'Journal entries', facts: expect.arrayContaining([{ label: 'GAAP 1000 Cash', value: 'Debit 30,000.00' }, { label: 'GAAP 1300 Interest receivable', value: 'Credit 30,000.00' }]) });
    expect(card?.warnings).toEqual([expect.stringContaining('already computed')]);
    expect(called('bookWorkflow')).toHaveLength(0);
  });

  it('is not put to the person while a check says stop, there is nothing to book, or they do not manage a book', async () => {
    store.checked = checkedOf({ checks: [{ level: 'stop', text: 'Give the amount of the interest.' }] });
    await expect(registry().reviewChange('book_accounting_posting', posting, client)).rejects.toThrow(/cannot be booked: Give the amount/);
    store.checked = checkedOf({ plan: { ...emptyPlan('GLOBAL_PAYDOWN', 'Nothing', '2026-12-15', {}), journal: null } });
    await expect(registry().reviewChange('book_accounting_posting', posting, client)).rejects.toThrow(/nothing to book/);
    store.checked = checkedOf({ cannotManage: ['Bond Test Fund'] });
    await expect(registry().reviewChange('book_accounting_posting', posting, client)).rejects.toThrow(/accounting\.manage/);
  });

  it('books through the store as the person, and says it is booked', async () => {
    const result = await registry().executeTool('book_accounting_posting', posting, client) as Record<string, any>;
    expect(called('bookWorkflow')[0].args).toEqual([posting, { userId: 'user-1', today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
    expect(called('requestWorkflowApproval')).toHaveLength(0);
    expect(result).toMatchObject({ booked: true, booking: { id: 'batch-1', status: 'Booked', cashFlows: 1 } });
    expect(result.headline).toMatch(/^Booked: Interest of 30,000\.00/);
  });

  it('checks again when it runs, and books nothing if something now stops it', async () => {
    store.checked = checkedOf({ checks: [{ level: 'stop', text: 'The position does not hold Test Bond 6% 2030 on 2026-12-15.' }] });
    await expect(registry().executeTool('book_accounting_posting', posting, client)).rejects.toThrow(/Nothing was booked/);
    expect(called('bookWorkflow')).toHaveLength(0);
    expect(called('requestWorkflowApproval')).toHaveLength(0);
  });

  it('with maker-checker on, asks for approval and does not book', async () => {
    store.checked = checkedOf({ approvalRequired: true, approvers: [{ userId: 'u2', name: 'B. Checker', clientId: 'c1' }] });
    const card = await registry().reviewChange('book_accounting_posting', posting, client);
    expect(card?.title).toMatch(/^Ask for approval:/);
    expect(card?.warnings?.[0]).toMatch(/Maker-checker is on/);
    const result = await registry().executeTool('book_accounting_posting', { ...posting, approverId: 'u2', note: 'Coupon received' }, client) as Record<string, any>;
    expect(called('bookWorkflow')).toHaveLength(0);
    expect(called('requestWorkflowApproval')[0].args).toEqual([posting, { approverId: 'u2', note: 'Coupon received', today: expect.any(String) }]);
    expect(result).toMatchObject({ booked: false, booking: { status: 'Awaiting approval' } });
    expect(result.headline).toMatch(/Nothing is booked until a second person approves/);
  });
});

describe('roll_back_accounting_posting', () => {
  it('lists bookings with the ids a rollback takes', async () => {
    const result = await registry().executeTool('list_accounting_postings', { kind: 'GLOBAL_PAYDOWN', limit: 500 }, client) as Record<string, any>;
    expect(called('loadWorkflowBatches')[0].args).toEqual(['GLOBAL_PAYDOWN', 100]);
    expect(result.bookings[0]).toMatchObject({ id: 'batch-1', rollable: true, status: 'Booked' });
  });

  it('shows what is undone, from the check the rollback itself makes', async () => {
    const card = await registry().reviewChange('roll_back_accounting_posting', { batchId: 'batch-1', reason: 'Booked on the wrong day' }, client);
    expect(called('checkRollback')[0].args).toEqual(['batch-1', 'Booked on the wrong day']);
    expect(card?.title).toBe('Roll back: Interest of 30,000.00 on Test Bond 6% 2030');
    expect(card?.items[0].facts).toEqual(expect.arrayContaining([{ label: 'Cash flows marked rolled back', value: '1' }, { label: 'Reason', value: 'Booked on the wrong day' }]));
    expect(called('rollBackWorkflow')).toHaveLength(0);
  });

  it('is not put to the person when the rollback is refused', async () => {
    store.rollbackRefusal = 'Interest of 30,000.00 on Test Bond 6% 2030 cannot be rolled back: its effective day 2026-12-15 is locked in Bond Test Fund (GAAP, through 2026-12-31).';
    await expect(registry().reviewChange('roll_back_accounting_posting', { batchId: 'batch-1', reason: 'x' }, client)).rejects.toThrow(/is locked/);
  });

  it('rolls back through the store with the reason', async () => {
    const result = await registry().executeTool('roll_back_accounting_posting', { batchId: 'batch-1', reason: ' Booked on the wrong day ' }, client) as Record<string, any>;
    expect(called('rollBackWorkflow')[0].args).toEqual(['batch-1', 'Booked on the wrong day', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
    expect(result.headline).toMatch(/^Rolled back:/);
    expect(result.booking.status).toBe('Rolled back');
  });
});

describe('run_accounting_books', () => {
  it('shows each basis that will run, and asks for the run through the shared request', async () => {
    const card = await registry().reviewChange('run_accounting_books', { bookId: 'b1' }, client);
    expect(card?.title).toBe('Run the books: Bond Test Fund');
    expect(card?.items.map((item) => item.heading)).toEqual(['GAAP basis', 'TAX basis']);
    expect(card?.items[0].facts).toEqual(expect.arrayContaining([{ label: 'Locked through', value: '2026-11-30' }, { label: 'Events since that run', value: '2' }]));
    const result = await registry().executeTool('run_accounting_books', { bookId: 'b1', basis: 'gaap' }, client) as Record<string, any>;
    expect(called('requestBooksRun')[0].args).toEqual(['b1', 'GAAP']);
    expect(result).toMatchObject({ runId: 'run-1', bases: ['GAAP'] });
  });

  it('refuses a book the person cannot see or manage, a basis it does not keep, and a client whose engine is off', async () => {
    await expect(registry().reviewChange('run_accounting_books', { bookId: 'other' }, client)).rejects.toThrow(/no such book/);
    await expect(registry().reviewChange('run_accounting_books', { bookId: 'b1', basis: 'IFRS' }, client)).rejects.toThrow(/does not keep a IFRS basis/);
    store.books = (store.books as Array<Record<string, unknown>>).map((row) => ({ ...row, canManage: false }));
    await expect(registry().reviewChange('run_accounting_books', { bookId: 'b1' }, client)).rejects.toThrow(/accounting\.manage/);
    await expect(registry().executeTool('run_accounting_books', { bookId: 'b1' }, client)).rejects.toThrow(/accounting\.manage/);
    store.books = (store.books as Array<Record<string, unknown>>).map((row) => ({ ...row, canManage: true }));
    store.engineOff = 'The accounting engine is off for this client.';
    await expect(registry().reviewChange('run_accounting_books', { bookId: 'b1' }, client)).rejects.toThrow(/engine is off/);
    expect(called('requestBooksRun')).toHaveLength(0);
  });
});

describe('post_manual_journal', () => {
  const journal = {
    bookId: 'b1', date: '2026-12-15', description: 'Audit fee accrual',
    lines: [{ account: '6100', debit: 100, memo: 'FY26 audit' }, { account: '1000', credit: 100 }],
  };

  it('shows the lines with their debits and credits', async () => {
    const card = await registry().reviewChange('post_manual_journal', journal, client);
    expect(card?.title).toBe('Post a manual journal: Bond Test Fund');
    expect(card?.items[0].facts).toEqual(expect.arrayContaining([{ label: 'Debits', value: '100.00' }, { label: 'Credits', value: '100.00' }, { label: 'Currency', value: 'USD' }]));
    expect(card?.items[1].facts).toEqual([{ label: '6100 Audit fees', value: 'Debit 100.00 (FY26 audit)' }, { label: '1000 Cash', value: 'Credit 100.00' }]);
    expect(card?.warnings).toEqual([]);
    expect(called('postManualJournal')).toHaveLength(0);
  });

  it('is refused before the person is asked when the form would refuse it', async () => {
    const review = (change: Record<string, unknown>) => registry().reviewChange('post_manual_journal', { ...journal, ...change }, client);
    await expect(review({ lines: [{ account: '6100', debit: 100 }, { account: '1000', credit: 90 }] })).rejects.toThrow(/does not balance/);
    await expect(review({ lines: [{ account: '9999', debit: 100 }, { account: '1000', credit: 100 }] })).rejects.toThrow(/not in the chart/);
    await expect(review({ lines: [{ account: '6000', debit: 100 }, { account: '1000', credit: 100 }] })).rejects.toThrow(/heading/);
    await expect(review({ lines: [{ account: '1200', debit: 100 }, { account: '1000', credit: 100 }] })).rejects.toThrow(/control account/);
    await expect(review({ description: ' ' })).rejects.toThrow(/description/);
    await expect(review({ reversesOn: '2026-12-15' })).rejects.toThrow(/reversal day/);
    await expect(review({ basis: 'IFRS' })).rejects.toThrow(/does not keep a IFRS basis/);
    await expect(review({ bookId: 'other' })).rejects.toThrow(/no such book/);
    (store.desk as { desk: { books: Array<{ canManage: boolean }> } }).desk.books[0].canManage = false;
    await expect(review({})).rejects.toThrow(/accounting\.manage/);
  });

  it('warns of a locked day and of maker-checker', async () => {
    (store.desk as { desk: { settings: Array<Record<string, unknown>> } }).desk.settings[0] = { clientId: 'c1', approvalRequired: true, journalApprovalOver: 50, canChange: true };
    const card = await registry().reviewChange('post_manual_journal', { ...journal, date: '2026-11-28' }, client);
    expect(card?.warnings).toEqual([expect.stringMatching(/Maker-checker is on/), expect.stringMatching(/2026-11-28 is locked/)]);
  });

  it('posts through the shared function with the lines as the database takes them', async () => {
    const result = await registry().executeTool('post_manual_journal', { ...journal, basis: 'gaap', reversesOn: '2027-01-01' }, client) as Record<string, any>;
    expect(called('postManualJournal')[0].args[0]).toEqual({
      bookId: 'b1', date: '2026-12-15', description: 'Audit fee accrual',
      lines: [{ account: '6100', amount: 100, memo: 'FY26 audit' }, { account: '1000', amount: -100 }],
      options: { basis: 'GAAP', reversesOn: '2027-01-01' },
    });
    expect(result).toMatchObject({ booked: true });
    expect(result.headline).toMatch(/The next run posts it/);
  });

  it('says a journal kept for a second person is not booked', async () => {
    store.posted = { id: 'j1', key: 'MJ-1', status: 'PROPOSED', debits: 100, reversesOn: null, pendingId: 'pend-1' };
    const result = await registry().executeTool('post_manual_journal', journal, client) as Record<string, any>;
    expect(result.booked).toBe(false);
    expect(result.headline).toMatch(/waits for a second person/);
  });
});

describe('list_accounting_posting_choices', () => {
  it('lists the books, facilities and rolls, and the holdings only when a book or facility is named', async () => {
    const bare = await registry().executeTool('list_accounting_posting_choices', { asOf: '2026-12-15' }, client) as Record<string, any>;
    expect(bare).toMatchObject({ asOf: '2026-12-15', books: [{ bookId: 'b1' }], holdings: null });
    expect(called('loadHoldings')).toHaveLength(0);
    const narrowed = await registry().executeTool('list_accounting_posting_choices', { asOf: '2026-12-15', securityId: 's1' }, client) as Record<string, any>;
    expect(called('loadHoldings')[0].args).toEqual([{ bookId: null, securityIds: ['s1'] }, '2026-12-15']);
    expect(narrowed.holdings).toEqual([{ positionId: 'p1' }]);
  });
});
