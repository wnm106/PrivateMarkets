import type { NextRequest } from 'next/server';
import { handleMcpEndpoint } from '@/lib/mcp-endpoint';

/**
 * The MCP server over HTTP, for an assistant outside the app (a claude.ai
 * connector). See docs/API.md, "Remote MCP endpoint".
 *
 * The caller is the person whose access token the request carries, issued by
 * the Supabase Auth server after they approved the connection. Every tool runs
 * with that token, so tenancy and row security decide what it can see. No
 * session cookie is read: middleware lets the request through untouched, so the
 * sign-in rules it applies to the app are applied here instead.
 *
 * This address works in every client the person belongs to. A connector for one
 * client uses /api/mcp/<client> (./[client]/route.ts).
 */

export const dynamic = 'force-dynamic';

function handle(request: NextRequest): Promise<Response> {
  return handleMcpEndpoint(request);
}

export { handle as GET, handle as POST, handle as DELETE };
