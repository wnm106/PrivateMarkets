'use client';

/** What both surfaces in this package use: Client Management (index.tsx) and Commitment Pipeline (pipeline.tsx). */
import { useCallback, useEffect, useState } from 'react';
import type { SurfaceManifest } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';

/** URL state: kept locally, mirrored to the URL, and following it when the URL changes (Back, a link). */
export function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  useEffect(() => { setValue(param); }, [param]);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

/** Where a deal's page is on Commitment Pipeline, from either surface. */
export const PIPELINE_PATH = '/s/ocio-pipeline';
export function pipelineDealPath(dealId: string | null): string {
  return dealId ? `${PIPELINE_PATH}?deal=${encodeURIComponent(dealId)}` : PIPELINE_PATH;
}

/**
 * Nothing to show. The host does not offer these screens outside the clients they are set up
 * for, but a tenant admin can still be left on one when a support session runs out while the
 * page is open. Say that, instead of implying nothing has ever been entered.
 */
export function EmptyBook({ manifest, empty }: { manifest: SurfaceManifest; empty: string }) {
  const host = useSurfaceHost();
  const elsewhere = !!manifest.clients?.length && !manifest.clients.includes(host.clientCode || '');
  if (!elsewhere) return <div className="xp-empty">{empty}</div>;
  return (
    <div className="xp-empty" role="status">
      <b>You are not working in the client this screen belongs to.</b> It is set up for {manifest.clients!.join(', ')}
      {host.clientCode ? <>, and you are working in {host.clientCode}</> : <>, and no client is selected</>}. Open your account at the bottom left of the page and choose that client under <b>Client</b>.
      A support session ends on its own after eight hours, which returns you here. The records themselves are untouched.
    </div>
  );
}
