'use client';

import { useEffect, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';

/** A record a reference field points to. */
export interface EntityRef {
  id: string;
  entityName: string;
  entityCode: string;
  domainCode: string;
}

const ENTITY_REF_BY_ID = `query EntityRefById($id: ID) { entity(id: $id) { id entityName entityCode domainCode } }`;
const ENTITY_REF_BY_CODE = `query EntityRefByCode($entityCode: String) { entity(entityCode: $entityCode) { id entityName entityCode domainCode } }`;
const ENTITY_REF_SEARCH = `
  query EntityRefSearch($filter: EntityFilter, $pagination: PaginationInput) {
    entities(filter: $filter, pagination: $pagination) {
      edges { node { id entityName entityCode domainCode } }
    }
  }
`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const resolved = new Map<string, EntityRef | null>();
const inflight = new Map<string, Promise<EntityRef | null>>();

/** The cached record for a stored value, or undefined while it is unknown. */
export function peekEntityRef(value: string | null | undefined): EntityRef | null | undefined {
  const key = (value || '').trim();
  if (!key) return null;
  return resolved.get(key);
}

/** Remember a record, so a value just picked shows its name at once. */
export function rememberEntityRef(ref: EntityRef) {
  resolved.set(ref.id, ref);
}

/**
 * The record a stored reference value names. The value is normally the master id.
 * Older values that hold an entity code still resolve. Anything else returns null.
 */
export function resolveEntityRef(value: string | null | undefined): Promise<EntityRef | null> {
  const key = (value || '').trim();
  if (!key) return Promise.resolve(null);
  if (resolved.has(key)) return Promise.resolve(resolved.get(key) ?? null);
  const running = inflight.get(key);
  if (running) return running;
  const byId = UUID.test(key);
  const request = graphqlQuery<{ entity: EntityRef | null }>(
    byId ? ENTITY_REF_BY_ID : ENTITY_REF_BY_CODE,
    byId ? { id: key } : { entityCode: key },
    'cache-first',
  )
    .then((result) => {
      const ref = result.data?.entity || null;
      // A failed request is not remembered, so the next render asks again.
      if (result.error && !ref) return null;
      resolved.set(key, ref);
      if (ref) resolved.set(ref.id, ref);
      return ref;
    })
    .catch(() => null)
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

/** Several records by id in one request. A record the user cannot see is left out. */
export async function resolveEntityRefs(ids: string[]): Promise<Map<string, EntityRef>> {
  const wanted = [...new Set(ids.filter((id) => UUID.test(id)))];
  const unread = wanted.filter((id) => !resolved.has(id));
  if (unread.length > 0) {
    const declared = unread.map((_, index) => `$id${index}: ID`).join(', ');
    const fields = unread.map((_, index) => `r${index}: entity(id: $id${index}) { id entityName entityCode domainCode }`).join(' ');
    const result = await graphqlQuery<Record<string, EntityRef | null>>(
      `query EntityRefsById(${declared}) { ${fields} }`,
      Object.fromEntries(unread.map((id, index) => [`id${index}`, id])),
      'network-only',
    );
    if (result.error && !result.data) throw new Error(result.error.message || 'Could not read the records.');
    unread.forEach((id, index) => {
      const ref = result.data?.[`r${index}`] || null;
      // A failed request is not remembered, so the next read asks again.
      if (ref || !result.error) resolved.set(id, ref);
    });
  }
  return new Map(wanted.flatMap((id) => {
    const ref = resolved.get(id);
    return ref ? [[id, ref] as const] : [];
  }));
}

/** Records of one type whose name contains the text, by name. */
export async function searchEntityRefs(domainCode: string, text: string, limit = 20): Promise<EntityRef[]> {
  // A reference may name any record, not only those in the person's view scope (docs/VIEW_SCOPES.md).
  const filter: Record<string, unknown> = { domainCode, isActive: true, ignoreViewScope: true };
  const trimmed = text.trim();
  if (trimmed) filter.entityName = trimmed;
  const result = await graphqlQuery<{ entities: { edges: Array<{ node: EntityRef }> } }>(
    ENTITY_REF_SEARCH,
    { filter, pagination: { first: limit } },
    'network-only',
  );
  const refs = (result.data?.entities?.edges || []).map((edge) => edge.node);
  for (const ref of refs) resolved.set(ref.id, ref);
  return refs;
}

/** The page of a referenced record. */
export function entityRefHref(ref: EntityRef): string {
  return `${domainHref(ref.domainCode)}/${ref.id}`;
}

/**
 * The record a reference value points to. Undefined while loading, null when
 * the value is empty or names no record the user can see.
 */
export function useEntityRef(value: string | null | undefined, enabled = true): EntityRef | null | undefined {
  const [ref, setRef] = useState<EntityRef | null | undefined>(() => (enabled ? peekEntityRef(value) : null));

  useEffect(() => {
    if (!enabled) {
      setRef(null);
      return;
    }
    const cached = peekEntityRef(value);
    setRef(cached);
    if (cached !== undefined) return;
    let cancelled = false;
    void resolveEntityRef(value).then((next) => {
      if (!cancelled) setRef(next);
    });
    return () => {
      cancelled = true;
    };
  }, [value, enabled]);

  return ref;
}
