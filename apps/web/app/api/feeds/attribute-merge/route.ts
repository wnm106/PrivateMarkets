import { NextRequest, NextResponse } from 'next/server';
import { listAttributeMerges, mergeAttributes, mergeTargets, previewAttributeMerge } from '@tapestrai/mcp-server/src/feeds/attribute-merge';
import { feedClientId, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

/**
 * Merging a client's own field into a shared field or another of its own.
 * GET ?field=<id> lists the fields it can go into and the client's past merges;
 * with &into=<id> it adds what the merge would do. docs/NEW_FIELDS.md.
 */
export async function GET(request: NextRequest) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to merge fields.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to merge its fields.' }, { status: 400 });
  const field = request.nextUrl.searchParams.get('field');
  const into = request.nextUrl.searchParams.get('into');
  if (!field) return NextResponse.json({ error: 'Name the field to merge.' }, { status: 400 });
  try {
    const [choices, history] = await Promise.all([mergeTargets(clientId, field), listAttributeMerges(clientId)]);
    const preview = into ? await previewAttributeMerge(await supabaseServerClient(), into, field) : null;
    return NextResponse.json({ ...choices, preview, history: history.filter((one) => one.retiredCode === choices.retired.code || one.survivorCode === choices.retired.code) });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The merge could not be read.' }, { status: 400 });
  }
}

/** Merge, with the caller's own session: the database decides who may and refuses while a blocker stands. */
export async function POST(request: NextRequest) {
  const who = await requireFeedWriter('Sign in to merge fields.');
  if ('error' in who) return who.error;
  const body = await request.json().catch(() => ({}));
  const survivorId = typeof body.survivorId === 'string' ? body.survivorId : '';
  const retiredId = typeof body.retiredId === 'string' ? body.retiredId : '';
  if (!survivorId || !retiredId) return NextResponse.json({ error: 'Choose the field to keep and the field to merge into it.' }, { status: 400 });
  try {
    const result = await mergeAttributes(await supabaseServerClient(), {
      survivorId,
      retiredId,
      keep: body.keep === 'merged' ? 'merged' : 'kept',
      reason: typeof body.reason === 'string' ? body.reason : null,
    });
    return NextResponse.json(result);
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The fields could not be merged.' }, { status: 400 });
  }
}
