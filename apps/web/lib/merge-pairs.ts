/**
 * How a possible-duplicate pair is read on Entity resolution: where each record sits,
 * which facts differ, and why the two were matched. No React, so the page and its
 * tests read pairs the same way.
 */

export interface PairStep { id: string; entityCode: string; entityName: string; domainCode: string }
export interface PairKeyPart { attributeCode: string; attributeName: string; value: string }
export interface PairContext {
  parentDomainCode?: string | null;
  path: PairStep[];
  otherParents?: number;
  key: PairKeyPart[];
}

export interface PairEntity {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
  createdAt?: string | null;
  context?: PairContext | null;
}

export interface PairReason {
  algorithm: string;
  label: string;
  leftValue: string;
  rightValue: string;
  leftAttribute: string;
  rightAttribute: string;
  similarity: number;
  deterministic: boolean;
}

export interface PairField {
  attributeCode: string;
  attributeName?: string | null;
  /** The left record's value. */
  survivorValue: string | null;
  /** The right record's value. */
  retiredValue: string | null;
  status: string;
}

export interface Pair {
  score: number;
  ruleName: string;
  reasons: PairReason[];
  fields?: PairField[];
  left: PairEntity;
  right: PairEntity;
}

/** "Open Item" from DEAL_OPEN_ITEM. */
export function typeName(code: string): string {
  return String(code || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** A plural heading for a record type. */
export function typePlural(code: string): string {
  const names: Record<string, string> = {
    ISSUER: 'Issuers',
    SECURITY: 'Securities',
    FUND: 'Funds',
    POSITION: 'Positions',
    DEAL: 'Deals',
    INVESTOR: 'Investors',
  };
  if (names[code]) return names[code];
  const single = typeName(code);
  if (/[^aeiou]y$/i.test(single)) return `${single.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/i.test(single)) return `${single}es`;
  return `${single}s`;
}

/** "SECURITY_NAME" to "Security name". */
export function fieldName(field: Pick<PairField, 'attributeCode' | 'attributeName'>): string {
  if (field.attributeName) return field.attributeName;
  const words = String(field.attributeCode).replace(/_/g, ' ').toLowerCase();
  return words.replace(/^\w/, (letter) => letter.toUpperCase()).replace(/\b(id|lei|cusip|isin|sedol|figi|cik|duns|ein|vat)\b/gi, (word) => word.toUpperCase());
}

/** The records above this one, outermost first, as one line: "Project Harbor › Closing". */
export function parentLine(entity: PairEntity): string {
  return (entity.context?.path ?? []).map((step) => step.entityName).join(' › ');
}

/** Whether the pair sits under the same parent, for the line that says so. */
export function sharedParent(pair: Pair): PairStep | null {
  const left = pair.left.context?.path.at(-1);
  const right = pair.right.context?.path.at(-1);
  return left && right && left.id === right.id ? left : null;
}

/** The pair's facts, oriented to the record kept and the one merged in. */
export function factsFor(pair: Pair, keepIsLeft: boolean): Array<{ code: string; name: string; keep: string | null; retire: string | null; differs: boolean; only: boolean }> {
  return (pair.fields ?? []).map((field) => {
    const keep = keepIsLeft ? field.survivorValue : field.retiredValue;
    const retire = keepIsLeft ? field.retiredValue : field.survivorValue;
    return {
      code: field.attributeCode,
      name: fieldName(field),
      keep,
      retire,
      differs: field.status === 'conflict',
      only: field.status === 'only_survivor' || field.status === 'only_retired',
    };
  });
}

function algorithmName(algorithm: string): string {
  if (algorithm === 'jaro_winkler') return 'Jaro-Winkler';
  if (algorithm === 'levenshtein') return 'Levenshtein';
  if (algorithm === 'jaccard') return 'Jaccard';
  return 'exact';
}

function sameText(left: string, right: string): boolean {
  const plain = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  return plain(left) === plain(right);
}

/** Whether the pair's names are the same text, case and spacing aside. A word-set score of 100% is not. */
export function namesIdentical(pair: Pair): boolean {
  return pair.reasons.some((reason) => !reason.deterministic && sameText(reason.leftValue, reason.rightValue));
}

/**
 * Each reason in plain words: "Same CUSIP: 12345", "Names identical", "Names 96% alike".
 * The name scores are one line: the closest of them, since they all compare the same names.
 */
export function reasonLines(pair: Pair): string[] {
  const lines: string[] = [];
  for (const reason of pair.reasons) {
    if (!reason.deterministic) continue;
    const line = `Same ${fieldName({ attributeCode: reason.leftAttribute })}: ${reason.leftValue}`;
    if (!lines.includes(line)) lines.push(line);
  }
  const names = pair.reasons.filter((reason) => !reason.deterministic && reason.algorithm !== 'jaccard');
  const words = pair.reasons.filter((reason) => !reason.deterministic && reason.algorithm === 'jaccard');
  if (namesIdentical(pair)) lines.push('Names identical');
  else if (names.length) {
    const best = names.reduce((top, reason) => (reason.similarity > top.similarity ? reason : top));
    lines.push(`Names ${Math.floor(best.similarity * 100)}% alike (${algorithmName(best.algorithm)})`);
  } else if (words.length) lines.push(`Names share ${Math.round(words[0].similarity * 100)}% of their words`);
  return lines;
}

/** What a reader should judge for this pair, in one sentence. */
export function judgeLine(pair: Pair): string {
  const exactKey = pair.reasons.some((reason) => reason.deterministic);
  const differing = (pair.fields ?? []).filter((field) => field.status === 'conflict').length;
  if (exactKey) return 'They share an identifier, so they are very likely one record entered twice.';
  const names = namesIdentical(pair) ? 'The names are identical' : 'The names are alike but not the same';
  if (differing > 0) return `${names}, but ${differing} fact${differing === 1 ? ' differs' : 's differ'}: check whether they are two real records.`;
  return `${names}. Compare every fact, or open both, to check they are one record.`;
}

/** "a deal", "an issuer". */
export function withArticle(words: string): string {
  return `${/^[aeiou]/i.test(words) ? 'an' : 'a'} ${words}`;
}

/** The record types in a list of pairs, most very-likely pairs first. */
export function typesInOrder<T extends Pair>(pairs: readonly T[], isVery: (pair: T) => boolean): string[] {
  const score = new Map<string, number>();
  for (const pair of pairs) {
    const code = pair.left.domainCode;
    score.set(code, (score.get(code) ?? 0) + (isVery(pair) ? 1000 : 1));
  }
  return [...score].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code);
}
