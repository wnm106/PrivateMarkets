import type { Context } from '../context';
import { loadEntityTypeGraph, loadDataFabric, type DataFabricArgs } from '../lib/data-fabric';

export const dataFabricResolvers = {
  Query: {
    // A neighbourhood of actual records, for a record's own page.
    dataFabric: async (_: unknown, args: DataFabricArgs, context: Context) => loadDataFabric(context.supabase, args),
    // The client's entity types and the relationship types between them, for the Data Fabric page.
    entityTypeGraph: async (_: unknown, args: Pick<DataFabricArgs, 'asOfDate' | 'knowledgeDate'>, context: Context) => loadEntityTypeGraph(context.supabase, args),
  },
};
