/**
 * The app frame (sidebar counts, open exceptions, tasks, support replies, the
 * client notice) reads after the page has its own data, and keeps what it read
 * for a short while instead of reading again on every navigation.
 *
 * Why: every page used to send 7 or 8 frame reads at the same moment as its
 * own. They took 450-700 ms each and queued ahead of the page's data on the
 * browser's connections and on the database, so no page could finish in under
 * about 1.1 s (page audit, 2026-12-08).
 *
 * How: every GraphQL request goes through trackedFetch. A request sent with
 * the FRAME_READ_HEADER is a frame read; any other is a page read. A frame read
 * waits until no page read has been in flight for QUIET_MS, or MAX_WAIT_MS at
 * most, so a page that keeps polling never holds the frame back for long.
 */

export const FRAME_READ_HEADER = 'x-tap-frame-read';

/**
 * No page read for this long counts as the page having its data. Long enough for a
 * page whose code loads first (a surface's bundle) to send its first read.
 */
export const QUIET_MS = 400;
/** A frame read never waits longer than this. */
export const MAX_WAIT_MS = 3000;

export interface PageReadTracker {
  begin(): void;
  end(): void;
  inFlight(): number;
  /** Resolves once no page read has been in flight for quietMs, or after maxWaitMs. */
  quiet(options?: { quietMs?: number; maxWaitMs?: number }): Promise<void>;
}

type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createPageReadTracker(clock: Clock = realClock): PageReadTracker {
  let inFlight = 0;
  let lastEnd = -Infinity;
  const waiters = new Set<() => void>();

  const check = () => {
    for (const wake of [...waiters]) wake();
  };

  return {
    begin() {
      inFlight += 1;
    },
    end() {
      inFlight = Math.max(0, inFlight - 1);
      lastEnd = clock.now();
      if (inFlight === 0) check();
    },
    inFlight: () => inFlight,
    quiet({ quietMs = QUIET_MS, maxWaitMs = MAX_WAIT_MS } = {}) {
      const started = clock.now();
      return new Promise<void>((resolve) => {
        let timer: unknown = null;
        const finish = () => {
          if (timer != null) clock.clearTimeout(timer);
          waiters.delete(wake);
          resolve();
        };
        // Called on a timer and whenever the last page read ends.
        function wake() {
          if (timer != null) clock.clearTimeout(timer);
          timer = null;
          const now = clock.now();
          const left = maxWaitMs - (now - started);
          if (left <= 0) return finish();
          if (inFlight === 0) {
            // Wait a full quiet spell from the later of now-ish and the last read's end,
            // so page reads started in the same render as the frame are seen first.
            const quietFor = now - Math.max(lastEnd, started);
            if (quietFor >= quietMs) return finish();
            timer = clock.setTimeout(wake, Math.min(quietMs - quietFor, left));
            return;
          }
          timer = clock.setTimeout(wake, left);
        }
        waiters.add(wake);
        wake();
      });
    },
  };
}

export const pageReads = createPageReadTracker();

/**
 * Takes the frame marker off a request's headers. Returns null for a page read.
 * The marker never leaves the browser: the API may be on another origin, where an
 * unknown header would need a CORS preflight.
 */
export function withoutFrameMarker(init?: RequestInit): RequestInit | null {
  const headers = init?.headers;
  if (!headers) return null;
  const copy = new Headers(headers as HeadersInit);
  if (!copy.has(FRAME_READ_HEADER)) return null;
  copy.delete(FRAME_READ_HEADER);
  return { ...init, headers: copy };
}

/** The fetch the GraphQL client uses: counts page reads so frame reads can wait for them. */
export const trackedFetch: typeof fetch = async (input, init) => {
  const frame = withoutFrameMarker(init);
  if (frame) return fetch(input, frame);
  pageReads.begin();
  try {
    return await fetch(input, init);
  } finally {
    pageReads.end();
  }
};

interface Kept {
  at: number;
  value: unknown;
}

const kept = new Map<string, Kept>();
const pending = new Map<string, Promise<unknown>>();

/**
 * Reads a frame value after the page's own reads, keeping it for ttlMs under key.
 * Callers that ask for the same key while a read is out share it. fresh: true reads
 * again even if a kept value is young (after the person changed something).
 */
export async function frameRead<T>(key: string, ttlMs: number, read: () => Promise<T>, options?: { fresh?: boolean; keep?: (value: T) => boolean }): Promise<T> {
  const now = Date.now();
  const hit = kept.get(key);
  if (!options?.fresh && hit && now - hit.at < ttlMs) return hit.value as T;
  const out = pending.get(key);
  if (out) return out as Promise<T>;
  const run = (async () => {
    await pageReads.quiet();
    const value = await read();
    if (!options?.keep || options.keep(value)) kept.set(key, { at: Date.now(), value });
    return value;
  })();
  pending.set(key, run);
  try {
    return await run;
  } finally {
    pending.delete(key);
  }
}

/** Drops kept frame values whose key starts with prefix (all of them without one). */
export function forgetFrameReads(prefix = ''): void {
  for (const key of [...kept.keys()]) if (key.startsWith(prefix)) kept.delete(key);
}
