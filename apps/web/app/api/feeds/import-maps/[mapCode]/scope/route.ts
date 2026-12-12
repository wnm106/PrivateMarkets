import { NextRequest, NextResponse } from 'next/server';
import { saveImportMapScope } from '@/lib/feeds/import-maps';
import { requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

/**
 * Say what this map's files are complete for: { scope: { domains: [{ domainCode, partitionDomain }],
 * maxShare, maxCount, maxRowDrop } | null, reason }. docs/LOAD_ABSENCE.md.
 */
export async function PUT(request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const who = await requireFeedWriter('Sign in to change an import map.');
  if ('error' in who) return who.error;
  const { mapCode } = await context.params;
  const body = await request.json().catch(() => ({}));
  try {
    return NextResponse.json(await saveImportMapScope(who.clientId, decodeURIComponent(mapCode), body.scope ?? null, {
      actorId: who.user.id,
      reason: String(body.reason || ''),
    }));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The map could not be changed.' }, { status: 400 });
  }
}
