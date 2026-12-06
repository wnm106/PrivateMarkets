import { Suspense } from 'react';
import { ViewsWorkspace } from '@/components/views/ViewsWorkspace';

/** Tools, Views: build views, population filters and scope filters in one place. */
export default function ViewsPage() {
  return (
    <Suspense fallback={<div className="vs-empty">Loading views…</div>}>
      <ViewsWorkspace />
    </Suspense>
  );
}
