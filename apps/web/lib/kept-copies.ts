/**
 * Browser copies of kept answers (docs/PERFORMANCE_TESTS.md, "Kept answers").
 *
 * The server keeps some heavy answers (the Operations book, the Fund rec board, the Data
 * quality dashboard) until anything they read changes, and each has a token that moves when
 * that happens (kept.questions, migration 20270630100000). The page keeps its own copy of
 * such an answer in IndexedDB, with the token it was read under. On the next read, across
 * reloads, it asks for the token (one tiny read) and uses the copy while the token is the
 * same and the copy is from today, the same rule the server keeps (only a change moves a token). A moved token
 * or an older copy is read again. A past Knowledge date is always read live.
 *
 * Copies are kept per person, sign-in and view scope, and dropped on sign-out.
 */
import { readBrowserAccessToken } from '@/lib/auth-token';
import { useViewScopePick } from '@/lib/view-scope-pick';

/**
 * The GraphQL operations whose whole answer the server keeps, and the question each is. They
 * come from the database (kept.questions.operation, via keptOperations), never from a list
 * here: the last map read is kept in localStorage and used at once on the next page load
 * while it is read again, and until it has been read once no read has a copy.
 */
const OPERATIONS_STORAGE_KEY = 'tapestrai-kept-operations';
let operations: Readonly<Record<string, string>> | null = null;
let operationsRead: Promise<void> | null = null;

function storedOperations(): Readonly<Record<string, string>> | null {
  try {
    const text = typeof localStorage === 'undefined' ? null : localStorage.getItem(OPERATIONS_STORAGE_KEY);
    const parsed = text ? JSON.parse(text) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The operations map as far as it is known now; starts reading it (once per page load) if it has not been. */
export function knownKeptOperations(readOperations?: () => Promise<Record<string, string> | null>): Readonly<Record<string, string>> {
  if (!operations) operations = storedOperations();
  if (!operationsRead && readOperations) {
    operationsRead = readOperations()
      .then((map) => {
        if (!map) return;
        operations = map;
        try { localStorage.setItem(OPERATIONS_STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
      })
      .catch(() => undefined);
  }
  return operations ?? {};
}

/** A copy older than this is read again, whatever its token says: a day, the server's ceiling. */
export const COPY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface KeptCopy {
  token: string;
  at: number;
  data: unknown;
}

/** The kept question a GraphQL document asks, given the operations map, or null. */
export function keptQuestionOf(document: string, kept: Readonly<Record<string, string>>): string | null {
  const name = /\bquery\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(document)?.[1];
  return name && Object.prototype.hasOwnProperty.call(kept, name) ? kept[name] ?? null : null;
}

/** True when a Knowledge variable means now: none, today or later, or within a minute. */
export function knowledgeIsNow(knowledge: unknown, now: Date = new Date()): boolean {
  if (knowledge == null || knowledge === '') return true;
  const text = String(knowledge).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text >= now.toISOString().slice(0, 10);
  const at = Date.parse(text);
  return !Number.isNaN(at) && at >= now.getTime() - 60_000;
}

/** A copy may stand in for a read when its token is the current one and it is young enough. */
export function copyIsGood(copy: KeptCopy | null | undefined, token: string | null | undefined, now = Date.now()): boolean {
  // The server's keys carry the (UTC) day, so a copy never outlives its day either.
  const sameDay = copy ? new Date(copy.at).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10) : false;
  return Boolean(copy && token && copy.token === token && now - copy.at >= 0 && now - copy.at < COPY_MAX_AGE_MS && sameDay);
}

/** JSON with object keys in order, so the same variables always make the same key. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Who is reading: the access token's person and sign-in, never the token itself. */
export function readerOf(accessToken: string | null): string | null {
  if (!accessToken) return null;
  try {
    const part = accessToken.split('.')[1];
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string; session_id?: string };
    return json.sub ? `${json.sub}:${json.session_id || ''}` : null;
  } catch {
    return null;
  }
}

export function copyKey(reader: string, viewScope: string | null, question: string, variables: unknown): string {
  return `${reader}|${viewScope || ''}|${question}|${stableJson(variables ?? {})}`;
}

// ---------------------------------------------------------------------------
// IndexedDB
// ---------------------------------------------------------------------------

const DB_NAME = 'tapestrai-kept';
const STORE = 'copies';
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | null): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      if (!request) { resolve(null); return; }
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCopy(key: string): Promise<KeptCopy | null> {
  return (await withStore<KeptCopy>('readonly', (store) => store.get(key) as IDBRequest<KeptCopy>)) ?? null;
}

async function writeCopy(key: string, copy: KeptCopy): Promise<void> {
  await withStore('readwrite', (store) => store.put(copy, key));
}

/** Drops every copy (sign-out). */
export async function clearKeptCopies(): Promise<void> {
  tokenMemo.clear();
  try { localStorage.removeItem(OPERATIONS_STORAGE_KEY); } catch { /* ignore */ }
  await withStore('readwrite', (store) => store.clear());
}

// ---------------------------------------------------------------------------
// Tokens: questions asked together go in one read, and a token is reused for 2 s.
// ---------------------------------------------------------------------------

type TokenReader = (questions: string[]) => Promise<Record<string, string>>;
const TOKEN_MEMO_MS = 2000;
const tokenMemo = new Map<string, { at: number; token: Promise<string | null> }>();
let pending: { questions: Set<string>; result: Promise<Record<string, string>> } | null = null;

function tokenFor(question: string, readTokens: TokenReader): Promise<string | null> {
  const held = tokenMemo.get(question);
  if (held && Date.now() - held.at < TOKEN_MEMO_MS) return held.token;
  if (!pending) {
    const batch = { questions: new Set<string>(), result: null as unknown as Promise<Record<string, string>> };
    batch.result = Promise.resolve().then(() => {
      pending = null;
      return readTokens([...batch.questions]).catch(() => ({}));
    });
    pending = batch;
  }
  pending.questions.add(question);
  const token = pending.result.then((tokens) => tokens[question] ?? null);
  tokenMemo.set(question, { at: Date.now(), token });
  return token;
}

/**
 * Reads `document` through its browser copy when it asks a kept question: the copy if it is
 * still good, else `read()`, keeping what it returns under the token read before it.
 * Anything else, or a past Knowledge date, goes straight to `read()`.
 */
export async function throughKeptCopy<T extends { data?: unknown; error?: unknown; aborted?: boolean }>(
  document: string,
  variables: Record<string, unknown> | undefined,
  read: () => Promise<T>,
  readTokens: TokenReader,
  readOperations?: () => Promise<Record<string, string> | null>,
): Promise<T> {
  const question = keptQuestionOf(document, knownKeptOperations(readOperations));
  const reader = question ? readerOf(readBrowserAccessToken()) : null;
  if (!question || !reader || typeof indexedDB === 'undefined' || !knowledgeIsNow(variables?.knowledgeDate)) return read();
  const key = copyKey(reader, useViewScopePick.getState().pick, question, variables);
  // The token is read before the answer, so a copy is never newer than its token says.
  const [copy, token] = await Promise.all([readCopy(key), tokenFor(question, readTokens)]);
  if (copyIsGood(copy, token)) return { data: copy!.data } as T;
  const result = await read();
  if (token && result.data != null && !result.error && !result.aborted) void writeCopy(key, { token, at: Date.now(), data: result.data });
  return result;
}
