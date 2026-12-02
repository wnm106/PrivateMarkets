import type { NextRequest } from 'next/server';
import { handleMcpEndpoint } from '@/lib/mcp-endpoint';

/**
 * The MCP server for one client: `https://<app>/api/mcp/<client>`, where
 * <client> is the client's code or id. A person who belongs to several clients
 * adds one connector per client. The first request fixes that connector's
 * sign-in to the client, so its tools never see another one. See docs/API.md,
 * "Remote MCP endpoint".
 */

export const dynamic = 'force-dynamic';

async function handle(request: NextRequest, context: { params: Promise<{ client: string }> }): Promise<Response> {
  const { client } = await context.params;
  let ref = client;
  try {
    ref = decodeURIComponent(client);
  } catch {
    // Not a client name. The handler refuses it.
  }
  return handleMcpEndpoint(request, ref);
}

export { handle as GET, handle as POST, handle as DELETE };
