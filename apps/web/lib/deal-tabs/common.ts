/**
 * What every deal tab's loader and story share. Server-safe: no React and no browser client, so
 * the assistant's surface reader can load a tab and tell its story the way the page does.
 * See docs/SURFACE_TABS.md.
 */
import type { SurfaceTab } from '@tapestrai/graphql/src/lib/fund-surface-tabs';

export type { SurfaceTab };

/**
 * Runs one GraphQL query. On the page it is graphqlQuery (lib/deal-tabs/page-run.ts); on the
 * server it runs in-process as the caller (packages/graphql/src/lib/run-as-caller.ts).
 */
export type Run = <T>(query: string, variables?: Record<string, unknown>) => Promise<{ data?: T; error?: { message?: string } | null; aborted?: boolean }>;

/** A load's outcome: dropped because a newer one started, failed, or its value. */
export type Loaded<T> = { aborted: true } | { aborted?: false; error: string } | { aborted?: false; value: T };

export interface DealDates {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

/** The value, or what the load came back with instead. */
export function outcome<T>(result: { error?: { message?: string } | null; aborted?: boolean }, value: () => T): Loaded<T> {
  if (result.aborted) return { aborted: true };
  if (result.error) return { error: result.error.message || 'The request failed.' };
  return { value: value() };
}
