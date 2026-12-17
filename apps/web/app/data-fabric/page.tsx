import { Suspense } from 'react';
import { DataFabricPage } from '@/components/data-fabric/DataFabricPage';

export default function Page() {
  // The page reads ?tab=, so it sits under a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <DataFabricPage />
    </Suspense>
  );
}
