/**
 * What a person types in the Hypo chat, turned into trades. Pure: no React, no platform call.
 *
 *   @BrightwaterTLB $5M, @Cedar healthTLA -3M       a buy of 5 million and a sale of 3 million
 *   @BrightwaterTLB max                             the most the tests allow
 *   @BrightwaterTLB 5M at 99.5                      at a price (else held, offer, then 100)
 *   @BrightwaterTLB sell 3M                         the word sets the side
 *   clear | undo | remove @BrightwaterTLB           edit the list
 *
 * Positive par buys and negative par sells. An amount under 1,000 needs a unit (K, M or B): "@X 5"
 * is refused rather than guessed.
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
const TAIL = new RegExp(String.raw`^(.*?)[\s:=]+(?:(buy|sell)\s+)?(max|${AMOUNT})\s*(?:(?:at|px|@)\s*(\d+(?:\.\d+)?))?\s*[,;]*\s*$`, 'i');

/** One "@name amount" segment. */
function parseSegment(segment: string): { trade: ParsedTrade | null; problem: string | null } {
  const text = segment.trim().replace(/^[,;\s]+/, '').replace(/[,;\s]+$/, '');
  const m = text.match(TAIL);
  if (!m) return { trade: null, problem: `Could not read “@${text}”. Write it as @Name $5M, @Name -3M or @Name max.` };
  const query = m[1].trim();
  if (!query) return { trade: null, problem: 'Name a security after the @.' };
  const side = (m[2] || '').toLowerCase();
  const price = m[4] ? Number(m[4]) : null;
  if (m[3].toLowerCase() === 'max') {
    if (side === 'sell') return { trade: null, problem: `“@${query} sell max” is not supported: give the par to sell.` };
    return { trade: { query, par: null, max: true, price }, problem: null };
  }
  const amount = parseAmount(m[3]);
  if (amount == null) return { trade: null, problem: `“${m[3].trim()}” for @${query} is not an amount. Use 5M, 750K or 1,250,000; under 1,000 needs a unit.` };
  const par = side === 'sell' ? -Math.abs(amount) : side === 'buy' ? Math.abs(amount) : amount;
  return { trade: { query, par, max: false, price }, problem: null };
}

/** Everything typed in one message. Trades come out in the order typed. */
export function parseChat(input: string): ParsedChat {
  const text = input.trim();
  const out: ParsedChat = { trades: [], command: null, problems: [] };
  if (!text) return out;
  if (/^(clear|reset|start over)$/i.test(text)) return { ...out, command: { kind: 'clear' } };
  if (/^undo$/i.test(text)) return { ...out, command: { kind: 'undo' } };
  const rm = text.match(/^(?:remove|drop|delete)\s+@?(.+)$/i);
  if (rm) return { ...out, command: { kind: 'remove', query: rm[1].trim() } };
  const at = text.indexOf('@');
  if (at < 0) return { ...out, problems: ['Start each trade with @ and the security’s name, for example @BrightwaterTLB $5M.'] };
  for (const segment of text.slice(at + 1).split('@')) {
    // "at 99.5" is a price; a lone @ before a number is also a price and belongs to the trade before it.
    if (!segment.trim()) continue;
    if (/^\s*\d+(?:\.\d+)?\s*[,;]*\s*$/.test(segment) && out.trades.length) { out.trades[out.trades.length - 1].price = Number(segment.trim().replace(/[,;]/g, '')); continue; }
    const { trade, problem } = parseSegment(segment);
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
