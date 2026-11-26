import { NextRequest, NextResponse } from 'next/server';
import { listBatches, stageImportInstance } from '@/lib/feeds/load-batches';
import { BACKGROUND_ROWS, fileRows, openLoadFor, queueLoad } from '@/lib/feeds/background-loads';
import { canPromoteLoads, feedClientId, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';
import type { ColumnAssignment } from '@/lib/feeds/suggest';
import type { EntityResolutionDecision } from '@tapestrai/mcp-server/src/feeds/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** The batches of this file, newest first, whether this person may promote one, and a load of it still running. */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to load a file' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client before loading the file' }, { status: 400 });
  const { id } = await context.params;
  try {
    const [batches, canPromote, load] = await Promise.all([listBatches(clientId, id), canPromoteLoads(clientId), openLoadFor(clientId, { importInstanceId: id })]);
    return NextResponse.json({ batches, canPromote, load });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The batches could not be read' }, { status: 400 });
  }
}

/**
 * Stage the file: keep what a load would do, and check it. Writes nothing to live records.
 * A file of BACKGROUND_ROWS rows or more is staged by the worker: the answer is the queued job.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const who = await requireFeedWriter();
  if ('error' in who) return who.error;
  const { user, clientId } = who;
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  try {
    const input = {
      columnMappings: Array.isArray(body.columnMappings) ? body.columnMappings as ColumnAssignment[] : undefined,
      asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
      decisions: Array.isArray(body.resolutions) ? body.resolutions as EntityResolutionDecision[] : undefined,
    };
    if (await fileRows(id, clientId) >= BACKGROUND_ROWS) {
      // A load of this file already queued or running is the one to follow.
      const job = await openLoadFor(clientId, { importInstanceId: id })
        || await queueLoad(clientId, user.id, 'load.stage', { importInstanceId: id, columnMappings: input.columnMappings, asOfDate: input.asOfDate, resolutions: input.decisions });
      return NextResponse.json({ kind: 'queued', job, canPromote: await canPromoteLoads(clientId) });
    }
    const outcome = await stageImportInstance(id, clientId, { ...input, userId: user.id });
    return NextResponse.json({ ...outcome, canPromote: await canPromoteLoads(clientId) });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The file could not be staged' }, { status: 400 });
  }
}
