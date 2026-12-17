'use client';

import type { SurfaceComplianceResults, SurfaceComplianceScope } from '@tapestrai/surface-sdk';
import { EntityCompliancePanel, useEntityCompliance, type EntityComplianceState } from '@/components/compliance/EntityCompliance';

/** What the host hands a surface: the tab and state, with the loaded panel kept for ComplianceResults. */
type HostCompliance = SurfaceComplianceResults & { state: EntityComplianceState };

/** host.useComplianceResults: the Compliance page's Results for a surface's records. */
export function useSurfaceComplianceResults(scope: SurfaceComplianceScope): SurfaceComplianceResults {
  const state = useEntityCompliance({
    domainCode: scope.domainCode,
    entityIds: [...scope.entityIds],
    includeDescendants: scope.includeDescendants,
    entityId: scope.entityId ?? null,
    enabled: scope.enabled !== false,
    ruleIds: scope.ruleIds ?? null,
    revision: scope.revision,
  });
  const out: HostCompliance = { tab: state.tab, loading: state.loading, error: state.error, state };
  return out;
}

/** host.ComplianceResults: the same grid as Tools > Compliance, for what useComplianceResults loaded. */
export function SurfaceComplianceResultsPanel({ results, intro }: { results: SurfaceComplianceResults; intro?: string }) {
  const state = (results as HostCompliance).state;
  if (!state) return <div className="xp-error">These compliance results were not loaded by the platform.</div>;
  return <EntityCompliancePanel state={state} intro={intro} />;
}
