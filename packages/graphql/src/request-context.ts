/**
 * The context every GraphQL request runs with, for both entry points: the web
 * app's /api/graphql (apps/web) and the Workers API (apps/api). One builder, so
 * the two cannot drift in who the caller is or which client they hold.
 *
 * - `supabase` carries the caller's own JWT, so row security decides what they
 *   see. `supabaseAdmin` holds the service role, for the few audited calls that
 *   need it.
 * - `user.role` comes from app_metadata, which only the server can set. Never
 *   from user_metadata: any signed-in user can change their own user_metadata.
 *   Permissions are decided in the database (tenancy roles), not by this field.
 * - `config` hands resolvers the Supabase address and service key the entry
 *   point was given. On Workers they arrive on `env`, not process.env.
 */

import { createClient } from '@supabase/supabase-js';
import type { Context, User } from './context';
import { cleanViewScopePick } from './lib/view-scope';

export interface RequestContextConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey?: string;
  /** The platform's way to keep work running after the response (Context.runAfter). */
  runAfter?: (task: () => Promise<unknown>) => void;
}

const ROLES: ReadonlyArray<User['role']> = ['admin', 'steward', 'ops', 'governance', 'readonly'];

/** The caller's role from server-set app_metadata, or readonly. */
export function roleFromAppMetadata(appMetadata: unknown): User['role'] {
  const role = (appMetadata as { role?: unknown } | null | undefined)?.role;
  return ROLES.includes(role as User['role']) ? (role as User['role']) : 'readonly';
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  return header?.startsWith('Bearer ') ? header.substring(7) : null;
}

/**
 * CORS for both entry points. Callers send a bearer token, never a cookie, so
 * no request needs credentials: a page on another origin cannot make the
 * browser attach the caller's token for it.
 */
export const GRAPHQL_CORS = {
  origin: '*',
  credentials: false,
  methods: ['POST', 'GET', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-View-Scope'],
};

/** This visit's view scope pick from the X-View-Scope header: ALL, MY_FOLLOWS or a scope id, else null. */
export function viewScopePickHeader(request: Request): string | null {
  return cleanViewScopePick(request.headers.get('X-View-Scope'));
}

export async function createRequestContext(request: Request, config: RequestContextConfig): Promise<Context> {
  const token = bearerToken(request);
  const options = { auth: { autoRefreshToken: false, persistSession: false } };
  const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    ...options,
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const supabaseAdmin = config.supabaseServiceRoleKey
    ? createClient(config.supabaseUrl, config.supabaseServiceRoleKey, options)
    : null;

  const user = token ? await verifiedCaller(supabase, token) : null;

  return {
    supabase,
    supabaseAdmin,
    user,
    requestId: crypto.randomUUID(),
    loaders: {} as Context['loaders'],
    config: { supabaseUrl: config.supabaseUrl, serviceRoleKey: config.supabaseServiceRoleKey || '' },
    runAfter: config.runAfter,
    viewScopePick: viewScopePickHeader(request),
  };
}

/**
 * The caller behind a token. getClaims checks the token's signature locally when
 * the project signs with asymmetric keys, so no call to Auth is made; with a
 * shared-secret key, or when it cannot decide, it asks Auth itself. Should it
 * fail, Auth is asked directly, as before. Resolvers read only the id and email;
 * permissions are decided in the database.
 */
async function verifiedCaller(supabase: { auth: any }, token: string): Promise<User | null> {
  const auth = supabase.auth as { getClaims?: (jwt: string) => Promise<any> };
  if (typeof auth.getClaims === 'function') {
    try {
      const { data, error } = await auth.getClaims(token);
      const claims = data?.claims;
      if (!error && claims && typeof claims.sub === 'string' && claims.sub) {
        return {
          id: claims.sub,
          email: typeof claims.email === 'string' ? claims.email : '',
          role: roleFromAppMetadata(claims.app_metadata),
          metadata: claims.user_metadata,
        };
      }
    } catch {
      // Asked of Auth below.
    }
  }
  const { data } = await supabase.auth.getUser(token);
  const authUser = data?.user;
  if (!authUser) return null;
  return {
    id: authUser.id,
    email: authUser.email || '',
    role: roleFromAppMetadata(authUser.app_metadata),
    metadata: authUser.user_metadata,
  };
}
