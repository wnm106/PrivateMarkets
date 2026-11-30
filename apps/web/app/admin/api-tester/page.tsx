'use client';

import { Suspense } from 'react';
import { ApiTester } from '@/components/admin/ApiTester';

// ApiTester reads the open tab from the URL, which needs a Suspense boundary.
export default function ApiTesterPage() {
  return (
    <Suspense fallback={null}>
      <ApiTester />
    </Suspense>
  );
}
