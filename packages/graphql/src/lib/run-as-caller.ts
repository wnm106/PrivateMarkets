import type { SupabaseClient } from '@supabase/supabase-js';
import { graphql } from 'graphql';
import type { Context, DataLoaders } from '../context';
import { schema } from '../schema';

/**
 * GraphQL run in-process, as the caller a database client belongs to.
 *
 * For server code that must read exactly what a page reads: the assistant's surface reader runs
 * a tab's own query through the same schema and resolvers the page's request goes through, as the
 * same user, so row security applies as usual. Nothing is sent over the network.
 */

/**
 * The resolver context for calls made as `supabase`'s user. With no `supabaseAdmin`, only the
 * caller's own access. A server that gives its GraphQL route the service role passes the same
 * client here, so the few resolvers that use it after checking the caller (deal compliance
 * scoring) answer as they do on the page.
 */
export async function callerContext(supabase: SupabaseClient, supabaseAdmin: SupabaseClient | null = null): Promise<Context> {
  const { data } = await supabase.auth.getUser();
  const user = data.user ? { id: data.user.id, email: data.user.email ?? '' } : null;
  return {
    supabase,
    supabaseAdmin,
    user,
    requestId: crypto.randomUUID(),
    loaders: {} as DataLoaders,
    viewScopePick: picks.get(supabase) ?? null,
  } as unknown as Context;
}

const picks = new WeakMap<SupabaseClient, string>();

/**
 * The view scope the person picked for this visit (X-View-Scope), for every
 * context built from this client, so a surface the assistant reads for them
 * lists what their page lists. A server route sets it once per request.
 */
export function setViewScopePickFor(supabase: SupabaseClient, pick: string | null | undefined): void {
  if (pick) picks.set(supabase, pick);
  else picks.delete(supabase);
}

/** The same shape the page's graphqlQuery returns, so a tab's loader runs unchanged on either side. */
export interface QueryResult<T> { data?: T; error?: { message: string } }

export type RunQuery = <T>(query: string, variables?: Record<string, unknown>) => Promise<QueryResult<T>>;

/** A RunQuery bound to one caller. The context is built once and shared by every query it runs. */
export function queryRunnerFor(supabase: SupabaseClient, supabaseAdmin: SupabaseClient | null = null): RunQuery {
  let context: Promise<Context> | null = null;
  return async <T,>(query: string, variables?: Record<string, unknown>) => {
    context ??= callerContext(supabase, supabaseAdmin);
    const result = await graphql({ schema, source: query, variableValues: variables, contextValue: await context });
    const message = result.errors?.map((error) => error.message).join('; ');
    return { data: (result.data ?? undefined) as T | undefined, ...(message ? { error: { message } } : {}) };
  };
}
