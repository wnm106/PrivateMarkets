'use client';

import { useEffect, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { knowledgeArgument } from '@/lib/dq-scores';

/**
 * Values this session may not read (a date of birth, an ID number). The
 * database leaves them out of every read, so without this a screen would show
 * a blank, and someone might fill it in again. See
 * supabase/migrations/20261130120000_restricted_attributes.sql.
 */
export interface RestrictedField {
  /** This session may read it. The assistant is never told it, even then. */
  readable: boolean;
  /** What the permission it needs is for, in words. */
  needs: string;
  /** A value is on file at the dates read. */
  onFile: boolean;
  /** The last four characters of a long text value. */
  hint: string | null;
}

const RESTRICTED_QUERY = `
  query RestrictedFields($entityIds: [ID!]!, $asOfDate: Date, $knowledgeDate: DateTime) {
    restrictedAttributes { attributeCode permissionDescription readable }
    restrictedValues(entityIds: $entityIds, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { entityId attributeCode hint }
  }
`;

interface RestrictedResult {
  restrictedAttributes: Array<{ attributeCode: string; permissionDescription: string | null; readable: boolean }>;
  restrictedValues: Array<{ entityId: string; attributeCode: string; hint: string | null }>;
}

/** What a restricted field this session may not read shows in place of its value. */
export function restrictedLabel(field: RestrictedField): string {
  if (!field.onFile) return 'Restricted · none on file';
  return field.hint ? `Restricted · on file, ends ${field.hint}` : 'Restricted · on file';
}

/**
 * Every restricted field, by attribute code, for one record: readable or not,
 * and for one this session may not read, whether a value is on file. Empty
 * while nothing is restricted.
 */
export function useRestrictedFields(entityId: string | null | undefined, asOfDate?: string | null, knowledgeDate?: string | null): Map<string, RestrictedField> {
  const [fields, setFields] = useState<Map<string, RestrictedField>>(() => new Map());
  useEffect(() => {
    if (!entityId) { setFields(new Map()); return; }
    let cancelled = false;
    graphqlQuery<RestrictedResult>(RESTRICTED_QUERY, { entityIds: [entityId], asOfDate: asOfDate || null, knowledgeDate: knowledgeDate ? knowledgeArgument(knowledgeDate) : null }, 'network-only')
      .then((result) => {
        if (cancelled || !result.data) return;
        const onFile = new Map(result.data.restrictedValues.filter((row) => row.entityId === entityId).map((row) => [row.attributeCode, row.hint]));
        const next = new Map<string, RestrictedField>();
        for (const attribute of result.data.restrictedAttributes) {
          next.set(attribute.attributeCode, {
            readable: attribute.readable,
            needs: attribute.permissionDescription || 'a permission you do not hold',
            onFile: onFile.has(attribute.attributeCode),
            hint: onFile.get(attribute.attributeCode) ?? null,
          });
        }
        setFields(next);
      })
      .catch(() => { if (!cancelled) setFields(new Map()); });
    return () => { cancelled = true; };
  }, [entityId, asOfDate, knowledgeDate]);
  return fields;
}
