'use client';

import { Suspense } from 'react';
import { DocumentsWorkspace } from '@/components/documents/DocumentsWorkspace';

/** Documents: the Library (by type, record, date or name) and Ask (questions across them), as tabs. The open tab is in the URL. */
export default function DocumentsPage() {
  return (
    <Suspense fallback={null}>
      <DocumentsWorkspace />
    </Suspense>
  );
}
