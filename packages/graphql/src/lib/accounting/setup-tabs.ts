/**
 * The Setup item of the Accounting page: the chart of accounts the books post to, the posting rules
 * that turn each event into lines, and the policies (lot relief, amortization, trade recognition) each
 * basis runs on, as stories the assistant reads. The page draws these and publishes them; read_surface
 * builds the same tabs from the same read (accounting_setup). No React.
 * See docs/INVESTMENT_ACCOUNTING.md, "The ledger views".
 */

import { AccountResolver } from './posting';
import { POLICY_INFO, choiceLabel, policiesInForce, scopeOf } from './policy-info';
import { STATEMENT_LABELS, STATEMENT_OF } from './reports';
import type { Setup } from './run';
import type { Account } from './types';

/** The client's accounting engine as accounting_engine reads it (docs/CASH_POSTING.md). */
export interface EngineView {
  clientId: string;
  clientName: string | null;
  knowledge: string;
  canManage: boolean;
  on: boolean;
  /** False when nobody has set it: the engine is on, as it was before the setting existed. */
  everSet: boolean;
  cashWaitsForBankFrom: string | null;
  setAt: string | null;
  setBy: string | null;
  note: string | null;
  history: Array<{ on: boolean; cashWaitsForBankFrom: string | null; note: string; setAt: string; setBy: string | null }>;
  /** Books the engine keeps for the client (coverage not reporting only). */
  books: number;
  /** The client's own accounting schedules. The minute watch is a platform schedule and is not listed. */
  jobs: Array<{ code: string; name: string; jobType: string; active: boolean; cron: string; nextRunAt: string | null }>;
  queued: number;
  lastRun: string | null;
}

export interface AccountingSetupView {
  clientId: string;
  canManage: boolean;
  /** Null on a database without the engine setting: the engine is on. */
  engine?: EngineView | null;
  setup: Setup;
  /** Names of the books and positions policies are narrowed to, by id. */
  names: Record<string, string>;
  /** The books the client has in Accounting, for narrowing a policy. */
  books: Array<{ bookId: string; bookName: string }>;
}

export const SETUP_TAB_INFO = {
  accounts: {
    label: 'Chart of accounts',
    purpose: "The chart the books post to, in its own order: headings and the accounts under them, each account's type, the statement it reports on and its line on the fund's statements (the NAV chart line), whether it is a control account kept by position, and the roles the engine posts to it.",
    howToRead:
      'A heading groups the accounts under it and takes no postings; the trial balance adds them up under it. Statement line is the NAV chart line the account adds into on Accounting > Statements, the same lines the NAV statement and the administrator use; an account on no line is listed apart there, outside the totals. A control account is kept position by position, so its balance is the sum of the positions in it. The engine never posts to an account by number: each posting rule names a role, and the map sends the role to an account, for every basis unless a basis or book maps it elsewhere.',
  },
  rules: {
    label: 'Posting rules',
    purpose: 'How each kind of event becomes journal lines on each basis: for every event type, the debit and credit lines with the role, the account it maps to and the amount it takes.',
    howToRead:
      "Debit lines and credit lines of an event add to zero. A basis's own rules for an event type replace the shared ones. A cash basis takes no accruals, amortization or marks. Amount is which of the event's amounts the line takes: cost paid, proceeds, cost relieved, the gain, income, amortization, or the change in unrealized.",
  },
  engine: {
    label: 'Engine',
    purpose: "Whether the accounting engine keeps this client's books, and how cash posts. On, the books follow the data within a minute, run daily, and can be posted to, locked and closed; off, none of that runs for the client and nothing can post. From the day cash waits for the bank, a cash flow's cash goes to Cash awaiting bank and an approved cash rec pair moves it to Cash on the bank's date. With the history of who turned it on or off, when and why, and the client's accounting jobs.",
    howToRead:
      "On or off is as known at the Known date: the newest setting made by then. A client nobody has set is on. Off stops the minute watch and the daily run for the client and refuses a run, an event, a day lock, a close, a capital event, an administrator load, an owner allocation and a GL batch; figures already posted stay as they were. Cash waits for the bank from a day: a cash flow dated that day or later posts its cash to account 1010 Cash awaiting bank, by position, and stays there until a cash rec pair that takes it is approved. The pair posts on the bank transaction's date: Cash takes what the bank paid, Cash awaiting bank gives up what each cash flow expected, and the difference (bank less expected) goes to 5600 Bank and cash differences. A pair unmatched later is taken back out at the next run. Cash flows before the day post straight to Cash, as before. A Paused job is one of the client's accounting schedules that does nothing while the engine is off.",
  },
  policies: {
    label: 'Policies',
    purpose: 'The choices each basis makes: how a sale and a paydown relieve tax lots (FIFO, LIFO, highest or lowest cost, average, pro rata, specific lots, lowest tax), how discount and premium amortize, whether trades book on trade or settle date, and what a mark does (carry at value, write down only, or stay at cost, which is how a tax ledger differs); set for the client, a book or one position, from a day.',
    howToRead:
      'The narrowest setting in force wins: a position over its book over the client, then the latest From day; with nothing set, the default applies. A change applies at the next run of each book and restates open days only; locked days keep what was posted, and a difference is booked as a prior-day adjustment.',
  },
} as const;

export type SetupTabKey = keyof typeof SETUP_TAB_INFO;
export const SETUP_TAB_KEYS = Object.keys(SETUP_TAB_INFO) as SetupTabKey[];

export const AMOUNT_KEY_LABELS: Record<string, string> = {
  COST: 'Cost paid',
  PROCEEDS: 'Proceeds',
  COST_RELIEVED: 'Cost relieved',
  GAIN: 'Gain (loss)',
  INCOME: 'Income',
  UNREALIZED: 'Change in unrealized',
  UNREALIZED_REVERSAL: 'Unrealized reversed',
  AMORTIZATION: 'Amortization',
  AMORTIZATION_RELIEVED: 'Amortization relieved',
};

const TYPE_LABELS: Record<string, string> = { ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Net assets', INCOME: 'Income', EXPENSE: 'Expense' };

/** The chart in order: each account after its heading, with its depth. */
export function chartRows(accounts: readonly Account[]): Array<Account & { level: number }> {
  const codes = new Set(accounts.map((account) => account.code));
  const children = new Map<string, Account[]>();
  const roots: Account[] = [];
  for (const account of accounts) {
    if (account.parent && codes.has(account.parent)) children.set(account.parent, [...(children.get(account.parent) || []), account]);
    else roots.push(account);
  }
  const out: Array<Account & { level: number }> = [];
  const walk = (account: Account, level: number) => {
    out.push({ ...account, level });
    for (const child of (children.get(account.code) || []).sort((a, b) => a.code.localeCompare(b.code))) walk(child, level + 1);
  };
  for (const root of roots.sort((a, b) => a.code.localeCompare(b.code))) walk(root, 0);
  return out;
}

/** Every Setup tab's published entry, or every tab with data null while it loads. */
export function setupTabs(view: AccountingSetupView | null) {
  if (!view) {
    return Object.fromEntries(SETUP_TAB_KEYS.map((key) => [key, { ...SETUP_TAB_INFO[key], data: null }])) as Record<SetupTabKey, { label: string; purpose: string; howToRead: string; data: null }>;
  }
  const { setup } = view;
  const roleLabel = new Map(setup.roles.map((role) => [role.code, role.label]));
  const bases = setup.bases.filter((basis) => basis.engineReady);
  const named = (id: string | null) => (id ? view.names[id] || id : null);

  // Which roles post to each account, on every basis unless a row says one basis or one book.
  const rolesOf = new Map<string, Array<{ role: string; label: string; basis: string | null; book: string | null }>>();
  for (const row of setup.accountMap) {
    rolesOf.set(row.account, [...(rolesOf.get(row.account) || []), { role: row.role, label: roleLabel.get(row.role) || row.role, basis: row.basis, book: named(row.bookId) }]);
  }
  const resolver = new AccountResolver(setup.accountMap, setup.accounts);
  const unmapped = setup.roles.filter((role) => !bases.some((basis) => resolver.account(role.code, basis.code, ''))).map((role) => role.label);
  const rows = chartRows(setup.accounts);
  const chartLine = new Map((setup.statementLines || []).map((line) => [line.code, line.name]));
  const lineLabel = (code: string | null | undefined) => (code ? `${chartLine.get(code) || code} (${code})` : null);
  const accounts = {
    accounts: rows.map((account) => ({
      account: account.code,
      name: account.name,
      level: account.level,
      heading: Boolean(account.isHeader),
      type: TYPE_LABELS[account.type] || account.type,
      statement: STATEMENT_LABELS[STATEMENT_OF[account.type]] || null,
      /** The NAV chart line the account reports on in the fund's statements; null on a heading or an account on no line. */
      statementLine: account.isHeader ? null : lineLabel(account.statementLine),
      control: account.isControl,
      roles: (rolesOf.get(account.code) || []).map((item) => `${item.label}${item.basis ? ` (${item.basis})` : ''}${item.book ? ` for ${item.book}` : ''}`),
    })),
    counts: {
      accounts: rows.filter((row) => !row.isHeader).length,
      headings: rows.filter((row) => row.isHeader).length,
      chartLines: chartLine.size,
      onNoStatementLine: chartLine.size ? rows.filter((row) => !row.isHeader && !row.statementLine).length : 0,
      control: rows.filter((row) => row.isControl).length,
    },
    rolesNotMapped: unmapped,
  };

  const eventLabel = new Map(setup.eventTypes.map((type) => [type.code, type]));
  const rulesFor = (eventType: string, basis: string) => {
    const own = setup.rules.filter((rule) => rule.eventType === eventType && rule.basis === basis);
    return (own.length ? own : setup.rules.filter((rule) => rule.eventType === eventType && rule.basis == null)).sort((a, b) => a.lineNo - b.lineNo);
  };
  const ruleData = {
    bases: bases.map((basis) => basis.code),
    eventTypes: setup.eventTypes
      .filter((type) => setup.rules.some((rule) => rule.eventType === type.code))
      .map((type) => ({
        eventType: type.code,
        label: eventLabel.get(type.code)?.label || type.code,
        effect: type.effect,
        cashFlowTypes: type.cashflowTypes,
        byBasis: bases.map((basis) => ({
          basis: basis.code,
          own: setup.rules.some((rule) => rule.eventType === type.code && rule.basis === basis.code),
          lines: rulesFor(type.code, basis.code).map((rule) => {
            const account = resolver.account(rule.role, basis.code, '');
            return {
              line: rule.lineNo, side: rule.side === 'DEBIT' ? 'Debit' : 'Credit', role: roleLabel.get(rule.role) || rule.role, roleCode: rule.role,
              account: account?.code || null, accountName: account?.name || null, amount: AMOUNT_KEY_LABELS[rule.amountKey] || rule.amountKey, cause: rule.cause,
            };
          }),
        })),
      })),
  };

  const policies = {
    canManage: view.canManage,
    byBasis: setup.bases.map((basis) => ({
      basis: basis.code,
      label: basis.label,
      kept: basis.engineReady,
      inForce: policiesInForce(setup.policies, basis, { bookId: null, positionId: null, date: '9999-12-31' }).map((item) => ({
        key: item.key, policy: item.policy, choice: item.choice, value: item.value, description: item.description, setFor: item.scope, from: item.validFrom, applies: item.applies,
      })),
    })),
    settings: setup.policies.map((row) => ({
      basis: row.basis,
      policy: POLICY_INFO.find((item) => item.key === row.key)?.label || row.key,
      key: row.key,
      choice: choiceLabel(row.key, row.value),
      value: row.value,
      setFor: scopeOf(row),
      book: named(row.bookId),
      bookId: row.bookId,
      position: named(row.positionId),
      positionId: row.positionId,
      from: row.validFrom,
      setAt: (row as { setAt?: string }).setAt || null,
    })),
    choices: POLICY_INFO.map((item) => ({
      key: item.key,
      policy: item.label,
      description: item.description,
      default: item.info[item.default]?.label || item.default,
      choices: item.choices.map((value) => ({ value, label: item.info[value]?.label || value, description: item.info[value]?.description || '' })),
    })),
    books: view.books,
  };

  return {
    accounts: { ...SETUP_TAB_INFO.accounts, data: accounts },
    rules: { ...SETUP_TAB_INFO.rules, data: ruleData },
    engine: { ...SETUP_TAB_INFO.engine, data: engineStory(view.engine ?? null, view.canManage) },
    policies: { ...SETUP_TAB_INFO.policies, data: policies },
  };
}

/** What the engine does for a client, each with whether it runs now. */
const ENGINE_WORK = [
  { work: 'The watch', what: 'Runs a book within a minute of a change to its positions, cash flows, securities, facilities or cash rec pairs.' },
  { work: 'Daily and requested runs', what: "Records each book's events and works out its accruals, amortization, marks and postings." },
  { work: 'Postings', what: 'Manual journals, workflow bookings, capital events, administrator loads and owner allocations.' },
  { work: 'Locks and closes', what: 'Locking days, and submitting, closing or reopening a month.' },
  { work: 'GL feed', what: 'Building a batch for the general ledger.' },
] as const;

/** The Engine tab's story: on or off, how cash posts, what runs, the history. Pure. */
export function engineStory(engine: EngineView | null, canManage: boolean) {
  const on = engine?.on ?? true;
  const from = on ? engine?.cashWaitsForBankFrom || null : null;
  return {
    on,
    state: on ? 'On' : 'Off',
    client: engine?.clientName || null,
    since: engine?.setAt || null,
    setBy: engine?.setBy || null,
    note: engine?.note || null,
    everSet: engine?.everSet ?? false,
    canManage: engine?.canManage ?? canManage,
    summary: on
      ? `The engine keeps ${engine ? `${engine.books} book${engine.books === 1 ? '' : 's'}` : 'the books'} for ${engine?.clientName || 'this client'}.${engine?.everSet ? '' : ' Nobody has set it, so it is on.'}`
      : `The engine is off for ${engine?.clientName || 'this client'}${engine?.setAt ? ` since ${engine.setAt.slice(0, 10)}` : ''}: its books are not run and nothing posts. Figures already posted are shown as they were.`,
    cash: {
      waitsForBank: Boolean(from),
      from,
      posting: from
        ? `Cash flows dated ${from} or later post their cash to 1010 Cash awaiting bank; an approved cash rec pair moves it to 1000 Cash on the bank's date, and any difference to 5600 Bank and cash differences.`
        : on
          ? 'Cash posts to 1000 Cash on the cash flow, as before; an approved cash rec pair posts nothing.'
          : 'Nothing posts while the engine is off.',
    },
    work: ENGINE_WORK.map((item) => ({ ...item, state: on ? 'Running' : 'Stopped' })),
    jobs: (engine?.jobs || []).map((job) => ({
      name: job.name, jobType: job.jobType, schedule: job.cron,
      state: !job.active ? 'Turned off' : on ? 'Runs' : 'Paused',
      next: job.active && on ? job.nextRunAt : null,
    })),
    queued: engine?.queued ?? 0,
    lastRun: engine?.lastRun || null,
    history: (engine?.history || []).map((row) => ({
      state: row.on ? 'On' : 'Off', cashWaitsForBankFrom: row.on ? row.cashWaitsForBankFrom : null, note: row.note, setAt: row.setAt, setBy: row.setBy,
    })),
  };
}

/** The line every Accounting screen shows while the engine is off; null while it is on. */
export function engineOffBanner(engine: EngineView | null | undefined): string | null {
  if (!engine || engine.on) return null;
  const when = engine.setAt ? ` on ${engine.setAt.slice(0, 10)}` : '';
  const who = engine.setBy ? ` by ${engine.setBy}` : '';
  return `The accounting engine is off for ${engine.clientName || 'this client'} (turned off${when}${who}${engine.note ? `: ${engine.note}` : ''}). Books are not run and nothing can be posted, locked or closed. The figures shown are as they were last kept.`;
}
