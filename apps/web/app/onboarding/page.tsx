'use client';

import { Suspense } from 'react';
import { OnboardingWorkspace } from '@/components/onboarding/OnboardingWorkspace';

/** New records: guided onboarding of a security, deal, fund or investor. See docs/ONBOARDING.md. */
export default function OnboardingPage() {
  return (
    <Suspense fallback={<div className="resp-note">Loading…</div>}>
      <OnboardingWorkspace />
    </Suspense>
  );
}
