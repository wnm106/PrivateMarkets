/**
 * The entity types the client you work in uses. Views, population filters and
 * scope filters offer only these, so a client never sees, picks or reaches
 * through another client's types or the catalog types it has not taken.
 *
 * A type is the client's when it is active for the client (public.domain_types
 * already marks a type the client turned off as inactive), it is shared or the
 * client's own, and, for a curated client, its module grants include it (or it
 * is the client's own). With no single working client nothing is narrowed.
 */
import { useEffect, useState } from 'react';
import { CLIENT_FEATURES_QUERY, DOMAIN_TYPES_QUERY, ME_QUERY, graphqlQuery } from '@/lib/graphql';
import { featureOn, type ClientFeatures } from '@/lib/client-features';
import { workingClient, type WorkingClientInput } from '@/lib/working-client';

export interface ScopedDomainType {
  domainCode: string;
  isActive: boolean;
  clientId?: string | null;
}

export interface SessionClient {
  id: string;
  features: Pick<ClientFeatures, 'curated' | 'grants'> | null;
}

/**
 * The codes of the types the session's clients use. A person working in two
 * clients at once sees what either uses. With no client, every active shared type.
 */
export function clientDomainCodes(types: readonly ScopedDomainType[], clients: readonly SessionClient[]): Set<string> {
  const codes = new Set<string>();
  for (const type of types) {
    if (!type.isActive) continue;
    if (clients.length === 0) {
      if (!type.clientId) codes.add(type.domainCode);
      continue;
    }
    const uses = clients.some((client) => {
      if (type.clientId) return type.clientId === client.id;
      if (!client.features) return true;
      return featureOn({ ...client.features, clientId: client.id, canEdit: false, choices: [], workflows: [] }, 'domain', type.domainCode);
    });
    if (uses) codes.add(type.domainCode);
  }
  return codes;
}

/** A relationship whose ends are both types the client uses. */
export function relationshipInScope(
  rel: { parentDomainCode?: string | null; childDomainCode?: string | null },
  codes: ReadonlySet<string> | null,
): boolean {
  if (!codes) return true;
  return (!rel.parentDomainCode || codes.has(rel.parentDomainCode)) && (!rel.childDomainCode || codes.has(rel.childDomainCode));
}

const cache = new Map<string, { at: number; codes: Promise<Set<string> | null> }>();
/** Read again after this long, so a type switched on or off shows up without a reload. */
const FRESH_MS = 60_000;

async function loadClientDomainCodes(only: string | null): Promise<Set<string>> {
  const [me, types] = await Promise.all([
    graphqlQuery<{ me: WorkingClientInput | null }>(ME_QUERY, {}, 'network-only'),
    graphqlQuery<{ domainTypes: ScopedDomainType[] }>(DOMAIN_TYPES_QUERY, {}, 'network-only'),
  ]);
  if (me.error || types.error) throw new Error('Could not read the client\'s entity types.');
  const session = me.data?.me;
  // Support mode works in one client; otherwise the session sees every client the person is in.
  const working = session ? workingClient(session) : null;
  const ids = only
    ? [only]
    : working?.clientId
      ? [working.clientId]
      : (session?.clients ?? []).filter((client) => client.isActive !== false).map((client) => client.id);
  const clients = await Promise.all(ids.map(async (id) => {
    const result = await graphqlQuery<{ clientFeatures: ClientFeatures }>(CLIENT_FEATURES_QUERY, { clientId: id }, 'network-only');
    return { id, features: result.data?.clientFeatures ?? null };
  }));
  return clientDomainCodes(types.data?.domainTypes ?? [], clients);
}

/**
 * The entity type codes of the client named, or of every client the session
 * works in: undefined until they are read, and null when they could not be read
 * (then nothing is narrowed).
 */
export function useClientDomainCodes(clientId?: string | null): Set<string> | null | undefined {
  const key = clientId || '*';
  const [state, setState] = useState<{ key: string; codes: Set<string> | null } | null>(null);
  useEffect(() => {
    let live = true;
    let entry = cache.get(key);
    if (!entry || Date.now() - entry.at > FRESH_MS) {
      // A failed read narrows nothing rather than hiding every type.
      entry = { at: Date.now(), codes: loadClientDomainCodes(clientId || null).catch(() => { cache.delete(key); return null; }) };
      cache.set(key, entry);
    }
    entry.codes.then((codes) => { if (live) setState({ key, codes }); });
    return () => { live = false; };
  }, [key, clientId]);
  return state && state.key === key ? state.codes : undefined;
}
