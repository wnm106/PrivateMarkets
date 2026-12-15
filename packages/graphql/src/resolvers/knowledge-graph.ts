import type { Context } from '../context';
import { loadEntityTypeGraph, loadKnowledgeGraph, type KnowledgeGraphArgs } from '../lib/knowledge-graph';

export const knowledgeGraphResolvers = {
  Query: {
    // A neighbourhood of actual records, for a record's own page.
    knowledgeGraph: async (_: unknown, args: KnowledgeGraphArgs, context: Context) => loadKnowledgeGraph(context.supabase, args),
    // The client's entity types and the relationship types between them, for the Knowledge graph page.
    entityTypeGraph: async (_: unknown, args: Pick<KnowledgeGraphArgs, 'asOfDate' | 'knowledgeDate'>, context: Context) => loadEntityTypeGraph(context.supabase, args),
  },
};
