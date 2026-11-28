'use client';

import { FundSurface } from '@/components/funds/FundSurface';
import { SurfaceMount } from '@/components/surfaces/SurfaceMount';
import { useLiveSurface } from '@/components/surfaces/useLiveSurface';

interface FundRouteProps {
  fundId: string;
  /** Mounted surfaces the caller may open (manifest gate and the client's modules). */
  openable: string[];
  clientCode: string | null;
  permissions: string[];
  /** `fund` keeps the fund page even when a handoff qualifies. */
  view: string | null;
}

/**
 * A fund's page. The fund surface rules may hand the fund to a mounted surface (a CLO fund opens
 * on the CLO surface); it is mounted here, for this fund, when the caller may open it. Otherwise,
 * and with ?view=fund, the fund page is shown.
 */
export function FundRoute({ fundId, openable, clientCode, permissions, view }: FundRouteProps) {
  const rules = useLiveSurface('FUND_SURFACE', fundId);
  const target = rules.resolution?.mountSurfaceCode ?? null;
  const handedOff = view !== 'fund' && target && openable.includes(target) ? target : null;

  // Until the rules are read the fund's page is not known. A failed read shows the fund page.
  if (!rules.resolution && !rules.error && view !== 'fund') return <div className="xp-empty">Loading…</div>;

  if (handedOff) {
    return (
      <SurfaceMount
        key={`${handedOff}|${fundId}`}
        code={handedOff}
        clientCode={clientCode}
        permissions={permissions}
        subject={{ entityId: fundId, domainCode: 'FUND' }}
        basePath={`/funds/${fundId}/overview`}
      />
    );
  }
  return <FundSurface fundId={fundId} rules={rules} />;
}
