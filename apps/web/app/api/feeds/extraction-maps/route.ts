import { NextResponse } from 'next/server';
import { statementCatalog } from '@tapestrai/graphql/src/lib/financial-package-store';
import { listExtractionMaps } from '@tapestrai/mcp-server/src/feeds/extraction-maps';
import { feedClientId, requireFeedUser } from '@/lib/feeds/require-user';
import { supabaseServerClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

/**
 * The extraction maps a client's borrower files are read with, and the
 * statement fields a line can be sent to. docs/FINANCIAL_PACKAGES.md.
 */
export async function GET() {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read the extraction maps.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its extraction maps.' }, { status: 400 });
  try {
    const [maps, { catalog }] = await Promise.all([listExtractionMaps(clientId), statementCatalog(await supabaseServerClient())]);
    return NextResponse.json({
      maps,
      fields: catalog
        .filter((line) => !/^(STRING|DATE|BOOLEAN)$/i.test(String(line.dataType || '')))
        .map((line) => ({ code: line.code, name: line.name, section: line.section || 'Other', derived: line.derived })),
    });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The extraction maps could not be read.' }, { status: 400 });
  }
}
