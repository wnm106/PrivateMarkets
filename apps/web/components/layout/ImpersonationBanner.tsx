'use client';

import { useEffect, useState } from 'react';
import { graphqlClient } from '@/lib/graphql';
import { ME_QUERY, STOP_IMPERSONATION_MUTATION } from '@/lib/graphql';

interface Me {
  id: string;
  isTenantAdmin: boolean;
  impersonating: { clientId: string; clientName: string | null; reason: string | null } | null;
}

/**
 * The warning strip while platform staff view as a client: every read and
 * write is scoped to that client (tenancy.current_client_ids()) until they
 * stop. Choosing a client is in the account menu at the bottom left
 * (UserMenu), so nothing shows here outside support mode.
 */
export function ImpersonationBanner() {
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void graphqlClient
      .query(ME_QUERY, {})
      .toPromise()
      .then((result) => {
        if (!cancelled) setMe(result.data?.me ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!me?.isTenantAdmin || !me.impersonating) return null;

  const handleStop = async () => {
    setBusy(true);
    setError(null);
    const result = await graphqlClient.mutation(STOP_IMPERSONATION_MUTATION, {}).toPromise();
    const message = result.data?.stopImpersonation?.errors?.[0]?.message || result.error?.message;
    if (message || !result.data?.stopImpersonation?.success) {
      setError(message || 'Could not stop simulation.');
      setBusy(false);
      return;
    }
    window.location.reload();
  };

  return (
    <div
      style={{
        background: '#7c2d12',
        color: '#fff',
        padding: '6px 16px',
        fontSize: '12px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '10px',
        borderBottom: '1px solid var(--line-strong)',
      }}
    >
      <span>
        🛟 Support mode: viewing as <strong>{me.impersonating.clientName}</strong>
      </span>
      <button
        disabled={busy}
        onClick={handleStop}
        style={{ background: '#fff', color: '#7c2d12', border: 'none', borderRadius: 4, padding: '2px 10px', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}
      >
        Stop impersonating
      </button>
      {error && <span style={{ color: '#fecaca' }}>{error}</span>}
    </div>
  );
}
