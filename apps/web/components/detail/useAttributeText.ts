'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { listDisplayLabel, loadAttributes, peekAttributeDisplay, peekAttributeListOptions, useAttributesLoaded } from '@/components/forms/AttributeValueInput';
import { attributeDisplayKind, formatAttributeDisplay, referenceTarget, type DisplayKind, type StoredValue } from '@/lib/attribute-display';
import { peekEntityRef, resolveEntityRefs } from '@/lib/entity-reference';

/** Record names asked for in one request. */
const NAMES_PER_READ = 50;

/** The stored values that name a record. Which they are is only known once their attributes have been read. */
function referenceIds(values: ReadonlyArray<StoredValue>): string[] {
  return [...new Set(values
    .filter((row) => row.value && referenceTarget(peekAttributeDisplay(row.attributeCode)))
    .map((row) => String(row.value).trim()))].sort();
}

async function readNames(ids: string[]) {
  const batches = Array.from({ length: Math.ceil(ids.length / NAMES_PER_READ) }, (_, index) => ids.slice(index * NAMES_PER_READ, (index + 1) * NAMES_PER_READ));
  await Promise.all(batches.map((batch) => resolveEntityRefs(batch)));
}

/** Reads what writing these values needs, for a caller that fetched them itself and writes them at once. A value that cannot be read shows as stored. */
export async function readAttributeText(values: ReadonlyArray<StoredValue>) {
  await loadAttributes(values.map((row) => row.attributeCode));
  await readNames(referenceIds(values)).catch(() => undefined);
}

export interface AttributeText {
  /** A stored value as its attribute writes it: the record's name, the list label, or the formatted number or date. */
  text: (attributeCode: string, value: string | null | undefined) => string;
  /** How the attribute's values are written. Text until its register row has been read. */
  kind: (attributeCode: string) => DisplayKind;
  /** Goes up as formats and record names arrive, so a grid knows to draw its cells again. */
  version: number;
}

/**
 * The register's formats for a list of stored values that can mix attributes. A value
 * shows as stored until its attribute has been read.
 */
export function useAttributeText(values: ReadonlyArray<StoredValue>): AttributeText {
  const loaded = useAttributesLoaded(values.map((row) => row.attributeCode));
  const [named, setNamed] = useState(0);
  const key = referenceIds(values).join(',');

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    readNames(key.split(',')).then(() => {
      if (!cancelled) setNamed((count) => count + 1);
    }).catch(() => {
      // The stored value stays.
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const version = loaded + named;
  // version is a dependency so a caller's memo sees a new function once there is more to format with.
  const text = useCallback((attributeCode: string, value: string | null | undefined) => {
    if (value == null || value === '') return '—';
    const display = peekAttributeDisplay(attributeCode);
    if (referenceTarget(display)) return peekEntityRef(value)?.entityName || value;
    return listDisplayLabel(value, peekAttributeListOptions(attributeCode)) || formatAttributeDisplay(value, display) || value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const kind = useCallback(
    (attributeCode: string) => attributeDisplayKind(peekAttributeDisplay(attributeCode)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version],
  );

  return useMemo(() => ({ text, kind, version }), [text, kind, version]);
}
