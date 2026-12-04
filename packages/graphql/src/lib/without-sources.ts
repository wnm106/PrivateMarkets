/**
 * A copy of the data without its attribute source references (keys named `sources` or
 * ending in `Sources`). Those point the UI at an attribute and mean nothing to a reader.
 */
export function withoutSources<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => withoutSources(item)) as unknown as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== 'sources' && !key.endsWith('Sources'))
        .map(([key, item]) => [key, withoutSources(item)]),
    ) as T;
  }
  return value;
}
