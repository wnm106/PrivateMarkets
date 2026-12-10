/**
 * The ledger as rows a report can print (docs/FUND_ACCOUNTING.md, section 11; docs/REPORT_BUILDER.md).
 * Each reader turns the story a book's tab already tells into rows with named fields, so a report,
 * an Excel pack and the screen draw one calculation. A report query names one with `reader`.
 */
import type { accountingTabs } from './tabs';
import { STATEMENT_KEYS, STATEMENT_TITLES, type Statement, type StatementKey } from './statements';

type Tabs = ReturnType<typeof accountingTabs>;
export type ReaderRow = Record<string, string | number | boolean | null>;
export interface AccountingReader {
  label: string;
  describe: string;
  /** The fields of each row, in order, with the name a heading shows. */
  fields: Array<{ code: string; name: string }>;
  rows: (tabs: Tabs) => ReaderRow[];
}

const f = (code: string, name: string) => ({ code, name });
const statementReader = (key: StatementKey): AccountingReader => ({
  label: STATEMENT_TITLES[key],
  describe: `The rows of the ${STATEMENT_TITLES[key].toLowerCase()} as the Statements tab lays them out, for the report's period.`,
  fields: [f('LINE', 'Line'), f('KIND', 'Kind'), f('LEVEL', 'Level'), f('ACCOUNT', 'Account'), f('AMOUNT', 'Amount'), f('AMOUNT_2', 'Second amount'), f('AMOUNT_3', 'Third amount'), f('AMOUNT_4', 'Fourth amount')],
  rows: (tabs) => {
    const statement = (tabs.statements.data as { statements?: Record<StatementKey, Statement> } | null)?.statements?.[key];
    return (statement?.rows || []).map((row) => ({
      LINE: row.label, KIND: row.kind, LEVEL: row.level, ACCOUNT: row.account || null,
      AMOUNT: row.amounts[0] ?? null, AMOUNT_2: row.amounts[1] ?? null, AMOUNT_3: row.amounts[2] ?? null, AMOUNT_4: row.amounts[3] ?? null,
    }));
  },
});

const consolidatedReader = (part: 'position' | 'result', label: string, describe: string): AccountingReader => ({
  label, describe,
  fields: [f('ACCOUNT', 'Account'), f('ACCOUNT_NAME', 'Account name'), f('ACCOUNT_TYPE', 'Type'), f('FUND_OWN', "The fund's own"), f('OTHER_ENTITIES', 'Other entities'), f('ELIMINATIONS', 'Eliminations'), f('CONSOLIDATED', 'Consolidated')],
  rows: (tabs) => {
    const story = tabs.fund.data?.consolidated;
    if (!story) return [];
    const fund = story.members.find((member) => member.isThisFund)?.id || '';
    return story[part].map((row) => {
      const own = row.amounts[fund] || 0;
      const all = Object.values(row.amounts).reduce((sum, amount) => sum + amount, 0);
      return { ACCOUNT: row.account, ACCOUNT_NAME: row.name, ACCOUNT_TYPE: row.type, FUND_OWN: own, OTHER_ENTITIES: Math.round((all - own) * 100) / 100, ELIMINATIONS: row.eliminations, CONSOLIDATED: row.consolidated };
    });
  },
});

export const ACCOUNTING_READERS: Record<string, AccountingReader> = {
  'accounting.trialBalance': {
    label: 'Trial balance',
    describe: 'Every account of the book with its opening balance, debits, credits and closing balance for the period. Debits are positive.',
    fields: [f('ACCOUNT', 'Account'), f('ACCOUNT_NAME', 'Account name'), f('ACCOUNT_TYPE', 'Type'), f('LEVEL', 'Level'), f('HEADING', 'Heading'), f('OPENING', 'Opening'), f('DEBIT', 'Debit'), f('CREDIT', 'Credit'), f('CLOSING', 'Closing')],
    rows: (tabs) => (tabs.ledger.data?.trialBalance?.accounts || []).map((row) => ({
      ACCOUNT: row.account, ACCOUNT_NAME: row.name, ACCOUNT_TYPE: row.type, LEVEL: row.level, HEADING: row.heading, OPENING: row.opening, DEBIT: row.debit, CREDIT: row.credit, CLOSING: row.closing,
    })),
  },
  ...Object.fromEntries(STATEMENT_KEYS.map((key) => [`accounting.${key}`, statementReader(key)])),
  'accounting.capitalAccounts': {
    label: 'Capital accounts',
    describe: "Each owner's capital account for the period: opening, contributions, distributions, its share of the result, the fee and carry it bears, transfers and closing, with commitment and unfunded.",
    fields: [f('OWNER', 'Owner'), f('INTEREST', 'Interest'), f('CLASS', 'Class'), f('COMMITMENT', 'Commitment'), f('UNFUNDED', 'Unfunded'), f('OPENING', 'Opening'), f('CONTRIBUTIONS', 'Contributions'), f('DISTRIBUTIONS', 'Distributions'), f('RESULT', 'Net result'), f('MANAGEMENT_FEE', 'Management fee'), f('CARRY', 'Carried interest'), f('TRANSFERS', 'Transfers'), f('CLOSING', 'Closing'), f('UNITS', 'Units'), f('NAV_PER_UNIT', 'Value of a unit')],
    rows: (tabs) => (tabs.fund.data?.capitalAccounts?.accounts || []).map((row) => ({
      OWNER: row.owner, INTEREST: row.code, CLASS: row.className, COMMITMENT: row.commitment, UNFUNDED: row.unfunded,
      OPENING: row.period.opening, CONTRIBUTIONS: row.period.contributions, DISTRIBUTIONS: row.period.distributions, RESULT: row.period.result,
      MANAGEMENT_FEE: row.period.fee, CARRY: row.period.carry, TRANSFERS: row.period.transfers, CLOSING: row.period.closing, UNITS: row.units, NAV_PER_UNIT: row.navPerUnit,
    })),
  },
  'accounting.consolidatedPosition': consolidatedReader('position', 'Consolidated assets and liabilities', 'The fund and the entities it controls added up account by account at the end day, with eliminations. Debits are positive.'),
  'accounting.consolidatedResult': consolidatedReader('result', 'Consolidated result', 'Income (positive) and expense (negative) of the fund and the entities it controls for the period, with eliminations.'),
};

export const isAccountingReader = (name: string | null | undefined): boolean => Boolean(name && Object.prototype.hasOwnProperty.call(ACCOUNTING_READERS, name));

/** The first day of the period a reader query reads: its own `from`, the report's, or the first of the end day's month. */
export function readerPeriodStart(asOf: string, from: unknown): string {
  return typeof from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(from) && from <= asOf ? from : `${asOf.slice(0, 8)}01`;
}

/** The fields a query has: a reader's own, or the ones it selects along the tree. */
export function queryFields(query: { reader?: string; select?: string[] } | null | undefined): string[] {
  if (!query) return [];
  return query.reader && isAccountingReader(query.reader) ? ACCOUNTING_READERS[query.reader].fields.map((field) => field.code) : query.select ?? [];
}
