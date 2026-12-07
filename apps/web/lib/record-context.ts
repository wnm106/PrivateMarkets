'use client';

import { useEffect, useMemo, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { domainLabel } from '@/lib/dq-model';

/**
 * Where a record sits: the records above it, from the catalog's parent type for each
 * type. Lists of child records ("Maximum net leverage" on every deal) read their
 * parent chain beside the name, so same-named rows can be told apart.
 */
export interface RecordContextStep {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

export interface RecordContext {
  entityId: string;
  domainCode: string;
  parentDomainCode: string | null;
  /** Outermost first. */
  path: RecordContextStep[];
  otherParents: number;
  /** The fields of the type's identifier that have a value, such as a due date. */
  key: RecordKeyPart[];
}

export interface RecordKeyPart {
  attributeCode: string;
  attributeName: string;
  value: string;
}

/** Writes a key value as its attribute shows it. Without one, the stored value. */
export type KeyText = (attributeCode: string, value: string) => string;
const rawText: KeyText = (_code, value) => value;

export const RECORD_CONTEXTS_QUERY = `
  query RecordContexts($entityIds: [ID!]!, $asOfDate: Date, $knowledgeDate: DateTime) {
    recordContexts(entityIds: $entityIds, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      entityId domainCode parentDomainCode otherParents
      path { id entityCode entityName domainCode }
      key { attributeCode attributeName value }
    }
  }
`;

/** The parent chain as one line, outermost first: "Halyard Systems › FY2025". */
export function contextText(context: RecordContext | null | undefined): string {
  return (context?.path ?? []).map((step) => step.entityName).join(' › ');
}

/** The record's key as one line: "2026-12-20 · Monthly". Empty when its type has none. */
export function keyText(context: RecordContext | null | undefined, text: KeyText = rawText): string {
  return (context?.key ?? []).map((part) => text(part.attributeCode, part.value)).join(' · ');
}

/** What search matches beside a name: the chain and the key. */
export function contextSearchText(context: RecordContext | null | undefined): string {
  return `${contextText(context)} ${keyText(context)}`.trim();
}

/**
 * What the record list shows and publishes beside a name: its chain, or that a child
 * type's record has no parent linked. Null for a top-level type, which needs nothing.
 */
export function contextLine(context: RecordContext | null | undefined, typeNames?: Record<string, string>, text: KeyText = rawText): string | null {
  if (!context) return null;
  const chain = contextText(context);
  const parent = chain
    ? (context.otherParents > 0 ? `${chain} (+${context.otherParents} more)` : chain)
    : context.parentDomainCode ? `No ${domainLabel(context.parentDomainCode, typeNames).toLowerCase()} linked` : '';
  const key = keyText(context, text);
  const line = [parent, key].filter(Boolean).join(' · ');
  return line || null;
}

/** A name with its chain, for a label that has room for one line: "Project Linden › Maximum net leverage". */
export function nameInContext(name: string, context: RecordContext | null | undefined, text: KeyText = rawText): string {
  const chain = contextText(context);
  const key = keyText(context, text);
  const named = key ? `${name} (${key})` : name;
  return chain ? `${chain} › ${named}` : named;
}

/**
 * The records in a list whose name and chain are both shared with another record in it.
 * Only these show their record code, the last thing that tells them apart.
 */
export function sharedLabels<T>(rows: readonly T[], idOf: (row: T) => string, nameOf: (row: T) => string, contexts: ReadonlyMap<string, RecordContext>): Set<string> {
  const byLabel = new Map<string, Set<string>>();
  for (const row of rows) {
    const id = idOf(row);
    const label = `${nameOf(row)}\u0000${contextText(contexts.get(id))}\u0000${keyText(contexts.get(id))}`;
    const ids = byLabel.get(label) ?? new Set<string>();
    ids.add(id);
    byLabel.set(label, ids);
  }
  const out = new Set<string>();
  for (const ids of byLabel.values()) if (ids.size > 1) for (const id of ids) out.add(id);
  return out;
}

const cache = new Map<string, RecordContext>();
const keyOf = (id: string, asOf: string, knownAt: string | null) => `${asOf}|${knownAt ?? ''}|${id}`;
const BATCH = 500;

/**
 * The parent chain of each record id, read once per id and dates and kept, so a page
 * that re-renders or pages through a list does not ask again.
 */
export function useRecordContexts(ids: readonly string[], asOf: string, knownAt: string | null): Map<string, RecordContext> {
  // Read in the order given, so a page can put the rows on screen first.
  const wanted = useMemo(() => [...new Set(ids.filter(Boolean))], [ids]);
  const signature = useMemo(() => [...wanted].sort().join(','), [wanted]);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const missing = wanted.filter((id) => !cache.has(keyOf(id, asOf, knownAt)));
    if (!missing.length) return undefined;
    let cancelled = false;
    (async () => {
      for (let index = 0; index < missing.length; index += BATCH) {
        const slice = missing.slice(index, index + BATCH);
        const result = await graphqlQuery<{ recordContexts: RecordContext[] }>(
          RECORD_CONTEXTS_QUERY,
          { entityIds: slice, asOfDate: asOf, knowledgeDate: knownAt },
          'cache-first',
        ).catch(() => null);
        for (const context of result?.data?.recordContexts ?? []) cache.set(keyOf(context.entityId, asOf, knownAt), context);
        if (cancelled) return;
        setVersion((count) => count + 1);
      }
    })();
    return () => { cancelled = true; };
    // `signature` stands for `wanted`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, asOf, knownAt]);

  return useMemo(() => {
    const out = new Map<string, RecordContext>();
    for (const id of wanted) {
      const context = cache.get(keyOf(id, asOf, knownAt));
      if (context) out.set(id, context);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, asOf, knownAt, version]);
}
