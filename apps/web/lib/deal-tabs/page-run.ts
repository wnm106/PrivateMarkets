import { graphqlQuery } from '@/lib/graphql';
import type { Run } from './common';

/** The page's Run: graphqlQuery, never cached, dropped when `signal` aborts. */
export function pageRun(signal?: AbortSignal): Run {
  return (query, variables) => graphqlQuery(query, variables, 'network-only', signal);
}
