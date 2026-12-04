'use client';

import { Suspense } from 'react';
import { AccountingWorkspace } from '@/components/accounting/AccountingWorkspace';

/** Accounting: the investment ledger. See docs/INVESTMENT_ACCOUNTING.md. */
export default function AccountingPage() {
  return (
    <Suspense fallback={<div className="resp-note">Loading accounting…</div>}>
      <AccountingWorkspace />
    </Suspense>
  );
}
