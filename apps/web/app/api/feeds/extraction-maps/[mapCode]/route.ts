import { NextRequest, NextResponse } from 'next/server';
import type { ExtractionRules } from '@tapestrai/graphql/src/lib/financial-package';
import { getExtractionMap, restoreExtractionMapVersion, saveExtractionRules, updateExtractionMapDetails } from '@tapestrai/mcp-server/src/feeds/extraction-maps';
import { feedClientId, requireFeedUser, requireFeedWriter } from '@/lib/feeds/require-user';

export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read an extraction map.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its extraction maps.' }, { status: 400 });
  const { mapCode } = await context.params;
  try {
    const map = await getExtractionMap(clientId, decodeURIComponent(mapCode));
    if (!map) return NextResponse.json({ error: `Map ${mapCode} was not found.` }, { status: 404 });
    return NextResponse.json(map);
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The extraction map could not be read.' }, { status: 400 });
  }
}

function asRules(value: unknown): ExtractionRules | null {
  if (!value || typeof value !== 'object') return null;
  const rules = value as ExtractionRules;
  const list = (items: unknown) => (Array.isArray(items) ? items : []);
  return {
    tables: list(rules.tables).filter((rule) => rule && typeof rule.key === 'string'),
    columns: list(rules.columns).filter((rule) => rule && typeof rule.table === 'string' && Number.isInteger(rule.index)),
    lines: list(rules.lines).filter((rule) => rule && typeof rule.label === 'string' && (rule.code === null || typeof rule.code === 'string')),
  };
}

/** Save a person's overrides as the map's next version, or restore an earlier one, or rename it. */
export async function PUT(request: NextRequest, context: { params: Promise<{ mapCode: string }> }) {
  const who = await requireFeedWriter('Sign in to change an extraction map.');
  if ('error' in who) return who.error;
  const { mapCode } = await context.params;
  const code = decodeURIComponent(mapCode);
  const body = await request.json().catch(() => ({}));
  const actor = { actorId: who.user.id, reason: String(body.reason || '') };
  try {
    if (Number.isInteger(body.restore)) return NextResponse.json(await restoreExtractionMapVersion(who.clientId, code, Number(body.restore), actor));
    if (typeof body.name === 'string') return NextResponse.json(await updateExtractionMapDetails(who.clientId, code, { name: body.name }, actor));
    const rules = asRules(body.rules);
    if (!rules) return NextResponse.json({ error: 'The rules are required.' }, { status: 400 });
    return NextResponse.json(await saveExtractionRules(who.clientId, code, rules, actor));
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The map could not be saved.' }, { status: 400 });
  }
}
