import { NextRequest, NextResponse } from 'next/server';
import { getImportMap, saveImportMapColumns } from '@/lib/feeds/import-maps';
import { feedClientId, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';
import type { ColumnAssignment } from '@/lib/feeds/suggest';

export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read an import map.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its import maps.' }, { status: 400 });
  const { mapCode } = await context.params;
  try {
    const map = await getImportMap(clientId, decodeURIComponent(mapCode));
    if (!map) return NextResponse.json({ error: `Map ${mapCode} was not found.` }, { status: 404 });
    return NextResponse.json(map);
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The import map could not be read.' }, { status: 400 });
  }
}

/** Save a person's column choices as the map's next version. */
export async function PUT(request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const who = await requireFeedWriter('Sign in to change an import map.');
  if ('error' in who) return who.error;
  const { mapCode } = await context.params;
  const body = await request.json().catch(() => ({}));
  if (!Array.isArray(body.columns)) return NextResponse.json({ error: 'The columns are required.' }, { status: 400 });
  try {
    return NextResponse.json(await saveImportMapColumns(who.clientId, decodeURIComponent(mapCode), body.columns as ColumnAssignment[], {
      actorId: who.user.id,
      reason: String(body.reason || ''),
    }));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The map could not be saved.' }, { status: 400 });
  }
}
