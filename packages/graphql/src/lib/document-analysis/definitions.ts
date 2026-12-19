/**
 * Defined terms, followed to the definitions they lean on.
 *
 * A covenant reads "Consolidated EBITDA"; its definition reads "Permitted
 * Acquisition"; that one reads "Unrestricted Subsidiary". The reader gives each
 * definition its own passage tagged `term:<the term>` (docs/DOCUMENTS.md), so the
 * graph is built from those passages: a definition refers to every other defined
 * term it uses, capitalized as an agreement capitalizes them.
 */

export interface DefinitionPassage {
  id: string;
  /** As tagged: lower case. */
  term: string;
  text: string;
}

export interface ResolvedDefinition extends DefinitionPassage {
  /** How it was reached: the term the clause used first, then each definition on the way. */
  via: string[];
  depth: number;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class DefinitionGraph {
  private readonly byTerm = new Map<string, DefinitionPassage>();
  private readonly pattern: RegExp | null;
  private readonly edges = new Map<string, string[]>();

  constructor(passages: readonly DefinitionPassage[]) {
    for (const passage of passages) {
      const term = passage.term.trim().toLowerCase();
      if (term.length >= 3 && !this.byTerm.has(term)) this.byTerm.set(term, { ...passage, term });
    }
    // Longest first, so "Consolidated Total Net Leverage Ratio" wins over "Consolidated".
    const terms = [...this.byTerm.keys()].sort((a, b) => b.length - a.length);
    // A plural or possessive is the same term: "Permitted Acquisitions", "the Borrower's".
    this.pattern = terms.length ? new RegExp(`(?<![A-Za-z])(${terms.map(escape).join('|')})(?:'s|s|es)?(?![A-Za-z])`, 'gi') : null;
  }

  get size(): number {
    return this.byTerm.size;
  }

  /** The defined terms a text uses, in the order it first uses them. Only a use that starts with a capital counts, as a defined term does. */
  termsIn(text: string, exclude?: string): string[] {
    if (!this.pattern) return [];
    const found: string[] = [];
    for (const match of text.matchAll(this.pattern)) {
      const used = match[1];
      if (used[0] !== used[0].toUpperCase() || used[0] === used[0].toLowerCase()) continue;
      const term = used.toLowerCase();
      if (term !== exclude && !found.includes(term)) found.push(term);
    }
    return found;
  }

  private refersTo(term: string): string[] {
    if (!this.edges.has(term)) {
      const passage = this.byTerm.get(term);
      this.edges.set(term, passage ? this.termsIn(passage.text, term) : []);
    }
    return this.edges.get(term)!;
  }

  /**
   * The definitions behind some clauses, nearest first, followed to `depth` levels, and kept under
   * `budget` characters. A term reached two ways is listed once, by its shortest path.
   */
  resolve(texts: readonly string[], options: { depth?: number; budget?: number } = {}): ResolvedDefinition[] {
    const depth = options.depth ?? 3;
    const budget = options.budget ?? 30000;
    const out: ResolvedDefinition[] = [];
    const seen = new Set<string>();
    let queue: Array<{ term: string; via: string[] }> = [];
    for (const text of texts) {
      for (const term of this.termsIn(text)) {
        if (!seen.has(term)) {
          seen.add(term);
          queue.push({ term, via: [term] });
        }
      }
    }
    let used = 0;
    for (let level = 1; level <= depth && queue.length; level += 1) {
      const next: typeof queue = [];
      for (const { term, via } of queue) {
        const passage = this.byTerm.get(term)!;
        if (used + passage.text.length > budget) continue;
        used += passage.text.length;
        out.push({ ...passage, via, depth: level });
        for (const child of this.refersTo(term)) {
          if (seen.has(child)) continue;
          seen.add(child);
          next.push({ term: child, via: [...via, child] });
        }
      }
      queue = next;
    }
    return out;
  }

  /** The chain from a term to the definitions under it, in words: "consolidated ebitda > permitted acquisition". */
  chainsFrom(term: string, depth = 3): string[] {
    const chains: string[] = [];
    const walk = (current: string, path: string[]) => {
      if (chains.length >= 20) return;
      const children = this.refersTo(current).filter((child) => !path.includes(child));
      if (children.length === 0 || path.length >= depth) {
        if (path.length > 1) chains.push(path.join(' > '));
        return;
      }
      for (const child of children) walk(child, [...path, child]);
    };
    if (this.byTerm.has(term)) walk(term, [term]);
    return chains;
  }
}
