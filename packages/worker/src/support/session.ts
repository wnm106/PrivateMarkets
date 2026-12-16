import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * A session for one client's support agent account, pinned to one support request.
 *
 * Made with the service key, as scripts/support-agent.mts does: a sign-in token
 * for the account (no email is sent), then the platform records the session
 * against the client and the request, with an expiry. Until it is recorded every
 * request from the session is refused, and once it ends or expires they are
 * refused again (public.request_guard). Every request through it is read-only.
 * See docs/SUPPORT_AGENT.md.
 */

const NO_SESSION = { auth: { persistSession: false, autoRefreshToken: false } } as const;

export interface SessionEnv {
  url: string;
  anonKey: string;
}

export interface AgentSession {
  sessionId: string;
  expiresAt: string;
  /** Signed in as the client's support agent account. Reads that client only. */
  client: SupabaseClient;
  /** Ends the session now and signs the account out of it. Safe to call twice. */
  end(): Promise<void>;
}

export interface StartSessionInput {
  clientId: string;
  requestRef: string;
  startedBy: string;
  minutes?: number;
}

/** The auth session id inside an access token. */
export function sessionIdOf(accessToken: string): string {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1] || '', 'base64url').toString('utf8')) as { session_id?: string };
  if (!payload.session_id) throw new Error('The access token carries no session id.');
  return payload.session_id;
}

export async function startAgentSession(service: SupabaseClient, env: SessionEnv, input: StartSessionInput): Promise<AgentSession> {
  if (!env.url || !env.anonKey) throw new Error('The worker needs SUPABASE_URL and SUPABASE_ANON_KEY to run the support agent.');

  const account = await service.rpc('support_agent_account_for', { p_client_id: input.clientId });
  if (account.error) throw new Error(account.error.message);
  const found = (account.data || {}) as { userId?: string; problem?: string };
  if (!found.userId) throw new Error(found.problem || 'This client has no support agent account.');

  const user = await service.auth.admin.getUserById(found.userId);
  const email = user.data?.user?.email;
  if (user.error || !email) throw new Error(`The support agent account could not be read. ${user.error?.message || 'It has no email address.'}`);

  const link = await service.auth.admin.generateLink({ type: 'magiclink', email });
  const hash = link.data?.properties?.hashed_token;
  if (link.error || !hash) throw new Error(`A support agent session could not be started. ${link.error?.message || ''}`.trim());
  const verified = await createClient(env.url, env.anonKey, NO_SESSION).auth.verifyOtp({ token_hash: hash, type: 'magiclink' });
  const session = verified.data?.session;
  if (verified.error || !session) throw new Error(`A support agent session could not be started. ${verified.error?.message || ''}`.trim());

  const sessionId = sessionIdOf(session.access_token);
  const recorded = await service.rpc('support_agent_session_start', {
    p_client_id: input.clientId,
    p_session_id: sessionId,
    p_request_ref: input.requestRef,
    p_started_by: input.startedBy,
    p_minutes: input.minutes ?? 45,
  });
  if (recorded.error) throw new Error(recorded.error.message);

  let ended = false;
  return {
    sessionId,
    expiresAt: String(recorded.data),
    client: createClient(env.url, env.anonKey, { ...NO_SESSION, global: { headers: { Authorization: `Bearer ${session.access_token}` } } }),
    async end() {
      if (ended) return;
      ended = true;
      const result = await service.rpc('support_agent_session_end', { p_session_id: sessionId });
      if (result.error) throw new Error(result.error.message);
    },
  };
}
