import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { DOCUMENT_BUCKET } from '@tapestrai/graphql/src/lib/document-content/pipeline';
import { UnreadableDocument } from '@tapestrai/graphql/src/lib/document-content/read';
import { noticeText, pastedNoticeText } from '@tapestrai/graphql/src/lib/accounting/notice-text';
import { noticeDocumentType, receiveNotice, sha256Of } from '@tapestrai/graphql/src/lib/accounting/notice-store';
import { feedWriteClientId, requireFeedUser } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

/**
 * POST /api/accounting/agent-notices  (multipart/form-data)
 *
 * Fields: `files` (one or more notice files: PDF with text, .eml, HTML or text) and/or `text` (a
 * notice's words pasted). Each notice is read, matched to a facility the caller's books hold, and put in
 * the Agent notices queue (docs/AGENT_NOTICES.md). A file is also kept in the Documents library as an
 * Agent notice, linked to its facility and borrower, when the AGENT_NOTICE type is set up and the caller
 * may add documents; a notice is queued either way. Everything runs as the caller: the queue's functions
 * need accounting.manage in the client. The same file twice is kept once and counted as a copy.
 *
 * Answers { received: [{ fileName, id, duplicate, error }] }: one entry per notice, each on its own.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 25;

export async function POST(request: NextRequest) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to receive agent notices.' }, { status: 401 });
  const client = await feedWriteClientId('Choose a client before receiving agent notices.');
  if ('error' in client) return client.error;
  const { clientId } = client;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Send the notices as a form.' }, { status: 400 });
  }
  const files = form.getAll('files').filter((item): item is File => item instanceof File && item.size > 0);
  const pasted = String(form.get('text') || '').trim();
  if (!files.length && !pasted) return NextResponse.json({ error: 'Choose notice files or paste a notice.' }, { status: 400 });
  if (files.length > MAX_FILES) return NextResponse.json({ error: `Send up to ${MAX_FILES} notices at a time.` }, { status: 400 });

  const supabase = await supabaseServerClient();
  const typeId = files.length ? await noticeDocumentType(supabase) : null;
  const received: Array<{ fileName: string; id: string | null; duplicate: boolean; error: string | null }> = [];

  for (const file of files) {
    const fileName = (file.name || 'notice').slice(0, 300);
    if (file.size > MAX_BYTES) { received.push({ fileName, id: null, duplicate: false, error: 'Notices need to be 20 MB or smaller.' }); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mediaType = file.type || null;
    try {
      // Read first: a file that cannot be read is refused before anything is kept.
      const read = await noticeText(fileName, mediaType, bytes);
      const kept = typeId ? await keepDocument(supabase, clientId, typeId, fileName, mediaType, bytes) : null;
      const notice = await receiveNotice(supabase, { clientId, fileName, mediaType, bytes, source: 'UPLOAD', read, documentId: kept?.id || null, storagePath: kept?.path || null });
      received.push({ fileName, id: notice.id, duplicate: notice.duplicate === true, error: null });
    } catch (error) {
      received.push({ fileName, id: null, duplicate: false, error: error instanceof UnreadableDocument || error instanceof Error ? error.message : 'The notice could not be received.' });
    }
  }

  if (pasted) {
    const fileName = `Pasted notice ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.txt`;
    try {
      const notice = await receiveNotice(supabase, { clientId, fileName, mediaType: 'text/plain', bytes: new TextEncoder().encode(pasted), source: 'PASTE', read: pastedNoticeText(pasted) });
      received.push({ fileName, id: notice.id, duplicate: notice.duplicate === true, error: null });
    } catch (error) {
      received.push({ fileName, id: null, duplicate: false, error: error instanceof Error ? error.message : 'The notice could not be received.' });
    }
  }
  return NextResponse.json({ received });
}

/** Keep the file in the Documents library as an Agent notice. Best effort: null when the caller may not, and the notice is queued anyway. */
async function keepDocument(supabase: Awaited<ReturnType<typeof supabaseServerClient>>, clientId: string, typeId: string, fileName: string, mediaType: string | null, bytes: Uint8Array) {
  const id = randomUUID();
  const path = `${clientId}/${id}/${fileName.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  const contentType = mediaType || 'application/octet-stream';
  const stored = await supabase.storage.from(DOCUMENT_BUCKET).upload(path, bytes, { contentType, upsert: false });
  if (stored.error) return null;
  const { data, error } = await supabase.rpc('document_create', {
    p_id: id, p_client_id: clientId, p_type_id: typeId, p_title: null, p_file_name: fileName, p_media_type: contentType, p_size_bytes: bytes.length,
    p_sha256: sha256Of(bytes), p_storage_path: path, p_document_date: null, p_tags: ['agent-notice'], p_entity_links: [],
  });
  const row = data as { id: string; duplicate?: boolean; storagePath?: string; storage_path?: string } | null;
  if (error || !row) {
    await supabase.storage.from(DOCUMENT_BUCKET).remove([path]);
    return null;
  }
  if (row.duplicate) {
    // The library already holds this file: point at that document, and drop the copy just stored.
    await supabase.storage.from(DOCUMENT_BUCKET).remove([path]);
    return { id: row.id, path: row.storagePath || row.storage_path || null };
  }
  return { id: row.id, path };
}
