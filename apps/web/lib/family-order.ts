/**
 * Items in family order: each item, then the items nested under it, keeping the order given among
 * siblings. An item whose parent is not among them stands at the top level. Depth 0 is the top.
 */
export function familyOrder<N>(items: readonly N[], idOf: (item: N) => string | null, parentOf: ReadonlyMap<string, string>): Array<{ item: N; depth: number }> {
  const present = new Set<string>();
  for (const item of items) {
    const id = idOf(item);
    if (id != null) present.add(id);
  }
  const shownParent = (id: string) => {
    const seen = new Set([id]);
    let up = parentOf.get(id);
    while (up != null && !present.has(up) && !seen.has(up)) {
      seen.add(up);
      up = parentOf.get(up);
    }
    return up != null && present.has(up) && up !== id ? up : null;
  };
  const kids = new Map<string, N[]>();
  const roots: N[] = [];
  for (const item of items) {
    const id = idOf(item);
    const parent = id == null ? null : shownParent(id);
    if (parent == null) roots.push(item);
    else kids.set(parent, [...(kids.get(parent) ?? []), item]);
  }
  const out: Array<{ item: N; depth: number }> = [];
  const done = new Set<N>();
  const visit = (item: N, depth: number) => {
    if (done.has(item)) return;
    done.add(item);
    out.push({ item, depth });
    const id = idOf(item);
    for (const kid of (id == null ? undefined : kids.get(id)) ?? []) visit(kid, depth + 1);
  };
  for (const item of roots) visit(item, 0);
  // Rows in a loop of parents have no top; they stand at the top level.
  for (const item of items) visit(item, 0);
  return out;
}
