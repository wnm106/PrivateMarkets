/**
 * What a data quality rule is called for a business reader. A rule has a code
 * for tools and a name for people; anything shown to a person, or read by the
 * assistant on their behalf, uses the name.
 *
 * Proposals and suggestions filed before this was enforced carry the code in
 * their label, sometimes as "CODE (Name)". Both are read here rather than shown
 * as written, so an older suggestion reads as well as a new one.
 */
export function ruleDisplayName(code: string | null | undefined, ...names: Array<string | null | undefined>): string {
  const ruleCode = (code ?? '').trim();
  /** "CODE (Name)" -> Name. A name with parentheses of its own, like "Cost (net)", is left whole. */
  const nameIn = (value: string): { name: string; newRule: boolean } => {
    const match = /^([A-Za-z][A-Za-z0-9_]*)\s*\((.+)\)$/.exec(value);
    const prefix = match?.[1] ?? '';
    const inner = match?.[2]?.trim() ?? '';
    const codeLike = prefix !== '' && (prefix === prefix.toUpperCase() || prefix.includes('_'));
    if (!codeLike) return { name: '', newRule: false };
    if (inner.toLowerCase() === 'new') return { name: '', newRule: true };
    return { name: inner, newRule: false };
  };
  for (const value of names) {
    const name = (value ?? '').trim();
    if (!name || name.toUpperCase() === ruleCode.toUpperCase()) continue;
    const read = nameIn(name);
    if (read.name) return read.name;
    // "CODE (new)" marks a rule that does not exist yet; its name comes later, or from the code.
    if (read.newRule) continue;
    return name;
  }
  const fromCode = nameIn(ruleCode).name || ruleCode;
  if (!fromCode) return 'This rule';
  return fromCode
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** The tools whose target is a data quality rule rather than a record. */
export const RULE_TARGET_TOOLS = new Set(['suggest_dq_rule_change', 'save_dq_rule', 'set_dq_rule_for_client']);
