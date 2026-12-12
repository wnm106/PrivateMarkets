import { NextRequest, NextResponse } from 'next/server';
import { authenticate } from '@/lib/chat-server';
import { buildReportWorkbook, previewReport, runReport, ReportAccessError } from '@tapestrai/graphql/src/lib/report-service';
import type { ReportDefinition } from '@tapestrai/graphql/src/lib/report-engine';

/**
 * Report templates, laid out on the server (docs/REPORT_BUILDER.md).
 *   POST { action: 'preview', templateId, entityId, asOfDate, knowledgeDate?, use?, definition?, probes? }
 *     -> the laid-out pages, every figure's binding, the checks and what each query read; for a
 *        designer, each probe formula worked out for the record (the expression builder's trial).
 *   POST { action: 'run', templateId, entityId, asOfDate, knowledgeDate? }
 *     -> runs the published definition, stores the PDF and the figures it printed.
 *   POST { action: 'workbook', templateId, entityId, asOfDate, knowledgeDate? }
 *     -> a workbook template built for the record as a live .xlsx (base64), nothing kept: the
 *        Tapestry add-in's Run for another record (docs/EXCEL_ADDIN.md).
 * Every read is the caller's own: the request carries their access token.
 */
export const maxDuration = 120;

const fail = (message: string, status = 400) => NextResponse.json({ error: message }, { status });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(request: NextRequest) {
  const auth = await authenticate(request);
  if (!auth) return fail('Sign in to preview or run a report.', 401);
  let body: any;
  try {
    body = await request.json();
  } catch {
    return fail('The request is not JSON.');
  }
  const { action, templateId, entityId, asOfDate, knowledgeDate } = body ?? {};
  if (!templateId || !entityId) return fail('templateId and entityId are required.');
  if (!DATE.test(String(asOfDate ?? ''))) return fail('asOfDate must be a date (YYYY-MM-DD).');
  try {
    if (action === 'preview') {
      const use = body.use === 'draft' || body.use === 'edit' ? body.use : 'published';
      const preview = await previewReport(auth.supabase, {
        templateId,
        entityId,
        asOfDate,
        knowledgeDate: knowledgeDate ?? null,
        params: body.params ?? undefined,
        use,
        definition: use === 'edit' ? (body.definition as ReportDefinition) : undefined,
        probes: Array.isArray(body.probes) ? body.probes.filter((p: any) => p && typeof p.formula === 'string').map((p: any) => ({ formula: String(p.formula), from: typeof p.from === 'string' ? p.from : undefined, format: typeof p.format === 'string' ? p.format : undefined })) : undefined,
      });
      return NextResponse.json(preview);
    }
    if (action === 'run') {
      const run = await runReport(auth.supabase, { templateId, entityId, asOfDate, knowledgeDate: knowledgeDate ?? null, params: body.params ?? undefined });
      return NextResponse.json(run);
    }
    if (action === 'workbook') {
      const file = await buildReportWorkbook(auth.supabase, { templateId, entityId, asOfDate, knowledgeDate: knowledgeDate ?? null, params: body.params ?? undefined });
      return NextResponse.json(file);
    }
    return fail('action must be preview, run or workbook.');
  } catch (e) {
    if (e instanceof ReportAccessError) return fail(e.message, 403);
    return fail((e as Error).message || 'The report could not be prepared.', 500);
  }
}
