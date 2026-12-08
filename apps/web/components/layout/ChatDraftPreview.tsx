'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';

// Loaded when a preview first opens. The chat panel is on every page, and the runner
// brings the data grid with it: about 730 KB compressed that every page downloaded
// before (page audit, 2026-12-08).
const DashboardRunner = dynamic(() => import('@/components/reporting/DashboardRunner').then((m) => m.DashboardRunner), {
  ssr: false,
  loading: () => <p className="chat-draft-preview-loading">Loading the preview…</p>,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A dashboard draft the assistant proposed, run live in the chat: the same runner the
 * designer's Preview tab uses, with the design as it stands after this reply.
 */
export function ChatDraftPreview({
  design,
  sampleEntity,
  asOfDate,
  startOpen,
}: {
  design: Record<string, any>;
  /** The skill's sample record, when it is an id the runner can open. */
  sampleEntity?: string | null;
  asOfDate?: string;
  startOpen: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [problems, setProblems] = useState<string[]>([]);
  if (typeof design.htmlTemplate !== 'string' || !design.htmlTemplate.trim()) return null;
  const entityId = sampleEntity && UUID.test(sampleEntity) ? sampleEntity : null;

  return (
    <div className="chat-draft-preview">
      <button type="button" className="btn btn-sm chat-draft-preview-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide preview' : 'Show preview'}
      </button>
      {open && (
        <>
          <div className="chat-draft-preview-frame">
            <DashboardRunner
              htmlTemplate={design.htmlTemplate}
              dataQueries={Array.isArray(design.dataQueries) ? design.dataQueries : []}
              parameters={Array.isArray(design.parameters) ? design.parameters : []}
              entityId={entityId}
              asOfDate={asOfDate}
              onDiagnostics={(d) => setProblems([...d.validationErrors, ...Object.entries(d.queryErrors).map(([key, message]) => `${key}: ${message}`)])}
            />
          </div>
          {problems.length > 0 && (
            <ul className="chat-draft-preview-problems">
              {problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
