'use client';

import { Suspense } from 'react';
import { DataQualityPage } from '@/components/quality/DataQualityPage';

/** Data quality: the Dashboard and the Rules that check this client's records, as tabs. The open tab is in the URL. */
export default function QualityPage() {
  return (
    <Suspense fallback={null}>
      <DataQualityPage />
    </Suspense>
  );
}
