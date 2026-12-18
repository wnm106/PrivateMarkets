import type { NextRequest } from 'next/server';
import { handleMcpHttpRequest } from '@tapestrai/mcp-server/src/http';
import { resolveCallerCapabilities } from '@tapestrai/mcp-server/src/lib/capabilities';
import { authenticate, bearerToken } from '@/lib/chat-server';
import {
  CLIENT_NEEDED,
  CLIENT_REFUSED,
  bearerChallenge,
  clientForRef,
  mcpPathFor,
  publicOrigin,
  signInRefusal,
  toolEffectsFor,
  type ClientChoice,
} from '@/lib/mcp-remote';
import { readSignInDecision } from '@/lib/sign-in-gate';

/**
 * Answers one request to the remote MCP endpoint, for `/api/mcp` and for a
 * connector set up for one client, `/api/mcp/<client>`. See docs/API.md,
 * "Remote MCP endpoint".
 *
 * The caller is the person whose access token the request carries. A
 * per-client address also fixes the client that sign-in works in, with
 * tenancy.choose_session_client, the choice the Excel sign-in already uses.
 * The choice belongs to the sign-in's session and is read by
 * tenancy.client_session_ok, so every tool and every row-security check holds
 * to that client alone, and a token from one connector is refused at another
 * client's address.
 *
 * A support agent account is offered the reading tools only
 * (docs/SUPPORT_AGENT.md). Its session is pinned to its client when it starts,
 * so the choice above is already made.
 */

function unauthorized(request: Request, resourcePath: string, error?: { code: string; description: string }): Response {
  return Response.json(
    { error: error?.description ?? 'Sign in to use the tapestr.ai connector.' },
    { status: 401, headers: { 'WWW-Authenticate': bearerChallenge(publicOrigin(request), error, resourcePath) } }
  );
}

/** What the endpoint calls outside itself, so tests can stand in for them. */
export interface McpEndpointDeps {
  authenticate: (request: NextRequest) => ReturnType<typeof authenticate>;
  serve: typeof handleMcpHttpRequest;
}

const LIVE_DEPS: McpEndpointDeps = { authenticate, serve: handleMcpHttpRequest };

export async function handleMcpEndpoint(request: NextRequest, clientRef?: string, deps: McpEndpointDeps = LIVE_DEPS): Promise<Response> {
  const resourcePath = mcpPathFor(clientRef);
  // A name that cannot be a client is not looked up.
  if (clientRef && resourcePath === mcpPathFor()) {
    return Response.json({ error: CLIENT_REFUSED }, { status: 404 });
  }

  if (!bearerToken(request)) return unauthorized(request, resourcePath);

  const auth = await deps.authenticate(request);
  if (!auth) {
    return unauthorized(request, resourcePath, { code: 'invalid_token', description: 'The access token is not valid or has expired.' });
  }

  const [decision, agent] = await Promise.all([
    auth.supabase.schema('tenancy').rpc('current_sign_in_decision'),
    auth.supabase.schema('tenancy').rpc('is_support_agent'),
  ]);
  const refusal = signInRefusal(decision.error ? null : readSignInDecision(decision.data));
  if (refusal) return Response.json({ error: refusal }, { status: 403 });

  // Every sign-in works in one client: the database answers one that chose none with nothing.
  const { data: rows, error: choicesError } = await auth.supabase.schema('tenancy').rpc('session_client_choices');
  // A list that could not be read is never treated as a match.
  if (choicesError) return Response.json({ error: CLIENT_REFUSED }, { status: 403 });
  const choices = (rows ?? []) as ClientChoice[];
  // At the shared address, a sign-in that already chose keeps its client, and a person
  // with one client works in it. With several, the address must name one.
  const choice = clientRef ? clientForRef(choices, clientRef) : choices.find((row) => row.is_chosen) ?? (choices.length === 1 ? choices[0] : null);
  if (!choice) return Response.json({ error: clientRef ? CLIENT_REFUSED : CLIENT_NEEDED }, { status: 403 });
  if (!choice.is_chosen) {
    const { error: chooseError } = await auth.supabase.schema('tenancy').rpc('choose_session_client', { p_client_id: choice.client_id });
    if (chooseError) return Response.json({ error: CLIENT_REFUSED }, { status: 403 });
  }

  // A support agent account reads only. Not knowing counts as one.
  const supportAgent = agent.error || typeof agent.data !== 'boolean' ? null : agent.data;

  // Offer only the tools this person may use in the client the sign-in is
  // fixed to. The database resolves the rights through has_permission; every
  // call still runs as the caller, and record-level access is decided there.
  const capabilities = await resolveCallerCapabilities(auth.supabase, choice.client_id);
  return deps.serve(request, { client: auth.supabase, effects: toolEffectsFor(supportAgent), capabilities });
}
