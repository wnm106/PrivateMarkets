import { Suspense } from 'react';
import { RecordSurfaces } from '@/components/admin/RecordSurfaces';

export default function RecordSurfacesAdminPage() {
  return (
    <Suspense fallback={<div className="xp-empty">Loading…</div>}>
      <RecordSurfaces />
    </Suspense>
  );
}
