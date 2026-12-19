import { Suspense } from 'react';
import { WidgetSettings } from '@/components/settings/WidgetSettings';

export default function WidgetSettingsPage() {
  return (
    <Suspense fallback={<div className="xp-empty">Loading…</div>}>
      <WidgetSettings />
    </Suspense>
  );
}
