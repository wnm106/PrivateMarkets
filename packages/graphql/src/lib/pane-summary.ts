/**
 * A tab's pane summary: the few figures the Outlook pane shows for a record, chosen by hand.
 *
 * read_surface returns every tab of a record's surface, which is more than a side pane can show.
 * A surface declares, for each tab that matters, the fields to show and how to write them, with
 * the tabs in the order the pane shows them (most important first). The values come from the
 * tab's own published data, so they are the figures the page and the assistant read, at the same
 * As Of and Known dates and under the same row security. A tab with no pane summary falls back to
 * its first figures, as the pane read them before summaries (headlineFacts).
 *
 * See docs/SURFACE_TABS.md, "Pane summary", and docs/CRM.md, "Outlook add-in".
 */

/**
 * How a value is written. amount: a currency figure, written short (250.0m). percent: a figure
 * already in percent (10.1 is 10.1%). fraction: a share (0.101 is 10.1%). multiple: 1.3 is 1.30x.
 * bps: basis points. points: percentage points (2.5 pts). label: an upper-case code written in words (DIRECT_LENDING is Direct lending).
 * date: a day. number: a plain figure. text: as it is.
 */
export type PaneFormat = 'text' | 'label' | 'date' | 'amount' | 'number' | 'percent' | 'fraction' | 'multiple' | 'bps' | 'points' | 'yesNo';

export interface PaneField {
  /** The label the pane shows, in plain words. */
  label: string;
  /** Where the value is in the tab's data, as a dotted path ("deal.stage"). */
  path?: string;
  /** Or a value worked out from the tab's data (a count of breaches, say). Return null to leave the line out. */
  value?: (data: Record<string, unknown>) => unknown;
  /**
   * Or several lines named by the data itself (a borrower's headline financials, say), each with its
   * own label. label is then not shown. Lines with no value are left out.
   */
  rows?: (data: Record<string, unknown>) => Array<{ label: string; value: unknown }>;
  format?: PaneFormat;
}

/** A surface's pane summary: the fields for each tab, by tab key, in the order the pane shows the tabs. */
export type PaneSummary = Record<string, readonly PaneField[]>;

export interface PaneFact {
  label: string;
  /** The value as the tab publishes it; the pane writes it by format. */
  value: string | number | boolean;
  format?: PaneFormat;
}

export interface PaneTab {
  key: string;
  label: string;
  /** True when the facts come from the tab's pane summary, false when they are its first figures. */
  summary: boolean;
  facts: PaneFact[];
}

/** How many tabs the pane shows for a record, and how many lines a tab without a summary shows. */
export const PANE_TABS = 4;
export const PANE_FALLBACK_FACTS = 8;

interface TabLike { label: string; data: Record<string, unknown> | null }

/** The value at a dotted path, or undefined. */
export function valueAt(data: unknown, path: string): unknown {
  let at: unknown = data;
  for (const part of path.split('.')) {
    if (at == null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

const scalar = (value: unknown): value is string | number | boolean =>
  (typeof value === 'string' && value.trim() !== '') || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean';

/** One tab's pane summary, read from its data: each field with a value, in the order declared. */
export function summaryFacts(data: Record<string, unknown> | null, fields: readonly PaneField[]): PaneFact[] {
  if (!data) return [];
  const out: PaneFact[] = [];
  for (const field of fields) {
    if (field.rows) {
      let rows: Array<{ label: string; value: unknown }> = [];
      try { rows = field.rows(data) || []; } catch { rows = []; }
      for (const row of rows) {
        if (row && typeof row.label === 'string' && row.label && scalar(row.value)) out.push({ label: row.label, value: row.value, ...(field.format ? { format: field.format } : {}) });
      }
      continue;
    }
    let value: unknown;
    try {
      value = field.value ? field.value(data) : field.path ? valueAt(data, field.path) : undefined;
    } catch {
      value = undefined;
    }
    if (scalar(value)) out.push({ label: field.label, value, ...(field.format ? { format: field.format } : {}) });
  }
  return out;
}

const SKIP = new Set(['asOf', 'inView', 'note', 'readFrom']);

/** camelCase or snake_case to "Sentence case". */
export function labelOf(key: string): string {
  const words = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/**
 * A tab's first figures, for a tab with no pane summary: its own figures and words, one level into
 * grouped figures, and each list as a count. This is how the pane read every tab before summaries.
 */
export function headlineFacts(data: unknown, limit = PANE_FALLBACK_FACTS): PaneFact[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out: PaneFact[] = [];
  const listed = (n: number): PaneFact['value'] => `${n} listed`;
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (out.length >= limit) break;
    if (SKIP.has(key)) continue;
    if (scalar(value)) { out.push({ label: labelOf(key), value }); continue; }
    if (Array.isArray(value)) {
      if (value.length) out.push({ label: labelOf(key), value: listed(value.length) });
      continue;
    }
    if (value && typeof value === 'object') {
      const rows = (value as Record<string, unknown>).rows;
      if (typeof rows === 'number') { out.push({ label: labelOf(key), value: listed(rows) }); continue; }
      for (const [inner, innerValue] of Object.entries(value as Record<string, unknown>)) {
        if (out.length >= limit) break;
        if (scalar(innerValue)) out.push({ label: `${labelOf(key)}: ${labelOf(inner).toLowerCase()}`, value: innerValue });
      }
    }
  }
  return out;
}

/**
 * The tabs as the pane shows them: the tabs with a pane summary first, in the summary's order, then
 * the others in the surface's order with their first figures. Tabs with nothing to show are left
 * out. Every tab is returned; the pane keeps the first PANE_TABS.
 */
export function paneTabs(tabs: Record<string, TabLike>, summary?: PaneSummary | null): PaneTab[] {
  const declared = Object.keys(summary || {}).filter((key) => key in tabs);
  const rest = Object.keys(tabs).filter((key) => !declared.includes(key));
  const out: PaneTab[] = [];
  for (const key of [...declared, ...rest]) {
    const tab = tabs[key];
    const fields = summary?.[key];
    const facts = fields ? summaryFacts(tab.data, fields) : headlineFacts(tab.data);
    if (facts.length) out.push({ key, label: tab.label, summary: Boolean(fields), facts });
  }
  return out;
}

/** For a summary that counts the rows of a list in the tab's data. Null when it is not a list. */
export function countWhere(list: unknown, test: (row: Record<string, unknown>) => boolean): number | null {
  if (!Array.isArray(list)) return null;
  return list.filter((row) => row && typeof row === 'object' && test(row as Record<string, unknown>)).length;
}

/** For a summary that totals one figure over a list in the tab's data. Null when it is not a list. */
export function sumOf(list: unknown, key: string): number | null {
  if (!Array.isArray(list)) return null;
  return list.reduce((sum: number, row) => sum + (Number((row as Record<string, unknown>)?.[key]) || 0), 0);
}
