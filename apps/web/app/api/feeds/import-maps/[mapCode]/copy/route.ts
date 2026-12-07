import { NextRequest, NextResponse } from 'next/server';
import { copySharedImportMap } from '@/lib/feeds/import-maps';
import { requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

/** This client's own copy of a shared map, which it can then change. */
export async function POST(_request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const who = await requireFeedWriter('Sign in to copy an import map.');
  if ('error' in who) return who.error;
  const { mapCode } = await context.params;
  try {
    return NextResponse.json(await copySharedImportMap(who.clientId, decodeURIComponent(mapCode), { actorId: who.user.id }));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The map could not be copied.' }, { status: 400 });
  }
}
