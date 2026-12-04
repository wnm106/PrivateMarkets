'use client';

import { Suspense } from 'react';
import { SupportWorkspace } from '@/components/support/SupportWorkspace';

/** Support requests: see docs/SUPPORT_REQUESTS.md. */
export default function SupportPage() {
  return (
    <Suspense fallback={<div className="resp-note">Loading support…</div>}>
      <SupportWorkspace />
    </Suspense>
  );
}
