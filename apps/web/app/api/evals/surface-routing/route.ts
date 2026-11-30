/**
 * Runs the surface routing eval (lib/chat-evals/surface-routing.ts) against the real chat route,
 * as the caller. Development only.
 *
 * For each case: the question goes to POST /api/chat from the home page, with the caller's own
 * token; then each read_surface call the model made is run again, as the caller, and the answer's
 * figures are checked against what it returned. Each case starts a new conversation in the
 * caller's chat history, as asking it in the panel would.
 *
 *   POST /api/evals/surface-routing   { "cases"?: ["deal"], "asOfDate"?: "YYYY-MM-DD" }
 *   Authorization: Bearer <access token>
 *
 * scripts/evals/surface-routing.mjs runs it from the command line.
 */
import { NextRequest, NextResponse } from 'next/server';
import { authenticate } from '@/lib/chat-server';
import { toolRegistry } from '@/lib/chat-tools';
import { checkCase, type CaseOutcome, type ToolCall } from '@/lib/chat-evals/surface-routing';
import { SURFACE_ROUTING_CASES } from '@/lib/chat-evals/surface-routing-cases';
import { POST as chat } from '../../chat/route';

export const maxDuration = 900;

async function recordIdOf(name: string | undefined, supabase: Parameters<typeof toolRegistry.executeTool>[2]): Promise<string | null> {
  if (!name) return null;
  const found = await toolRegistry.executeTool('search_entities', { query: name }, supabase) as { entities?: Array<{ entityId: string; entityName: string }> };
  return found.entities?.find((hit) => hit.entityName === name)?.entityId ?? null;
}

export async function POST(request: NextRequest) {
  if (process.env.NODE_ENV === 'production') return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const auth = await authenticate(request);
  if (!auth) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { cases?: string[]; asOfDate?: string };
  const asOfDate = body.asOfDate || new Date().toISOString().slice(0, 10);
  const chosen = SURFACE_ROUTING_CASES.filter((item) => !body.cases?.length || body.cases.includes(item.name));

  const results: Array<CaseOutcome & { seconds: number; error?: string }> = [];
  for (const testCase of chosen) {
    const started = Date.now();
    try {
      const recordId = await recordIdOf(testCase.recordName, auth.supabase);
      const reply = await chat(new NextRequest(new URL('/api/chat', request.url), {
        method: 'POST',
        headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: testCase.question }],
          context: { page: '/', pageTitle: 'Home', asOfDate, knowledgeDate: null },
        }),
      }));
      const answer = await reply.json() as { text?: string; toolCalls?: ToolCall[]; error?: string };
      if (!reply.ok) throw new Error(answer.error || `The chat route answered ${reply.status}`);
      const tools = answer.toolCalls || [];
      // What each read_surface call returned, read again as the caller with the model's own arguments.
      const surfaceReads = await Promise.all(tools
        .filter((call) => call.name === 'read_surface')
        .map((call) => toolRegistry.executeTool('read_surface', call.args, auth.supabase).catch((error: unknown) => ({ note: String(error) }))));
      results.push({ ...checkCase({ testCase, answer: answer.text || '', tools, recordId, surfaceReads }), seconds: Math.round((Date.now() - started) / 1000) });
    } catch (error) {
      results.push({
        name: testCase.name, passed: false, tools: [], answer: '',
        checks: [{ check: 'Ran', pass: false, detail: error instanceof Error ? error.message : String(error) }],
        seconds: Math.round((Date.now() - started) / 1000),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return NextResponse.json({ passed: results.every((item) => item.passed), asOfDate, results });
}
