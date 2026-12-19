'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentAnalysisView } from '@tapestrai/graphql/src/lib/document-analysis-store';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { useVisiblePolling } from '@/lib/use-visible-polling';

const ANALYSIS_QUERY = `
  query DocumentAnalysis($documentId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    documentAnalysis(documentId: $documentId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;

/**
 * The one load behind the Scorecard, Terms and Versions tabs: started when the first of them is opened
 * (`active`), read at the user's As Of and Known dates and again when they change, and read every few
 * seconds while a reading is queued or running.
 */
export function useDocumentAnalysis(documentId: string, active: boolean) {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [view, setView] = useState<DocumentAnalysisView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const ticket = useRef(0);

  const load = useCallback(async () => {
    if (!active || !documentId) return;
    const mine = ++ticket.current;
    setLoading(true);
    const response = await graphqlQuery<{ documentAnalysis: DocumentAnalysisView | null }>(
      ANALYSIS_QUERY, { documentId, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null }, 'network-only',
    );
    if (response.aborted || mine !== ticket.current) return;
    setLoading(false);
    if (response.error) {
      setError(response.error.message || 'The analysis could not be read.');
      return;
    }
    setError('');
    setView(response.data?.documentAnalysis ?? null);
  }, [active, documentId, asOfDate, knowledgeDate]);

  useEffect(() => {
    void load();
  }, [load]);

  const status = view?.latest?.status;
  useVisiblePolling(load, 5000, active && (status === 'QUEUED' || status === 'RUNNING'));

  return { view, loading, error, reload: load, asOfDate, knowledgeDate };
}
