/**
 * An administrator's capital activity file into capital events (docs/FUND_ACCOUNTING.md, sections
 * 2 and 5). Pure. Each row is one owner's amount of one kind on one day; rows of a kind on a day
 * are one event with a line per owner. The events are recorded through the ordinary capital event
 * path, so the owners' records check them like any other.
 */
import { csvRows, dayOf, numberOf } from '../accounting/fund-book';
import type { CapitalEventKind, CapitalStory } from './capital';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100 + 0;

const HEAD = {
  date: /^(effective|transaction|trans|value|activity|notice|posting)?[ _-]*date$/i,
  owner: /^(investor|owner|partner|limited[ _-]*partner|lp|holder|shareholder|interest)[ _-]*(name|code|id|number|no|#)?$/i,
  kind: /^(transaction|trans|activity|capital)?[ _-]*(type|kind|category|activity|transaction)$/i,
  amount: /^(net[ _-]*)?(amount|value)([ _-]*\(?(base|local|usd)\)?)?$/i,
  note: /^(description|desc|memo|narrative|comment|comments|purpose)$/i,
};

/** What an administrator's word for a row means here. A contribution is called and received at once; a distribution paid is declared and paid at once. */
const KINDS: Array<{ pattern: RegExp; kinds: CapitalEventKind[]; label: string }> = [
  { pattern: /commit/i, kinds: ['COMMITMENT'], label: 'Commitment' },
  { pattern: /(call|drawdown|draw[ _-]*down|notice)/i, kinds: ['CALL'], label: 'Capital call' },
  { pattern: /(receipt|received|paid[ _-]*in|funding|funded)/i, kinds: ['RECEIPT'], label: 'Call received' },
  { pattern: /contribut|subscription/i, kinds: ['CALL', 'RECEIPT'], label: 'Contribution, called and received' },
  { pattern: /(distribution|dividend).*(declared|payable|notice)/i, kinds: ['DISTRIBUTION'], label: 'Distribution declared' },
  { pattern: /(payment|paid|wire)/i, kinds: ['PAYMENT'], label: 'Distribution paid' },
  { pattern: /(distribut|dividend|redemption|withdrawal)/i, kinds: ['DISTRIBUTION', 'PAYMENT'], label: 'Distribution, declared and paid' },
];
/** The order events of one day are recorded in, so each finds what it rests on. */
const ORDER: CapitalEventKind[] = ['COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT'];

export interface CapitalActivityRow { line: number; date: string; owner: string; type: string; kinds: CapitalEventKind[]; amount: number; note: string }

/** The file's rows, each with what its type means. It needs a date, an owner, a type and an amount. */
export function parseCapitalActivityCsv(text: string): { rows: CapitalActivityRow[]; columns: Record<string, string>; problems: string[] } {
  const cells = csvRows(text);
  const problems: string[] = [];
  if (cells.length < 2) return { rows: [], columns: {}, problems: ['The file has no rows under its headings.'] };
  const head = cells[0].map((cell) => cell.trim());
  const at = {} as Record<keyof typeof HEAD, number>;
  for (const key of Object.keys(HEAD) as Array<keyof typeof HEAD>) at[key] = head.findIndex((cell, index) => HEAD[key].test(cell) && !Object.values(at).includes(index));
  const columns: Record<string, string> = {};
  for (const key of Object.keys(at) as Array<keyof typeof HEAD>) if (at[key] >= 0) columns[key] = head[at[key]];
  if (at.date < 0) problems.push('No date column was found. Name one Date.');
  if (at.owner < 0) problems.push('No owner column was found. Name one Investor or Owner.');
  if (at.kind < 0) problems.push('No type column was found. Name one Type.');
  if (at.amount < 0) problems.push('No amount column was found. Name one Amount.');
  if (problems.length) return { rows: [], columns, problems };
  const rows: CapitalActivityRow[] = [];
  const say = (text: string) => { if (problems.length < 20) problems.push(text); };
  cells.slice(1).forEach((row, index) => {
    const line = index + 2;
    const owner = (row[at.owner] || '').trim();
    const type = (row[at.kind] || '').trim();
    if (!owner || /^(grand[ _-]*)?totals?\b/i.test(owner)) return;
    const date = dayOf(row[at.date]);
    const amount = numberOf(row[at.amount]);
    if (!date) return say(`Row ${line}: "${(row[at.date] || '').trim()}" is not a date (use YYYY-MM-DD or MM/DD/YYYY).`);
    if (amount == null) return say(`Row ${line} has an amount that is not a number.`);
    const meaning = KINDS.find((item) => item.pattern.test(type));
    if (!meaning) return say(`Row ${line}: the type "${type}" is not one this reads. Use Commitment, Capital call, Contribution, Receipt, Distribution or Payment.`);
    if (round(amount) === 0) return;
    // Administrators often sign distributions negative; a commitment alone keeps its sign, as a change.
    rows.push({ line, date, owner, type, kinds: meaning.kinds, amount: meaning.kinds[0] === 'COMMITMENT' ? round(amount) : round(Math.abs(amount)), note: at.note >= 0 ? (row[at.note] || '').trim() : '' });
  });
  if (!rows.length && !problems.length) problems.push('The file has no row with an amount.');
  return { rows, columns, problems };
}

export interface CapitalActivityEvent { key: string; kind: CapitalEventKind; date: string; amount: number; lines: Array<{ interest: string; owner: string; amount: number }>; detail: Record<string, unknown> }

/**
 * The rows as capital events, oldest first: one event for each kind on each day, a line per
 * owner. An owner is matched by its interest code, or by its name where one interest has it. The
 * key is the kind and the day, so the same file recorded again replaces its events.
 */
export function capitalActivityEvents(rows: ReadonlyArray<CapitalActivityRow>, story: Pick<CapitalStory, 'interests'>, file: string) {
  const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const byCode = new Map(story.interests.map((row) => [norm(row.code), row]));
  const byName = new Map<string, Array<(typeof story.interests)[number]>>();
  for (const row of story.interests) byName.set(norm(row.owner), [...(byName.get(norm(row.owner)) || []), row]);
  const unmatched = new Set<string>();
  const ambiguous = new Set<string>();
  const events = new Map<string, CapitalActivityEvent>();
  for (const row of rows) {
    const named = byName.get(norm(row.owner)) || [];
    const interest = byCode.get(norm(row.owner)) || (named.length === 1 ? named[0] : null);
    if (!interest) { (named.length > 1 ? ambiguous : unmatched).add(row.owner); continue; }
    for (const kind of row.kinds) {
      const key = `file:${kind.toLowerCase()}:${row.date}`;
      if (!events.has(key)) events.set(key, { key, kind, date: row.date, amount: 0, lines: [], detail: { note: row.note || null, file, ...(kind === 'CALL' ? { purpose: row.note || 'Investment' } : kind === 'DISTRIBUTION' ? { character: row.note || 'Return of capital' } : {}) } });
      const event = events.get(key)!;
      const line = event.lines.find((item) => item.interest === interest.code);
      if (line) line.amount = round(line.amount + row.amount); else event.lines.push({ interest: interest.code, owner: interest.owner, amount: row.amount });
      event.amount = round(event.amount + row.amount);
    }
  }
  const list = [...events.values()].map((event) => ({ ...event, lines: event.lines.filter((line) => line.amount !== 0) })).filter((event) => event.lines.length)
    .sort((a, b) => a.date.localeCompare(b.date) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const problems = [
    ...[...unmatched].map((owner) => `No owner of the fund is called "${owner}". Record the owner under Capital first, or use its code.`),
    ...[...ambiguous].map((owner) => `More than one interest belongs to "${owner}". Use the interest's code in the file.`),
  ];
  return { events: list, rows: rows.length, unmatched: [...unmatched], problems };
}
