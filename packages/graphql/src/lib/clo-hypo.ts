/**
 * The pure parts of a CLO hypo (clo-hypo-store.ts loads and scores it): matching a typed name to a
 * security, rounding a "max buy" to a tradable par, and the before and after split of the book.
 * No test is worked out here; tests come from the compliance engine's pro forma.
 */

/** The words in what a person typed: "BrightwaterTLB" is Brightwater, TLB; "Cedar healthTLA" is Cedar, health, TLA. */
export function nameTokens(query: string): string[] {
  const words = query.replace(/^@+/, '').match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [];
  return words.map((w) => w.toLowerCase());
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** "TLB" typed for a loan named "Term Loan B": the words the abbreviation stands for, else the word itself. */
function spelledOut(tokens: string[]): string[] {
  return tokens.flatMap((t) => {
    const m = t.match(/^tl([a-z])?$/);
    return m ? ['term', 'loan', ...(m[1] ? [m[1]] : [])] : [t];
  });
}

/** Where the words fall in the name, in order: the gap they leave, or null when one is missing. */
function inOrder(tokens: string[], lower: string): number | null {
  let at = 0;
  let span = 0;
  for (const token of tokens) {
    const i = lower.indexOf(token, at);
    if (i < 0) return null;
    span += i - at;
    at = i + token.length;
  }
  return span + Math.max(0, lower.length - at) / 1000;
}

/**
 * How well a typed name fits a record's name: null when it does not, else a rank where lower is better.
 * Every word must appear in the name, in order; "TLB" also fits a name that spells it "Term Loan B". A name
 * typed as one lower-case run ("brightwatertlb") fits when it is contained in the name with its spaces taken out.
 */
export function matchRank(query: string, label: string): number | null {
  const q = squash(query);
  const l = squash(label);
  if (!q || !l) return null;
  if (q === l) return 0;
  const lower = label.toLowerCase();
  const tokens = nameTokens(query);
  const fits = [inOrder(tokens, lower), inOrder(spelledOut(tokens), lower)].filter((r): r is number => r != null);
  if (fits.length) return 1 + Math.min(...fits);
  const i = l.indexOf(q);
  return i < 0 ? null : 500 + i;
}

/** The largest par a max buy takes: the capacity rounded down to the step, capped at the size on offer. */
export function maxBuyPar(capacityPar: number | null, offerSize: number | null, step = 10_000): number | null {
  if (capacityPar == null) return offerSize != null && offerSize > 0 ? Math.floor(offerSize / step) * step || null : null;
  const cap = offerSize != null && offerSize > 0 ? Math.min(capacityPar, offerSize) : capacityPar;
  const par = Math.floor(cap / step) * step;
  return par > 0 ? par : 0;
}

export interface BookLine { key: string; label: string; par: number }
export interface SplitRow { label: string; beforePct: number; afterPct: number; changePts: number; beforePar: number; afterPar: number }

/**
 * A split of the book before and after the trades: each bucket's share of collateral par on both sides,
 * the biggest movers first. `before` is the booked holdings; `after` adds each leg's signed par.
 */
export function splitChange(before: BookLine[], legs: BookLine[], limit = 12): SplitRow[] {
  const sum = (rows: BookLine[]) => rows.reduce((s, r) => s + r.par, 0);
  const afterLines = [...before, ...legs];
  const totalBefore = sum(before);
  const totalAfter = sum(afterLines);
  const labels = new Map<string, string>();
  const par = (rows: BookLine[]) => {
    const m = new Map<string, number>();
    for (const r of rows) { labels.set(r.key, r.label); m.set(r.key, (m.get(r.key) ?? 0) + r.par); }
    return m;
  };
  const b = par(before);
  const a = par(afterLines);
  const out: SplitRow[] = [];
  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const bp = b.get(key) ?? 0;
    const ap = Math.max(0, a.get(key) ?? 0);
    const beforePct = totalBefore ? (bp / totalBefore) * 100 : 0;
    const afterPct = totalAfter ? (ap / totalAfter) * 100 : 0;
    out.push({ label: labels.get(key) ?? key, beforePar: bp, afterPar: ap, beforePct, afterPct, changePts: afterPct - beforePct });
  }
  return out.sort((x, y) => Math.abs(y.changePts) - Math.abs(x.changePts) || y.afterPar - x.afterPar).slice(0, limit);
}
