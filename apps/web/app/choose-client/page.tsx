'use client';

import { useEffect, useState } from 'react';
import { BrandLogo } from '@/components/layout/BrandLogo';
import { changeClient } from '@/lib/change-client';
import { graphqlQuery, ME_QUERY } from '@/lib/graphql';
import { supabaseBrowserClient } from '@/lib/supabase-browser';

interface Membership {
  clientId: string;
  clientName: string;
  isCurrent: boolean;
  lastEnteredAt: string | null;
}

/**
 * Right after sign-in, a person with accounts in more than one client chooses
 * the one this sign-in works in (lib/client-gate.ts sends them here). Nothing
 * else in the app opens until they do; the client's home opens next.
 */
export default function ChooseClientPage() {
  const [email, setEmail] = useState<string | null>(null);
  const [clients, setClients] = useState<Membership[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ me: { email: string | null; memberships: Membership[] } | null }>(ME_QUERY, {}, 'network-only').then((result) => {
      if (cancelled) return;
      const me = result.data?.me;
      if (!me) {
        setError('Your clients could not be read. Reload the page, or sign out and in again.');
        setClients([]);
        return;
      }
      setEmail(me.email);
      setClients([...me.memberships].sort((a, b) => a.clientName.localeCompare(b.clientName)));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const lastUsed = (clients || [])
    .filter((client) => client.lastEnteredAt)
    .sort((a, b) => Date.parse(b.lastEnteredAt as string) - Date.parse(a.lastEnteredAt as string))[0]?.clientId;

  const choose = async (client: Membership) => {
    setOpening(client.clientId);
    setError(null);
    const refused = await changeClient(client.clientId);
    if (refused) {
      setError(refused);
      setOpening(null);
    }
  };

  const signOut = async () => {
    await supabaseBrowserClient().auth.signOut();
    window.location.replace('/login');
  };

  return (
    <div className="choose-client">
      <div className="choose-client-card">
        <div className="choose-client-logo"><BrandLogo size={40} /></div>
        <h1 className="choose-client-title">Choose a client</h1>
        <p className="choose-client-lead">
          {email ? <>Signed in as <strong>{email}</strong>. </> : null}
          This sign-in works in one client at a time. Choose the one to open; you can switch later from your name.
        </p>
        {error && <div className="choose-client-error" role="alert">{error}</div>}
        {clients === null ? (
          <div className="choose-client-note">Loading your clients…</div>
        ) : clients.length === 0 ? (
          <div className="choose-client-note">This account has no client to work in. Ask a client administrator to add you.</div>
        ) : (
          <ul className="choose-client-list" aria-label="Your clients">
            {clients.map((client) => (
              <li key={client.clientId}>
                <button
                  type="button"
                  className="choose-client-item"
                  disabled={opening !== null}
                  onClick={() => { void choose(client); }}
                >
                  <span className="choose-client-name">{client.clientName}</span>
                  <span className="choose-client-meta">
                    {opening === client.clientId ? 'Opening…' : client.clientId === lastUsed ? 'Last used' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="choose-client-signout" onClick={() => { void signOut(); }} disabled={opening !== null}>
          Sign out
        </button>
      </div>
    </div>
  );
}
