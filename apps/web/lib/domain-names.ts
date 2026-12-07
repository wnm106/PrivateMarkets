'use client';

import { useEffect, useState } from 'react';
import { DOMAIN_TYPES_QUERY, graphqlQuery } from './graphql';

/**
 * The client's name for each entity type, read from the catalog the session sees.
 * A type the client renamed comes back under that name (`domainTypes.domainName`);
 * `domainLabel(code, names)` falls back to the catalog code's title case.
 */
export function useDomainNames(): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ domainTypes: Array<{ domainCode: string; domainName: string }> }>(
      DOMAIN_TYPES_QUERY,
      {},
      'network-only',
    )
      .then((result) => {
        if (cancelled || !result.data?.domainTypes) return;
        setNames(Object.fromEntries(result.data.domainTypes.map((type) => [type.domainCode, type.domainName])));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  return names;
}
