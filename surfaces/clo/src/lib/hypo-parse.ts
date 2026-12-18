/**
 * What a person types in the Hypo chat, turned into trades. Pure: no React, no platform call.
 *
 *   @BrightwaterTLB $5M, @Cedar healthTLA -3M       a buy of 5 million and a sale of 3 million
 *   @BrightwaterTLB max                             the most the tests allow
 *   @BrightwaterTLB 5M at 99.5                      at a price (else held, offer, then 100)
 *   @BrightwaterTLB 5M @ 99.5, 5M 99.5, 99.5 5M     the same: the price may follow or lead the size
 *   @BrightwaterTLB sell 3M                         the word sets the side
 *   clear | undo | remove @BrightwaterTLB           edit the list
 *
 * Positive par buys and negative par sells. An amount under 1,000 needs a unit (K, M or B): "@X 5"
 * is refused rather than guessed. A bare number of up to MAX_PRICE beside a size is its price.
 */

export interface ParsedTrade { query: string; par: number | null; max: boolean; price: number | null }

export type HypoCommand = { kind: 'clear' } | { kind: 'undo' } | { kind: 'remove'; query: string };

export interface ParsedChat { trades: ParsedTrade[]; command: HypoCommand | null; problems: string[] }

const UNIT: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, mn: 1e6, b: 1e9, bn: 1e9 };

/** "5M", "$5m", "-3M", "$-3M", "2.5mm", "750k", "1,250,000" as dollars; null when it is not an amount or lacks a unit. */
export function parseAmount(raw: string): number | null {
  const m = raw.trim().match(/^([+-]?)\s*\$?\s*([+-]?)\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(k|mm|mn|m|bn|b)?$/i);
  if (!m) return null;
  const n = Number(m[3].replace(/,/g, ''));
  if (!Number.isFinite(n) || n === 0) return null;
  const unit = m[4] ? UNIT[m[4].toLowerCase()] : 1;
  if (!m[4] && n < 1000) return null;
  const negative = m[1] === '-' || m[2] === '-';
  return (negative ? -1 : 1) * Math.round(n * unit);
}

const AMOUNT = String.raw`[+-]?\s*\$?\s*[+-]?\s*(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*(?:k|mm|mn|m|bn|b)?`;
const PRICE = String.raw`\d+(?:\.\d+)?`;
const AT = String.raw`(?:at|px|price|@)`;
const SIDE = String.raw`(?:(buy|sell)\s+)?`;
/** Size first, price after it: "@X 5M", "@X -2M at 99", "@X -2M @ 99", "@X -2M 99", "@X sell 2M at 99". */
const SIZE_FIRST = new RegExp(String.raw`^(.*?)[\s:=]+${SIDE}(max|${AMOUNT})(?:\s*${AT}\s*(${PRICE})|\s+(${PRICE}))?$`, 'i');
/** Price first, size after it: "@X 99 -2M", "@X at 99 5M", "@X at 99 sell 2M". */
const PRICE_FIRST = new RegExp(String.raw`^(.*?)[\s:=]+(?:${AT}\s*)?(${PRICE})\s+${SIDE}(max|${AMOUNT})$`, 'i');

/** The highest price a trade line accepts, so a stray number is not read as a price of 5,000. */
export const MAX_PRICE = 200;

const FORMS = 'Write it as @Name 5M, @Name -3M at 99 or @Name max.';

interface Tail { query: string; side: string; size: string; priceText: string | null }

const sizeReads = (size: string) => size.toLowerCase() === 'max' || parseAmount(size) != null;
const priceReads = (p: string | null) => p == null || (Number(p) > 0 && Number(p) <= MAX_PRICE);

/**
 * Splits "name size price" in whichever order it was typed. Price first is taken only when both its price and
 * its size read ("@Loan B 99 -2M"); otherwise size first ("@Loan B -2M 99", "@Loan B 5M").
 */
function splitTail(text: string): Tail | null {
  const b = text.match(PRICE_FIRST);
  if (b && sizeReads(b[4]) && priceReads(b[2])) return { query: b[1], priceText: b[2], side: b[3] || '', size: b[4] };
  const a = text.match(SIZE_FIRST);
  if (a) return { query: a[1], side: a[2] || '', size: a[3], priceText: a[4] ?? a[5] ?? null };
  if (b) return { query: b[1], priceText: b[2], side: b[3] || '', size: b[4] };
  return null;
}

/**
 * One "@name size [at price]" segment. The price may come before or after the size. A name picked from the
 * list is taken whole, so a name that ends in a number ("Northgate TLB 2") is not misread as a price.
 */
function parseSegment(segment: string, names: readonly string[]): { trade: ParsedTrade | null; problem: string | null } {
  const text = segment.trim().replace(/^[,;\s]+/, '').replace(/[,;\s]+$/, '');
  const known = names
    .filter((n) => n && text.length > n.length && text.slice(0, n.length).toLowerCase() === n.toLowerCase() && /[\s:=]/.test(text[n.length]))
    .sort((x, y) => y.length - x.length)[0];
  const tail = known ? splitTail(`_${text.slice(known.length)}`) : splitTail(text);
  if (!tail) return { trade: null, problem: `Could not read “@${text}”. ${FORMS}` };
  const query = known ? text.slice(0, known.length) : tail.query.trim();
  if (!query) return { trade: null, problem: 'Name a security after the @.' };
  const side = tail.side.toLowerCase();
  const { size, priceText } = tail;
  let price: number | null = null;
  if (priceText != null) {
    if (!priceReads(priceText)) return { trade: null, problem: `“${priceText}” for @${query} is not a price. A price is per 100 of par, such as 99 or 101.25.` };
    price = Number(priceText);
  }
  if (size.toLowerCase() === 'max') {
    if (side === 'sell') return { trade: null, problem: `“@${query} sell max” is not supported: give the par to sell.` };
    return { trade: { query, par: null, max: true, price }, problem: null };
  }
  const amount = parseAmount(size);
  if (amount == null) {
    const bare = size.trim();
    const problem = /^\d+(?:\.\d+)?$/.test(bare) && Number(bare) <= MAX_PRICE
      ? `“${bare}” for @${query} reads as a price, but there is no size. Give the size with a unit, for example @${query} 2M at ${bare} or @${query} -2M at ${bare}.`
      : `“${bare}” for @${query} is not a size. Use 5M, 750K or 1,250,000 (under 1,000 needs a unit), then “at 99” for a price.`;
    return { trade: null, problem };
  }
  const par = side === 'sell' ? -Math.abs(amount) : side === 'buy' ? Math.abs(amount) : amount;
  return { trade: { query, par, max: false, price }, problem: null };
}

/** Everything typed in one message. Trades come out in the order typed. `names` are names picked from the list. */
export function parseChat(input: string, names: readonly string[] = []): ParsedChat {
  const text = input.trim();
  const out: ParsedChat = { trades: [], command: null, problems: [] };
  if (!text) return out;
  if (/^(clear|reset|start over)$/i.test(text)) return { ...out, command: { kind: 'clear' } };
  if (/^undo$/i.test(text)) return { ...out, command: { kind: 'undo' } };
  const rm = text.match(/^(?:remove|drop|delete)\s+@?(.+)$/i);
  if (rm) return { ...out, command: { kind: 'remove', query: rm[1].trim() } };
  const at = text.indexOf('@');
  if (at < 0) return { ...out, problems: ['Start each trade with @ and the security’s name, for example @BrightwaterTLB $5M.'] };
  // An @ before a number is a price ("@X 5M @ 99", "@X @99 5M"), not a new trade: read it as "at".
  const line = text.slice(at + 1).replace(/(?:\b(?:at|px|price)\s*)?@(?=\s*\d)/gi, ' at ');
  for (const segment of line.split('@')) {
    if (!segment.trim()) continue;
    const { trade, problem } = parseSegment(segment, names);
    if (trade) out.trades.push(trade);
    if (problem) out.problems.push(problem);
  }
  return out;
}

/** A trade's identity while it is typed: the name with case, spaces and punctuation ignored. */
export const tradeKey = (query: string) => query.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** "$5.0M", "$750K", "$1.25bn": par as it is read back to the user. */
export function fmtPar(n: number): string {
  const a = Math.abs(n);
  const body = a >= 1e9 ? `${+(a / 1e9).toFixed(2)}bn` : a >= 1e6 ? `${+(a / 1e6).toFixed(3)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(1)}K` : String(Math.round(a));
  return `${n < 0 ? '-' : ''}$${body}`;
}

/**
 * The name being typed after an @, when the caret is in one: from the last @ before the caret to the caret,
 * and null once a size has been started ("@Juniper Vale TLB $5") or the name is a price ("@ 99.5").
 */
export function activeMention(text: string, caret: number): { start: number; end: number; query: string } | null {
  const upTo = text.slice(0, caret);
  const at = upTo.lastIndexOf('@');
  if (at < 0) return null;
  const typed = upTo.slice(at + 1);
  if (/[,;]/.test(typed) || /^\s*[\d.]/.test(typed)) return null;
  if (/\s(?:buy|sell|max)\b/i.test(typed) || /\s[+-]?\s*\$|\s[+-]\s*\d/.test(typed)) return null;
  return { start: at + 1, end: caret, query: typed.trim() };
}
