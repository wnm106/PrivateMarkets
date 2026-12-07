/**
 * The Narrative tab off the page, on every surface that mounts it apart from the deal page (which
 * reads it with its other tabs in deal-surface-reader.ts). The tab is built by narrativeTab, the
 * builder EntityNarratives publishes, so the assistant reads the same reports whether or not the
 * page is open. packages/mcp-server/src/tools/surface-tools.ts imports this file.
 *
 * Server-only: it reaches the surface reader and the service client. No React and no '@/' imports.
 */
import { queryRunnerFor } from '@tapestrai/graphql/src/lib/run-as-caller';
import { registerSurfaceTab } from '@tapestrai/graphql/src/lib/surface-reader';
import { routeServiceClient } from './deal-surface-reader';
import { loadNarrativeBook, NARRATIVE_TAB, narrativeTab } from './narrative-tab';

/** The surfaces whose pages mount the Narrative tab, with the record type the narratives are designed for. */
export const NARRATIVE_SURFACES: Record<string, string> = {
  FUND_SURFACE: 'FUND',
};

for (const [surfaceCode, domainCode] of Object.entries(NARRATIVE_SURFACES)) {
  registerSurfaceTab(surfaceCode, 'narrative', {
    info: NARRATIVE_TAB,
    read: async (supabase, entityId, { asOfDate }) => {
      const run = queryRunnerFor(supabase, routeServiceClient());
      // The As Of date the tab works from: the user's, or today, as the page's date store defaults.
      const loaded = await loadNarrativeBook(run, { entityId, domainCode, asOfDate: asOfDate || new Date().toISOString().slice(0, 10) });
      if ('value' in loaded) return narrativeTab(loaded.value);
      return { ...NARRATIVE_TAB, data: { note: `The reports could not be read: ${'error' in loaded ? loaded.error : 'the read was cancelled'}.` } };
    },
  });
}
