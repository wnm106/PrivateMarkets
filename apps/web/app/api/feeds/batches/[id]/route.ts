import { NextRequest, NextResponse } from 'next/server';
import { applyHeldAbsences, discardBatch, editStagedValue, getBatch, promoteBatch, promoteBlockers, revertBatch, setAbsenceKept } from '@/lib/feeds/load-batches';
import { BACKGROUND_ROWS, batchFile, openLoadFor, queueLoad } from '@/lib/feeds/background-loads';
import { canPromoteLoads, canWriteLoads, feedClientId, feedWriteClientId, requireFeedUser } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function caller() {
  const user = await requireFeedUser();
  if (!user) return { error: NextResponse.json({ error: 'Sign in to load a file' }, { status: 401 }) } as const;
  const clientId = await feedClientId();
  if (!clientId) return { error: NextResponse.json({ error: 'Choose a client before loading the file' }, { status: 400 }) } as const;
  return { user, clientId } as const;
}

/** One batch, with its checks when it is still staged. */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const who = await caller();
  if ('error' in who) return who.error;
  const { id } = await context.params;
  try {
    const [batch, canPromote] = await Promise.all([getBatch(id, who.clientId), canPromoteLoads(who.clientId)]);
    return NextResponse.json({ batch, canPromote });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The batch could not be read' }, { status: 400 });
  }
}

/**
 * Act on a batch: { action: 'edit', valueId, value, reason }, { action: 'promote', overrideReason, closeAbsentAnyway },
 * { action: 'revert' }, { action: 'discard' }, { action: 'keep-absent', absenceId, keep, reason } (a record the file
 * leaves out stays open) or { action: 'apply-absent', reason } (close what a guardrail held, docs/LOAD_ABSENCE.md).
 * Promote, revert and applying held closures change live records and need load.promote.
 * Correcting and discarding change the staged batch and need permission to edit records (entity.write).
 * The batch code writes with the service role, so each is checked first with the caller's own session.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to load a file' }, { status: 401 });
  const client = await feedWriteClientId();
  if ('error' in client) return client.error;
  const who = { user, clientId: client.clientId };
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const action = String(body.action || '');
  try {
    const [canPromote, canWrite] = await Promise.all([canPromoteLoads(who.clientId), canWriteLoads(who.clientId)]);
    if ((action === 'promote' || action === 'revert' || action === 'apply-absent') && !canPromote) {
      return NextResponse.json({ error: 'You need the load.promote permission to do that. Ask a client admin.' }, { status: 403 });
    }
    if ((action === 'edit' || action === 'discard' || action === 'keep-absent') && !canWrite) {
      return NextResponse.json({ error: 'Correcting or discarding a batch needs permission to edit records for this client (entity.write). Ask a client admin.' }, { status: 403 });
    }
    let batch;
    if (action === 'edit') {
      batch = await editStagedValue(id, String(body.valueId || ''), who.clientId, {
        value: String(body.value ?? ''),
        reason: body.reason ? String(body.reason) : null,
        userId: who.user.id,
      });
    } else if (action === 'promote') {
      const overrideReason = body.overrideReason ? String(body.overrideReason) : null;
      const closeAbsentAnyway = body.closeAbsentAnyway ? String(body.closeAbsentAnyway) : null;
      const file = await batchFile(id, who.clientId);
      if (file.rows >= BACKGROUND_ROWS) {
        // A large batch is promoted by the worker. What would stop it is said now, not after a wait.
        const staged = await getBatch(id, who.clientId);
        const blockers = promoteBlockers(staged.status, staged.quality, overrideReason);
        if (blockers.length > 0) return NextResponse.json({ error: blockers[0] }, { status: 400 });
        const job = await openLoadFor(who.clientId, { batchId: id })
          || await queueLoad(who.clientId, who.user.id, 'load.promote', { batchId: id, importInstanceId: file.importInstanceId, overrideReason, closeAbsentAnyway });
        return NextResponse.json({ batch: staged, job, canPromote });
      }
      batch = await promoteBatch(id, who.clientId, { userId: who.user.id, overrideReason, closeAbsentAnyway });
    } else if (action === 'keep-absent') {
      batch = await setAbsenceKept(id, String(body.absenceId || ''), who.clientId, {
        keep: body.keep !== false,
        reason: body.reason ? String(body.reason) : null,
        userId: who.user.id,
      });
    } else if (action === 'apply-absent') {
      batch = await applyHeldAbsences(id, who.clientId, { reason: String(body.reason || ''), userId: who.user.id });
    } else if (action === 'revert') {
      batch = await revertBatch(id, who.clientId, who.user.id);
    } else if (action === 'discard') {
      batch = await discardBatch(id, who.clientId);
    } else {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
    return NextResponse.json({ batch, canPromote });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'That could not be done' }, { status: 400 });
  }
}
