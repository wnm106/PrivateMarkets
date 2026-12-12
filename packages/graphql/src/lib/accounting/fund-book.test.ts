import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FUND_BOOK_ACCOUNTS, fundBookSetting, fundBookStory, parseAdminLedgerCsv, parseAdminTrialBalanceCsv, trialBalanceJournal, type AdminBookRead } from './fund-book';
import { computeRun, type RunInputs, type Setup } from './run';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES, STANDARD_ROLES } from './standard-setup';

const part = (code: string) => (code === '1000' ? 'CASH' : FUND_BOOK_ACCOUNTS.find((row) => row.code === code)?.part || 'INVESTMENTS');
const fedParts: AdminBookRead['parts'] = [
  { part: 'INVESTMENTS', keptBy: 'OURS', startsOn: null },
  ...(['CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY'] as const).map((key) => ({ part: key, keptBy: 'ADMINISTRATOR' as const, startsOn: '2026-01-01' })),
];
const account = (code: string, adminBalance: number): AdminBookRead['accounts'][number] => {
  const info = [...STANDARD_ACCOUNTS, ...FUND_BOOK_ACCOUNTS].find((row) => row.code === code)!;
  const fundPart = part(code);
  return { account: code, name: info.name, type: info.type, part: fundPart, keptBy: fundPart === 'INVESTMENTS' ? 'OURS' : 'ADMINISTRATOR', adminBalance, adminLines: 1 };
};
// The administrator: 1,000,000 called, 900,000 lent, 12,000 interest accrued of which 4,000 received, 5,000 fee accrued, a 7,000 mark.
const read: AdminBookRead = {
  to: '2026-11-30', canManage: true, clearingAccount: '1195', parts: fedParts,
  accounts: [account('1000', 104_000), account('1100', 8_000), account('1195', 0), account('1200', 900_000), account('1300', 7_000), account('2300', -5_000), account('3100', -1_000_000), account('4000', -12_000), account('4600', -7_000), account('5200', 5_000)],
  entryCount: 5, entries: [{ ref: 'JE-3', date: '2026-11-20', description: 'Interest received', version: 1, postedDebits: 4_000, recordedAt: '2026-12-01T10:00:00Z', lines: [{ adminAccount: 'Cash', account: '1000', part: 'CASH', keptBy: 'ADMINISTRATOR', amount: 4_000, posted: true }, { adminAccount: 'Int rec', account: '1100', part: 'INVESTMENTS', keptBy: 'OURS', amount: -4_000, posted: false }] }],
  loads: [], accountMap: [{ adminAccount: 'Cash', account: '1000', thisBookOnly: false }],
};

describe('the fund book', () => {
  it('names the setting the parts make', () => {
    expect(fundBookSetting(fedParts)).toBe('ADMINISTRATOR_FED');
    expect(fundBookSetting([{ part: 'INVESTMENTS', keptBy: 'OURS' }, { part: 'CASH', keptBy: 'OURS' }, { part: 'CAPITAL', keptBy: 'OFF' }, { part: 'FEES', keptBy: 'OFF' }, { part: 'ALLOCATION', keptBy: 'OFF' }, { part: 'CARRY', keptBy: 'OFF' }])).toBe('INVESTMENT_ONLY');
    expect(fundBookSetting(fedParts.map((row) => (row.part === 'FEES' ? { ...row, keptBy: 'OURS' as const } : row)))).toBeNull();
  });

  it('ties when our investment book agrees with the administrator', () => {
    // Ours: the same investments, the fund accounts as posted, and clearing at nothing.
    const story = fundBookStory(read, [{ account: '1000', balance: 104_000 }, { account: '1100', balance: 8_000 }, { account: '1200', balance: 900_000 }, { account: '1300', balance: 7_000 }, { account: '2300', balance: -5_000 }, { account: '3100', balance: -1_000_000 }])!;
    expect(story.settingLabel).toBe('Administrator-fed fund book');
    expect(story.proof).toMatchObject({ investmentBook: 915_000, fundAccounts: 99_000, clearing: 0, ourNav: 1_014_000, administratorNav: 1_014_000, difference: 0, ties: true, breaks: [], notPosted: [], unexplained: 0 });
    expect(story.entries[0].lines.map((line) => line.treatment)).toEqual(['Posted to our books', 'Kept beside ours']);
  });

  it('puts the whole difference on the accounts kept here and on clearing', () => {
    // We accrued 500 more interest, marked 2,000 lower, and have not booked the 4,000 receipt: it sits in clearing.
    const story = fundBookStory(read, [{ account: '1000', balance: 104_000 }, { account: '1100', balance: 12_500 }, { account: '1195', balance: -4_000 }, { account: '1200', balance: 900_000 }, { account: '1300', balance: 5_000 }, { account: '2300', balance: -5_000 }, { account: '3100', balance: -1_000_000 }])!;
    const proof = story.proof!;
    expect(proof.ourNav).toBe(1_012_500);
    expect(proof.difference).toBe(1_500);
    expect(proof.breaks.map((row) => [row.account, row.difference])).toEqual([['1100', -4_500], ['1195', 4_000], ['1300', 2_000]]);
    expect(proof.breaks.reduce((total, row) => total + row.difference, 0)).toBe(proof.difference);
    expect(proof.unexplained).toBe(0);
    expect(proof.ties).toBe(false);
  });

  it('says to run the books while a loaded journal is not posted', () => {
    const story = fundBookStory(read, [{ account: '1100', balance: 8_000 }, { account: '1200', balance: 900_000 }, { account: '1300', balance: 7_000 }])!;
    expect(story.proof!.notPosted.map((row) => row.account)).toEqual(['1000', '2300']);
    expect(story.proof!.status).toMatch(/^Run the books/);
    expect(story.proof!.unexplained).toBe(0);
  });

  it('shows no proof on an investment-only book with nothing loaded', () => {
    const story = fundBookStory({ ...read, entryCount: 0, entries: [], parts: fedParts.map((row) => (row.part === 'INVESTMENTS' || row.part === 'CASH' ? { ...row, keptBy: 'OURS' as const } : { ...row, keptBy: 'OFF' as const })) }, [])!;
    expect(story.proof).toBeNull();
    expect(story.setting).toBe('INVESTMENT_ONLY');
    expect(fundBookStory(null, [])).toBeNull();
  });

  it('carries the same fund accounts as the seed', () => {
    const seed = readFileSync(resolve(__dirname, '../../../../../supabase/seed/accounting_standard.sql'), 'utf8');
    const block = seed.slice(seed.indexOf("is_header, fund_part) VALUES"));
    for (const row of FUND_BOOK_ACCOUNTS) {
      expect(block, row.code).toContain(`(NULL, '${row.code}', '${row.name.replace(/'/g, "''")}', '${row.type}', '${row.parent}', FALSE, ${row.isHeader ? 'TRUE' : 'FALSE'}, '${row.part}')`);
    }
    const codes = new Map([...STANDARD_ACCOUNTS, ...FUND_BOOK_ACCOUNTS].map((row) => [row.code, row]));
    expect(codes.size).toBe(STANDARD_ACCOUNTS.length + FUND_BOOK_ACCOUNTS.length);
    for (const row of FUND_BOOK_ACCOUNTS) expect(codes.get(row.parent!)?.isHeader, row.code).toBe(true);
  });
});

describe('reading an administrator ledger file', () => {
  it('groups rows into journals by reference, with debit less credit', () => {
    const file = 'Journal ID,Posting Date,Account,Account Name,Debit,Credit,Description\r\nJE-1,2026-11-03,1010,"Cash, operating","1,000,000.00",,Capital call 1\r\nJE-1,2026-11-03,3010,Partners capital,,"1,000,000.00",Capital call 1\r\nJE-2,11/20/2026,6100,Mgmt fee,5000,0,Fee\r\nJE-2,11/20/2026,2100,Fee payable,0,5000,Fee\r\n\r\n';
    const parsed = parseAdminLedgerCsv(file);
    expect(parsed.problems).toEqual([]);
    expect(parsed.lines).toBe(4);
    expect(parsed.entries).toEqual([
      { ref: 'JE-1', date: '2026-11-03', description: 'Capital call 1', lines: [{ account: '1010 Cash, operating', amount: 1_000_000 }, { account: '3010 Partners capital', amount: -1_000_000 }] },
      { ref: 'JE-2', date: '2026-11-20', description: 'Fee', lines: [{ account: '6100 Mgmt fee', amount: 5_000 }, { account: '2100 Fee payable', amount: -5_000 }] },
    ]);
  });

  it('takes one signed amount column, brackets as negatives, and a day as the journal when there is no reference', () => {
    const parsed = parseAdminLedgerCsv('Date,Account,Amount\n2026-11-30,Cash,250.10\n2026-11-30,Interest income,(250.10)\n');
    expect(parsed.entries).toEqual([{ ref: '2026-11-30', date: '2026-11-30', description: '', lines: [{ account: 'Cash', amount: 250.1 }, { account: 'Interest income', amount: -250.1 }] }]);
  });

  it('says what stops it', () => {
    expect(parseAdminLedgerCsv('Account,Balance\nCash,1\n').problems).toEqual(['No date column was found. Name one Date or Posting date.', 'No amounts were found. The file needs Debit and Credit columns, or one Amount column.']);
    expect(parseAdminLedgerCsv('Date,Account,Amount\nNov 3,Cash,1\n2026-11-03,,1\n2026-11-03,Cash,abc\n').problems).toHaveLength(3);
    expect(parseAdminLedgerCsv('Ref,Date,Account,Amount\nA,2026-11-03,Cash,1\nA,2026-11-04,Capital,-1\n').problems[0]).toMatch(/has rows on 2026-11-03 and 2026-11-04/);
  });
});

describe('the engine on an administrator-fed book', () => {
  // What accounting_set_fund_book and accounting_load_admin_entries leave for the run: the book's cash role
  // on the clearing account, and the administrator's receipt as a journal whose other side is clearing.
  const setup: Setup = {
    bases: STANDARD_BASES, eventTypes: STANDARD_EVENT_TYPES, rules: STANDARD_POSTING_RULES, policies: [],
    accounts: [...STANDARD_ACCOUNTS, ...FUND_BOOK_ACCOUNTS.map((row) => ({ ...row, isControl: false }))],
    accountMap: [...STANDARD_ACCOUNT_MAP, { basis: null, bookId: null, role: 'ADMIN_CLEARING', account: '1195' }, { basis: null, bookId: 'B1', role: 'CASH', account: '1195' }],
    roles: [...STANDARD_ROLES, 'ADMIN_CLEARING'].map((code) => ({ code, label: code })),
  };
  const inputs: RunInputs = {
    clientId: 'C1', bookId: 'B1', basis: 'CASH', lockedThrough: null, setup, posted: [],
    coverage: [{ basis: 'CASH', positionId: null, mode: 'SHADOW', startsOn: '2026-01-01' }],
    events: [
      { id: 'buy', typeCode: 'BUY', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-02-01', settleDate: '2026-02-01', amount: 900_000, face: 900_000, currency: 'USD', source: { kind: 'CASH_FLOW', id: 'cf1', label: 'Purchase' } },
      { id: 'int', typeCode: 'INTEREST', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-03-01', settleDate: '2026-03-01', amount: 4_000, face: null, currency: 'USD', source: { kind: 'CASH_FLOW', id: 'cf2', label: 'Interest received' } },
      { id: 'adm:JE-1', typeCode: 'MANUAL', bookId: 'B1', positionId: null as unknown as string, effectiveDate: '2026-01-15', settleDate: '2026-01-15', amount: 1_000_000, face: null, currency: 'USD',
        lines: [{ role: '1000', amount: 1_000_000 }, { role: '3100', amount: -1_000_000 }], source: { kind: 'ADMIN_ENTRY', id: 'JE-1', label: 'Administrator: Capital call 1' } },
      { id: 'adm:JE-2', typeCode: 'MANUAL', bookId: 'B1', positionId: null as unknown as string, effectiveDate: '2026-02-01', settleDate: '2026-02-01', amount: 900_000, face: null, currency: 'USD',
        lines: [{ role: '1000', amount: -900_000 }, { role: 'ADMIN_CLEARING', amount: 900_000 }], source: { kind: 'ADMIN_ENTRY', id: 'JE-2', label: 'Administrator: Loan funded' } },
      { id: 'adm:JE-3', typeCode: 'MANUAL', bookId: 'B1', positionId: null as unknown as string, effectiveDate: '2026-03-01', settleDate: '2026-03-01', amount: 4_000, face: null, currency: 'USD',
        lines: [{ role: '1000', amount: 4_000 }, { role: 'ADMIN_CLEARING', amount: -4_000 }], source: { kind: 'ADMIN_ENTRY', id: 'JE-3', label: 'Administrator: Interest received' } },
    ],
  };

  it('counts cash once and clears each receipt the administrator and we both booked', () => {
    const run = computeRun(inputs);
    expect(run.flags.filter((flag) => String(flag.eventId).startsWith('adm:'))).toEqual([]);
    const balance = new Map<string, number>();
    for (const entry of run.entries) for (const line of entry.lines) balance.set(line.account, Math.round(((balance.get(line.account) || 0) + line.amount) * 100) / 100);
    // Cash is only what the administrator booked; our purchase and receipt went through clearing, which is back at nothing.
    expect(balance.get('1000')).toBe(104_000);
    expect(balance.get('1195') || 0).toBe(0);
    expect(balance.get('1200')).toBe(900_000);
    expect(balance.get('3100')).toBe(-1_000_000);
    expect([...balance.values()].reduce((total, value) => total + value, 0)).toBe(0);
  });

  it('leaves a receipt the administrator has not booked in clearing, by name', () => {
    const run = computeRun({ ...inputs, events: inputs.events.filter((event) => event.id !== 'adm:JE-3') });
    const clearing = run.entries.flatMap((entry) => entry.lines).filter((line) => line.account === '1195').reduce((total, line) => total + line.amount, 0);
    expect(clearing).toBe(4_000);
  });
});

describe('an administrator trial balance', () => {
  const csv = ['Account,Account Name,Debit,Credit', '1000,Cash,"1,250,000.00",', '1400,Investments at cost,"8,000,000.00",', '2100,Accrued expenses,,"50,000.00"', '3000,Partners capital,,"9,000,000.00"', '4000,Interest income,,"260,000.00"', '5300,Professional fees,"60,000.00",', 'Total,,"9,310,000.00","9,310,000.00"'].join('\n');
  it('reads balances by account and leaves the total row out', () => {
    const parsed = parseAdminTrialBalanceCsv(csv);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows).toHaveLength(6);
    expect(parsed.rows[0]).toEqual({ account: '1000 Cash', balance: 1_250_000 });
    expect(parsed.rows[2]).toEqual({ account: '2100 Accrued expenses', balance: -50_000 });
    expect(parsed.total).toBe(0);
  });
  it('reads one signed Balance column, and refuses a trial balance that does not add to zero', () => {
    expect(parseAdminTrialBalanceCsv('Account,Ending Balance\nCash,100\nCapital,(100)').rows).toEqual([{ account: 'Cash', balance: 100 }, { account: 'Capital', balance: -100 }]);
    expect(parseAdminTrialBalanceCsv('Account,Balance\nCash,100\nCapital,-90').problems[0]).toMatch(/does not add to zero.*10\.00/);
    expect(parseAdminTrialBalanceCsv('Date,Memo\n2026-01-01,x').problems).toHaveLength(2);
  });
  it('turns the trial balance into the movement since what was loaded', () => {
    const rows = parseAdminTrialBalanceCsv(csv).rows;
    const first = trialBalanceJournal(rows, [], '2026-11-30');
    expect(first.entry).toMatchObject({ ref: 'TB 2026-11-30', date: '2026-11-30' });
    expect(first.entry!.lines).toHaveLength(6);
    expect(first.entry!.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);
    const loaded = [{ adminAccount: '1000 Cash', balance: 1_000_000 }, { adminAccount: '1400 Investments at cost', balance: 8_000_000 }, { adminAccount: '3000 Partners capital', balance: -9_000_000 }, { adminAccount: '1450 Prepaid', balance: 12_000 }, { adminAccount: '2100 Accrued expenses', balance: -12_000 }];
    const next = trialBalanceJournal(rows, loaded, '2026-12-31');
    expect(next.entry!.lines).toEqual([{ account: '1000 Cash', amount: 250_000 }, { account: '2100 Accrued expenses', amount: -38_000 }, { account: '4000 Interest income', amount: -260_000 }, { account: '5300 Professional fees', amount: 60_000 }, { account: '1450 Prepaid', amount: -12_000 }]);
    expect(next.absent).toEqual(['1450 Prepaid']);
    expect(next.entry!.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);
    expect(trialBalanceJournal(rows, rows.map((row) => ({ adminAccount: row.account, balance: row.balance })), '2026-12-31').entry).toBeNull();
  });
});
