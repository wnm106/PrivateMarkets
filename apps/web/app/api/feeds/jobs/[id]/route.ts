import { NextRequest, NextResponse } from 'next/server';
import { loadJobs } from '@/lib/feeds/background-loads';
import { feedClientId, requireFeedUser } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

/** A load the Load data screen queued: queued, running or done, and what it came to. Only the caller's client's. */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to load a file' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client before loading the file' }, { status: 400 });
  const { id } = await context.params;
  try {
    const [job] = await loadJobs(clientId, [id]);
    if (!job) return NextResponse.json({ error: 'That load is not one of this client\'s' }, { status: 404 });
    return NextResponse.json({ job });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The load could not be read' }, { status: 400 });
  }
}
