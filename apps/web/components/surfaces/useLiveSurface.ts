'use client';

import { useCallback, useEffect, useState } from 'react';
import { loadSurfaceResolution, type SurfaceResolution } from '@/lib/surfaces';

/** Panels this build can mount. The database names which tab uses which one. */
export const FUND_PANEL_KEYS = new Set([
  'nav', 'pacing', 'activity', 'review', 'returns', 'liquidity', 'investors', 'exposure', 'accounts', 'filings', 'compliance', 'narrative',
]);

export const DEAL_PANEL_KEYS = new Set([
  'capital', 'capStructure', 'memo', 'compliance', 'syndicate', 'funding', 'closing', 'servicing', 'financials', 'performance', 'collateral', 'borrowingBase', 'narrative',
  're_properties', 're_financials', 're_tenants', 're_rentroll', 're_construction', 're_covenants', 're_reserves',
  'pe_captable', 'pe_balance', 'pe_exit', 'pe_waterfall', 'pe_flows',
]);

/** Deal panels shown only where the surface qualifies them, never in the fallback tab list. */
export const DEAL_CONDITIONAL_PANEL_KEYS = new Set([
  'collateral', 'borrowingBase',
  're_properties', 're_financials', 're_tenants', 're_rentroll', 're_construction', 're_covenants', 're_reserves',
  'pe_captable', 'pe_balance', 'pe_exit', 'pe_waterfall', 'pe_flows',
]);

export function mountedPanel(
  page: { status: string; panelKey?: string | null },
  known: ReadonlySet<string>,
): string | null {
  if (page.status !== 'RENDERED' || !page.panelKey || !known.has(page.panelKey)) return null;
  return page.panelKey;
}

/**
 * The last resolution of each surface for each record in this session. A record opened again
 * shows its tabs at once from here while the resolution is read again behind it.
 */
const lastResolution = new Map<string, SurfaceResolution>();
const LAST_RESOLUTION_LIMIT = 200;

function remember(key: string, resolution: SurfaceResolution | null) {
  lastResolution.delete(key);
  if (!resolution) return;
  lastResolution.set(key, resolution);
  if (lastResolution.size > LAST_RESOLUTION_LIMIT) lastResolution.delete(lastResolution.keys().next().value as string);
}

export function useLiveSurface(
  surfaceCode: string,
  entityId: string,
  facts?: Record<string, string> | null,
) {
  const factKey = JSON.stringify(facts || {});
  const cacheKey = `${surfaceCode}|${entityId}|${factKey}`;
  const [resolution, setResolution] = useState<SurfaceResolution | null>(() => lastResolution.get(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  /** Read the surface again, after a value its rules test has changed. */
  const reload = useCallback(() => setVersion((current) => current + 1), []);

  useEffect(() => {
    if (!surfaceCode || !entityId) return;
    let cancelled = false;
    const remembered = lastResolution.get(cacheKey);
    if (remembered) setResolution(remembered);
    const load = async () => {
      const result = await loadSurfaceResolution({
        surfaceCode,
        entityId,
        facts: facts && Object.keys(facts).length > 0 ? { attributes: facts } : undefined,
      });
      if (cancelled) return;
      const next = result.data?.resolveSurface ?? null;
      // A failed read keeps what the record last resolved to rather than dropping its tabs.
      if (next || !result.error) remember(cacheKey, next);
      setResolution(next ?? (result.error ? lastResolution.get(cacheKey) ?? null : null));
      setError(result.error?.message || null);
    };
    void load();
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, [surfaceCode, entityId, factKey, cacheKey, version]);

  return {
    resolution,
    pages: resolution?.pages ?? [],
    error,
    reload,
  };
}

/**
 * The tabs to draw: those the surface rules render and this build can mount. A tab is shown or
 * it is not; there is no greyed-out or read-only tab. Why a tab is hidden is the page's
 * `decision`, which the surface admin shows.
 */
export interface TabPage {
  slotCode: string;
  slotName: string;
  status: string;
  panelKey?: string | null;
}

export function shownPages(pages: readonly TabPage[], known: ReadonlySet<string>): TabPage[] {
  return pages.filter((page) => mountedPanel(page, known) !== null);
}
