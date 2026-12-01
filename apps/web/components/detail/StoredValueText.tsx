'use client';

import { useAttributeText } from './useAttributeText';

/**
 * One stored value, written as its attribute stipulates. A value with no attribute
 * to go by (a rule that reads several) shows as it is.
 */
export function StoredValueText({ attributeCode, value }: { attributeCode: string | null | undefined; value: string | null | undefined }) {
  const written = useAttributeText(attributeCode ? [{ attributeCode, value: value ?? null }] : []);
  return <>{written.text(attributeCode || '', value)}</>;
}
