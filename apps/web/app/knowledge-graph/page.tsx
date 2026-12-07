import { Suspense } from 'react';
import { KnowledgeGraphPage } from '@/components/knowledge-graph/KnowledgeGraphPage';

export default function Page() {
  // The page reads ?tab=, so it sits under a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <KnowledgeGraphPage />
    </Suspense>
  );
}
