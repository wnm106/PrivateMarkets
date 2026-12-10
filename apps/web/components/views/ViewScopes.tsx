'use client';

import { useEffect, useMemo, useState } from 'react';
import { graphqlClient, DOMAIN_TYPES_QUERY, ME_QUERY, ROLES_QUERY } from '@/lib/graphql';
import { switchableClients, type ClientRef } from '@/lib/working-client';
import { POPULATION_FILTERS_QUERY, type PopulationFilter } from '@/lib/population-filters';
import {
  DELETE_VIEW_SCOPE_MUTATION,
  MY_VIEW_SCOPE_QUERY,
  SAVE_VIEW_SCOPE_MUTATION,
  SET_VIEW_SCOPE_ROLE_DEFAULT_MUTATION,
  VIEW_SCOPES_QUERY,
  VIEW_SCOPE_ROLE_DEFAULTS_QUERY,
  type ViewScope,
} from '@/lib/view-scopes';
import { useClientDomainCodes } from '@/lib/client-entity-types';

/**
 * Tools, Views, Scope filters (view scopes). A scope is a named set of certified
 * populations, one per entity type; a role can open with one. The list on the
 * left picks Role defaults or one scope; the panel shows that one subject.
 * Scopes belong to the client you work in (row security); changing one needs
 * role.manage, which the database enforces.
 */

interface Role { id: string; roleCode: string; roleName: string }
interface DomainType { domainCode: string; domainName: string; isActive: boolean }
interface Draft {
  id: string | null;
  scopeCode: string;
  scopeName: string;
  description: string;
  isActive: boolean;
  populations: Array<{ domainCode: string; filterId: string }>;
}

const ROLE_DEFAULTS = 'role-defaults';
const NEW = 'new';

const emptyDraft = (): Draft => ({ id: null, scopeCode: '', scopeName: '', description: '', isActive: true, populations: [{ domainCode: '', filterId: '' }] });

function draftOf(scope: ViewScope): Draft {
  return {
    id: scope.id,
    scopeCode: scope.scopeCode,
    scopeName: scope.scopeName,
    description: scope.description ?? '',
    isActive: scope.isActive,
    populations: scope.populations.length
      ? scope.populations.map((p) => ({ domainCode: p.domainCode, filterId: p.filterId }))
      : [{ domainCode: '', filterId: '' }],
  };
}

function initialItem(): string {
  if (typeof window === 'undefined') return ROLE_DEFAULTS;
  return new URLSearchParams(window.location.search).get('scope') || ROLE_DEFAULTS;
}

export function ViewScopes({ onError }: { onError: (message: string | null) => void }) {
  const [clientId, setClientId] = useState<string | null>(null);
  // Someone working in several clients at once picks whose scopes to build (?client=).
  const [clientChoices, setClientChoices] = useState<ClientRef[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [scopes, setScopes] = useState<ViewScope[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [defaults, setDefaults] = useState<Record<string, string | null>>({});
  const [allDomains, setDomains] = useState<DomainType[]>([]);
  // A scope names only entity types the client uses (lib/client-entity-types.ts).
  const typeCodes = useClientDomainCodes(clientId);
  // A type a saved scope already names stays listed, so the scope still reads as saved.
  const domains = useMemo(() => {
    const named = new Set(scopes.flatMap((sc) => sc.populations.map((p) => p.domainCode)));
    return allDomains.filter((d) => !typeCodes || typeCodes.has(d.domainCode) || named.has(d.domainCode));
  }, [allDomains, typeCodes, scopes]);
  const [item, setItemState] = useState<string>(initialItem);

  const setItem = (next: string) => {
    setItemState(next);
    const url = new URL(window.location.href);
    url.searchParams.set('scope', next);
    window.history.replaceState(null, '', url.toString());
  };

  const load = async (chosen?: string | null) => {
    const mine = await graphqlClient.query(MY_VIEW_SCOPE_QUERY, {}, { requestPolicy: 'network-only' }).toPromise();
    let client: string | null = mine.data?.myViewScope?.clientId ?? null;
    if (!client) {
      const me = await graphqlClient.query(ME_QUERY, {}, { requestPolicy: 'network-only' }).toPromise();
      const working = me.data?.me?.workingClient;
      const choices = working
        ? [{ id: working.clientId, clientName: working.clientName }]
        : switchableClients(me.data?.me?.memberships ?? []);
      setClientChoices(choices);
      const asked = chosen ?? new URLSearchParams(window.location.search).get('client');
      client = choices.find((c) => c.id === asked)?.id ?? choices[0]?.id ?? null;
    }
    setClientId(client);
    if (!client) { setLoaded(true); return; }
    const [scopesResult, rolesResult, defaultsResult, domainsResult] = await Promise.all([
      graphqlClient.query(VIEW_SCOPES_QUERY, { clientId: client }, { requestPolicy: 'network-only' }).toPromise(),
      graphqlClient.query(ROLES_QUERY, { clientId: client }, { requestPolicy: 'network-only' }).toPromise(),
      graphqlClient.query(VIEW_SCOPE_ROLE_DEFAULTS_QUERY, { clientId: client }, { requestPolicy: 'network-only' }).toPromise(),
      graphqlClient.query(DOMAIN_TYPES_QUERY, {}, { requestPolicy: 'cache-first' }).toPromise(),
    ]);
    const failed = scopesResult.error || rolesResult.error || defaultsResult.error || domainsResult.error;
    if (failed) onError(failed.message);
    setScopes(scopesResult.data?.viewScopes ?? []);
    setRoles((rolesResult.data?.roles ?? []).filter((r: Role & { roleCode: string }) => r.roleCode !== 'WORKFLOW_SERVICE'));
    setDefaults(Object.fromEntries((defaultsResult.data?.viewScopeRoleDefaults ?? []).map((d: { roleId: string; scopeId: string | null }) => [d.roleId, d.scopeId ?? 'all'])));
    setDomains((domainsResult.data?.domainTypes ?? []).filter((d: DomainType) => d.isActive).sort((a: DomainType, b: DomainType) => a.domainName.localeCompare(b.domainName)));
    setLoaded(true);
  };

  useEffect(() => { load(); }, []);

  const chooseClient = (next: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('client', next);
    url.searchParams.delete('scope');
    window.history.replaceState(null, '', url.toString());
    setItemState(ROLE_DEFAULTS);
    setLoaded(false);
    void load(next);
  };

  if (!loaded) return <div className="text-center py-12 text-gray-500">Loading…</div>;
  if (!clientId) {
    return (
      <div className="vs-empty">
        Scopes belong to a client, and you are not working in one. Choose a client under your name to manage its scopes.
      </div>
    );
  }

  const selected = scopes.find((s) => s.id === item) ?? null;

  return (
    <div className="vs-layout">
      <nav className="vs-list" role="tree" aria-label="View scopes">
        {clientChoices.length > 1 && (
          <label className="vs-client">
            <span>Client</span>
            <select value={clientId ?? ''} onChange={(event) => chooseClient(event.target.value)} aria-label="Client whose scopes these are">
              {clientChoices.map((c) => <option key={c.id} value={c.id}>{c.clientName}</option>)}
            </select>
          </label>
        )}
        <button role="treeitem" aria-selected={item === ROLE_DEFAULTS} className={`vs-list__item${item === ROLE_DEFAULTS ? ' is-selected' : ''}`} onClick={() => setItem(ROLE_DEFAULTS)}>
          Role defaults
        </button>
        <div className="vs-list__heading">Scopes <span className="vs-list__count">{scopes.length}</span></div>
        {scopes.map((scope) => (
          <button key={scope.id} role="treeitem" aria-selected={item === scope.id} className={`vs-list__item${item === scope.id ? ' is-selected' : ''}`} onClick={() => setItem(scope.id)}>
            <span>{scope.scopeName}</span>
            {!scope.isActive && <span className="vs-tag">Off</span>}
            {scope.populations.some((p) => !p.certified) && <span className="vs-tag vs-tag--warn">Needs certifying</span>}
          </button>
        ))}
        <button className={`vs-list__item vs-list__new${item === NEW ? ' is-selected' : ''}`} onClick={() => setItem(NEW)}>+ New scope</button>
      </nav>

      <section className="vs-panel">
        {item === ROLE_DEFAULTS ? (
          <RoleDefaults
            clientId={clientId}
            roles={roles}
            scopes={scopes}
            defaults={defaults}
            onSaved={(roleId, value) => setDefaults((current) => ({ ...current, [roleId]: value }))}
            onError={onError}
          />
        ) : item === NEW || selected ? (
          <ScopeEditor
            key={selected?.id ?? NEW}
            clientId={clientId}
            scope={selected}
            domains={domains}
            onSaved={async (saved) => { await load(); setItem(saved.id); }}
            onDeleted={async () => { await load(); setItem(ROLE_DEFAULTS); }}
            onError={onError}
          />
        ) : (
          <div className="vs-empty">That scope no longer exists. Pick one on the left.</div>
        )}
      </section>
    </div>
  );
}

function RoleDefaults({ clientId, roles, scopes, defaults, onSaved, onError }: {
  clientId: string;
  roles: Role[];
  scopes: ViewScope[];
  defaults: Record<string, string | null>;
  onSaved: (roleId: string, value: string | null) => void;
  onError: (message: string | null) => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);

  const save = async (roleId: string, value: string) => {
    setSaving(roleId);
    onError(null);
    const variables = { clientId, roleId, ...(value === 'all' ? { everyRecord: true } : value ? { scopeId: value } : {}) };
    const result = await graphqlClient.mutation(SET_VIEW_SCOPE_ROLE_DEFAULT_MUTATION, variables).toPromise();
    const failed = result.error?.message || result.data?.setViewScopeRoleDefault?.errors?.[0]?.message;
    if (failed) onError(failed);
    else onSaved(roleId, value || null);
    setSaving(null);
  };

  return (
    <>
      <div className="vs-panel__head">
        <h2>Role defaults</h2>
        <p>
          The scope each role&apos;s lists open with. A person with several roles sees the records of any of their scopes;
          a role set to Every record shows everything. A person who stars a favorite under Scope in the top bar opens with
          that instead, and anyone can pick another scope, or Every record, there for the visit.
        </p>
      </div>
      <table className="vs-table">
        <thead><tr><th>Role</th><th>Opens with</th></tr></thead>
        <tbody>
          {roles.map((role) => (
            <tr key={role.id}>
              <td>{role.roleName}</td>
              <td>
                <select
                  aria-label={`Default scope for ${role.roleName}`}
                  value={defaults[role.id] ?? ''}
                  disabled={saving === role.id}
                  onChange={(event) => save(role.id, event.target.value)}
                >
                  <option value="">No default</option>
                  <option value="all">Every record</option>
                  {scopes.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.scopeName}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function ScopeEditor({ clientId, scope, domains, onSaved, onDeleted, onError }: {
  clientId: string;
  scope: ViewScope | null;
  domains: DomainType[];
  onSaved: (scope: ViewScope) => void;
  onDeleted: () => void;
  onError: (message: string | null) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => (scope ? draftOf(scope) : emptyDraft()));
  const [filters, setFilters] = useState<Record<string, PopulationFilter[]>>({});
  const [saving, setSaving] = useState(false);

  const domainCodes = useMemo(() => [...new Set(draft.populations.map((p) => p.domainCode).filter(Boolean))], [draft.populations]);

  useEffect(() => {
    for (const code of domainCodes) {
      if (filters[code]) continue;
      graphqlClient.query(POPULATION_FILTERS_QUERY, { domainCode: code }, { requestPolicy: 'network-only' }).toPromise().then((result) => {
        setFilters((current) => ({ ...current, [code]: result.data?.populationFilters ?? [] }));
      });
    }
  }, [domainCodes.join(',')]);

  const setPopulation = (index: number, patch: Partial<{ domainCode: string; filterId: string }>) => {
    setDraft((current) => ({
      ...current,
      populations: current.populations.map((p, i) => (i === index ? { ...p, ...patch, ...(patch.domainCode !== undefined ? { filterId: '' } : {}) } : p)),
    }));
  };

  const save = async () => {
    setSaving(true);
    onError(null);
    const input = {
      clientId,
      scopeCode: draft.scopeCode,
      scopeName: draft.scopeName,
      description: draft.description || null,
      isActive: draft.isActive,
      populations: draft.populations.filter((p) => p.domainCode && p.filterId),
    };
    const result = await graphqlClient.mutation(SAVE_VIEW_SCOPE_MUTATION, { id: draft.id, input }).toPromise();
    const failed = result.error?.message || result.data?.saveViewScope?.errors?.map((e: { message: string }) => e.message).join(' ');
    setSaving(false);
    if (failed) { onError(failed); return; }
    onSaved(result.data.saveViewScope.scope);
  };

  const remove = async () => {
    if (!draft.id || !window.confirm(`Delete the scope "${draft.scopeName}"? Roles that open with it go back to no default.`)) return;
    const result = await graphqlClient.mutation(DELETE_VIEW_SCOPE_MUTATION, { id: draft.id }).toPromise();
    const failed = result.error?.message || result.data?.deleteViewScope?.errors?.[0]?.message;
    if (failed) { onError(failed); return; }
    onDeleted();
  };

  const certifiedOf = (domainCode: string, filterId: string) =>
    scope?.populations.find((p) => p.domainCode === domainCode && p.filterId === filterId)?.certified ??
    !!filters[domainCode]?.find((f) => f.id === filterId)?.certifiedAt;

  return (
    <>
      <div className="vs-panel__head">
        <h2>{scope ? scope.scopeName : 'New scope'}</h2>
        <p>Lists of each entity type below show only the records its population selects. Types not listed show every record.</p>
      </div>

      <div className="vs-form">
        <label>Name<input value={draft.scopeName} onChange={(e) => setDraft({ ...draft, scopeName: e.target.value })} placeholder="Direct Lending" /></label>
        <label>Code<input value={draft.scopeCode} onChange={(e) => setDraft({ ...draft, scopeCode: e.target.value.toUpperCase() })} placeholder="DIRECT_LENDING" /></label>
        <label className="vs-form__wide">Description<input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
        <label className="vs-form__check"><input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} />In use</label>
      </div>

      <table className="vs-table vs-table--populations">
        <thead><tr><th>Entity type</th><th>Population</th><th>Certified</th><th aria-label="Remove" /></tr></thead>
        <tbody>
          {draft.populations.map((p, index) => {
            const options = filters[p.domainCode] ?? [];
            return (
              <tr key={index}>
                <td>
                  <select aria-label="Entity type" value={p.domainCode} onChange={(e) => setPopulation(index, { domainCode: e.target.value })}>
                    <option value="">Choose…</option>
                    {domains.map((d) => (
                      <option key={d.domainCode} value={d.domainCode} disabled={d.domainCode !== p.domainCode && draft.populations.some((o) => o.domainCode === d.domainCode)}>
                        {d.domainName}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select aria-label="Population" value={p.filterId} disabled={!p.domainCode} onChange={(e) => setPopulation(index, { filterId: e.target.value })}>
                    <option value="">{p.domainCode && !options.length ? 'No populations for this type yet' : 'Choose…'}</option>
                    {options.map((f) => (
                      <option key={f.id} value={f.id} disabled={!f.certifiedAt && f.id !== p.filterId}>
                        {f.filterName}{f.certifiedAt ? '' : ' (not certified)'}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{p.filterId ? (certifiedOf(p.domainCode, p.filterId) ? 'Yes' : <span className="vs-tag vs-tag--warn">Needs certifying</span>) : '—'}</td>
                <td>
                  <button className="vs-link" onClick={() => setDraft({ ...draft, populations: draft.populations.filter((_, i) => i !== index) })}>Remove</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="vs-note">
        Only a certified population can join a scope. Build and certify one under Population filters on this page, or under Filter on a view.
        Editing a population withdraws its certification, and the scope stops narrowing that type until it is certified again.
      </p>

      <div className="vs-actions">
        <button className="vs-link" onClick={() => setDraft({ ...draft, populations: [...draft.populations, { domainCode: '', filterId: '' }] })}>+ Add entity type</button>
        <span className="vs-actions__spacer" />
        {draft.id && <button className="vs-button vs-button--danger" onClick={remove}>Delete scope</button>}
        <button className="vs-button" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save scope'}</button>
      </div>
    </>
  );
}
