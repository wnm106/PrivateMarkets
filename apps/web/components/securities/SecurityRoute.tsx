'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { SurfaceMount } from '@/components/surfaces/SurfaceMount';
import { useLiveSurface } from '@/components/surfaces/useLiveSurface';
import { recordViewHref } from '@/lib/record-surfaces';

interface SecurityRouteProps {
  securityId: string;
  /** Mounted surfaces the caller may open (manifest gate and the client's modules). */
  openable: string[];
  clientCode: string | null;
  permissions: string[];
}

/**
 * A security's surface. The SECURITY_SURFACE rules hand the security to the surface for its asset
 * class (loan, bond, equity or an interest in a fund; supabase/seed/security_handoff.sql), which is
 * mounted here for this security when the caller may open it. A security no rule hands off, or one
 * whose surface the caller may not open, goes to its record page.
 */
export function SecurityRoute({ securityId, openable, clientCode, permissions }: SecurityRouteProps) {
  const router = useRouter();
  const rules = useLiveSurface('SECURITY_SURFACE', securityId);
  const target = rules.resolution?.mountSurfaceCode ?? null;
  const handedOff = target && openable.includes(target) ? target : null;
  const settled = Boolean(rules.resolution || rules.error);

  useEffect(() => {
    if (settled && !handedOff) router.replace(recordViewHref('SECURITY', encodeURIComponent(securityId)));
  }, [settled, handedOff, router, securityId]);

  if (!handedOff) return <div className="xp-empty">{settled ? 'Opening the record…' : 'Loading…'}</div>;
  return (
    <SurfaceMount
      key={`${handedOff}|${securityId}`}
      code={handedOff}
      clientCode={clientCode}
      permissions={permissions}
      subject={{ entityId: securityId, domainCode: 'SECURITY' }}
      basePath={`/securities/${securityId}/surface`}
    />
  );
}
