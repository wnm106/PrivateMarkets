import type { DomainNavItem, DomainNavRow } from './domain-nav';

/** The query as it is compared: trimmed, lower-case, single spaces between words. */
export function normalizeMenuQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** True when every word in the query appears in the label, ignoring case. */
export function menuLabelMatches(label: string, query: string): boolean {
  const needle = normalizeMenuQuery(query);
  if (!needle) return false;
  const haystack = label.toLowerCase();
  return needle.split(' ').every((word) => haystack.includes(word));
}

export interface MenuSectionMatch<T> {
  /** The section's own name matched, so all its children are shown. */
  labelMatched: boolean;
  items: T[];
}

/**
 * Filters one sidebar section. A child matching keeps the parent section and only the
 * matching children; the parent's own name matching keeps the whole section.
 */
export function filterMenuSection<T extends { label: string }>(
  sectionLabel: string,
  items: readonly T[],
  query: string,
): MenuSectionMatch<T> | null {
  const needle = normalizeMenuQuery(query);
  if (!needle) return { labelMatched: false, items: [...items] };
  if (menuLabelMatches(sectionLabel, needle)) return { labelMatched: true, items: [...items] };
  const matched = items.filter((item) => menuLabelMatches(item.label, needle));
  return matched.length > 0 ? { labelMatched: false, items: matched } : null;
}

/**
 * Filters the nested Domains list. A matching domain is kept with its ancestor domains so
 * its nesting stays readable; siblings that do not match are left out. Group headings are
 * shown only before the first remaining domain of each group.
 */
export function filterDomainRows<T extends DomainNavItem>(
  rows: readonly DomainNavRow<T>[],
  query: string,
  showAll = false,
): DomainNavRow<T>[] {
  const needle = normalizeMenuQuery(query);
  if (!needle || showAll) {
    return rows.map((row, index) => ({
      ...row,
      showGroup: index === 0 || rows[index - 1].domain.groupName !== row.domain.groupName,
    }));
  }

  const byCode = new Map(rows.map((row) => [row.domain.code, row]));
  const included = new Set<string>();
  for (const row of rows) {
    if (!menuLabelMatches(row.domain.name, needle)) continue;
    let current: T | undefined = row.domain;
    const seen = new Set<string>();
    while (current && !seen.has(current.code)) {
      seen.add(current.code);
      if (!byCode.has(current.code)) break;
      included.add(current.code);
      current = current.parentCode ? byCode.get(current.parentCode)?.domain : undefined;
    }
  }

  const filtered: DomainNavRow<T>[] = [];
  let lastGroup: string | null = null;
  for (const row of rows) {
    if (!included.has(row.domain.code)) continue;
    const showGroup = row.domain.groupName !== lastGroup;
    filtered.push({ domain: row.domain, depth: row.depth, showGroup });
    lastGroup = row.domain.groupName;
  }
  return filtered;
}
