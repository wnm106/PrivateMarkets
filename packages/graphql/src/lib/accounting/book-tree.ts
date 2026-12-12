/**
 * The tree of funds on the Accounting page: funds grouped by strategy, and within a strategy a
 * master with its feeders and blockers kept together as one family (docs/NAVIGATION.md). Pure.
 */

export interface BookTreeRow { bookId: string; bookName: string; strategy?: string | null }
export interface BookHolding { holderId: string; investeeId: string; method?: string; share: number }

const NONE = 'No strategy set';
/** A strategy as its record says it, or its code made readable: DIRECT_LENDING reads Direct lending. */
export function strategyLabel(value: string | null | undefined): string {
  const text = (value || '').trim();
  if (!text) return NONE;
  if (!/^[A-Z0-9_]+$/.test(text)) return text;
  const words = text.toLowerCase().split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const pct = (share: number) => `${(Math.round((Number(share) || 0) * 1e6) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

/**
 * Strategies, each with its families. A family is the funds joined to each other by holdings; its
 * head is the fund most of the others are joined to (the master of a master-feeder), and the
 * family sits under the head's strategy. A fund joined to nothing is a family of one.
 */
export function bookTree(rows: ReadonlyArray<BookTreeRow>, holdings: ReadonlyArray<BookHolding> | null | undefined) {
  const book = new Map(rows.map((row) => [row.bookId, row]));
  const links = (holdings || []).filter((row) => book.has(row.holderId) && book.has(row.investeeId) && row.holderId !== row.investeeId);
  const joined = new Map<string, Set<string>>();
  for (const row of links) {
    joined.set(row.holderId, (joined.get(row.holderId) || new Set()).add(row.investeeId));
    joined.set(row.investeeId, (joined.get(row.investeeId) || new Set()).add(row.holderId));
  }
  const byName = (a: string, b: string) => book.get(a)!.bookName.localeCompare(book.get(b)!.bookName) || a.localeCompare(b);
  const seen = new Set<string>();
  const families: Array<{ key: string; headId: string; strategy: string; members: Array<{ bookId: string; depth: number; relation: string | null; short: string | null }> }> = [];
  for (const id of [...book.keys()].sort(byName)) {
    if (seen.has(id)) continue;
    const group: string[] = [];
    const queue = [id];
    while (queue.length) {
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      group.push(next);
      for (const other of joined.get(next) || []) queue.push(other);
    }
    const head = [...group].sort((a, b) => (joined.get(b)?.size || 0) - (joined.get(a)?.size || 0) || byName(a, b))[0];
    // Each other member is placed by the holding that joins it nearest to the head.
    const members = [{ bookId: head, depth: 0, relation: null as string | null, short: null as string | null }];
    const placed = new Set([head]);
    const walk = (from: string, depth: number) => {
      for (const other of [...(joined.get(from) || [])].sort(byName)) {
        if (placed.has(other)) continue;
        placed.add(other);
        const down = links.find((row) => row.holderId === from && row.investeeId === other);
        const up = links.find((row) => row.holderId === other && row.investeeId === from);
        const relation = up ? `Holds ${pct(up.share)} of ${book.get(from)!.bookName}` : down ? `${pct(down.share)} held by ${book.get(from)!.bookName}` : null;
        // The row sits under the fund it is joined to, so the tree shows the short form.
        members.push({ bookId: other, depth, relation, short: up ? `Holds ${pct(up.share)}` : down ? `${pct(down.share)} held` : null });
        walk(other, depth + 1);
      }
    };
    walk(head, 1);
    families.push({ key: head, headId: head, strategy: strategyLabel(book.get(head)!.strategy), members });
  }
  const labels = [...new Set(families.map((row) => row.strategy))].sort((a, b) => (a === NONE ? 1 : 0) - (b === NONE ? 1 : 0) || a.localeCompare(b));
  const strategies = labels.map((label) => {
    const own = families.filter((row) => row.strategy === label).sort((a, b) => byName(a.headId, b.headId));
    return { key: label, label, funds: own.reduce((sum, row) => sum + row.members.length, 0), families: own };
  });
  return {
    /** Whether any strategy is set: with none, the funds are one list and no strategy row is drawn. */
    byStrategy: labels.some((label) => label !== NONE),
    hasFamilies: families.some((row) => row.members.length > 1),
    strategies,
  };
}
export type BookTree = ReturnType<typeof bookTree>;
