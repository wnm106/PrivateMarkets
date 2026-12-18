import { createRequestContext } from '@tapestrai/graphql';
import { NextRequest, NextResponse } from 'next/server';

/**
 * One record as its registered surface tells it, for the Outlook pane (docs/CRM.md,
 * "Outlook add-in"): POST { entityId, asOfDate? } with the add-in's bearer token.
 *
 * It is read_surface's read (packages/graphql/src/lib/surface-reader.ts), so a deal reads as
 * the deal page publishes its tabs, a fund as the fund surface, and so on, with the caller's
 * row security. The mounted surfaces' readers are registered by the assistant's surface
 * tools, loaded here on first use. `pane` is the tabs as the pane shows them: each surface's pane
 * summary (packages/graphql/src/lib/pane-summary.ts), important tabs first, the rest at their first figures.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

export async function POST(request: NextRequest) {
  const context = await createRequestContext(request, { supabaseUrl, supabaseAnonKey });
  if (!context.user) return NextResponse.json({ error: 'Sign in to Tapestrai.' }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { entityId?: string; asOfDate?: string; tabs?: unknown } | null;
  const entityId = String(body?.entityId || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(entityId)) return NextResponse.json({ error: 'Give the record id (entityId).' }, { status: 400 });
  const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.asOfDate || '')) ? String(body?.asOfDate) : new Date().toISOString().slice(0, 10);
  try {
    // Registers every readable surface (the deal page, the mounted surfaces) before the read.
    await import('@tapestrai/mcp-server/src/tools/surface-tools');
    const { readEntitySurface } = await import('@tapestrai/graphql/src/lib/surface-reader');
    const tabs = Array.isArray(body?.tabs) ? body.tabs.map(String).slice(0, 12) : undefined;
    const read = await readEntitySurface(context.supabase, { entityId, asOfDate, knowledgeDate: null, tabs, pane: true });
    return NextResponse.json(read);
  } catch (error) {
    return NextResponse.json({ found: false, note: error instanceof Error ? error.message : 'The record could not be read.' }, { status: 200 });
  }
}
