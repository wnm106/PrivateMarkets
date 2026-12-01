import { protectedResourceMetadata, publicOrigin, resourcePathFrom } from '@/lib/mcp-remote';
import { supabaseUrl } from '@/lib/chat-server';

/**
 * Tells an MCP client which server signs people in for /api/mcp (RFC 9728).
 * A client reads it after the endpoint answers 401. It is asked for at this
 * address and at this address followed by the endpoint's path. For a
 * per-client endpoint, /api/mcp/<client>, it names that endpoint as the resource.
 */

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ resource?: string[] }> }): Promise<Response> {
  const { resource } = await context.params;
  return Response.json(protectedResourceMetadata(publicOrigin(request), supabaseUrl, resourcePathFrom(resource)), {
    headers: {
      // The address in it depends on how the request arrived, so it is not kept by a cache.
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
