/**
 * Support agent accounts: set one up for a client, and start or end a session
 * for one support request. See docs/SUPPORT_AGENT.md.
 *
 *   npx tsx scripts/support-agent.mts setup <client code>
 *   npx tsx scripts/support-agent.mts start <client code> --request <ref> [--minutes 60] [--by <who started it>]
 *   npx tsx scripts/support-agent.mts end <session id>
 *   npx tsx scripts/support-agent.mts reader <client code> on|off
 *
 * Reads SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and
 * NEXT_PUBLIC_APP_URL from the environment, or from .env at the repo root.
 *
 * `start` prints JSON for the agent's harness: the session id, when it ends,
 * the client's MCP address and the tokens to call it with. Pass the access
 * token as `Authorization: Bearer ...`; refresh it with the refresh token
 * until the session ends. Every request it makes is read-only, and it is
 * refused once the session ends or expires. Keep the output out of logs.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

try {
  process.loadEnvFile('.env');
} catch {
  // No .env: the environment must carry the settings.
}

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const appUrl = (process.env.MCP_PUBLIC_ORIGIN || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
if (!url || !anonKey || !serviceKey) {
  throw new Error('SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.');
}

const NO_SESSION = { auth: { persistSession: false, autoRefreshToken: false } };
const service = createClient(url, serviceKey, NO_SESSION);

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

async function rpc<T>(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}

async function clientByCode(code: string): Promise<{ id: string; code: string }> {
  const { data, error } = await service.from('tenant_clients').select('id, client_code').eq('client_code', code).maybeSingle();
  if (error) throw new Error(`The client could not be read: ${error.message}`);
  if (!data) throw new Error(`There is no client with the code ${code}.`);
  return { id: data.id as string, code: data.client_code as string };
}

/** The account's address. Like the workflow service accounts', on a domain no mail reaches. */
function accountEmail(clientCode: string): string {
  return `support-agent.${clientCode.toLowerCase().replace(/[^a-z0-9]+/g, '-')}@tapestrai.invalid`;
}

async function setup(code: string): Promise<void> {
  const client = await clientByCode(code);
  const existing = await rpc<{ userId?: string; problem?: string }>(service, 'support_agent_account_for', { p_client_id: client.id });
  if (existing.userId) {
    console.log(JSON.stringify({ clientCode: client.code, userId: existing.userId, created: false }));
    return;
  }
  const email = accountEmail(client.code);
  // No password: nobody signs in as it. Sessions are started by `start`.
  const created = await service.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { display_name: `Support agent (${client.code})` },
  });
  if (created.error || !created.data.user) {
    throw new Error(`The account ${email} could not be created: ${created.error?.message || 'no user returned'}.`);
  }
  await rpc(service, 'support_agent_account_set', { p_client_id: client.id, p_user_id: created.data.user.id });
  console.log(JSON.stringify({ clientCode: client.code, userId: created.data.user.id, email, created: true }));
}

/** The auth session id inside an access token. */
function sessionIdOf(accessToken: string): string {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1] || '', 'base64url').toString('utf8')) as { session_id?: string };
  if (!payload.session_id) throw new Error('The access token carries no session id.');
  return payload.session_id;
}

async function start(code: string): Promise<void> {
  const requestRef = option('request');
  if (!requestRef) throw new Error('Pass --request <ref>: the support request this session is for.');
  const minutes = Number(option('minutes') || 60);
  const startedBy = option('by') || 'scripts/support-agent.mts';
  const client = await clientByCode(code);

  const account = await rpc<{ userId?: string; problem?: string }>(service, 'support_agent_account_for', { p_client_id: client.id });
  if (!account.userId) throw new Error(account.problem || 'This client has no support agent account.');
  const found = await service.auth.admin.getUserById(account.userId);
  const email = found.data?.user?.email;
  if (found.error || !email) throw new Error(`The support agent account could not be read. ${found.error?.message || 'It has no email address.'}`);

  // A sign-in token made with the service key, without sending any email.
  const link = await service.auth.admin.generateLink({ type: 'magiclink', email });
  const hash = link.data?.properties?.hashed_token;
  if (link.error || !hash) throw new Error(`A session could not be started. ${link.error?.message || ''}`.trim());
  const verified = await createClient(url, anonKey, NO_SESSION).auth.verifyOtp({ token_hash: hash, type: 'magiclink' });
  const session = verified.data?.session;
  if (verified.error || !session) throw new Error(`A session could not be started. ${verified.error?.message || ''}`.trim());

  // Until this is recorded, every request from the session is refused.
  const sessionId = sessionIdOf(session.access_token);
  const expiresAt = await rpc<string>(service, 'support_agent_session_start', {
    p_client_id: client.id,
    p_session_id: sessionId,
    p_request_ref: requestRef,
    p_started_by: startedBy,
    p_minutes: minutes,
  });

  console.log(
    JSON.stringify(
      {
        clientCode: client.code,
        requestRef,
        sessionId,
        expiresAt,
        mcpUrl: appUrl ? `${appUrl}/api/mcp/${encodeURIComponent(client.code)}` : null,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
      },
      null,
      2
    )
  );
}

/**
 * Whether a Word file on this client's requests may be sent to an outside reader (LlamaParse).
 * Off unless turned on. Pictures, PDFs and workbooks are never sent there either way.
 */
async function reader(code: string): Promise<void> {
  const mode = process.argv[4];
  if (mode !== 'on' && mode !== 'off') throw new Error('Usage: support-agent.mts reader <client code> on|off');
  const client = await clientByCode(code);
  await rpc(service, 'support_agent_setting_set', { p_client_id: client.id, p_outside_reader: mode === 'on' });
  console.log(JSON.stringify({ clientCode: client.code, outsideReader: mode === 'on' }));
}

async function end(sessionId: string): Promise<void> {
  await rpc(service, 'support_agent_session_end', { p_session_id: sessionId });
  console.log(JSON.stringify({ sessionId, ended: true }));
}

async function main(): Promise<void> {
  const [command, target] = process.argv.slice(2);
  if (!target) throw new Error('Usage: support-agent.mts setup <client code> | start <client code> --request <ref> | end <session id> | reader <client code> on|off');
  if (command === 'setup') return setup(target);
  if (command === 'start') return start(target);
  if (command === 'end') return end(target);
  if (command === 'reader') return reader(target);
  throw new Error(`Unknown command ${command}. Use setup, start, end or reader.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
