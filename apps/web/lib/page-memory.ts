/**
 * What a page last showed, kept in memory for this browser tab, so coming back to a page
 * (or to a filter already looked at) shows the last figures at once while a fresh read
 * runs behind them, instead of a loading state and a full read every time.
 *
 * Kept per person, sign-in and view scope, for ten minutes at most, and only in memory:
 * a reload or sign-out (which reloads) drops everything. Pages that remember must still
 * read again; this only decides what shows while they do.
 */
import { readBrowserAccessToken } from '@/lib/auth-token';
import { readerOf, stableJson } from '@/lib/kept-copies';
import { useViewScopePick } from '@/lib/view-scope-pick';

/** Older than this, a remembered page is not shown. */
export const PAGE_MEMORY_MAX_AGE_MS = 10 * 60 * 1000;
/** At most this many remembered answers; the oldest goes first. */
const MAX_ENTRIES = 60;

export interface Remembered<T> {
  value: T;
  /** When it was read (ms since epoch). */
  at: number;
}

const memory = new Map<string, Remembered<unknown>>();

/** Who is reading and under which view scope, or null when nobody is signed in. */
let whoIsReading = (): string | null => {
  const reader = readerOf(readBrowserAccessToken());
  return reader ? `${reader}|${useViewScopePick.getState().pick || ''}` : null;
};

/** For tests: who is reading, in place of the browser's sign-in and view scope. */
export function setPageMemoryReader(read: () => string | null): void {
  whoIsReading = read;
}

function memoryKey(name: string, ask: unknown): string | null {
  const who = whoIsReading();
  return who ? `${who}|${name}|${stableJson(ask ?? null)}` : null;
}

/** The answer `name` last showed for `ask`, if it is young enough. */
export function recallPage<T>(name: string, ask: unknown, now = Date.now()): Remembered<T> | null {
  const key = memoryKey(name, ask);
  if (!key) return null;
  const held = memory.get(key);
  if (!held) return null;
  if (now - held.at >= PAGE_MEMORY_MAX_AGE_MS || now < held.at) {
    memory.delete(key);
    return null;
  }
  return held as Remembered<T>;
}

/** Keeps what `name` shows for `ask`. */
export function rememberPage<T>(name: string, ask: unknown, value: T, at = Date.now()): void {
  const key = memoryKey(name, ask);
  if (!key) return;
  memory.delete(key);
  memory.set(key, { value, at });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

/** Drops everything remembered (sign-out, or after a change the page made itself). */
export function forgetPages(name?: string): void {
  if (!name) {
    memory.clear();
    return;
  }
  for (const key of [...memory.keys()]) if (key.split('|')[2] === name) memory.delete(key);
}
