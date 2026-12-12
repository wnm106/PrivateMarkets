import { NextRequest, NextResponse } from 'next/server';
import {
  checkNewField,
  decideNewField,
  geminiJudge,
  getNewField,
  reopenNewField,
  shareNewField,
  type DecisionAction,
  type DecisionInput,
} from '@tapestrai/mcp-server/src/feeds/new-fields';
import { fillNewFieldFromFiles } from '@tapestrai/mcp-server/src/feeds/new-field-fill';
import { feedClientId, requireFeedLoader, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

const ACTIONS: DecisionAction[] = ['alias', 'new_field', 'calculated', 'map_only', 'ignore'];
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read a new field.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its new fields.' }, { status: 400 });
  const { id } = await context.params;
  try {
    const field = await getNewField(clientId, id);
    if (!field) return NextResponse.json({ error: 'That new field was not found.' }, { status: 404 });
    return NextResponse.json(field);
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The new field could not be read.' }, { status: 400 });
  }
}

/**
 * One step on a new field: check it again, decide it, undo the decision, make
 * the field shared, or fill it from past files. Decisions are written with
 * the caller's own session, so the database decides who may change which
 * catalog (shared needs staff).
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const op = String(body.op || '');
  try {
    if (op === 'fill') {
      const who = await requireFeedLoader('Sign in to fill a field from past files.');
      if ('error' in who) return who.error;
      const result = await fillNewFieldFromFiles(who.clientId, id, { actorId: who.user.id, session: await supabaseServerClient() });
      return NextResponse.json({ ...result, field: await getNewField(who.clientId, id) });
    }
    const who = await requireFeedWriter('Sign in to review a new field.');
    if ('error' in who) return who.error;
    const session = await supabaseServerClient();
    if (op === 'check') {
      return NextResponse.json(await checkNewField(who.clientId, id, { actorId: who.user.id, judge: geminiJudge(who.clientId) }));
    }
    if (op === 'decide') {
      const action = String(body.action || '') as DecisionAction;
      if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'Choose what this wording is.' }, { status: 400 });
      const input: DecisionInput = {
        action,
        scope: body.scope === 'shared' ? 'shared' : 'client',
        reason: text(body.reason),
        attributeId: text(body.attributeId),
        attributeCode: text(body.attributeCode),
        attributeName: text(body.attributeName),
        dataType: text(body.dataType),
        description: text(body.description),
        unit: text(body.unit),
        section: text(body.section),
        relatedAttributeId: text(body.relatedAttributeId),
        notSameReason: text(body.notSameReason),
        formula: text(body.formula),
      };
      await decideNewField(session, id, input);
    } else if (op === 'undo') {
      await reopenNewField(session, id, text(body.reason));
    } else if (op === 'share') {
      await shareNewField(session, id);
    } else {
      return NextResponse.json({ error: `Unknown step ${op || '(none)'}.` }, { status: 400 });
    }
    return NextResponse.json(await getNewField(who.clientId, id));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'That step could not be done.' }, { status: 400 });
  }
}
