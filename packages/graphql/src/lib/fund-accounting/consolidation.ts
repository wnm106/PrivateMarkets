/**
 * A fund and the entities it controls as one set of figures (docs/FUND_ACCOUNTING.md, section 3).
 * Pure, and it books nothing: the books kept here are added up account by account, what each
 * holder booked for an entity it controls is taken out, and the part of each entity that belongs
 * to owners outside the family is shown apart.
 */
import { HOLDING_METHOD_LABELS, type HoldingMethod } from './holdings';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100 + 0;

export interface ConsolidationRead {
  from: string;
  to: string;
  bookId: string;
  entities: Array<{
    id: string; name?: string; canSee: boolean; keptHere: boolean; lockedThrough: string | null;
    /** Read at a past Known and this entity's books as known then are not worked out yet: no balances. */
    knownRunMissing?: boolean;
    /** Debits positive. closing: every line to the end day; movement: the lines of the period. */
    balances: Array<{ account: string; name: string; type: string | null; closing: number; movement: number }> | null;
  }>;
  holdings: Array<{
    holderId: string; investeeId: string; method: HoldingMethod; share: number;
    /** What the holder's pickups booked for the investee, by account; debits positive. */
    booked: Array<{ role: string; account: string; closing: number; movement: number }> | null;
  }>;
}

export interface ConsolidatedRow {
  account: string; name: string; type: string;
  /** Each consolidated entity's own figure, by entity id. */
  amounts: Record<string, number>;
  eliminations: number;
  consolidated: number;
  /** What was taken out of this account, holding by holding. */
  eliminated: Array<{ label: string; amount: number }>;
}

const POSITION = ['ASSET', 'LIABILITY'];
const RESULT = ['INCOME', 'EXPENSE'];

/** The consolidated position at the end day and the result of the period, with what is eliminated and what belongs to outside owners. */
export function consolidationStory(read: ConsolidationRead | null | undefined) {
  if (!read) return null;
  const entity = new Map(read.entities.map((row) => [row.id, row]));
  const name = (id: string) => { const row = entity.get(id); return !row ? 'An entity' : row.canSee === false ? 'An entity you cannot see' : row.name || 'An entity'; };
  const parent = entity.get(read.bookId);
  if (!parent) return null;

  // The group: the fund, and each entity a member holds more than half of whose books are kept here.
  const part = new Map<string, number>([[read.bookId, 1]]);
  const level = new Map<string, number>([[read.bookId, 0]]);
  const inside: ConsolidationRead['holdings'] = [];
  const outside: Array<{ holderId: string; holder: string; investeeId: string; investee: string; sharePercent: number; methodLabel: string; reason: string }> = [];
  const queue = [read.bookId];
  const seen = new Set<string>();
  while (queue.length) {
    const holder = queue.shift()!;
    if (seen.has(holder)) continue;
    seen.add(holder);
    for (const holding of read.holdings.filter((row) => row.holderId === holder)) {
      const investee = entity.get(holding.investeeId);
      const share = Number(holding.share) || 0;
      const reason = !investee || investee.canSee === false ? 'You cannot see its books'
        : !investee.keptHere || !investee.balances ? 'Its books are not kept here'
        : share <= 0.5 ? 'Half or less is held, so it is not controlled'
        : part.has(holding.investeeId) && !inside.some((row) => row.investeeId === holding.investeeId) ? 'It holds an entity above it'
        : null;
      if (reason) {
        outside.push({ holderId: holder, holder: name(holder), investeeId: holding.investeeId, investee: name(holding.investeeId), sharePercent: Math.round(share * 1e6) / 1e4, methodLabel: HOLDING_METHOD_LABELS[holding.method] || holding.method, reason });
        continue;
      }
      inside.push(holding);
      part.set(holding.investeeId, round6((part.get(holding.investeeId) || 0) + (part.get(holder) || 0) * share));
      level.set(holding.investeeId, Math.max(level.get(holding.investeeId) || 0, (level.get(holder) || 0) + 1));
      queue.push(holding.investeeId);
    }
  }
  const members = [...part.keys()].map((id) => {
    const row = entity.get(id)!;
    return { id, name: name(id), isThisFund: id === read.bookId, level: level.get(id) || 0, ownedPercent: Math.round((part.get(id) || 0) * 1e6) / 1e4, outsidePercent: Math.round((1 - (part.get(id) || 0)) * 1e6) / 1e4, lockedThrough: row.lockedThrough, locked: Boolean(row.lockedThrough && row.lockedThrough >= read.to) };
  }).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const rows = new Map<string, ConsolidatedRow>();
  const rowOf = (account: string, label: string, type: string) => {
    if (!rows.has(account)) rows.set(account, { account, name: label, type, amounts: {}, eliminations: 0, consolidated: 0, eliminated: [] });
    return rows.get(account)!;
  };
  const typeIn = new Map<string, Map<string, string>>();
  for (const member of members) {
    const types = new Map<string, string>();
    for (const line of entity.get(member.id)!.balances || []) {
      const type = line.type || '';
      types.set(line.account, type);
      if (!POSITION.includes(type) && !RESULT.includes(type)) continue;
      // Position: debits positive, so assets less liabilities add to net assets. Result: income positive, expense negative.
      const amount = POSITION.includes(type) ? round(Number(line.closing) || 0) : round(-(Number(line.movement) || 0));
      if (amount === 0) continue;
      const row = rowOf(line.account, line.name || line.account, type);
      row.amounts[member.id] = round((row.amounts[member.id] || 0) + amount);
    }
    typeIn.set(member.id, types);
  }
  // Eliminations: each line a holder's pickups booked for an entity now added in line by line.
  const taken = new Map<string, { position: number; result: number }>();
  const notPosted: string[] = [];
  for (const holding of inside) {
    for (const line of holding.booked || []) {
      const type = typeIn.get(holding.holderId)?.get(line.account) || '';
      const label = `${name(holding.holderId)}'s pickups from ${name(holding.investeeId)}`;
      const amount = POSITION.includes(type) ? round(-(Number(line.closing) || 0)) : RESULT.includes(type) ? round(Number(line.movement) || 0) : 0;
      if (!POSITION.includes(type) && !RESULT.includes(type)) {
        if (round(Number(line.closing) || 0) !== 0 && !type) notPosted.push(`${label} are booked on ${line.account} and not in ${name(holding.holderId)}'s journal yet. Run its books, then read this again.`);
        continue;
      }
      if (amount === 0) continue;
      const row = rows.get(line.account)!;
      row.eliminations = round(row.eliminations + amount);
      row.eliminated.push({ label, amount });
      const sum = taken.get(holding.holderId) || { position: 0, result: 0 };
      if (POSITION.includes(type)) sum.position = round(sum.position + amount); else sum.result = round(sum.result + amount);
      taken.set(holding.holderId, sum);
    }
  }
  const list = [...rows.values()].map((row) => ({ ...row, consolidated: round(Object.values(row.amounts).reduce((sum, amount) => sum + amount, 0) + row.eliminations) }))
    .sort((a, b) => a.account.localeCompare(b.account));
  const position = list.filter((row) => POSITION.includes(row.type));
  const result = list.filter((row) => RESULT.includes(row.type));
  const totals = (set: ConsolidatedRow[]) => ({
    amounts: Object.fromEntries(members.map((member) => [member.id, round(set.reduce((sum, row) => sum + (row.amounts[member.id] || 0), 0))])) as Record<string, number>,
    eliminations: round(set.reduce((sum, row) => sum + row.eliminations, 0)),
    consolidated: round(set.reduce((sum, row) => sum + row.consolidated, 0)),
  });
  const netAssets = totals(position);
  const netResult = totals(result);
  // Outside owners: the part of each entity the fund does not own, of the entity's figures after its own eliminations.
  const outsideOf = (own: Record<string, number>, key: 'position' | 'result') => members.filter((member) => !member.isThisFund && member.outsidePercent > 0).map((member) => {
    const base = round((own[member.id] || 0) + (taken.get(member.id)?.[key] || 0));
    return { id: member.id, name: member.name, outsidePercent: member.outsidePercent, base, amount: round(base * (1 - (part.get(member.id) || 0))) };
  });
  const nci = outsideOf(netAssets.amounts, 'position');
  const nciResult = outsideOf(netResult.amounts, 'result');
  const nciTotal = round(nci.reduce((sum, row) => sum + row.amount, 0));
  const nciResultTotal = round(nciResult.reduce((sum, row) => sum + row.amount, 0));
  const own = netAssets.amounts[read.bookId] || 0;
  const attributable = round(netAssets.consolidated - nciTotal);
  const flags = [
    ...members.filter((member) => !member.locked).map((member) => `${member.name} is not locked through ${read.to}, so its figures can still move.`),
    ...notPosted,
    ...outside.filter((row) => row.reason === 'You cannot see its books').map((row) => `${row.holder} holds an entity you cannot see. It stays in the figures as ${row.holder} carries it.`),
  ];
  return {
    from: read.from, to: read.to,
    /** Nothing is held that can be consolidated: the figures are the fund's own. */
    alone: members.length <= 1,
    members, outside, position, result,
    netAssets, netResult,
    outsideOwners: { netAssets: nci, netAssetsTotal: nciTotal, result: nciResult, resultTotal: nciResultTotal },
    attributable: { netAssets: attributable, result: round(netResult.consolidated - nciResultTotal) },
    /** The fund's owners' part against the fund's own net assets: they agree where each stake is carried at its share of the entity's net assets. */
    tie: { fundOwn: round(own), attributable, difference: round(attributable - own), agrees: Math.abs(round(attributable - own)) < 0.005 },
    flags,
  };
}
export type ConsolidationStory = NonNullable<ReturnType<typeof consolidationStory>>;

function round6(value: number) { return Math.round(value * 1e6) / 1e6; }

/** The consolidated figures as a file: one row an account, a column an entity, then eliminations and the consolidated figure. */
export function consolidationCsv(story: ConsolidationStory, heading: { book: string; basis: string }): string {
  const cell = (value: string | number) => { const text = String(value); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  const head = ['Account', 'Name', ...story.members.map((member) => member.name), 'Eliminations', 'Consolidated'];
  const line = (row: { account: string; name: string; amounts: Record<string, number>; eliminations: number; consolidated: number }) => [row.account, row.name, ...story.members.map((member) => (row.amounts[member.id] || 0).toFixed(2)), row.eliminations.toFixed(2), row.consolidated.toFixed(2)];
  const out: Array<Array<string | number>> = [
    [`${heading.book}, consolidated`, heading.basis], [`At ${story.to}; result from ${story.from} to ${story.to}`], [],
    ['Assets and liabilities'], head, ...story.position.map(line), line({ account: '', name: 'Net assets', ...story.netAssets }),
    ['', 'Belonging to outside owners', ...story.members.map(() => ''), '', story.outsideOwners.netAssetsTotal.toFixed(2)],
    ['', "Belonging to the fund's owners", ...story.members.map(() => ''), '', story.attributable.netAssets.toFixed(2)], [],
    ['Result of the period'], head, ...story.result.map(line), line({ account: '', name: 'Net result', ...story.netResult }),
    ['', 'Belonging to outside owners', ...story.members.map(() => ''), '', story.outsideOwners.resultTotal.toFixed(2)],
    ['', "Belonging to the fund's owners", ...story.members.map(() => ''), '', story.attributable.result.toFixed(2)],
  ];
  return out.map((row) => row.map(cell).join(',')).join('\n');
}
