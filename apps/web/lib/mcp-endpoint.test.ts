import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextRequest } from 'next/server';
import { handleMcpEndpoint, type McpEndpointDeps } from './mcp-endpoint';
import { CLIENT_REFUSED, REMOTE_TOOL_EFFECTS, SUPPORT_AGENT_TOOL_EFFECTS, type ClientChoice } from './mcp-remote';

/**
 * The client lock on /api/mcp/<client>: the handler, end to end, with a stand-in
 * for the database that behaves as tenancy does. Before a choice the sign-in may
 * work in every client it belongs to; choose_session_client narrows the list to
 * the one chosen.
 */

const ACME = '0b8f1c5e-0000-4000-8000-000000000001';
const GLOBEX = '0b8f1c5e-0000-4000-8000-000000000002';

interface FakeOptions {
  memberOf?: Array<Omit<ClientChoice, 'is_chosen'>>;
  chosen?: string | null;
  decision?: unknown;
  supportAgent?: unknown;
  choicesError?: boolean;
  chooseError?: boolean;
  signedIn?: boolean;
  capabilities?: Array<{ permission_code: string; label?: string; allowed?: boolean }>;
  capabilitiesError?: boolean;
}

function fakeSession(options: FakeOptions = {}) {
  const memberOf = options.memberOf ?? [
    { client_id: ACME, client_code: 'ACME', client_name: 'Acme Pension' },
    { client_id: GLOBEX, client_code: 'globex', client_name: 'Globex' },
  ];
  const state = { chosen: options.chosen ?? null, calls: [] as Array<{ fn: string; args?: unknown }>, served: [] as unknown[] };
  const error = { message: 'refused' };

  const rpc = async (fn: string, args?: Record<string, unknown>) => {
    state.calls.push({ fn, args });
    switch (fn) {
      case 'current_sign_in_decision':
        return { data: options.decision ?? { allowed: true, mfa_required: false }, error: null };
      case 'is_support_agent':
        return { data: options.supportAgent ?? false, error: null };
      case 'session_client_choices': {
        if (options.choicesError) return { data: null, error };
        const rows = memberOf
          .filter((row) => !state.chosen || row.client_id === state.chosen)
          .map((row) => ({ ...row, is_chosen: row.client_id === state.chosen }));
        return { data: rows, error: null };
      }
      case 'choose_session_client': {
        const id = args?.p_client_id as string;
        if (options.chooseError || (state.chosen && state.chosen !== id) || !memberOf.some((row) => row.client_id === id)) {
          return { data: null, error };
        }
        state.chosen = id;
        return { data: null, error: null };
      }
      case 'my_capabilities': {
        if (options.capabilitiesError) return { data: null, error };
        const requested = args?.p_client_id as string | null;
        const rows = options.capabilities ?? [{ permission_code: 'entity.read', label: 'Read records', allowed: true }];
        return {
          data: rows.map((row, index) => ({
            client_id: requested ?? state.chosen ?? memberOf[0]?.client_id ?? ACME,
            permission_code: row.permission_code,
            area: 'Records',
            label: row.label ?? row.permission_code,
            description: row.label ?? row.permission_code,
            sort_order: index,
            allowed: row.allowed !== false,
          })),
          error: null,
        };
      }
      default:
        throw new Error(`unexpected rpc ${fn}`);
    }
  };
  const supabase = { schema: (name: string) => (assert.equal(name, 'tenancy'), { rpc }) };

  const deps: McpEndpointDeps = {
    authenticate: async () =>
      options.signedIn === false ? null : ({ supabase, userId: 'user-1', token: 'token' } as unknown as Awaited<ReturnType<McpEndpointDeps['authenticate']>>),
    serve: async (_request, serverOptions) => {
      state.served.push(serverOptions);
      return Response.json({ ok: true });
    },
  };
  const chooseCalls = () => state.calls.filter((call) => call.fn === 'choose_session_client');
  return { state, deps, chooseCalls };
}

function request(path: string, token: string | null = 'token'): NextRequest {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  return new Request(`https://app.example.com${path}`, { method: 'POST', headers }) as unknown as NextRequest;
}

describe('/api/mcp/<client> locks the sign-in to one client', () => {
  it('chooses the client the address names on the first request, then serves', async () => {
    const { state, deps, chooseCalls } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 200);
    assert.deepEqual(chooseCalls().map((call) => call.args), [{ p_client_id: ACME }]);
    assert.equal(state.chosen, ACME);
    assert.equal(state.served.length, 1);
  });

  it('finds the client by id as well as by code', async () => {
    const { state, deps } = fakeSession();
    const response = await handleMcpEndpoint(request(`/api/mcp/${GLOBEX}`), GLOBEX.toUpperCase(), deps);
    assert.equal(response.status, 200);
    assert.equal(state.chosen, GLOBEX);
  });

  it('does not choose again once the sign-in holds that client', async () => {
    const { deps, chooseCalls } = fakeSession({ chosen: ACME });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'ACME', deps);
    assert.equal(response.status, 200);
    assert.equal(chooseCalls().length, 0);
  });

  it('refuses another client\'s address to a sign-in already locked, and serves nothing', async () => {
    const session = fakeSession();
    assert.equal((await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', session.deps)).status, 200);
    const other = await handleMcpEndpoint(request('/api/mcp/globex'), 'globex', session.deps);
    assert.equal(other.status, 403);
    assert.deepEqual(await other.json(), { error: CLIENT_REFUSED });
    assert.equal(session.state.chosen, ACME);
    assert.equal(session.chooseCalls().length, 1);
    assert.equal(session.state.served.length, 1);
  });

  it('refuses a client the person does not belong to with the same answer', async () => {
    const { state, deps, chooseCalls } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp/initech'), 'initech', deps);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: CLIENT_REFUSED });
    assert.equal(chooseCalls().length, 0);
    assert.equal(state.served.length, 0);
  });

  it('refuses when the list of clients cannot be read', async () => {
    const { state, deps } = fakeSession({ choicesError: true });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 403);
    assert.equal(state.served.length, 0);
  });

  it('refuses when the choice cannot be made', async () => {
    const { state, deps } = fakeSession({ chooseError: true });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 403);
    assert.equal(state.served.length, 0);
  });

  it('answers 404 to a name that cannot be a client, before any sign-in check', async () => {
    const { state, deps } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp/x'), '../admin', deps);
    assert.equal(response.status, 404);
    assert.equal(state.calls.length, 0);
  });

  it('points a request with no token at that client\'s metadata', async () => {
    const { deps } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp/acme', null), 'acme', deps);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate') ?? '', /oauth-protected-resource\/api\/mcp\/acme"/);
  });

  it('checks the sign-in rules before choosing a client', async () => {
    const { state, deps, chooseCalls } = fakeSession({ decision: { allowed: false, reason: 'Use Microsoft sign-in.' } });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Use Microsoft sign-in.' });
    assert.equal(chooseCalls().length, 0);
    assert.equal(state.served.length, 0);
  });
});

describe('/api/mcp, the shared address, still works in one client', () => {
  it('works in a person\'s only client, choosing it on the first request', async () => {
    const { state, deps, chooseCalls } = fakeSession({ memberOf: [{ client_id: ACME, client_code: 'ACME', client_name: 'Acme Pension' }] });
    const response = await handleMcpEndpoint(request('/api/mcp'), undefined, deps);
    assert.equal(response.status, 200);
    assert.equal(chooseCalls().length, 1);
    assert.equal(state.chosen, ACME);
    assert.deepEqual((state.served[0] as { effects: unknown }).effects, REMOTE_TOOL_EFFECTS);
  });

  it('keeps the client a sign-in already chose', async () => {
    const { state, deps, chooseCalls } = fakeSession({ chosen: GLOBEX });
    const response = await handleMcpEndpoint(request('/api/mcp'), undefined, deps);
    assert.equal(response.status, 200);
    assert.equal(chooseCalls().length, 0);
    assert.equal(state.chosen, GLOBEX);
  });

  it('refuses a person with several clients until the address names one, and serves nothing', async () => {
    const { state, deps, chooseCalls } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp'), undefined, deps);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /one client at a time/);
    assert.equal(chooseCalls().length, 0);
    assert.equal(state.served.length, 0);
  });

  it('points a request with no token at the shared metadata', async () => {
    const { deps } = fakeSession();
    const response = await handleMcpEndpoint(request('/api/mcp', null), undefined, deps);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate') ?? '', /oauth-protected-resource\/api\/mcp"/);
  });

  it('turns away a token that does not sign anyone in', async () => {
    const { deps } = fakeSession({ signedIn: false });
    const response = await handleMcpEndpoint(request('/api/mcp'), undefined, deps);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  });

  it('offers a support agent account reading tools only', async () => {
    const { state, deps } = fakeSession({ supportAgent: true, chosen: ACME });
    await handleMcpEndpoint(request('/api/mcp'), undefined, deps);
    assert.deepEqual((state.served[0] as { effects: unknown }).effects, SUPPORT_AGENT_TOOL_EFFECTS);
  });

  it('resolves the caller\'s capabilities for the client the sign-in is fixed to', async () => {
    const { state, deps } = fakeSession({
      chosen: ACME,
      capabilities: [
        { permission_code: 'entity.read', label: 'Read records', allowed: true },
        { permission_code: 'entity.write', label: 'Create and edit records', allowed: false },
      ],
    });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 200);
    assert.ok(state.calls.some((call) => call.fn === 'my_capabilities' && (call.args as { p_client_id: string }).p_client_id === ACME));
    const served = state.served[0] as { capabilities: { allows: (code: string, clientId?: string) => boolean } };
    assert.equal(served.capabilities.allows('entity.read', ACME), true);
    assert.equal(served.capabilities.allows('entity.write', ACME), false);
  });

  it('fails closed for rights when the capability read fails', async () => {
    const { state, deps } = fakeSession({ chosen: ACME, capabilitiesError: true });
    const response = await handleMcpEndpoint(request('/api/mcp/acme'), 'acme', deps);
    assert.equal(response.status, 200);
    const served = state.served[0] as { capabilities: { resolved: boolean; allows: (code: string) => boolean } };
    assert.equal(served.capabilities.resolved, false);
    assert.equal(served.capabilities.allows('entity.read'), false);
  });
});
