/**
 * What the pane shows for each record beside an email (docs/CRM.md, "Outlook add-in").
 * Free of Office and the DOM so it can be tested on its own.
 */
import type { AddressMatch } from './message';

export interface EmailRecord {
  id: string;
  name: string;
  domainCode: string;
  domainName: string;
  why: string[];
  tagged: boolean;
  href: string;
  card: Record<string, unknown> | null;
}

export interface SyncedParty { entityId: string | null; address: string | null; name: string | null; role: string; internal: boolean }

export interface SyncedEmail {
  id: string;
  subject: string;
  occurredAt: string;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string | null;
  private: boolean;
  documentId: string | null;
  parties: SyncedParty[];
  attachments: Array<{ fileName: string }>;
}

export interface EmailContext {
  asOf: string;
  canWrite: boolean;
  synced: SyncedEmail | null;
  addresses: AddressMatch[];
  records: EmailRecord[];
}

export interface Fact { label: string; value: string }

export const STALE_LABEL: Record<string, string> = { CURRENT: 'Current', DUE: 'Due soon', STALE: 'Stale', NEVER: 'Never contacted', UNSCORED: 'Not scored' };
export const STALE_TONE: Record<string, string> = { CURRENT: 'known', DUE: 'new', STALE: 'bad', NEVER: 'plain', UNSCORED: 'plain' };

const str = (value: unknown) => (value == null || value === '' ? null : String(value));

export function day(value: unknown): string {
  const text = str(value);
  if (!text) return '—';
  const date = new Date(text.length === 10 ? `${text}T00:00:00Z` : text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** "12 days, against every 30" */
export function staleText(card: Record<string, unknown>): string {
  const days = card.daysSince;
  const cadence = card.cadenceDays;
  if (days == null) return cadence ? `No touch yet; aim for every ${cadence} days` : 'No touch yet';
  return `${days} day${days === 1 ? '' : 's'} since, against every ${cadence ?? '—'}`;
}

/** The headline facts of a person's or company's CRM card. */
export function cardFacts(card: Record<string, unknown>): Fact[] {
  const kpis = (card.kpis || {}) as Record<string, unknown>;
  const last90 = (kpis.last90 || {}) as Record<string, unknown>;
  const facts: Array<Fact | null> = [
    { label: 'Last touch', value: card.lastTouch ? `${day(card.lastTouch)}${card.lastTouchKind ? ` · ${card.lastTouchKind}` : ''}${card.lastTouchWith ? ` with ${card.lastTouchWith}` : ''}` : 'never' },
    { label: 'Staleness', value: staleText(card) },
    { label: 'Touches, 90 days', value: `${last90.total ?? 0}${kpis.trend != null ? ` (${Number(kpis.trend) > 0 ? '+' : ''}${kpis.trend} on the 90 before)` : ''}` },
  ];
  if (card.kind === 'company') {
    facts.push(
      card.roles && (card.roles as unknown[]).length ? { label: 'Roles', value: (card.roles as string[]).join(', ') } : null,
      card.tier ? { label: 'Coverage tier', value: String(card.tier) } : null,
      card.owner ? { label: 'Coverage owner', value: String(card.owner) } : null,
      kpis.activePeople ? { label: 'People touched, 90 days', value: `${kpis.peopleTouched90 ?? 0} of ${kpis.activePeople}` } : null,
    );
  } else {
    facts.push(
      card.title || card.role ? { label: 'Role', value: [card.title, card.mainCompany ? `at ${card.mainCompany}` : null].filter(Boolean).join(' ') || String(card.role) } : null,
      card.email ? { label: 'Email', value: String(card.email) } : null,
      card.workPhone || card.mobile ? { label: 'Phone', value: [card.workPhone, card.mobile].filter(Boolean).join(' · ') } : null,
      card.coverageOwner ? { label: 'Coverage owner', value: String(card.coverageOwner) } : null,
    );
  }
  facts.push(kpis.openTasks ? { label: 'Open tasks', value: `${kpis.openTasks}${kpis.nextTaskDue ? `, next due ${day(kpis.nextTaskDue)}` : ''}` } : null);
  return facts.filter((fact): fact is Fact => Boolean(fact));
}

/** The latest few interactions on a card. */
export function cardActivity(card: Record<string, unknown>, limit = 3): Array<{ when: string; kind: string; subject: string; with: string }> {
  const activity = (card.activity || {}) as { recent?: Array<Record<string, unknown>> };
  return (activity.recent || []).slice(0, limit).map((row) => ({
    when: day(row.when), kind: String(row.kind || ''), subject: String(row.subject || ''),
    with: Array.isArray(row.with) ? (row.with as string[]).slice(0, 3).join(', ') : '',
  }));
}

/** camelCase or snake_case to "Sentence case". */
export function labelOf(key: string): string {
  const words = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

const SKIP = new Set(['asOf', 'inView', 'note', 'readFrom']);

function shown(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) ? day(value) : value.length > 120 ? `${value.slice(0, 117)}…` : value;
  return null;
}

/**
 * The headline facts of one surface tab, as read_surface returns it: its own figures and
 * words, one level into grouped figures, and each list as a count. A tab's data is the
 * story its surface publishes, so this reads any record type without knowing it.
 */
export function tabFacts(data: unknown, limit = 10): Fact[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out: Fact[] = [];
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (out.length >= limit) break;
    if (SKIP.has(key)) continue;
    const text = shown(value);
    if (text != null) { out.push({ label: labelOf(key), value: text }); continue; }
    if (Array.isArray(value)) {
      if (value.length) out.push({ label: labelOf(key), value: `${value.length} listed` });
      continue;
    }
    if (value && typeof value === 'object') {
      const rows = (value as Record<string, unknown>).rows;
      if (typeof rows === 'number') { out.push({ label: labelOf(key), value: `${rows} listed` }); continue; }
      for (const [inner, innerValue] of Object.entries(value as Record<string, unknown>)) {
        if (out.length >= limit) break;
        const innerText = shown(innerValue);
        if (innerText != null) out.push({ label: `${labelOf(key)}: ${labelOf(inner).toLowerCase()}`, value: innerText });
      }
    }
  }
  return out;
}
