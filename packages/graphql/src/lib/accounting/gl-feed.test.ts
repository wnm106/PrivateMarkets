import { describe, expect, it } from 'vitest';
import { glBatchCsv, glBatchFileName, glFeedStory, parseExternalChartCsv, type GlFeedRead } from './gl-feed';

const wait = (account: string, lines: number, amount: number, unmappedLines = 0) => ({ account, name: `Account ${account}`, lines, amount, unmappedLines, theirAccount: unmappedLines ? null : `X${account}`, firstDay: '2026-11-03', lastDay: '2026-11-28' });
const batch = (id: string, to: string, status: GlFeedRead['batches'][number]['status']) => ({ id, ledgerId: 'L1', key: `ERP:LE-100:GAAP:${to.replace(/-/g, '')}:${id}`, from: null, to, grain: 'SUMMARY', entity: 'LE-100', lines: 12, debits: 5000, status, note: null, statusAt: null, builtAt: `${to}T10:00:00Z`, builtByName: 'Dana Okafor' });
const read = (more: Partial<GlFeedRead> = {}, ledger: Partial<GlFeedRead['ledgers'][number]> = {}): GlFeedRead => ({
  canManage: true, lockedThrough: '2026-11-30',
  ledgers: [{ id: 'L1', code: 'ERP', name: 'Client ERP', grain: 'SUMMARY', chartAccounts: 420, entity: 'LE-100', sentThrough: '2026-10-31',
    waiting: [wait('1000', 14, 2500), wait('4000', 9, -2500)],
    mappings: [{ account: '4000', theirAccount: '40000', validFrom: '1900-01-01', everyBook: true, setAt: '2026-10-01T00:00:00Z' }, { account: '4000', theirAccount: '40500', validFrom: '2026-11-01', everyBook: true, setAt: '2026-11-02T00:00:00Z' }, { account: '1000', theirAccount: '10100', validFrom: '1900-01-01', everyBook: true, setAt: '2026-10-01T00:00:00Z' }],
    ...ledger }],
  batches: [batch('b2', '2026-10-31', 'SENT'), batch('b1', '2026-09-30', 'ACKNOWLEDGED')],
  ...more,
});

describe('glFeedStory', () => {
  it('says a batch can be built when the days are locked, the entity is set and every account maps', () => {
    const story = glFeedStory(read())!;
    expect(story.ledgers[0]).toMatchObject({ canBuild: true, blockers: [], waitingLines: 23, unmapped: 0, buildThrough: '2026-11-30', waitingFrom: '2026-11-03', grainLabel: 'Summed by account and day' });
    expect(story.ledgers[0].mappings).toEqual([expect.objectContaining({ account: '1000', theirAccount: '10100' }), expect.objectContaining({ account: '4000', theirAccount: '40500' })]);
    expect(story.totals).toEqual({ ledgers: 1, waitingLines: 23, unmapped: 0, notSent: 0, notAcknowledged: 1 });
  });
  it('lists what stands in the way', () => {
    const story = glFeedStory(read({ lockedThrough: null }, { entity: null, waiting: [wait('1000', 14, 2500), wait('4000', 9, -2500, 9)] }))!;
    expect(story.ledgers[0].canBuild).toBe(false);
    expect(story.ledgers[0].blockers).toEqual(["Set this book's entity code in Client ERP.", 'Lock a day of the book: a batch carries locked days only.', '1 account has no mapping: 4000.']);
    expect(glFeedStory(read({}, { waiting: [] }))!.ledgers[0]).toMatchObject({ canBuild: false, upToDate: true });
    expect(glFeedStory(read({ canManage: false }))!.ledgers[0].canBuild).toBe(false);
  });
  it('offers each batch its next steps, and reject only on the latest one standing', () => {
    const story = glFeedStory(read({ batches: [batch('b3', '2026-11-30', 'BUILT'), batch('b2', '2026-10-31', 'SENT'), batch('b1', '2026-09-30', 'ACKNOWLEDGED')] }))!;
    expect(story.batches.map((row) => [row.id, row.statusLabel, row.actions])).toEqual([['b3', 'Built, not sent', ['SENT', 'REJECTED']], ['b2', 'Sent', ['ACKNOWLEDGED']], ['b1', 'Acknowledged', []]]);
    expect(glFeedStory(read({ canManage: false }))!.batches[0].actions).toEqual([]);
    expect(glFeedStory(null)).toBeNull();
    expect(glFeedStory(read({ ledgers: [], batches: [] }))!.inUse).toBe(false);
  });
});

describe('the batch file and the chart file', () => {
  it('writes debits and credits in their own columns with the batch key on every row', () => {
    const csv = glBatchCsv({ key: 'ERP:LE-100:GAAP:20261130:ab12', from: '2026-11-01', to: '2026-11-30', grain: 'SUMMARY', entity: 'LE-100', basis: 'GAAP', status: 'BUILT', debits: 625, ledger: { code: 'ERP', name: 'Client ERP' }, lines: [{ day: '2026-11-10', theirAccount: '10100', amount: 625, journalLines: 2 }, { day: '2026-11-10', theirAccount: '40500', amount: -625, journalLines: 2 }] });
    expect(csv.split('\n')).toEqual(['Batch,Entity,Date,Account,Debit,Credit,Journal lines', 'ERP:LE-100:GAAP:20261130:ab12,LE-100,2026-11-10,10100,625.00,,2', 'ERP:LE-100:GAAP:20261130:ab12,LE-100,2026-11-10,40500,,625.00,2']);
    const lines = glBatchCsv({ key: 'K', from: null, to: '2026-11-30', grain: 'LINE', entity: 'LE', basis: 'GAAP', status: 'BUILT', debits: 10, ledger: null, lines: [{ day: '2026-11-10', theirAccount: '10100', amount: 10, account: '1000', description: 'Interest, "Atlas"', entry: 'e1' }] });
    expect(lines.split('\n')[1]).toBe('K,LE,2026-11-10,10100,10.00,,"Interest, ""Atlas""",1000,e1');
    expect(glBatchFileName({ key: 'ERP:LE-100:GAAP:20261130:ab12' })).toBe('gl-batch-ERP-LE-100-GAAP-20261130-ab12.csv');
  });
  it('reads the other ledger\'s chart', () => {
    expect(parseExternalChartCsv('Account,Account name\n10100,Bank\n10100,Bank again\n40000,Revenue\n,\n')).toEqual({ accounts: [{ code: '10100', name: 'Bank' }, { code: '40000', name: 'Revenue' }], problems: [] });
    expect(parseExternalChartCsv('Thing\nx\n').problems).toEqual(['No account column was found. Name one Account or Code.']);
  });
});
