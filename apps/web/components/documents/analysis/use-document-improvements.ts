'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImprovementsView } from '@tapestrai/graphql/src/lib/document-improvement-store';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { useVisiblePolling } from '@/lib/use-visible-polling';

const IMPROVEMENTS_QUERY = `
  query DocumentImprovements($documentId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    documentImprovements(documentId: $documentId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;

/**
 * The Negotiation tab's own load: started when the tab is opened (`active`), read at the user's As Of
 * and Known dates and again when they change, every few seconds while a draft is queued or being
 * written, and again when the reading it is worked out from changes (`stamp`: undefined until the
 * analysis has loaded, then the reading's time or 'none').
 * `improvements` is undefined until the first read comes back, null when there is nothing to read.
 */
export function useDocumentImprovements(documentId: string, active: boolean, stamp?: string) {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [improvements, setImprovements] = useState<ImprovementsView | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const ticket = useRef(0);

  const load = useCallback(async () => {
    if (!active || !documentId) return;
    const mine = ++ticket.current;
    setLoading(true);
    const response = await graphqlQuery<{ documentImprovements: ImprovementsView | null }>(
      IMPROVEMENTS_QUERY, { documentId, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null }, 'network-only',
    );
    if (response.aborted || mine !== ticket.current) return;
    setLoading(false);
    if (response.error) {
      setError(response.error.message || 'What would strengthen the agreement could not be read.');
      return;
    }
    setError('');
    setImprovements(response.data?.documentImprovements ?? null);
  }, [active, documentId, asOfDate, knowledgeDate]);

  useEffect(() => {
    void load();
  }, [load]);

  // A new reading of the document (Analyze on the Scorecard tab) changes every recommendation.
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current === stamp) return;
    const before = seen.current;
    seen.current = stamp;
    if (before !== undefined) void load();
  }, [stamp, load]);

  const drafting = (improvements?.drafts ?? []).some((draft) => draft.status === 'QUEUED' || draft.status === 'RUNNING');
  useVisiblePolling(load, 5000, active && drafting);

  return { improvements, loading, error, reload: load, asOfDate, knowledgeDate };
}
