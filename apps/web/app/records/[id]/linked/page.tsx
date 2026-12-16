'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { linkedRecordHref, type RecordLinks } from '@/lib/record-surfaces';
import { useRecordSurfaces } from '@/components/layout/RecordWindow';

const LINKS_QUERY = `
  query RecordLinks($id: ID, $asOfDate: Date, $knowledgeDate: DateTime) {
    entity(id: $id, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      domainCode
      childRelationships { childEntityId childDomainCode relationshipCode }
      parentRelationships { parentEntityId parentDomainCode relationshipCode }
    }
  }
`;

/**
 * A record whose type opens on the record at the other end of a link (a record surface such as
 * /records/{id}/linked?link=CAPSTACK_TRANCHE_SECURITY). The link is read as of the As Of and
 * Known dates; the page then opens the linked record on its own surface, or this record's page
 * when it has no such link.
 */
export default function LinkedRecordPage() {
  const params = useParams();
  const search = useSearchParams();
  const router = useRouter();
  const surfaces = useRecordSurfaces();
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const id = decodeURIComponent(String(params.id ?? ''));
  const linkCode = search.get('link') ?? '';
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!id || !linkCode) {
      setMissing(true);
      return;
    }
    let cancelled = false;
    graphqlQuery<{ entity: RecordLinks | null }, { id: string; asOfDate: string; knowledgeDate: string }>(
      LINKS_QUERY,
      { id, asOfDate, knowledgeDate },
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const href = linkedRecordHref(id, result.data?.entity ?? null, linkCode, surfaces);
      if (href) router.replace(href);
      else setMissing(true);
    }).catch(() => {
      if (!cancelled) setMissing(true);
    });
    return () => { cancelled = true; };
  }, [id, linkCode, asOfDate, knowledgeDate, surfaces, router]);

  return <div className="xp-empty">{missing ? 'This record could not be found.' : 'Opening…'}</div>;
}
