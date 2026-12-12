/**
 * The general ledger feed as a book's Ledger tab tells it (docs/INVESTMENT_ACCOUNTING.md, section 9).
 * Pure: what each external ledger is waiting for and what stands in the way, the batches built and
 * what can be done to each, and the file a batch is delivered as.
 */
import { csvRows } from './fund-book';

const round = (amount: number) => Math.round((Number(amount) || 0) * 100) / 100 + 0;

export type GlBatchStatus = 'BUILT' | 'SENT' | 'ACKNOWLEDGED' | 'REJECTED';
export const GL_BATCH_STATUS_LABELS: Record<GlBatchStatus, string> = { BUILT: 'Built, not sent', SENT: 'Sent', ACKNOWLEDGED: 'Acknowledged', REJECTED: 'Rejected' };
export const GL_BATCH_ACTION_LABELS: Record<Exclude<GlBatchStatus, 'BUILT'>, string> = { SENT: 'Mark sent', ACKNOWLEDGED: 'Mark acknowledged', REJECTED: 'Reject' };
export const GL_GRAIN_LABELS: Record<string, string> = { LINE: 'Every journal line', SUMMARY: 'Summed by account and day' };

export interface GlFeedRead {
  canManage: boolean;
  lockedThrough: string | null;
  ledgers: Array<{
    id: string; code: string; name: string; grain: string; chartAccounts: number; entity: string | null; sentThrough: string | null;
    waiting: Array<{ account: string; name: string; lines: number; amount: number; unmappedLines: number; theirAccount: string | null; firstDay: string; lastDay: string }>;
    mappings: Array<{ account: string; theirAccount: string; validFrom: string; everyBook: boolean; setAt: string }>;
  }>;
  batches: Array<{ id: string; ledgerId: string; key: string; from: string | null; to: string; grain: string; entity: string; lines: number; debits: number; status: GlBatchStatus; note: string | null; statusAt: string | null; builtAt: string; builtByName: string | null }>;
}

/** Each ledger with what waits for it and why a batch can or cannot be built, and each batch with what can be done to it. */
export function glFeedStory(read: GlFeedRead | null | undefined) {
  if (!read) return null;
  const ledgers = read.ledgers.map((ledger) => {
    const waiting = ledger.waiting.map((row) => ({ ...row, amount: round(row.amount), mapped: row.unmappedLines === 0 }));
    const unmapped = waiting.filter((row) => !row.mapped);
    const lines = waiting.reduce((sum, row) => sum + row.lines, 0);
    const blockers = [
      ...(!ledger.entity ? [`Set this book's entity code in ${ledger.name}.`] : []),
      ...(!read.lockedThrough ? ['Lock a day of the book: a batch carries locked days only.'] : []),
      ...(unmapped.length ? [`${unmapped.length} ${unmapped.length === 1 ? 'account has' : 'accounts have'} no mapping: ${unmapped.slice(0, 6).map((row) => row.account).join(', ')}${unmapped.length > 6 ? ' and more' : ''}.`] : []),
    ];
    // The mapping in force today for each account: the book's own row first, then the latest day, then the newest.
    const today = new Date().toISOString().slice(0, 10);
    const current = new Map<string, GlFeedRead['ledgers'][number]['mappings'][number]>();
    for (const row of [...ledger.mappings].filter((item) => item.validFrom <= today).sort((a, b) => Number(a.everyBook) - Number(b.everyBook) || b.validFrom.localeCompare(a.validFrom) || b.setAt.localeCompare(a.setAt))) {
      if (!current.has(row.account)) current.set(row.account, row);
    }
    return {
      id: ledger.id, code: ledger.code, name: ledger.name, grain: ledger.grain, grainLabel: GL_GRAIN_LABELS[ledger.grain] || ledger.grain,
      chartAccounts: ledger.chartAccounts, entity: ledger.entity, sentThrough: ledger.sentThrough,
      waiting, unmapped: unmapped.length, waitingLines: lines,
      waitingFrom: waiting.length ? waiting.reduce((first, row) => (row.firstDay < first ? row.firstDay : first), waiting[0].firstDay) : null,
      buildThrough: read.lockedThrough,
      canBuild: read.canManage && blockers.length === 0 && lines > 0,
      upToDate: blockers.length === 0 && lines === 0,
      blockers,
      mappings: [...current.values()].sort((a, b) => a.account.localeCompare(b.account)),
      mappingChanges: ledger.mappings.length,
    };
  });
  const ledgerName = new Map(read.ledgers.map((row) => [row.id, row.name]));
  // Only the latest batch that still stands for a ledger can be rejected: its days go back to waiting.
  const latest = new Map<string, string>();
  for (const batch of read.batches) if (batch.status !== 'REJECTED' && (!latest.has(batch.ledgerId) || batch.to > read.batches.find((row) => row.id === latest.get(batch.ledgerId))!.to)) latest.set(batch.ledgerId, batch.id);
  const batches = read.batches.map((batch) => {
    const canReject = latest.get(batch.ledgerId) === batch.id;
    const actions: Array<Exclude<GlBatchStatus, 'BUILT'>> = !read.canManage ? []
      : batch.status === 'BUILT' ? ['SENT', ...(canReject ? ['REJECTED' as const] : [])]
      : batch.status === 'SENT' ? ['ACKNOWLEDGED', ...(canReject ? ['REJECTED' as const] : [])]
      : [];
    return { ...batch, debits: round(batch.debits), ledger: ledgerName.get(batch.ledgerId) || 'A ledger no longer in use', statusLabel: GL_BATCH_STATUS_LABELS[batch.status] || batch.status, actions };
  });
  return {
    canManage: Boolean(read.canManage),
    lockedThrough: read.lockedThrough,
    inUse: ledgers.length > 0,
    ledgers, batches,
    totals: { ledgers: ledgers.length, waitingLines: ledgers.reduce((sum, row) => sum + row.waitingLines, 0), unmapped: ledgers.reduce((sum, row) => sum + row.unmapped, 0), notSent: batches.filter((row) => row.status === 'BUILT').length, notAcknowledged: batches.filter((row) => row.status === 'SENT').length },
  };
}
export type GlFeedStory = NonNullable<ReturnType<typeof glFeedStory>>;

export interface GlBatchFile {
  key: string; from: string | null; to: string; grain: string; entity: string; basis: string; status: string; debits: number;
  ledger: { code: string; name: string } | null;
  lines: Array<{ day: string; theirAccount: string; amount: number; account?: string; description?: string; entry?: string; journalLines?: number }>;
}

/** A batch as the file the other ledger imports: one row a line, debit and credit in their own columns, the batch key on every row. */
export function glBatchCsv(batch: GlBatchFile): string {
  const cell = (value: string | number | null | undefined) => { const text = value == null ? '' : String(value); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  const line = batch.grain === 'LINE';
  const head = ['Batch', 'Entity', 'Date', 'Account', 'Debit', 'Credit', ...(line ? ['Description', 'Source account', 'Source entry'] : ['Journal lines'])];
  const rows = batch.lines.map((row) => {
    const amount = round(row.amount);
    return [batch.key, batch.entity, row.day, row.theirAccount, amount > 0 ? amount.toFixed(2) : '', amount < 0 ? (-amount).toFixed(2) : '', ...(line ? [row.description || '', row.account || '', row.entry || ''] : [row.journalLines ?? ''])];
  });
  return [head, ...rows].map((row) => row.map(cell).join(',')).join('\n');
}
export function glBatchFileName(batch: Pick<GlBatchFile, 'key'>): string {
  return `gl-batch-${batch.key.replace(/[^A-Za-z0-9_-]+/g, '-')}.csv`;
}

/** The other ledger's chart from a CSV with an account code column and, where it has one, a name column. */
export function parseExternalChartCsv(text: string): { accounts: Array<{ code: string; name: string }>; problems: string[] } {
  const cells = csvRows(text);
  if (cells.length < 2) return { accounts: [], problems: ['The file has no rows under its headings.'] };
  const head = cells[0].map((cell) => cell.trim());
  const codeAt = head.findIndex((cell) => /^(gl[ _-]*)?(account|acct)([ _-]*(code|number|no|id|#))?$|^code$|^number$/i.test(cell));
  const nameAt = head.findIndex((cell, index) => index !== codeAt && /(name|description|title)$/i.test(cell));
  if (codeAt < 0) return { accounts: [], problems: ['No account column was found. Name one Account or Code.'] };
  const seen = new Set<string>();
  const accounts: Array<{ code: string; name: string }> = [];
  for (const row of cells.slice(1)) {
    const code = (row[codeAt] || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    accounts.push({ code, name: nameAt >= 0 ? (row[nameAt] || '').trim() : '' });
  }
  return { accounts, problems: accounts.length ? [] : ['The file has no account codes.'] };
}
