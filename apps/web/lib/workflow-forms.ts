/**
 * The fields of a workflow form, and checking answers before they are sent.
 * The database checks the same rules again (ops.workflow_form_check).
 */

export type FieldType = 'text' | 'longtext' | 'number' | 'date' | 'choice' | 'yesno' | 'file';

/** A file uploaded for a file field. */
export interface UploadedFile {
  field: string;
  documentId: string;
  fileName: string;
}

export interface FormField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  help?: string;
}

export const FIELD_TYPES: Array<{ type: FieldType; label: string }> = [
  { type: 'text', label: 'Short text' },
  { type: 'longtext', label: 'Long text' },
  { type: 'number', label: 'Number' },
  { type: 'date', label: 'Date' },
  { type: 'choice', label: 'Choice' },
  { type: 'yesno', label: 'Yes or no' },
  { type: 'file', label: 'File upload' },
];

export function asFields(value: unknown): FormField[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((field): field is Record<string, unknown> => Boolean(field) && typeof field === 'object')
    .map((field) => ({
      key: String(field.key ?? ''),
      label: String(field.label || field.key || ''),
      type: (FIELD_TYPES.some((entry) => entry.type === field.type) ? field.type : 'text') as FieldType,
      required: field.required === true,
      options: Array.isArray(field.options) ? field.options.map(String) : undefined,
      help: typeof field.help === 'string' ? field.help : undefined,
    }))
    .filter((field) => field.key);
}

/** A file field holds the ids of the documents uploaded for it, kept as one comma-separated string while the form is filled in. */
export function fileIds(text: string | undefined): string[] {
  return (text || '').split(',').map((id) => id.trim()).filter(Boolean);
}

/** The answers as they are sent: numbers as numbers, yes or no as true or false, files as a list of document ids, blanks left out. */
export function normalizeAnswers(fields: FormField[], raw: Record<string, string>): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const field of fields) {
    const text = (raw[field.key] ?? '').trim();
    if (!text) continue;
    if (field.type === 'file') {
      answers[field.key] = fileIds(text);
      continue;
    }
    if (field.type === 'number') answers[field.key] = Number(text);
    else if (field.type === 'yesno') answers[field.key] = text === 'yes' || text === 'true';
    else answers[field.key] = text;
  }
  return answers;
}

/** What is wrong with the answers, field by field. Empty when they can be sent. */
export function answerProblems(fields: FormField[], raw: Record<string, string>): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const field of fields) {
    const text = (raw[field.key] ?? '').trim();
    if (!text) {
      if (field.required) problems[field.key] = field.type === 'file' ? 'Upload a file.' : 'Required.';
      continue;
    }
    if (field.type === 'number' && !/^-?\d+(\.\d+)?$/.test(text.replace(/,/g, ''))) problems[field.key] = 'Enter a number.';
    if (field.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`)))) problems[field.key] = 'Enter a date, YYYY-MM-DD.';
    if (field.type === 'choice' && !(field.options || []).includes(text)) problems[field.key] = 'Choose one of the options.';
    if (field.type === 'yesno' && !['yes', 'no', 'true', 'false'].includes(text)) problems[field.key] = 'Choose yes or no.';
  }
  return problems;
}

/** Numbers may be typed with thousands separators; they are sent without. */
export function cleanRaw(fields: FormField[], raw: Record<string, string>): Record<string, string> {
  const out = { ...raw };
  for (const field of fields) if (field.type === 'number' && out[field.key]) out[field.key] = out[field.key].replace(/,/g, '');
  return out;
}

/**
 * Stores one file for a file field (app/api/workflows/form-files): by form id for someone in the
 * firm answering it, or by link and sign-in session on the portal.
 */
export async function uploadFormFile(form: { formId?: string; token?: string; session?: string | null }, field: string, file: File): Promise<UploadedFile | { error: string }> {
  const body = new FormData();
  body.set('file', file);
  body.set('field', field);
  if (form.formId) body.set('formId', form.formId);
  if (form.token) body.set('token', form.token);
  if (form.session) body.set('session', form.session);
  try {
    const response = await fetch('/api/workflows/form-files', { method: 'POST', body });
    const result = (await response.json().catch(() => ({}))) as { documentId?: string; fileName?: string; error?: string };
    if (!response.ok || !result.documentId) return { error: result.error || 'The file could not be uploaded.' };
    return { field, documentId: result.documentId, fileName: result.fileName || file.name };
  } catch {
    return { error: 'The file could not be uploaded. Check the connection and try again.' };
  }
}
