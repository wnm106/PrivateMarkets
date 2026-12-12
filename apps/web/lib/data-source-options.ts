import { graphqlQuery } from '@/lib/graphql';
import { sources, type SourceKey } from '@/lib/data';

/** A data source as a record's field rows and sources panel show it: key, name, colour. */
export interface DataSourceOption {
  key: SourceKey;
  name: string;
  hex: string;
}

const DATA_SOURCES_QUERY = `query DataSourceOptions { dataSources { sourceCode sourceName color metadata } }`;

/** Sources change only when an administrator edits them. */
const KEEP_MS = 5 * 60_000;

let kept: { at: number; options: DataSourceOption[] } | null = null;
let pending: Promise<DataSourceOption[]> | null = null;

function fallback(): DataSourceOption[] {
  return Object.entries(sources).map(([key, src]) => ({ key: key as SourceKey, name: src.name, hex: src.hex }));
}

/** Turns the API's rows into options; with none, the built-in list. */
export function toDataSourceOptions(rows: Array<{ sourceCode: string; sourceName: string; color: string | null; metadata: any }> | null | undefined): DataSourceOption[] {
  if (!rows?.length) return fallback();
  return rows.map((row) => {
    const key = row.sourceCode.toLowerCase() as SourceKey;
    const metadata = row.metadata || {};
    return { key, name: row.sourceName, hex: row.color || metadata.color || sources[key]?.hex || '#475569' };
  });
}

/**
 * The client's data sources, read once and shared. A record page draws one field row per
 * attribute, and each row read the sources itself: 40 or more identical reads per page
 * (page audit, 2026-12-08). Every caller now shares one read, kept for a few minutes.
 */
export function loadDataSourceOptions(): Promise<DataSourceOption[]> {
  if (kept && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept.options);
  if (pending) return pending;
  pending = graphqlQuery<{ dataSources: Array<{ sourceCode: string; sourceName: string; color: string | null; metadata: any }> }>(DATA_SOURCES_QUERY, {}, 'network-only')
    .then((result) => {
      if (result.error || !result.data?.dataSources) return fallback();
      const options = toDataSourceOptions(result.data.dataSources);
      kept = { at: Date.now(), options };
      return options;
    })
    .catch(() => fallback())
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Forget the kept sources, after an administrator changes them. */
export function forgetDataSourceOptions(): void {
  kept = null;
}
