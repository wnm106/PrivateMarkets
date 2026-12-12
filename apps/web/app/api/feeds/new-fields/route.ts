import { NextResponse } from 'next/server';
import { listNewFields } from '@tapestrai/mcp-server/src/feeds/new-fields';
import { canChangeSchema, feedClientId, requireFeedUser } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

/**
 * Wordings from the client's files that match no field yet, with what the
 * duplicate check suggests for each. docs/NEW_FIELDS.md.
 */
export async function GET() {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read the new fields.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its new fields.' }, { status: 400 });
  try {
    const supabase = await supabaseServerClient();
    const [fields, canDecide, staff] = await Promise.all([
      listNewFields(clientId),
      canChangeSchema(clientId),
      supabase.schema('tenancy').rpc('is_tenant_admin'),
    ]);
    return NextResponse.json({ fields, canDecide, canShare: staff.data === true });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The new fields could not be read.' }, { status: 400 });
  }
}
