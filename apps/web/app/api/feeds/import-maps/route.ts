import { NextResponse } from 'next/server';
import { listMappingCatalog, listReferenceLists } from '@/lib/feeds/import-instances';
import { listImportMaps } from '@/lib/feeds/import-maps';
import { feedClientId, requireFeedUser } from '@/lib/feeds/require-user';
import { mappingTargets } from '@/lib/feeds/suggest';

export const dynamic = 'force-dynamic';

/** The saved import maps this client reads, with the fields and lists a column can be placed on. */
export async function GET() {
  const user = await requireFeedUser();
  if (!user) return NextResponse.json({ error: 'Sign in to read the import maps.' }, { status: 401 });
  const clientId = await feedClientId();
  if (!clientId) return NextResponse.json({ error: 'Choose a client to read its import maps.' }, { status: 400 });
  try {
    const [maps, catalog, lists] = await Promise.all([listImportMaps(clientId), listMappingCatalog(clientId), listReferenceLists()]);
    return NextResponse.json({
      maps,
      targets: mappingTargets(catalog.attributes, catalog.domains, { domains: catalog.domainAliases, names: catalog.nameAliases, labels: catalog.domainLabels }),
      lists,
    });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The import maps could not be read.' }, { status: 400 });
  }
}
