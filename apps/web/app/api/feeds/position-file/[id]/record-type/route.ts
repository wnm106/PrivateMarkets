import { NextRequest, NextResponse } from 'next/server';
import { addImportRecordType } from '@/lib/feeds/import-instances';
import { asFeedCaller } from '@/lib/agent-audit';
import { canChangeSchema, requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

const ROLES = new Set(['identity', 'name', 'attribute', 'skip']);

/**
 * Add a record type made from a file's columns, for a file that does not fit the
 * record types there are, and point the file's columns at it.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const who = await requireFeedWriter();
  if ('error' in who) return who.error;
  const { user, clientId } = who;
  if (!(await canChangeSchema(clientId))) {
    return NextResponse.json({ error: 'Adding a record type needs permission to change records for this client.' }, { status: 403 });
  }
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const columns = (Array.isArray(body.columns) ? body.columns : [])
    .filter((item: any) => item && typeof item.column === 'string' && ROLES.has(String(item.role)))
    .map((item: any) => ({
      column: String(item.column),
      role: String(item.role) as 'identity' | 'name' | 'attribute' | 'skip',
      fieldName: item.fieldName ? String(item.fieldName) : undefined,
      dataType: item.dataType ? String(item.dataType) : undefined,
    }));
  try {
    return NextResponse.json(await asFeedCaller(user.id, clientId, () => addImportRecordType(id, clientId, { name: String(body.name || ''), columns })));
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'The record type could not be added' }, { status: 400 });
  }
}
