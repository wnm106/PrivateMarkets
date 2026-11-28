import { readEntitySurface, readableSurfaceIndex } from '@tapestrai/graphql/src/lib/surface-reader';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * A record's surface, read without opening its page. The surface is the curated
 * story the app tells about a record: the figures, flags and rankings the page's
 * tabs show. Questions about one record start here, not from its raw attributes.
 */

const readSurface: ToolDefinition = {
  name: 'read_surface',
  description:
    "Read the surface the app shows for one record (a fund, say): each tab's figures, flags and rankings, built the same way its page builds them, at the user's dates. Call it first whenever the question is about one record and it is not the page on screen: how it is doing, what stands out, risks, whether it is on plan or within limits. Use other tools only for what the surface does not cover, to go below one of its figures, or for questions across many records. Find the record's id with search_entities first. Pass `tabs` to read only the tabs that answer the question; without it every tab is read. Read each tab's purpose and howToRead before you quote its data. A result with found: false says what to do instead.\nTabs that can be read:\n" +
    readableSurfaceIndex(),
  category: 'domain-read',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'The record id, from search_entities.' },
      tabs: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tab keys or labels to read, such as ["liquidity", "exposure"]. Leave out to read every tab.',
      },
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Defaults to the user\'s As Of date.' },
      knowledgeDate: { type: 'string', description: 'Defaults to the user\'s Knowledge date.' },
    },
    required: ['entityId'],
  },
  execute: async (args, supabase) =>
    readEntitySurface(supabase, {
      entityId: String(args.entityId || ''),
      tabs: Array.isArray(args.tabs) ? args.tabs.map(String) : undefined,
      asOfDate: args.asOfDate ? String(args.asOfDate) : null,
      knowledgeDate: args.knowledgeDate ? String(args.knowledgeDate) : null,
    }),
};

export function registerSurfaceTools(registry: ToolRegistry) {
  registry.registerTool(readSurface);
}
