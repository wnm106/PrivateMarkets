import { NextRequest, NextResponse } from 'next/server';
import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { issuerStatements, statementCatalog } from '@tapestrai/graphql/src/lib/financial-package-store';
import { getFinancialReview, readFinancialReview, refreshReviewBatches, reviewHeadline } from '@tapestrai/mcp-server/src/feeds/financial-review';
import { feedClientId, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

/** A financial review for its run's screens: the files, the map each was read with, and each staged batch. */
export async function GET(_request: NextRequest, context: { params: Promise<{ reviewId: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read a financial review.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its financial reviews.' }, { status: 400 });
  const { reviewId } = await context.params;
  try {
    const review = await getFinancialReview(clientId, { reviewId });
    if (!review) return NextResponse.json({ error: 'That review was not found.' }, { status: 404 });
    const fresh = await refreshReviewBatches(clientId, review);
    return NextResponse.json({ review: fresh, headline: reviewHeadline(fresh) });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The review could not be read.' }, { status: 400 });
  }
}

/** Read the review's files again, after a person changed an extraction map. Its staged batches are dropped. */
export async function POST(request: NextRequest, context: { params: Promise<{ reviewId: string }> }) {
  const writer = await requireFeedWriter('Sign in to read the files again.');
  if ('error' in writer) return writer.error;
  const { reviewId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { action?: string; instanceIds?: unknown };
  if (body.action !== 'read') return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  try {
    const review = await getFinancialReview(writer.clientId, { reviewId });
    if (!review) return NextResponse.json({ error: 'That review was not found.' }, { status: 404 });
    const supabase = await supabaseServerClient();
    const [row] = await loadEntities(supabase, [review.issuerId]);
    if (!row) return NextResponse.json({ error: 'The borrower was not found, or you may not see it.' }, { status: 404 });
    const issuer = { id: row.id, code: row.entity_code, name: row.entity_name };
    const instanceIds = Array.isArray(body.instanceIds) && body.instanceIds.length ? body.instanceIds.map(String) : review.files.map((file) => file.instanceId);
    const [{ catalog, register }, statements] = await Promise.all([statementCatalog(supabase), issuerStatements(supabase, issuer.id)]);
    const read = await readFinancialReview(writer.clientId, { issuer, periodEnd: review.periodEnd, instanceIds, catalog, register, statements, actorId: writer.user.id, reviewId });
    return NextResponse.json({ review: read, headline: reviewHeadline(read) });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The files could not be read again.' }, { status: 400 });
  }
}
