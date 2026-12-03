'use client';

import { useEffect, useState } from 'react';
import { readBrowserAccessToken } from '@/lib/auth-token';
import { changeClient } from '@/lib/change-client';
import { graphqlQuery, ME_QUERY } from '@/lib/graphql';
import { clientsToChoose, signInMarker, type ClientRef, type WorkingClientInput } from '@/lib/working-client';

const KEPT_KEY = 'tapestr:clients-kept-together';

interface MeData extends WorkingClientInput {
  isTenantAdmin: boolean;
}

/**
 * Says so when the session works in no single client: a person in two clients
 * whose support session ran out sees both at once, and screens made for one
 * client, the record switch, follows and the brief are then off. Staff choose
 * the client here; Keep both hides the notice for the rest of this sign-in.
 */
export function ChooseClientNotice() {
  const [choices, setChoices] = useState<ClientRef[]>([]);
  const [canSwitch, setCanSwitch] = useState(false);
  const [marker, setMarker] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ me: MeData | null }>(ME_QUERY).then((result) => {
      const me = result.data?.me;
      if (cancelled || !me) return;
      const mark = signInMarker(readBrowserAccessToken());
      try {
        if (mark && localStorage.getItem(KEPT_KEY) === mark) return;
      } catch {
        /* Without storage the notice shows on every page until a client is chosen. */
      }
      setMarker(mark);
      setCanSwitch(me.isTenantAdmin === true);
      setChoices(clientsToChoose(me));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (choices.length === 0) return null;

  const choose = async (clientId: string) => {
    setSwitching(clientId);
    setError(null);
    const refused = await changeClient(clientId);
    if (refused) {
      setError(refused);
      setSwitching(null);
    }
  };

  const keepBoth = () => {
    try {
      if (marker) localStorage.setItem(KEPT_KEY, marker);
    } catch {
      /* ignore */
    }
    setChoices([]);
  };

  return (
    <div className="client-choice" role="status">
      <div className="client-choice-text">
        <strong>No client chosen.</strong>{' '}
        You belong to {choices.map((client) => client.clientName).join(' and ')}, and this sign-in shows both at once.
        Screens made for one client, the switch between a record and its surface, follows and your brief are off until you work in one.
      </div>
      <div className="client-choice-actions">
        {canSwitch ? (
          choices.map((client) => (
            <button
              key={client.id}
              type="button"
              className="btn btn-primary"
              disabled={switching !== null}
              onClick={() => { void choose(client.id); }}
            >
              {switching === client.id ? 'Opening…' : `Work in ${client.clientName}`}
            </button>
          ))
        ) : (
          <span className="client-choice-note">Ask a tapestr.ai administrator to work in one client at a time.</span>
        )}
        <button type="button" className="btn" disabled={switching !== null} onClick={keepBoth}>Keep both</button>
      </div>
      {error && <div className="client-choice-error" role="alert">{error}</div>}
    </div>
  );
}
