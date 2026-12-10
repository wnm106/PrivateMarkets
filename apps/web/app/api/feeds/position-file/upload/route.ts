import { NextRequest, NextResponse } from 'next/server';
import { createImportInstance } from '@/lib/feeds/import-instances';
import { asFeedCaller } from '@/lib/agent-audit';
import { requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

const LIMIT_BYTES = 20 * 1024 * 1024;

/**
 * Stores one file in Load data from a mounted surface, which posts JSON and cannot send a form. The file goes
 * through the standard loader, the same as an upload in Load data (the form route beside this one), with the
 * same checks: a signed-in person, one client, and the right to edit its records.
 *
 * Body: { fileName, contentType?, base64 }. Answers with the stored file, as the form route does.
 */
export async function POST(request: NextRequest) {
  const who = await requireFeedWriter();
  if ('error' in who) return who.error;
  const { user, clientId } = who;
  const body = await request.json().catch(() => null) as { fileName?: unknown; contentType?: unknown; base64?: unknown } | null;
  const fileName = typeof body?.fileName === 'string' ? body.fileName.trim().slice(0, 200) : '';
  const base64 = typeof body?.base64 === 'string' ? body.base64 : '';
  if (!fileName || !base64) return NextResponse.json({ error: 'Choose a file to load' }, { status: 400 });
  // Four characters of base64 carry three bytes: refuse an oversized file before decoding it.
  if (base64.length > Math.ceil(LIMIT_BYTES / 3) * 4 + 4) return NextResponse.json({ error: 'Files need to be 20 MB or smaller' }, { status: 400 });
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return NextResponse.json({ error: 'The file did not arrive whole. Choose it again.' }, { status: 400 });
  try {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0) return NextResponse.json({ error: 'The file is empty' }, { status: 400 });
    const contentType = typeof body?.contentType === 'string' && body.contentType ? body.contentType : 'application/octet-stream';
    const instance = await asFeedCaller(user.id, clientId, () => createImportInstance(fileName, contentType, bytes, clientId));
    return NextResponse.json(instance);
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The file could not be stored' }, { status: 400 });
  }
}
