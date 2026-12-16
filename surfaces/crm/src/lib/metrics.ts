/**
 * The CRM's derived metrics (docs/CRM.md, "Coverage model"; spec section 4), defined once and
 * worked out the same way by the page, read_surface and the tests. Pure functions of plain
 * inputs: no React, no book. view.ts feeds them from the book.
 *
 * Every day is a YYYY-MM-DD string and "today" is the user's As Of date.
 */

/** Days before the cadence runs out when a company is due soon. */
export const DUE_SOON_DAYS = 14;
/** The gap shown beside an untiered company. Display only: an untiered company is never scored. */
export const UNTIERED_DISPLAY_DAYS = 180;
/** The window "touched" and "people touched" look back over. */
export const TOUCH_WINDOW_DAYS = 90;
/** Activity kinds that count as a touch. A task is a plan, not a touch. */
export const TOUCH_KINDS = ['EMAIL', 'MEETING', 'CALL', 'NOTE'] as const;

// ---------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400000);
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days between the latest touch and the As Of date; null with no touch. */
export function daysSinceTouch(lastTouch: string | null | undefined, asOf: string): number | null {
  if (!lastTouch) return null;
  return Math.max(0, daysBetween(lastTouch.slice(0, 10), asOf));
}

/** On or within `days` days before the As Of date, both ends counted. */
export function withinDays(day: string | null | undefined, asOf: string, days: number): boolean {
  if (!day) return false;
  const d = day.slice(0, 10);
  return d <= asOf && d >= addDays(asOf, -(days - 1));
}

// ---------------------------------------------------------------------------
// Cadence
// ---------------------------------------------------------------------------

export interface CadenceInput {
  /** The tier's cadence in days; null when the company has no tier. */
  tierCadence: number | null;
  /** Contact Every (days) set on the company, which overrides the tier's days. */
  ownCadence?: number | null;
  /** Reference data: no coverage lens (borrowers, advisers, law firms, prospects). */
  reference: boolean;
  /** Do not contact, or archived: kept out of scoring. */
  excluded?: boolean;
  /** The latest touch, YYYY-MM-DD, or null. */
  lastTouch: string | null;
  asOf: string;
}

export interface CadenceView {
  /** Days between touches the company should have: the tier's (or Contact Every), else the untiered gap shown. */
  cadence: number;
  tiered: boolean;
  /** Scored for cadence: tiered, not reference data, not do not contact. */
  scored: boolean;
  daysSince: number | null;
  /** Days since the last touch less the cadence; only for a scored company with a touch. */
  daysPast: number | null;
  pastCadence: boolean;
  dueSoon: boolean;
  neverContacted: boolean;
  awaitingTier: boolean;
}

export function cadenceView(input: CadenceInput): CadenceView {
  const tiered = input.tierCadence != null && input.tierCadence > 0;
  const own = input.ownCadence != null && input.ownCadence > 0 ? input.ownCadence : null;
  const cadence = tiered ? (own ?? Number(input.tierCadence)) : UNTIERED_DISPLAY_DAYS;
  const scored = tiered && !input.reference && !input.excluded;
  const daysSince = daysSinceTouch(input.lastTouch, input.asOf);
  const daysPast = scored && daysSince != null ? daysSince - cadence : null;
  const pastCadence = daysPast != null && daysPast > 0;
  const dueSoon = scored && !pastCadence && daysSince != null && cadence - daysSince <= DUE_SOON_DAYS;
  return {
    cadence, tiered, scored, daysSince, daysPast, pastCadence, dueSoon,
    neverContacted: !input.lastTouch,
    awaitingTier: !tiered && !input.reference && !input.excluded,
  };
}

/** The tone of a days-since chip: up to 30 days ok, to 90 warn, over 90 bad, never none. */
export function sinceTone(days: number | null): 'ok' | 'warn' | 'bad' | 'never' {
  if (days == null) return 'never';
  return days > 90 ? 'bad' : days > 30 ? 'warn' : 'ok';
}

// ---------------------------------------------------------------------------
// Lenses
// ---------------------------------------------------------------------------

/**
 * The lenses a company is under: the lens of each of its roles (the `lens` on the role in
 * CRM_COMPANY_ROLE) and any set by hand. No lens means reference data.
 */
export function lensesOf(roles: readonly string[], lensOfRole: ReadonlyMap<string, string>, extra: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const role of roles) { const lens = lensOfRole.get(role); if (lens) out.add(lens); }
  for (const lens of extra) if (lens) out.add(lens);
  return [...out];
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export interface PersonAtCompany {
  id: string;
  /** Active: not left, not do not contact. */
  active: boolean;
  role: string | null;
  title: string | null;
  /** Their latest touch, YYYY-MM-DD, or null. */
  lastTouch: string | null;
}

/** People touched in the window, of the company's active people: "n of m". */
export function peopleTouched(people: readonly PersonAtCompany[], asOf: string, days = TOUCH_WINDOW_DAYS): { touched: number; of: number; ids: string[] } {
  const active = people.filter((p) => p.active);
  const ids = active.filter((p) => withinDays(p.lastTouch, asOf, days)).map((p) => p.id);
  return { touched: ids.length, of: active.length, ids };
}

/** A scored company with exactly one active person touched in the window. */
export const singleThreaded = (scored: boolean, touched: number): boolean => scored && touched === 1;

export interface Seat { code: string; label: string; roles: readonly string[]; words: readonly string[] }

/** Whether a title holds a word, as a whole word or phrase, case aside. */
function titleHas(title: string, word: string): boolean {
  const w = word.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Boolean(w) && new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(title);
}

/** Whether a person fills a seat: their role is one of its roles, or their title holds one of its words. */
export function fillsSeat(p: PersonAtCompany, seat: Seat): boolean {
  return Boolean((p.role && seat.roles.includes(p.role)) || (p.title && seat.words.some((word) => titleHas(p.title as string, word))));
}

/** The active people who fill a seat. */
export function seatHolders(people: readonly PersonAtCompany[], seat: Seat): PersonAtCompany[] {
  return people.filter((p) => p.active && fillsSeat(p, seat));
}

/** Key seats with no active person whose role fills it, or whose title holds one of its words. */
export function missingSeats(people: readonly PersonAtCompany[], seats: readonly Seat[]): Seat[] {
  return seats.filter((seat) => !seatHolders(people, seat).length);
}

// ---------------------------------------------------------------------------
// Totals over a set of companies
// ---------------------------------------------------------------------------

export interface ScoredRow { cadence: CadenceView; touched90: boolean }

/** Tiered companies not past cadence, of tiered companies: "x of y tiered". */
export function tieredOnCadence(rows: readonly ScoredRow[]): { onCadence: number; tiered: number } {
  const scored = rows.filter((r) => r.cadence.scored);
  return { onCadence: scored.filter((r) => !r.cadence.pastCadence).length, tiered: scored.length };
}

/** Companies touched in the window over companies; null with none. */
export function coveragePct(rows: readonly ScoredRow[]): number | null {
  return rows.length ? rows.filter((r) => r.touched90).length / rows.length : null;
}

// ---------------------------------------------------------------------------
// Needs attention
// ---------------------------------------------------------------------------

export interface AttentionInput {
  id: string;
  cadence: CadenceView;
  reference: boolean;
  /** The tier's place in the tier list (1 first); null untiered. */
  tierRank: number | null;
  exposure: number | null;
  openSignals: number;
  liveDeals: number;
}

export type AttentionReason = 'PAST_CADENCE' | 'SIGNAL' | 'LIVE_DEAL';

/**
 * The Needs attention queue (spec 7.2). In: past cadence, or an unresolved signal, or a live
 * deal. Out: reference data and never-contacted companies. Order: past cadence first, then tier
 * (1 first), then days past cadence (most first), then signals, then live deals, then exposure
 * (largest first) and name order of the input.
 */
export function attentionQueue<T extends AttentionInput>(rows: readonly T[]): Array<T & { reasons: AttentionReason[] }> {
  const picked = rows
    .filter((r) => !r.reference && !r.cadence.neverContacted)
    .map((r) => ({
      ...r,
      reasons: [
        ...(r.cadence.pastCadence ? ['PAST_CADENCE' as const] : []),
        ...(r.openSignals > 0 ? ['SIGNAL' as const] : []),
        ...(r.liveDeals > 0 ? ['LIVE_DEAL' as const] : []),
      ],
    }))
    .filter((r) => r.reasons.length > 0);
  const index = new Map(rows.map((r, i) => [r.id, i]));
  return picked.sort((a, b) =>
    Number(b.cadence.pastCadence) - Number(a.cadence.pastCadence)
    || (a.tierRank ?? 99) - (b.tierRank ?? 99)
    || (b.cadence.daysPast ?? -Infinity) - (a.cadence.daysPast ?? -Infinity)
    || b.openSignals - a.openSignals
    || b.liveDeals - a.liveDeals
    || (b.exposure ?? 0) - (a.exposure ?? 0)
    || (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0));
}

// ---------------------------------------------------------------------------
// Fundraising
// ---------------------------------------------------------------------------

export interface StageInfo { code: string; order: number; probability: number; holdsAmount: boolean; committed: boolean }
export interface RaiseLine { stage: string | null; ask: number; amount: number }

export function stageInfos(values: ReadonlyArray<{ code: string; order: number; metadata: Record<string, unknown> }>): StageInfo[] {
  return [...values].sort((a, b) => a.order - b.order).map((v) => ({
    code: v.code, order: v.order,
    probability: Number.isFinite(Number(v.metadata.probability)) ? Number(v.metadata.probability) : 0,
    holdsAmount: v.metadata.holds_amount === true, committed: v.metadata.committed === true,
  }));
}

export interface RaiseTotals {
  committed: number; soft: number; indicated: number; pipeline: number; weighted: number;
  pct: number | null; wpct: number | null; gap: number; daysLeft: number | null; paceNeeded: number | null;
  byStage: Array<{ code: string; count: number; amount: number }>;
}

/**
 * A raise's totals (spec section 4). Committed: amounts at committed or closed stages. Soft:
 * amounts at soft circle. Indicated: both. Pipeline: asks of investors before soft circle.
 * Weighted: each investor's amount (its ask while the amount is zero) times its stage's
 * probability. Pace needed: the gap to target over the weeks to first close, per week.
 */
export function raiseTotals(lines: readonly RaiseLine[], stages: readonly StageInfo[], target: number | null, firstClose: string | null, asOf: string): RaiseTotals {
  const info = new Map(stages.map((s) => [s.code, s]));
  let committed = 0; let soft = 0; let pipeline = 0; let weighted = 0;
  for (const line of lines) {
    const s = line.stage ? info.get(line.stage) : undefined;
    const amount = Math.max(0, line.amount || 0);
    const ask = Math.max(0, line.ask || 0);
    if (s?.holdsAmount && s.committed) committed += amount;
    else if (s?.holdsAmount) soft += amount;
    else pipeline += ask;
    weighted += (amount > 0 ? amount : ask) * (s?.probability ?? 0);
  }
  const indicated = committed + soft;
  const daysLeft = firstClose ? daysBetween(asOf, firstClose) : null;
  const gap = target ? Math.max(0, target - indicated) : 0;
  return {
    committed, soft, indicated, pipeline, weighted,
    pct: target ? indicated / target : null,
    wpct: target ? weighted / target : null,
    gap,
    daysLeft,
    paceNeeded: target && daysLeft != null ? gap / Math.max(1, daysLeft / 7) : null,
    byStage: stages.map((s) => {
      const at = lines.filter((l) => l.stage === s.code);
      return { code: s.code, count: at.length, amount: at.reduce((sum, l) => sum + (s.holdsAmount ? Math.max(0, l.amount || 0) : Math.max(0, l.ask || 0)), 0) };
    }),
  };
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

export interface ThreadItem { id: string; kind: string; subject: string; occurredAt: string }

/**
 * Duplicate threads (spec 7.3): items with the same subject (case and a Re:/Fw: prefix aside),
 * kind and day are one row. Order is kept by each group's first item.
 */
export function collapseThreads<T extends ThreadItem>(items: readonly T[]): Array<{ key: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const subject = item.subject.trim().toLowerCase().replace(/^((re|fw|fwd)\s*:\s*)+/i, '').replace(/\s+/g, ' ');
    const key = `${subject}|${item.kind}|${item.occurredAt.slice(0, 10)}`;
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return [...groups].map(([key, list]) => ({ key, items: list }));
}

/**
 * The tag one tap adds to an untagged interaction (spec 7.7): the company's open deal first,
 * otherwise a raise the company is an investor in.
 */
export function suggestTag(companyIds: readonly string[], openDealsByCompany: ReadonlyMap<string, readonly string[]>, raisesByCompany: ReadonlyMap<string, readonly string[]>): { kind: 'DEAL' | 'RAISE'; id: string } | null {
  for (const id of companyIds) { const deal = openDealsByCompany.get(id)?.[0]; if (deal) return { kind: 'DEAL', id: deal }; }
  for (const id of companyIds) { const raise = raisesByCompany.get(id)?.[0]; if (raise) return { kind: 'RAISE', id: raise }; }
  return null;
}

/** Signal types whose phrases appear in a subject or note (spec 7.4, rule-based). */
export function detectSignals(text: string, types: ReadonlyArray<{ code: string; phrases: readonly string[] }>): string[] {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  return types.filter((type) => type.phrases.some((phrase) => phrase && t.includes(phrase.toLowerCase()))).map((type) => type.code);
}

/** Touches in each month of the year that ends with the As Of month, oldest first. */
export function touchesByMonth(days: readonly string[], asOf: string): Array<{ month: string; count: number }> {
  const end = new Date(`${asOf}T00:00:00Z`);
  const months: string[] = [];
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const counts = new Map(months.map((m) => [m, 0]));
  for (const day of days) { const m = day.slice(0, 7); if (counts.has(m) && day.slice(0, 10) <= asOf) counts.set(m, (counts.get(m) ?? 0) + 1); }
  return months.map((month) => ({ month, count: counts.get(month) ?? 0 }));
}

// ---------------------------------------------------------------------------
// Setup: clusters of role records with no company
// ---------------------------------------------------------------------------

/** Words a parent name is trimmed of (spec 7.10), and legal suffixes. */
const PARENT_SUFFIXES = [
  'group', 'holdings', 'holding', 'industries', 'partners', 'capital', 'management', 'company', 'co', 'corp', 'corporation',
  'llc', 'lp', 'llp', 'inc', 'ltd', 'limited', 'plc', 'sa', 'sarl', 'gmbh', 'ag', 'na', 'fund', 'i', 'ii', 'iii', 'iv',
];

/** The parent a record name is: lower case, punctuation gone, trailing suffix words stripped. */
export function parentKey(name: string): string {
  const words = name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length > 1 && PARENT_SUFFIXES.includes(words[words.length - 1])) words.pop();
  return words.join(' ');
}

/** A placeholder: a name that is a stem and a number, such as "Sample Obligor 07". */
export function placeholderStem(name: string): string | null {
  const m = /^(.*?\D)\s*#?\s*(\d{1,4})$/.exec(name.trim());
  return m ? m[1].trim().toLowerCase() : null;
}

export interface Cluster<T> { kind: 'PARENT' | 'PLACEHOLDER'; key: string; label: string; records: T[]; range?: string }

/**
 * Proposals for Setup: placeholders (three or more names that are one stem and a number) to
 * exclude together, and parent names shared by two or more records to make one company. What
 * fits neither is left for one by one.
 */
export function clusterRecords<T extends { id: string; name: string }>(records: readonly T[]): { clusters: Cluster<T>[]; rest: T[] } {
  const byStem = new Map<string, T[]>();
  for (const r of records) { const stem = placeholderStem(r.name); if (stem) byStem.set(stem, [...(byStem.get(stem) || []), r]); }
  const used = new Set<string>();
  const clusters: Cluster<T>[] = [];
  for (const [stem, list] of byStem) {
    if (list.length < 3) continue;
    const nums = list.map((r) => Number(/(\d+)$/.exec(r.name.trim())?.[1])).filter(Number.isFinite).sort((a, b) => a - b);
    const pad = (n: number) => String(n).padStart(2, '0');
    const label = list[0].name.trim().replace(/\s*#?\s*\d+$/, '');
    clusters.push({ kind: 'PLACEHOLDER', key: `placeholder:${stem}`, label, records: list, range: nums.length ? `${pad(nums[0])} to ${pad(nums[nums.length - 1])}` : undefined });
    for (const r of list) used.add(r.id);
  }
  const byParent = new Map<string, T[]>();
  for (const r of records) { if (used.has(r.id)) continue; const key = parentKey(r.name); if (key) byParent.set(key, [...(byParent.get(key) || []), r]); }
  for (const [key, list] of byParent) {
    if (list.length < 2) continue;
    const label = key.replace(/\b\w/g, (c) => c.toUpperCase());
    clusters.push({ kind: 'PARENT', key: `parent:${key}`, label, records: list });
    for (const r of list) used.add(r.id);
  }
  clusters.sort((a, b) => Number(a.kind === 'PLACEHOLDER') - Number(b.kind === 'PLACEHOLDER') || b.records.length - a.records.length || a.label.localeCompare(b.label));
  return { clusters, rest: records.filter((r) => !used.has(r.id)) };
}

// ---------------------------------------------------------------------------
// Staged addresses
// ---------------------------------------------------------------------------

export type StagedSuggestion =
  | { kind: 'INTERNAL'; reason: string }
  | { kind: 'COMPANY'; companyId: string; reason: string }
  | { kind: 'CREATE'; domain: string; reason: string };

/**
 * The one-tap action for a staged address (spec 7.9): ours when its domain is one of ours or its
 * name is one of our people; else the company whose domain it has; else make a company from the
 * domain.
 */
export function stagedSuggestion(input: {
  address: string; name: string | null; internalDomains: readonly string[]; teamNames: readonly string[];
  companyByDomain: ReadonlyMap<string, { id: string; name: string }>; guessedCompanyId?: string | null; guessedCompanyName?: string | null;
}): StagedSuggestion {
  const domain = input.address.split('@')[1]?.toLowerCase() || '';
  if (input.internalDomains.includes(domain)) return { kind: 'INTERNAL', reason: `${domain} is one of our domains` };
  const name = (input.name || '').trim().toLowerCase();
  if (name && input.teamNames.some((t) => t.trim().toLowerCase() === name)) return { kind: 'INTERNAL', reason: `${input.name} is one of our people` };
  const hit = input.companyByDomain.get(domain);
  if (hit) return { kind: 'COMPANY', companyId: hit.id, reason: `${domain} is ${hit.name}'s domain` };
  if (input.guessedCompanyId) return { kind: 'COMPANY', companyId: input.guessedCompanyId, reason: `Guessed from the email it was on${input.guessedCompanyName ? ` with ${input.guessedCompanyName}` : ''}` };
  return { kind: 'CREATE', domain, reason: `No company has ${domain} yet` };
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The Coverage headline (spec 6.1): the highest past-cadence company first, then companies awaiting a tier. */
export function coverageHeadline(input: {
  top: { name: string; tierLabel: string | null; roleLabel: string | null; daysPast: number } | null;
  awaitingTier: number; scored: number; companies: number;
}): string {
  const tail = input.awaitingTier ? `${plural(input.awaitingTier, 'company', 'companies')} still ${input.awaitingTier === 1 ? 'needs' : 'need'} a tier` : '';
  if (input.top) {
    const who = [input.top.tierLabel, input.top.roleLabel?.toLowerCase()].filter(Boolean).join(' ');
    const head = `${who ? `${who.charAt(0).toUpperCase()}${who.slice(1)} ` : ''}${input.top.name} is ${plural(input.top.daysPast, 'day')} past cadence`;
    return tail ? `${head}, and ${tail}.` : `${head}.`;
  }
  if (!input.companies) return 'No companies yet: add one, or make companies from your role records in Setup.';
  if (input.scored) return tail ? `Every tiered relationship is on cadence, and ${tail}.` : 'Every tiered relationship is on cadence.';
  return tail ? `No company has a tier yet: ${tail}.` : 'No company is scored for cadence.';
}

/** The relationship story on a company's Overview (spec 7.5): the first template that fits. */
export function companyStory(input: {
  name: string; cadence: CadenceView; peopleTouched: number; people: number; signal: string | null;
}): string {
  const c = input.cadence;
  if (c.pastCadence && c.daysPast != null) {
    return `${input.name} is ${plural(c.daysPast, 'day')} past a ${c.cadence}-day cadence${input.peopleTouched === 0 && input.people > 0 ? `, and none of its ${plural(input.people, 'person', 'people')} has been touched in 90 days` : ''}.`;
  }
  if (input.signal) return `${input.signal}. ${c.daysSince == null ? 'Never touched.' : `Last touched ${c.daysSince === 0 ? 'today' : `${plural(c.daysSince, 'day')} ago`}.`}`;
  if (c.daysSince != null) return `${input.name} is current: last touched ${c.daysSince === 0 ? 'today' : `${plural(c.daysSince, 'day')} ago`}${c.tiered ? ` against a ${c.cadence}-day cadence` : ''}.`;
  return `${input.name} has never been contacted.`;
}

export type NextAction =
  | { kind: 'CALL'; contactId: string; contactName: string; daysPast: number }
  | { kind: 'OWNER' }
  | { kind: 'TIER' }
  | { kind: 'SEAT'; seat: string; seatLabel: string }
  | { kind: 'SIGNAL'; interactionId: string; signalType: string; label: string };

/** Next best actions (spec 7.6), in order, only those that apply. None means nothing urgent. */
export function nextActions(input: {
  cadence: CadenceView; primary: { id: string; name: string } | null; owner: string | null; reference: boolean;
  missing: readonly Seat[]; signals: ReadonlyArray<{ interactionId: string; signalType: string; label: string }>;
}): NextAction[] {
  const out: NextAction[] = [];
  if (input.cadence.pastCadence && input.primary) out.push({ kind: 'CALL', contactId: input.primary.id, contactName: input.primary.name, daysPast: input.cadence.daysPast ?? 0 });
  if (!input.owner && !input.reference) out.push({ kind: 'OWNER' });
  if (!input.cadence.tiered && !input.reference) out.push({ kind: 'TIER' });
  if (input.missing[0]) out.push({ kind: 'SEAT', seat: input.missing[0].code, seatLabel: input.missing[0].label });
  if (input.signals[0]) out.push({ kind: 'SIGNAL', ...input.signals[0] });
  return out;
}
