'use client';

import { useEffect, useState } from 'react';
import { graphqlQuery, ME_QUERY } from '@/lib/graphql';

/**
 * Compliance is a business tool: anyone with it switched on reads the rule book and each
 * fund's thresholds, and can run a rule. Changing a rule, its scope or a threshold is for
 * tenant admins, which row security enforces (compliance.rules and compliance.rule_thresholds
 * are writable by tenancy.is_tenant_admin() only). This hook hides the controls that would fail.
 *
 * Null until the caller is known.
 */
export function useCanEditCompliance(): boolean | null {
  const [canEdit, setCanEdit] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{ me: { isTenantAdmin: boolean } | null }>(ME_QUERY, undefined, 'cache-first').then(({ data }) => {
      if (!cancelled) setCanEdit(!!data?.me?.isTenantAdmin);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return canEdit;
}

export const COMPLIANCE_READ_ONLY_NOTE = 'You can read the rules and run them. Changing a rule or a limit is for a tenant admin.';
