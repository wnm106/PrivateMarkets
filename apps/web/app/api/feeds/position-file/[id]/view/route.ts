import { NextRequest, NextResponse } from 'next/server';
import { getImportInstance, getImportRows } from '@/lib/feeds/import-instances';
import { feedClientId, requireFeedUser } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

/** How the original file can be shown in the page: a PDF or a picture opens inline; anything else downloads. */
function fileKind(fileName: string): 'pdf' | 'image' | 'other' {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (/\.(png|jpe?g)$/.test(lower)) return 'image';
  return 'other';
}

/**
 * One stored file as a page shows it: what it is, how it was loaded, the tables read from it and a window of one
 * table's rows. POST so a mounted surface can ask through host.post: body { table?, from?, count? }. Reads only.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to open the file' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client first' }, { status: 400 });
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  try {
    const detail = await getImportInstance(id, clientId) as {
      id: string; fileName: string; status: string; receivedAt: string; completedAt: string | null; rowCount: number; asOfDate: string | null;
      resultSummary: Record<string, number> | null; tables?: { id: string; name: string; rowCount: number; columnCount: number }[]; tableId?: string | null;
    };
    const table = body?.table ? String(body.table) : detail.tableId ?? null;
    const rows = await getImportRows(id, clientId, Number(body?.from) || 0, Number(body?.count) || 50, undefined, table)
      .catch(() => ({ headers: [] as string[], from: 0, rowCount: 0, rows: [] as Record<string, string>[] }));
    return NextResponse.json({
      file: {
        id: detail.id, fileName: detail.fileName, kind: fileKind(detail.fileName), status: detail.status, receivedAt: detail.receivedAt,
        completedAt: detail.completedAt, rowCount: detail.rowCount, asOfDate: detail.asOfDate, resultSummary: detail.resultSummary,
        tables: detail.tables ?? [], tableId: detail.tableId ?? null,
      },
      table,
      rows,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'File not found' }, { status: 404 });
  }
}
