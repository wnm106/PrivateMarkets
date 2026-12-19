'use client';

import { Suspense } from 'react';
import { DocumentsWorkspace } from '@/components/documents/DocumentsWorkspace';

/** Documents: the Library (by type, record, date or name), Ask (questions across them) and Compare (analyzed agreements side by side), as tabs. The open tab is in the URL. */
export default function DocumentsPage() {
  return (
    <Suspense fallback={null}>
      <DocumentsWorkspace />
    </Suspense>
  );
}
