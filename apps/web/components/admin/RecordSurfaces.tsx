'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CLIENTS_QUERY, ME_QUERY, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { RECORD_EXPERIENCES_QUERY, type RecordExperience } from '@/lib/experience';
import { surfaceNameProblem, surfaceUrlProblem } from '@/lib/record-surfaces';

/**
 * Admin: the surface each entity type's records open on, for every client and per client.
 * Types are chosen from the tree; the panel sets the one chosen.
 */

interface Row {
  id: string;
  clientId: string | null;
  domainCode: string;
  surfaceName: string | null;
  surfaceUrl: string | null;
}

interface TypeRow {
  domainCode: string;
  domainName: string;
  isActive: boolean;
  hiddenForClient?: boolean | null;
  displayOrder?: number | null;
  group?: { groupName: string; displayOrder?: number | null } | null;
}

interface ClientRow { id: string; clientName: string }

interface Caller {
  isTenantAdmin: boolean;
  clients: ClientRow[];
  impersonating?: { clientId: string; clientName?: string | null } | null;
}

type Mode = 'inherit' | 'record' | 'surface';

const DATA_QUERY = `
  query RecordSurfaceAdmin {
    recordSurfaces { id clientId domainCode surfaceName surfaceUrl }
    domainTypes { domainCode domainName isActive hiddenForClient displayOrder group { groupName displayOrder } }
  }
`;

const SAVE = `
  mutation SaveRecordSurface($input: SaveRecordSurfaceInput!) {
    saveRecordSurface(input: $input) { id }
  }
`;

const REMOVE = `
  mutation RemoveRecordSurface($clientId: ID, $domainCode: String!) {
    removeRecordSurface(clientId: $clientId, domainCode: $domainCode)
  }
`;

/** Surfaces this app already has for a type. Any other address can be typed. */
function knownSurfaces(domainCode: string, experiences: RecordExperience[]) {
  const built = domainCode === 'DEAL' ? [{ name: 'Deal allocation', url: '/deals/{id}/allocation' }]
    : domainCode === 'FUND' ? [{ name: 'Fund surface', url: '/funds/{id}/overview' }]
      : [];
  return [
    ...built,
    ...experiences
      .filter((item) => item.anchorDomainCode === domainCode)
      .map((item) => ({ name: item.experienceName.slice(0, 40), url: `/experiences/${item.experienceCode}/{id}` })),
  ];
}

const DEFAULT_SCOPE = 'default';

export function RecordSurfaces() {
  const router = useRouter();
  const pathname = usePathname() || '/admin/record-surfaces';
  const params = useSearchParams();

  const [caller, setCaller] = useState<Caller | null>(null);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [types, setTypes] = useState<TypeRow[]>([]);
  const [experiences, setExperiences] = useState<RecordExperience[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    const result = await graphqlQuery<{ recordSurfaces: Row[]; domainTypes: TypeRow[] }, Record<string, never>>(DATA_QUERY, undefined, 'network-only');
    if (result.error || !result.data) {
      setLoadError(result.error?.message || 'Record surfaces could not be loaded.');
    } else {
      setLoadError(null);
      setRows(result.data.recordSurfaces);
      setTypes(result.data.domainTypes);
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
    void graphqlQuery<{ me: Caller | null }, Record<string, never>>(ME_QUERY, undefined, 'network-only').then(async (result) => {
      const me = result.data?.me;
      if (!me) return;
      setCaller(me);
      if (me.isTenantAdmin && !me.impersonating) {
        const all = await graphqlQuery<{ clients: ClientRow[] }, Record<string, never>>(CLIENTS_QUERY, undefined, 'network-only');
        setClients(all.data?.clients || []);
      }
    });
    void graphqlQuery<{ recordExperiences: RecordExperience[] }, { isActive: boolean }>(RECORD_EXPERIENCES_QUERY, { isActive: true }, 'network-only')
      .then((result) => setExperiences(result.data?.recordExperiences || []));
  }, [load]);

  // Whose settings can be chosen here. Platform staff outside a simulation also set the default.
  const scopes = useMemo<Array<{ value: string; label: string }>>(() => {
    if (!caller) return [];
    if (caller.impersonating) {
      return [{ value: caller.impersonating.clientId, label: caller.impersonating.clientName || 'This client' }];
    }
    if (caller.isTenantAdmin) {
      return [{ value: DEFAULT_SCOPE, label: 'All clients (default)' }, ...clients.map((client) => ({ value: client.id, label: client.clientName }))];
    }
    return caller.clients.map((client) => ({ value: client.id, label: client.clientName }));
  }, [caller, clients]);

  const scope = scopes.find((item) => item.value === params.get('client'))?.value ?? scopes[0]?.value ?? null;
  const clientId = scope === DEFAULT_SCOPE ? null : scope;

  const listed = useMemo(() => {
    const byCode = new Map<string, TypeRow>();
    for (const type of types) if (type.isActive && !type.hiddenForClient) byCode.set(type.domainCode, type);
    return [...byCode.values()].sort((a, b) =>
      (a.group?.displayOrder ?? 999) - (b.group?.displayOrder ?? 999)
      || (a.displayOrder ?? 999) - (b.displayOrder ?? 999)
      || a.domainName.localeCompare(b.domainName));
  }, [types]);

  const wanted = search.trim().toLowerCase();
  const groups = useMemo(() => {
    const out = new Map<string, TypeRow[]>();
    for (const type of listed) {
      if (wanted && !type.domainName.toLowerCase().includes(wanted)) continue;
      const name = type.group?.groupName || 'Other types';
      out.set(name, [...(out.get(name) || []), type]);
    }
    return [...out.entries()];
  }, [listed, wanted]);

  const selected = listed.find((type) => type.domainCode === params.get('type'))
    ?? listed.find((type) => type.domainCode === 'DEAL')
    ?? listed[0]
    ?? null;

  const rowFor = (owner: string | null, domainCode: string) =>
    rows.find((row) => row.clientId === owner && row.domainCode === domainCode) ?? null;

  const opensOn = (domainCode: string) => {
    const applied = (clientId ? rowFor(clientId, domainCode) : null) ?? rowFor(null, domainCode);
    return applied?.surfaceName || 'Record';
  };

  const choose = (key: 'type' | 'client', value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(key, value);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Record surfaces</span>
      </div>
      <div className="page-header">
        <div className="page-title-block">
          <div>
            <div className="page-title">Record surfaces</div>
            <div className="page-meta">The surface each entity type’s records open on. The record stays one click away.</div>
          </div>
        </div>
        <div className="page-actions">
          {scopes.length > 1 ? (
            <label className="rs-scope">
              <span>Settings for</span>
              <select className="text-input" value={scope ?? ''} onChange={(event) => choose('client', event.target.value)}>
                {scopes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          ) : scopes[0] ? <span className="rs-scope">Settings for <strong>{scopes[0].label}</strong></span> : null}
        </div>
      </div>

      {loadError && <div className="xp-error" role="alert">{loadError}</div>}
      {!loaded || !caller ? <div className="xp-empty">Loading…</div> : !scope ? (
        <div className="xp-empty">You do not work in a client yet.</div>
      ) : (
        <div className="rs-split">
          <div className="rs-pane">
            <input className="text-input rs-search" value={search} placeholder="Search entity types" aria-label="Search entity types" onChange={(event) => setSearch(event.target.value)} />
            <ul className="rs-tree" role="tree" aria-label="Entity types">
              {groups.map(([group, members]) => (
                <li key={group} role="treeitem" aria-expanded="true" aria-selected="false">
                  <div className="rs-group">{group} <span>{members.length}</span></div>
                  <ul role="group">
                    {members.map((type) => (
                      <li key={type.domainCode} role="none">
                        <button type="button" role="treeitem" aria-selected={selected?.domainCode === type.domainCode} className="rs-type" onClick={() => choose('type', type.domainCode)}>
                          <span>{type.domainName}</span>
                          <small>{opensOn(type.domainCode)}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
              {groups.length === 0 && <li className="rs-none">No entity type matches.</li>}
            </ul>
          </div>

          {selected && !loadError && (
            <Setting
              // A new choice of type or client starts from what is saved for it. The row is not
              // part of the key: a first save or a removal would remount this and lose "Saved."
              key={`${scope}|${selected.domainCode}`}
              type={selected}
              clientId={clientId}
              own={rowFor(clientId, selected.domainCode)}
              fallback={clientId ? rowFor(null, selected.domainCode) : null}
              known={knownSurfaces(selected.domainCode, experiences)}
              onSaved={async () => {
                await load();
                // The two buttons are read with the page frame, so read it again.
                router.refresh();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Setting({ type, clientId, own, fallback, known, onSaved }: {
  type: TypeRow;
  clientId: string | null;
  own: Row | null;
  fallback: Row | null;
  known: Array<{ name: string; url: string }>;
  onSaved: () => Promise<void>;
}) {
  const saved: Mode = own ? (own.surfaceUrl ? 'surface' : 'record') : clientId ? 'inherit' : 'record';
  const [mode, setMode] = useState<Mode>(saved);
  const [name, setName] = useState(own?.surfaceName || '');
  const [url, setUrl] = useState(own?.surfaceUrl || '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  const problem = mode === 'surface' ? surfaceNameProblem(name) || surfaceUrlProblem(url.trim()) : null;
  const changed = mode !== saved
    || (mode === 'surface' && (name.trim() !== (own?.surfaceName || '') || url.trim() !== (own?.surfaceUrl || '')));

  const save = async () => {
    setSaving(true);
    setMessage(null);
    // Following the default, and a default of "the record page", are both the absence of a row.
    const remove = mode === 'inherit' || (mode === 'record' && !clientId);
    const result = remove
      ? await graphqlMutation<unknown, { clientId: string | null; domainCode: string }>(REMOVE, { clientId, domainCode: type.domainCode })
      : await graphqlMutation<unknown, { input: Record<string, unknown> }>(SAVE, {
        input: {
          clientId,
          domainCode: type.domainCode,
          surfaceName: mode === 'surface' ? name.trim() : null,
          surfaceUrl: mode === 'surface' ? url.trim() : null,
        },
      });
    if (result.error) {
      setMessage({ text: result.error.message.replace(/^\[GraphQL\] /, ''), bad: true });
      setSaving(false);
      return;
    }
    setMessage({ text: 'Saved.', bad: false });
    setSaving(false);
    await onSaved();
  };

  const options: Array<{ value: Mode; label: string; detail: string }> = [
    ...(clientId ? [{
      value: 'inherit' as const,
      label: 'Follow the default',
      detail: fallback?.surfaceName ? `Now: ${fallback.surfaceName}` : 'Now: the record page',
    }] : []),
    { value: 'record', label: 'The record page', detail: 'Attributes and the record’s other tabs. No buttons are added.' },
    { value: 'surface', label: 'A surface', detail: 'Opens first, with a button for it and one for Record.' },
  ];

  return (
    <form
      className="rs-pane rs-detail"
      onSubmit={(event) => {
        event.preventDefault();
        if (!problem && changed) void save();
      }}
    >
      <h2>{type.domainName} records open on</h2>
      <fieldset className="rs-options" disabled={saving}>
        <legend className="sr-only">What opens first</legend>
        {options.map((option) => (
          <label key={option.value} className="rs-option">
            <input type="radio" name="record-surface-mode" checked={mode === option.value} onChange={() => { setMode(option.value); setMessage(null); }} />
            <span><strong>{option.label}</strong><small>{option.detail}</small></span>
          </label>
        ))}
      </fieldset>

      {mode === 'surface' && (
        <div className="rs-fields">
          {known.length > 0 && (
            <label>
              <span>Surface</span>
              <select
                className="text-input"
                disabled={saving}
                value={known.some((item) => item.url === url) ? url : ''}
                onChange={(event) => {
                  const pick = known.find((item) => item.url === event.target.value);
                  setUrl(pick?.url || '');
                  setName(pick?.name || '');
                  setMessage(null);
                }}
              >
                <option value="">Another address</option>
                {known.map((item) => <option key={item.url} value={item.url}>{item.name}</option>)}
              </select>
            </label>
          )}
          <label>
            <span>Button name</span>
            <input className="text-input" value={name} maxLength={40} disabled={saving} onChange={(event) => { setName(event.target.value); setMessage(null); }} />
          </label>
          <label>
            <span>Surface address</span>
            <input className="text-input" value={url} spellCheck={false} disabled={saving} placeholder="/deals/{id}/allocation" onChange={(event) => { setUrl(event.target.value); setMessage(null); }} />
          </label>
          <p className="rs-hint">An address in this app, with {'{id}'} where the record’s id goes.</p>
          {problem && (name || url) && <p className="rs-problem" role="status">{problem}</p>}
        </div>
      )}

      <div className="rs-actions">
        <button type="submit" className="btn btn-primary" disabled={saving || !changed || problem !== null}>{saving ? 'Saving' : 'Save'}</button>
        {message && <span className={message.bad ? 'rs-problem' : 'rs-hint'} role={message.bad ? 'alert' : 'status'}>{message.text}</span>}
      </div>
    </form>
  );
}
