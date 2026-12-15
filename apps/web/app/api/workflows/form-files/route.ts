import { createHash, randomUUID } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { DOCUMENT_BUCKET } from '@tapestrai/graphql/src/lib/document-content';
import { supabaseServerClient } from '@/lib/supabase-server';

/**
 * POST /api/workflows/form-files  (multipart/form-data)
 *
 * Uploads one file for a file field of a workflow form
 * (supabase/migrations/20270450100000_portal_sign_in.sql).
 *
 * Fields: `file`, `field` (the field's key), and either `token` and `session`
 * (the portal: someone outside the firm, signed in with an emailed code) or
 * `formId` (someone in the firm who may answer the form).
 *
 * The database says first whether this caller may upload to that field, and
 * for which client (workflow_form_upload_target, run as the caller). Only then
 * is the file stored, in that client's folder of the private documents bucket,
 * and recorded as a document of the field's type linked to the records the
 * field names (workflow_form_attach). Both of those need the service key: the
 * person outside the firm has no account, and the person in the firm may
 * answer forms without holding the right to add documents. workflow_form_attach
 * checks the link and its sign-in again.
 *
 * The same file uploaded twice is one document; the second copy is removed.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 25 * 1024 * 1024;
const TOKEN = /^[0-9a-f]{48}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCEPTED = /\.(pdf|png|jpe?g|tiff?|heic|docx?|txt|csv|xlsx?)$/i;

function refuse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse('Send the file as a form.', 400);
  }
  const file = form.get('file');
  const field = String(form.get('field') || '');
  const token = String(form.get('token') || '');
  const session = String(form.get('session') || '');
  const formId = String(form.get('formId') || '');
  if (!(file instanceof File) || file.size === 0) return refuse('Choose a file to upload.', 400);
  if (file.size > MAX_BYTES) return refuse('Files need to be 25 MB or smaller.', 413);
  const fileName = (file.name || 'file').slice(0, 200);
  if (!ACCEPTED.test(fileName)) return refuse('Use a PDF, a picture or scan, a Word file, a spreadsheet or a text file.', 400);
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)) return refuse('The field is not one this form has.', 400);
  const byLink = TOKEN.test(token);
  if (!byLink && !UUID.test(formId)) return refuse('This link is not valid.', 404);

  const caller = await supabaseServerClient();
  let userId: string | null = null;
  if (!byLink) {
    const { data } = await caller.auth.getUser();
    userId = data.user?.id || null;
    if (!userId) return refuse('Sign in to upload a file.', 401);
  }
  const target = await caller.rpc('workflow_form_upload_target', {
    p_field: field,
    p_token: byLink ? token : null,
    p_session: byLink && TOKEN.test(session) ? session : null,
    p_form_id: byLink ? null : formId,
  });
  if (target.error) {
    const status = target.error.code === '42501' ? 403 : target.error.code === 'P0002' ? 404 : 400;
    return refuse(target.error.message, status);
  }
  const clientId = String((target.data as { clientId?: unknown } | null)?.clientId || '');
  if (!UUID.test(clientId)) return refuse('This form could not be found.', 404);

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!serviceKey) return refuse('Uploads are not set up on this server.', 503);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const bytes = Buffer.from(await file.arrayBuffer());
  const id = randomUUID();
  const path = `${clientId}/${id}/${fileName.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  const mediaType = file.type || 'application/octet-stream';
  const stored = await admin.storage.from(DOCUMENT_BUCKET).upload(path, bytes, { contentType: mediaType, upsert: false });
  if (stored.error) return refuse('The file could not be stored. Try again.', 500);

  const attached = await admin.rpc('workflow_form_attach', {
    p_field: field,
    p_token: byLink ? token : null,
    p_session: byLink && TOKEN.test(session) ? session : null,
    p_form_id: byLink ? null : formId,
    p_user_id: userId,
    p_document_id: id,
    p_file_name: fileName,
    p_media_type: mediaType,
    p_size_bytes: bytes.length,
    p_sha256: createHash('sha256').update(bytes).digest('hex'),
    p_storage_path: path,
  });
  const row = attached.data as { documentId?: string; fileName?: string; stored?: boolean } | null;
  if (attached.error || !row?.documentId || row.stored === false) {
    // Nothing points at the copy just stored: the record failed, or an earlier copy of the same file is kept.
    await admin.storage.from(DOCUMENT_BUCKET).remove([path]);
  }
  if (attached.error || !row?.documentId) return refuse(attached.error?.message || 'The file could not be recorded.', 400);
  return NextResponse.json({ documentId: row.documentId, fileName: row.fileName || fileName });
}
