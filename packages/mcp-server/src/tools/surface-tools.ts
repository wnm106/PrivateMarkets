import { readEntitySurface, readableSurfaceIndex, registerReadableSurface } from '@tapestrai/graphql/src/lib/surface-reader';
import { loadCloBook, loadCloDrift, loadCloOpportunities } from '@tapestrai/graphql/src/lib/clo-book-store';
import { loadEntities, loadEntitiesOfDomain } from '@tapestrai/graphql/src/lib/fund-surface';
import { fundFamilyIds, loadPerformanceBook } from '@tapestrai/graphql/src/lib/performance-store';
import { buildTabs as buildPerformanceTabs, TAB_INFO as PERFORMANCE_TAB_INFO } from '../../../../surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC as PERFORMANCE_DEFAULT_SPEC } from '../../../../surfaces/performance/src/lib/adhoc';
import type { Book as PerformanceBook } from '../../../../surfaces/performance/src/lib/data';
import { manifest as performanceManifest } from '../../../../surfaces/performance/src/manifest';
import { buildTabs as buildCloTabs, TAB_INFO as CLO_TAB_INFO } from '../../../../surfaces/clo/src/lib/publish';
import type { Book, Drift, Opportunities } from '../../../../surfaces/clo/src/lib/data';
import { manifest as cloManifest } from '../../../../surfaces/clo/src/manifest';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * The CLO surface, read on the server. It is the surface a CLO fund opens on (the fund surface
 * rules hand the fund to it). Its tabs are built by the surface's own builder from the same
 * loads its GraphQL queries make (cloBook, cloDrift, cloOpportunities). The drift is read
 * with the book, as the page warms it. Offered loans are scored, and the other CLOs read for
 * the KPIs comparison, only when those tabs are asked for, as the page reads them only when
 * they are opened.
 */
registerReadableSurface(cloManifest.code, {
  name: cloManifest.title,
  tabs: CLO_TAB_INFO,
  read: async (supabase, fundId, { requested, asOfDate, knowledgeDate }) => {
    const dates = { asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null };
    const wants = (key: string) => requested?.has(key) ?? false;
    // Every active fund, as the page's KPIs tab reads them; the book keeps the CLOs among them.
    const everyFund = async () => (await loadEntitiesOfDomain(supabase, 'FUND')).map((row) => row.id);
    const [book, drift, opportunities, peers] = await Promise.all([
      loadCloBook(supabase, { fundIds: [fundId], ...dates }),
      !requested || wants('drift') ? loadCloDrift(supabase, { fundId, quarters: 8, ...dates }) : Promise.resolve(null),
      wants('opportunities') ? loadCloOpportunities(supabase, { fundId, ...dates }) : Promise.resolve(null),
      wants('kpis') ? everyFund().then((fundIds) => loadCloBook(supabase, { fundIds, ...dates })) : Promise.resolve(null),
    ]);
    // The book is the JSON the surface's cloBook query returns.
    const cloBook = book as unknown as Book;
    return buildCloTabs({
      book: cloBook,
      vehicle: cloBook.vehicles.find((vehicle) => vehicle.id === fundId) ?? null,
      peers: peers ? (peers as unknown as Book).vehicles : null,
      drift: drift as unknown as Drift | null,
      opportunities: opportunities as unknown as Opportunities | null,
      opportunitiesOpened: wants('opportunities'),
    });
  },
});

/**
 * The Performance surface, read on the server for one fund. No surface rule opens a record on it
 * (the page is firm-wide), so read_surface lists it under alsoOn for a fund and reads it when
 * asked for by `surface`. The book is the one the surface's performanceBook query returns,
 * measured over the fund's family (its parent, or itself, and every vehicle under it), so the
 * family's row pools the same records as the page's. Its tabs are built by the surface's own
 * builder for the page's default period (inception to date) and the default ad hoc selection.
 */
registerReadableSurface(performanceManifest.code, {
  name: performanceManifest.title,
  tabs: PERFORMANCE_TAB_INFO,
  covers: async (supabase, entityId) => (await loadEntities(supabase, [entityId]))[0]?.domain_code === 'FUND',
  read: async (supabase, fundId, { asOfDate, knowledgeDate }) => {
    const fundIds = await fundFamilyIds(supabase, fundId, asOfDate, knowledgeDate);
    const result = await loadPerformanceBook(supabase, { fundIds, asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null });
    // The book is the JSON the surface's performanceBook query returns.
    const book = result as unknown as PerformanceBook;
    const fund = book.funds.find((item) => item.id === fundId);
    const family = book.funds.find((item) => item.id === (fund?.familyId ?? fundId));
    return buildPerformanceTabs({
      book,
      windowKey: 'ITD',
      adhoc: { book, spec: PERFORMANCE_DEFAULT_SPEC, stale: false },
      scope: `${family?.name ?? fund?.name ?? 'This fund'} and its vehicles, not the whole firm`,
    });
  },
});

/**
 * A record's surface, read without opening its page. The surface is the curated
 * story the app tells about a record: the figures, flags and rankings the page's
 * tabs show. Questions about one record start here, not from its raw attributes.
 */

const readSurface: ToolDefinition = {
  name: 'read_surface',
  description:
    "Read the surface the app shows for one record (a fund, say): each tab's figures, flags and rankings, built the same way its page builds them, at the user's dates. Call it first whenever the question is about one record and it is not the page on screen: how it is doing, what stands out, risks, whether it is on plan or within limits. Use other tools only for what the surface does not cover, to go below one of its figures, or for questions across many records. Find the record's id with search_entities first. Without `tabs` it returns every tab; to fit, the largest tabs show headline figures only, with each list as a row count, and the note names them. Usually that is enough to answer. Pass `tabs` only for rows a headline tab held back, one or two tabs at a time. Read each tab's purpose and howToRead before you quote its data. A record can also show on surfaces no rule opens it on (Performance, for a fund); the result lists them under alsoOn, and `surface` reads one. A result with found: false says what to do instead.\nTabs that can be read:\n" +
    readableSurfaceIndex(),
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'The record id, from search_entities.' },
      tabs: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tab keys or labels to read with their rows, such as ["liquidity", "exposure"]. Leave out for every tab\'s headline figures.',
      },
      surface: { type: 'string', description: 'A surface listed under alsoOn, such as "performance", to read that surface for the record instead of the one it opens on.' },
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Defaults to the user\'s As Of date.' },
      knowledgeDate: { type: 'string', description: 'Defaults to the user\'s Knowledge date.' },
    },
    required: ['entityId'],
  },
  execute: async (args, supabase) =>
    readEntitySurface(supabase, {
      entityId: String(args.entityId || ''),
      tabs: Array.isArray(args.tabs) ? args.tabs.map(String) : undefined,
      surface: args.surface ? String(args.surface) : undefined,
      asOfDate: args.asOfDate ? String(args.asOfDate) : null,
      knowledgeDate: args.knowledgeDate ? String(args.knowledgeDate) : null,
    }),
};

export function registerSurfaceTools(registry: ToolRegistry) {
  registry.registerTool(readSurface);
}
