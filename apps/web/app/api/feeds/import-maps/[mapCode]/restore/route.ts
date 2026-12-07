import { NextRequest, NextResponse } from 'next/server';
import { restoreImportMapVersion } from '@/lib/feeds/import-maps';
import { requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

/** Write an earlier version's column choices back, as the map's next version. */
export async function POST(request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const who = await requireFeedWriter('Sign in to change an import map.');
  if ('error' in who) return who.error;
  const { mapCode } = await context.params;
  const body = await request.json().catch(() => ({}));
  const version = Number(body.version);
  if (!Number.isInteger(version) || version < 1) return NextResponse.json({ error: 'Choose a version to restore.' }, { status: 400 });
  try {
    return NextResponse.json(await restoreImportMapVersion(who.clientId, decodeURIComponent(mapCode), version, {
      actorId: who.user.id,
      reason: String(body.reason || ''),
    }));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The version could not be restored.' }, { status: 400 });
  }
}
