'use client';

import { useEffect, useState } from 'react';
import { graphqlMutation, graphqlQuery, SESSION_CATALOG_CLIENT_QUERY, SET_CLIENT_FIELD_NAME_MUTATION } from '@/lib/graphql';

export interface SessionCatalogClient {
  clientId: string | null;
  clientName: string | null;
  canEdit: boolean;
}

// Every open field editor asks who the session's client is. One answer serves
// them all for a short while; simulating another client changes it.
const REUSE_MS = 15_000;
let asked: { at: number; answer: Promise<SessionCatalogClient | null> } | null = null;

export function sessionCatalogClient(): Promise<SessionCatalogClient | null> {
  if (asked && Date.now() - asked.at < REUSE_MS) return asked.answer;
  const answer = graphqlQuery<{ sessionCatalogClient: SessionCatalogClient }>(SESSION_CATALOG_CLIENT_QUERY, {}, 'network-only')
    .then((result) => result.data?.sessionCatalogClient ?? null)
    .catch(() => null);
  asked = { at: Date.now(), answer };
  return answer;
}

/**
 * What the client the session is working in calls one field. The client sees
 * that name wherever the field shows; the code and the catalog name stay as
 * they are. Shows nothing when the session is working in no single client.
 */
export function ClientFieldName({
  attribute,
  onSaved,
}: {
  attribute: { id: string; attributeName: string; catalogName?: string | null };
  onSaved: () => void;
}) {
  const catalogName = attribute.catalogName || attribute.attributeName;
  const clientName = attribute.attributeName !== catalogName ? attribute.attributeName : '';
  const [client, setClient] = useState<SessionCatalogClient | null>(null);
  const [draft, setDraft] = useState(clientName);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void sessionCatalogClient().then((answer) => {
      if (live) setClient(answer);
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    setDraft(clientName);
  }, [clientName]);

  if (!client?.clientId) return null;
  const who = client.clientName || 'This client';

  const save = async (name: string) => {
    setSaving(true);
    setMessage(null);
    const result = await graphqlMutation<{ setClientFieldName: { success: boolean; errors: Array<{ message: string }> } }>(
      SET_CLIENT_FIELD_NAME_MUTATION,
      { attributeId: attribute.id, displayName: name.trim() },
    );
    const answer = result.data?.setClientFieldName;
    setSaving(false);
    if (result.error || !answer?.success) {
      setMessage(String(answer?.errors?.[0]?.message || result.error?.message || 'The name could not be saved.').replace(/^\[(GraphQL|Network)\]\s*/i, ''));
      return;
    }
    onSaved();
  };

  return (
    <form
      className="client-field-name"
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '8px 0', fontSize: '13px' }}
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft);
      }}
    >
      <label htmlFor={`client-field-name-${attribute.id}`} style={{ fontWeight: 500 }}>{who} calls this field</label>
      <input
        id={`client-field-name-${attribute.id}`}
        type="text"
        value={draft}
        maxLength={200}
        placeholder={catalogName}
        disabled={!client.canEdit || saving}
        onChange={(event) => setDraft(event.target.value)}
        style={{ fontSize: '13px', padding: '4px 8px', border: '1px solid var(--line)', borderRadius: '4px', minWidth: '220px' }}
      />
      <button type="submit" className="btn" disabled={!client.canEdit || saving || draft.trim() === clientName}>Save name</button>
      {clientName && (
        <button type="button" className="btn" disabled={!client.canEdit || saving} onClick={() => void save('')}>
          Use the catalog name
        </button>
      )}
      <span style={{ fontSize: '12px', color: 'var(--ink-3)' }}>
        {message || (client.canEdit
          ? `Only ${who} sees this name. The catalog name is ${catalogName}.`
          : `Changing ${who}'s names needs permission to edit entities.`)}
      </span>
    </form>
  );
}
