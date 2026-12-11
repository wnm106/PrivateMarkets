/**
 * Every signed-in page runs in exactly one client. Right after sign-in, a person
 * with accounts in several clients is sent to choose one (/choose-client); with
 * one account, the sign-in enters it without asking; with none, /no-access.
 * The database refuses a signed-in session that has entered no client
 * (tenancy.client_session_ok), so this gate is what the person sees, not what
 * keeps the data apart. See docs/ENTERING_A_CLIENT.md.
 */

export const CHOOSE_CLIENT_PATH = '/choose-client';
export const NO_ACCESS_PATH = '/no-access';

/** Pages a signed-in session may open before it has entered a client. */
const BEFORE_A_CLIENT = [CHOOSE_CLIENT_PATH, NO_ACCESS_PATH, '/login', '/auth/', '/oauth/', '/excel/'];

export function needsClient(pathname: string, flags: { isPublic: boolean; isApiOrAsset: boolean }): boolean {
  if (flags.isPublic || flags.isApiOrAsset) return false;
  return !BEFORE_A_CLIENT.some((path) => pathname === path || pathname.startsWith(path.endsWith('/') ? path : `${path}/`));
}

export interface GateMembership {
  client_id: string;
  is_current: boolean;
}

export type GateAction =
  | { kind: 'pass' }
  | { kind: 'enter'; clientId: string }
  | { kind: 'choose' }
  | { kind: 'no_access' };

/** What to do with a page request, from the person's own clients (tenancy.my_clients). */
export function clientGateAction(memberships: GateMembership[]): GateAction {
  if (memberships.some((row) => row.is_current)) return { kind: 'pass' };
  if (memberships.length === 0) return { kind: 'no_access' };
  if (memberships.length === 1) return { kind: 'enter', clientId: memberships[0].client_id };
  return { kind: 'choose' };
}

/**
 * Sessions seen in a client moments ago, so a page and its data calls do not
 * each ask again. Keyed like the sign-in cache (a hash of the access token).
 * Only "in a client" is kept; a switch keeps the sign-in in a client, so the
 * mark stays true for it.
 */
const ENTERED_TTL_MS = 60_000;
const MAX_ENTRIES = 2_000;
const entered = new Map<string, number>();

export function wasRecentlyInClient(key: string, now = Date.now()): boolean {
  const at = entered.get(key);
  if (at === undefined) return false;
  if (now - at >= ENTERED_TTL_MS) {
    entered.delete(key);
    return false;
  }
  return true;
}

export function rememberInClient(key: string, now = Date.now()): void {
  if (entered.size >= MAX_ENTRIES) {
    const oldest = entered.keys().next().value;
    if (oldest !== undefined) entered.delete(oldest);
  }
  entered.delete(key);
  entered.set(key, now);
}

/** For tests. */
export function clearClientGateCache(): void {
  entered.clear();
}
