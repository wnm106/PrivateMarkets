'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { safeNextPath } from '@/lib/safe-next-path';
import { resetNavSections } from '@/lib/sidebar-collapse';
import { SignInForm } from '@/components/auth/SignInForm';

export default function LoginPage() {
  const searchParams = useSearchParams();
  useEffect(() => {
    try {
      resetNavSections(localStorage);
    } catch {
      /* Storage can be unavailable in private modes. */
    }
  }, []);
  return (
    <SignInForm
      store="app"
      initialError={searchParams.get('error')}
      // Read the live URL. The rendered search params can still be empty
      // on the first client pass, and that fallback is the home page.
      nextPath={() => safeNextPath(new URLSearchParams(window.location.search).get('redirectedFrom'))}
    />
  );
}
