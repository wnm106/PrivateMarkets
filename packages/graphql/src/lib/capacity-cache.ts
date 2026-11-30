/**
 * Compliance capacity for a deal, kept for a few minutes per user.
 *
 * The allocation grid previews the deal on open and again after every hold or
 * adjustment edit. Capacity is read from $1 probes of each security, so it
 * depends on the funds, the securities, the As Of and Knowledge dates and the
 * caller's access, never on the amounts being edited. Reading it costs two
 * evaluations of every scored rule on every fund, several seconds on a deal
 * with a dozen funds, so an edit reuses the lines solved on open.
 *
 * A deal's capacity leaves out that deal's own saved proposals, so committing
 * it keeps its entries and its next preview reuses them. Committing does put
 * its proposals in every other deal's books on the same funds, so their
 * entries are dropped. A failed read is not kept.
 */

export const CAPACITY_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 100;

interface Entry<T> {
  dealId: string;
  storedAt: number;
  value: Promise<T>;
}

const entries = new Map<string, Entry<unknown>>();

export interface CapacityCacheKeyParts {
  /** Who is asking: capacity reads only what the caller may read. */
  scope: string;
  dealId: string;
  dealCode: string;
  asOf: string;
  /** The Knowledge date the user set, or null for "now". */
  knowledgeInput: string | null | undefined;
  fundIds: string[];
  legs: Array<{ securityId: string; unfunded: boolean }>;
}

export function capacityCacheKey(parts: CapacityCacheKeyParts): string {
  const funds = [...parts.fundIds].sort().join(',');
  const legs = parts.legs.map((leg) => `${leg.securityId}:${leg.unfunded ? 'u' : 'f'}`).sort().join(',');
  // A Knowledge date of today or later reads as now (knowledgeInstant), so it shares now's entry.
  const given = String(parts.knowledgeInput ?? '').trim();
  const today = new Date().toISOString().slice(0, 10);
  const knowledge = !given || (/^\d{4}-\d{2}-\d{2}$/.test(given) && given >= today) ? 'now' : given;
  return [parts.scope, parts.dealId, parts.dealCode, parts.asOf, knowledge, funds, legs].join('|');
}

/** The cached value for key, or the one read now and kept. Concurrent callers share one read. */
export function cachedCapacity<T>(key: string, dealId: string, read: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = entries.get(key) as Entry<T> | undefined;
  if (hit && now - hit.storedAt < CAPACITY_CACHE_TTL_MS) return hit.value;
  if (hit) entries.delete(key);

  const value = read();
  entries.set(key, { dealId, storedAt: now, value });
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return value;
}

/**
 * Drop every other deal's entries, for every user: a committed deal's proposals
 * are in their books. The committed deal's own entries stay, because its
 * capacity is read without its own proposals (compliance.include_in_scenario:
 * a variant of a deal leaves out that deal's saved proposals).
 */
export function forgetOtherDealsCapacity(dealId: string): void {
  for (const [key, entry] of entries) if (entry.dealId !== dealId) entries.delete(key);
}

/** For tests. */
export function clearCapacityCache(): void {
  entries.clear();
}
