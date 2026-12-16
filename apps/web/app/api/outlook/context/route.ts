import { createRequestContext } from '@tapestrai/graphql';
import { NextRequest, NextResponse } from 'next/server';
import { emailContext } from '@/lib/outlook-context';

/**
 * The Outlook pane's context for the open email (docs/CRM.md, "Outlook add-in"):
 * POST { internetMessageId, addresses } with the add-in's bearer token. Returns whether the
 * email is synced, how the CRM knows each address, and every record it touches, with the
 * CRM's card for each company and person (lib/outlook-context.ts).
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

export async function POST(request: NextRequest) {
  const context = await createRequestContext(request, { supabaseUrl, supabaseAnonKey });
  if (!context.user) return NextResponse.json({ error: 'Sign in to Tapestrai.' }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { internetMessageId?: string; addresses?: unknown } | null;
  const addresses = Array.isArray(body?.addresses) ? body.addresses.map(String).slice(0, 200) : [];
  try {
    return NextResponse.json(await emailContext(context, { internetMessageId: body?.internetMessageId || null, addresses }));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The CRM could not be read.' }, { status: 500 });
  }
}
