'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColDef } from 'ag-grid-community';
import { AppGrid } from '@/components/grid/AppGrid';
import { graphqlClient } from '@/lib/graphql';
import {
  CLIENTS_QUERY,
  CLIENT_USERS_QUERY,
  ROLES_QUERY,
  RIGHTS_QUERY,
  CREATE_CLIENT_MUTATION,
  CLIENT_MODULE_CATALOG_QUERY,
  SET_CLIENT_MODULES_MUTATION,
  CREATE_ROLE_MUTATION,
  INVITE_USER_MUTATION,
  ASSIGN_ROLE_MUTATION,
  REVOKE_ROLE_MUTATION,
  DEACTIVATE_CLIENT_USER_MUTATION,
  ENTITY_ACCESS_ROSTER_QUERY,
  ME_QUERY,
} from '@/lib/graphql';
import { EntityRoleAccess, type AccessGrant } from '@/components/security/EntityRoleAccess';
import { ClientAuthentication } from '@/components/admin/ClientAuthentication';
import { ClientKeptReady } from '@/components/admin/ClientKeptReady';
import { ClientCatalogTree } from '@/components/admin/ClientCatalogTree';
import { experienceLabel, ModuleChoices, type ClientModuleOption } from '@/components/admin/ClientExperience';
import { legacyScopesHref } from '@/lib/views-page';
import { rightsByArea, roleGroups, type RightLike } from '@/lib/role-profiles';

interface Client {
  id: string;
  clientCode: string;
  clientName: string;
  isActive: boolean;
  isInternal: boolean;
  curatedModules: boolean;
  moduleCodes: string[];
}
interface Role {
  id: string;
  clientId: string | null;
  roleCode: string;
  roleName: string;
  description: string | null;
  isSystemRole: boolean;
  permissionCodes: string[];
  profileKind: string;
  sortOrder: number;
}
interface ClientUser {
  id: string;
  userId: string;
  isActive: boolean;
  profile: { email: string | null; displayName: string | null } | null;
  roles: { id: string; roleCode: string; roleName: string }[];
}
interface AccessRecord {
  entityId: string;
  clientId: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
  restricted: boolean;
  grants: AccessGrant[];
}

interface SessionAccess {
  isTenantAdmin: boolean;
  canManageEntityAccess: boolean;
}

type Tab = 'clients' | 'members' | 'profiles' | 'catalog' | 'kept-ready' | 'authentication' | 'entity-access';

export default function TenancyAdminPage() {
  const [tab, setTabState] = useState<Tab>('clients');
  // The open tab is in the URL (?tab=), so a link opens it.
  useEffect(() => {
    // View Scopes moved to Tools, Views, Scope filters: an old link goes there.
    const moved = legacyScopesHref(window.location.search);
    if (moved) { window.location.replace(moved); return; }
    const asked = new URLSearchParams(window.location.search).get('tab');
    // Tabs shown to everyone on this page; the gated ones open by clicking.
    if (asked === 'members' || asked === 'profiles' || asked === 'catalog' || asked === 'kept-ready') setTabState(asked);
  }, []);
  const setTab = (next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.toString());
  };
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<SessionAccess | null>(null);

  const loadClients = async () => {
    const result = await graphqlClient.query(CLIENTS_QUERY, {}, { requestPolicy: 'network-only' }).toPromise();
    if (result.error) setError(result.error.message);
    const list: Client[] = result.data?.clients ?? [];
    setClients(list);
    if (!selectedClientId && list.length) setSelectedClientId(list.find((c) => !c.isInternal)?.id ?? list[0].id);
  };

  useEffect(() => {
    Promise.all([
      loadClients(),
      graphqlClient.query(ME_QUERY, {}, { requestPolicy: 'network-only' }).toPromise(),
    ]).then(([, meResult]) => {
      const session = meResult.data?.me;
      setMe(session ? { isTenantAdmin: session.isTenantAdmin, canManageEntityAccess: session.canManageEntityAccess } : null);
    }).finally(() => setLoading(false));
  }, []);

  return (
    <div className="screen">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Security</div>
            <div className="page-meta">
              Tenants never see each other&apos;s entities. Inside a client, assign roles to an entity to close it — and every child under it — to everyone else.
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between">
          <span className="text-red-800">{error}</span>
          <button onClick={() => setError(null)} className="text-red-600">×</button>
        </div>
      )}

      <div className="flex gap-2 mb-6 border-b border-gray-200">
        {([
          ['clients', 'Clients'],
          ['members', 'Members & Roles'],
          ['profiles', 'Role Profiles'],
          ['catalog', 'Features & Entities'],
          ['kept-ready', 'Kept ready'],
          ...(me?.isTenantAdmin ? [['authentication', 'Authentication'] as [Tab, string]] : []),
          ...(me?.canManageEntityAccess ? [['entity-access', 'Entity Access'] as [Tab, string]] : []),
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2 text-[13px] font-medium border-b-2 -mb-px ${tab === key ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-500">Loading…</div>
      ) : tab === 'clients' ? (
        <ClientsTab clients={clients} onChanged={loadClients} onError={setError} canProvision={!!me?.isTenantAdmin} />
      ) : tab === 'members' ? (
        <MembersTab
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
          onError={setError}
        />
      ) : tab === 'profiles' ? (
        <RoleProfilesTab
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
          onError={setError}
        />
      ) : tab === 'catalog' ? (
        <ClientCatalogTree
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
        />
      ) : tab === 'kept-ready' ? (
        <ClientKeptReady
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
          onError={setError}
          canChoose={!!me?.isTenantAdmin}
        />
      ) : tab === 'authentication' ? (
        <ClientAuthentication
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
          onError={setError}
        />
      ) : (
        <EntityAccessTab clients={clients} onError={setError} />
      )}
    </div>
  );
}

function ClientsTab({ clients, onChanged, onError, canProvision }: { clients: Client[]; onChanged: () => void; onError: (e: string | null) => void; canProvision: boolean }) {
  const [showForm, setShowForm] = useState(false);
  const [clientCode, setClientCode] = useState('');
  const [clientName, setClientName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [curated, setCurated] = useState(false);
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [modules, setModules] = useState<ClientModuleOption[]>([]);
  const [experienceClientId, setExperienceClientId] = useState('');
  const [experienceCurated, setExperienceCurated] = useState(false);
  const [experienceModules, setExperienceModules] = useState<string[]>([]);
  const [experienceSaving, setExperienceSaving] = useState(false);
  const pendingCode = useRef('');

  useEffect(() => {
    if (!canProvision) return;
    graphqlClient.query(CLIENT_MODULE_CATALOG_QUERY, {}, { requestPolicy: 'network-only' }).toPromise().then((result) => {
      if (result.error) onError(result.error.message);
      setModules(result.data?.clientModuleCatalog ?? []);
    });
  }, [canProvision]);

  const columns = useMemo<ColDef[]>(() => [
    ...CLIENT_COLUMNS,
    {
      colId: 'experience',
      headerName: 'Experience',
      flex: 1.2,
      minWidth: 180,
      valueGetter: (params) => experienceLabel(!!params.data?.curatedModules, params.data?.moduleCodes ?? [], modules),
    },
  ], [modules]);

  const applyExperience = (client: Client | undefined) => {
    if (!client) return;
    setExperienceClientId(client.id);
    setExperienceCurated(client.curatedModules);
    setExperienceModules(client.moduleCodes ?? []);
  };

  useEffect(() => {
    if (!canProvision || clients.length === 0) return;
    if (pendingCode.current) {
      const created = clients.find((client) => client.clientCode === pendingCode.current);
      if (created) {
        pendingCode.current = '';
        applyExperience(created);
        return;
      }
    }
    if (experienceClientId && clients.some((client) => client.id === experienceClientId)) return;
    applyExperience(clients.find((client) => !client.isInternal) ?? clients[0]);
  }, [canProvision, clients, experienceClientId]);

  const toggleCreateModule = (code: string, on: boolean) => {
    setSelectedModules((current) => on ? [...current, code] : current.filter((item) => item !== code));
  };

  const toggleExperienceModule = (code: string, on: boolean) => {
    setExperienceModules((current) => on ? [...current, code] : current.filter((item) => item !== code));
  };

  const handleCreate = async () => {
    setSaving(true);
    try {
      const code = clientCode.toUpperCase();
      const result = await graphqlClient
        .mutation(CREATE_CLIENT_MUTATION, {
          input: {
            clientCode: code,
            clientName,
            adminEmail: adminEmail || null,
            curatedModules: curated,
            moduleCodes: curated ? selectedModules : [],
          },
        })
        .toPromise();
      if (result.error) { onError(result.error.message); return; }
      if (!result.data?.createClient?.success) { onError(result.data?.createClient?.errors?.[0]?.message ?? 'Failed to create client'); return; }
      setShowForm(false);
      setClientCode(''); setClientName(''); setAdminEmail('');
      setCurated(false);
      setSelectedModules([]);
      pendingCode.current = code;
      setExperienceClientId('');
      onChanged();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveExperience = async () => {
    if (!experienceClientId) return;
    setExperienceSaving(true);
    onError(null);
    try {
      const result = await graphqlClient.mutation(SET_CLIENT_MODULES_MUTATION, {
        clientId: experienceClientId,
        curated: experienceCurated,
        moduleCodes: experienceCurated ? experienceModules : [],
      }).toPromise();
      if (result.error) { onError(result.error.message); return; }
      if (!result.data?.setClientModules?.success) {
        onError(result.data?.setClientModules?.errors?.[0]?.message ?? 'Could not save this client\'s experience');
        return;
      }
      onChanged();
    } finally {
      setExperienceSaving(false);
    }
  };

  return (
    <div>
      {canProvision && (
      <div className="flex justify-end mb-4">
        <button type="button" onClick={() => setShowForm(!showForm)} className="btn">
          {showForm ? 'Close' : 'Add client'}
        </button>
      </div>
      )}

      {canProvision && showForm && (
        <div className="bg-white rounded-lg shadow p-4 mb-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input placeholder="Client code (e.g. ACME_CAPITAL)" value={clientCode} onChange={(e) => setClientCode(e.target.value)} className="px-3 py-2 border rounded" />
            <input placeholder="Client name" value={clientName} onChange={(e) => setClientName(e.target.value)} className="px-3 py-2 border rounded" />
          </div>
          <input placeholder="First admin's email (optional)" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} className="w-full px-3 py-2 border rounded" />
          <label className="flex items-start gap-2 text-[13px] text-gray-800">
            <input type="checkbox" className="mt-1" checked={curated} onChange={(e) => setCurated(e.target.checked)} />
            <span>
              <span className="font-medium">Curated experience</span>
              <span className="block text-[12px] text-gray-600">Starts with nothing on. Choose the areas this client can use. New areas stay off until you save them here.</span>
            </span>
          </label>
          {curated && (
            <ModuleChoices modules={modules} selected={selectedModules} onToggle={toggleCreateModule} />
          )}
          <button type="button" disabled={saving || !clientCode || !clientName} onClick={handleCreate} className="btn btn-primary disabled:opacity-50">
            {saving ? 'Creating…' : 'Create'}
          </button>
        </div>
      )}

      <div className="bg-white rounded-lg shadow overflow-x-auto">
        <AppGrid
          rows={clients}
          columns={columns}
          getRowId={(row) => row.id}
          autoHeight
          emptyMessage="No clients yet"
        />
      </div>

      {canProvision && clients.length > 0 && (
        <div className="bg-white rounded-lg shadow p-4 mt-4 space-y-3">
          <div>
            <div className="text-[13px] font-medium text-gray-900">Client experience</div>
            <p className="text-[12px] text-gray-600 mt-1">
              A curated client uses only the areas you save. Saving copies those areas as they are defined today, so anything added to the product later stays off until you save again. To switch a single surface, tool, workflow or entity type on or off, use Features &amp; Entities; those choices are kept when you save here.
            </p>
          </div>
          <select
            value={experienceClientId}
            onChange={(event) => applyExperience(clients.find((client) => client.id === event.target.value))}
            className="px-3 py-2 border rounded text-[13px]"
          >
            {clients.map((client) => (
              <option key={client.id} value={client.id}>{client.clientName}</option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-[13px] text-gray-800">
            <input type="checkbox" checked={experienceCurated} onChange={(event) => setExperienceCurated(event.target.checked)} />
            Curated experience
          </label>
          {experienceCurated && (
            <ModuleChoices modules={modules} selected={experienceModules} onToggle={toggleExperienceModule} />
          )}
          <button type="button" disabled={experienceSaving || !experienceClientId} onClick={handleSaveExperience} className="btn btn-primary disabled:opacity-50">
            {experienceSaving ? 'Saving…' : 'Save experience'}
          </button>
        </div>
      )}
    </div>
  );
}

function MembersTab({
  clients,
  selectedClientId,
  onSelectClient,
  onError,
}: {
  clients: Client[];
  selectedClientId: string;
  onSelectClient: (id: string) => void;
  onError: (e: string | null) => void;
}) {
  const [members, setMembers] = useState<ClientUser[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');

  const load = async (clientId: string) => {
    if (!clientId) return;
    setLoading(true);
    try {
      const [membersResult, rolesResult] = await Promise.all([
        graphqlClient.query(CLIENT_USERS_QUERY, { clientId }, { requestPolicy: 'network-only' }).toPromise(),
        graphqlClient.query(ROLES_QUERY, { clientId }, { requestPolicy: 'network-only' }).toPromise(),
      ]);
      if (membersResult.error) onError(membersResult.error.message);
      if (rolesResult.error) onError(rolesResult.error.message);
      setMembers(membersResult.data?.clientUsers ?? []);
      setRoles(rolesResult.data?.roles ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(selectedClientId);
  }, [selectedClientId]);

  const handleInvite = async () => {
    if (!inviteEmail || !inviteRoleId) return;
    const result = await graphqlClient
      .mutation(INVITE_USER_MUTATION, { input: { clientId: selectedClientId, email: inviteEmail, roleIds: [inviteRoleId] } })
      .toPromise();
    if (result.error || !result.data?.inviteUser?.success) {
      onError(result.error?.message ?? result.data?.inviteUser?.errors?.[0]?.message ?? 'Invite failed');
      return;
    }
    setInviteEmail(''); setInviteRoleId('');
    load(selectedClientId);
  };

  const handleRevoke = async (userId: string, roleId: string) => {
    await graphqlClient.mutation(REVOKE_ROLE_MUTATION, { clientId: selectedClientId, userId, roleId }).toPromise();
    load(selectedClientId);
  };

  const handleAssign = async (userId: string, roleId: string) => {
    if (!roleId) return;
    await graphqlClient.mutation(ASSIGN_ROLE_MUTATION, { input: { clientId: selectedClientId, userId, roleId } }).toPromise();
    load(selectedClientId);
  };

  const handleDeactivate = async (userId: string) => {
    if (!confirm('Remove this user from the client?')) return;
    await graphqlClient.mutation(DEACTIVATE_CLIENT_USER_MUTATION, { clientId: selectedClientId, userId }).toPromise();
    load(selectedClientId);
  };

  const memberActions = useRef({ handleRevoke, handleAssign, handleDeactivate, roles });
  memberActions.current = { handleRevoke, handleAssign, handleDeactivate, roles };
  const memberContext = useMemo(() => ({ get: () => memberActions.current }), []);

  return (
    <div>
      <div className="mb-4">
        <label className="block text-[13px] font-medium text-gray-700 mb-1">Client</label>
        <select value={selectedClientId} onChange={(e) => onSelectClient(e.target.value)} className="px-3 py-2 border rounded">
          {clients.map((c) => (
            <option key={c.id} value={c.id}>{c.clientName}</option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="text-gray-500">Loading…</div>
      ) : (
        <>
          <div className="bg-white rounded-lg shadow p-4 mb-4">
            <h3 className="font-semibold mb-3">Invite a user</h3>
            <div className="flex gap-2">
              <input placeholder="email@client.com" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="flex-1 px-3 py-2 border rounded" />
              <select value={inviteRoleId} onChange={(e) => setInviteRoleId(e.target.value)} className="px-3 py-2 border rounded">
                <option value="">Profile…</option>
                <RoleOptions roles={roles} />
              </select>
              <button onClick={handleInvite} disabled={!inviteEmail || !inviteRoleId} className="px-4 py-2 bg-blue-600 text-white rounded disabled:bg-gray-300 text-[13px]">
                Invite
              </button>
            </div>
            <p className="text-[13px] text-gray-600 mt-2">
              {roles.find((r) => r.id === inviteRoleId)?.description
                ?? 'Pick the job profile that fits. Add an add-on or a second profile afterwards with + role…; rights add up. Role Profiles shows what each one may do.'}
            </p>
          </div>

          <div className="bg-white rounded-lg shadow overflow-x-auto mb-6">
            <AppGrid
              rows={members.map((member) => ({ ...member, __rolesReady: roles.map((role) => role.id).join(',') }))}
              columns={MEMBER_COLUMNS}
              getRowId={(row) => row.id}
              autoHeight
              autoRowHeight
              context={memberContext}
              emptyMessage="No members yet"
            />
          </div>

        </>
      )}
    </div>
  );
}

/** Roles for a select, grouped as job profiles, add-ons and the client's own roles. Service roles are left out. */
function RoleOptions({ roles }: { roles: Role[] }) {
  return (
    <>
      {roleGroups(roles).map((group) => (
        <optgroup key={group.key} label={group.label}>
          {group.roles.map((r) => <option key={r.id} value={r.id}>{r.roleName}</option>)}
        </optgroup>
      ))}
    </>
  );
}

const NEW_ROLE = 'new';

function RoleProfilesTab({
  clients,
  selectedClientId,
  onSelectClient,
  onError,
}: {
  clients: Client[];
  selectedClientId: string;
  onSelectClient: (id: string) => void;
  onError: (e: string | null) => void;
}) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [rights, setRights] = useState<RightLike[]>([]);
  const [loading, setLoading] = useState(false);
  // The chosen role is in the URL (?role=), so a link opens it.
  const [selected, setSelectedState] = useState<string>(() =>
    typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('role') ?? '');
  const select = (next: string) => {
    setSelectedState(next);
    const url = new URL(window.location.href);
    url.searchParams.set('role', next);
    window.history.replaceState(null, '', url.toString());
  };

  const load = async (clientId: string) => {
    if (!clientId) return;
    setLoading(true);
    try {
      const [rolesResult, rightsResult] = await Promise.all([
        graphqlClient.query(ROLES_QUERY, { clientId }, { requestPolicy: 'network-only' }).toPromise(),
        graphqlClient.query(RIGHTS_QUERY, {}).toPromise(),
      ]);
      if (rolesResult.error) onError(rolesResult.error.message);
      if (rightsResult.error) onError(rightsResult.error.message);
      setRoles(rolesResult.data?.roles ?? []);
      setRights(rightsResult.data?.rights ?? []);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(selectedClientId); }, [selectedClientId]);

  const groups = useMemo(() => roleGroups(roles, { withService: true }), [roles]);
  const role = roles.find((r) => r.id === selected) ?? (selected === NEW_ROLE ? null : groups[0]?.roles[0] ?? null);
  const areas = useMemo(() => rightsByArea(rights), [rights]);

  return (
    <div>
      <div className="mb-4">
        <label className="block text-[13px] font-medium text-gray-700 mb-1">Client</label>
        <select value={selectedClientId} onChange={(e) => onSelectClient(e.target.value)} className="px-3 py-2 border rounded">
          {clients.map((c) => <option key={c.id} value={c.id}>{c.clientName}</option>)}
        </select>
      </div>
      {loading ? (
        <div className="text-gray-500">Loading…</div>
      ) : (
        <div className="flex gap-4 items-start">
          <nav className="w-64 shrink-0 bg-white rounded-lg shadow p-2" aria-label="Roles">
            {groups.map((group) => (
              <div key={group.key} className="mb-2">
                <div className="px-2 py-1 text-[12px] font-semibold uppercase tracking-wide text-gray-500">{group.label}</div>
                {group.roles.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => select(r.id)}
                    className={`block w-full text-left px-2 py-1 rounded text-[13px] ${role?.id === r.id ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-700 hover:bg-gray-50'}`}
                  >
                    {r.roleName}
                  </button>
                ))}
              </div>
            ))}
            <button
              type="button"
              onClick={() => select(NEW_ROLE)}
              className={`block w-full text-left px-2 py-1 rounded text-[13px] border-t mt-1 pt-2 ${selected === NEW_ROLE ? 'text-blue-700 font-medium' : 'text-blue-600 hover:bg-gray-50'}`}
            >
              + New role for this client
            </button>
          </nav>
          <div className="flex-1 min-w-0">
            {selected === NEW_ROLE ? (
              <NewRolePanel
                clientId={selectedClientId}
                roles={roles}
                areas={areas}
                onCreated={() => { select(''); load(selectedClientId); }}
                onError={onError}
              />
            ) : role ? (
              <RolePanel role={role} areas={areas} />
            ) : (
              <div className="text-gray-500 text-[13px]">No roles yet.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { PROFILE: 'Job profile', ADD_ON: 'Add-on', SERVICE: 'Service account' };

function RolePanel({ role, areas }: { role: Role; areas: { area: string; rights: RightLike[] }[] }) {
  const held = new Set(role.permissionCodes);
  const rows = areas.flatMap((a) => a.rights.filter((r) => held.has(r.code)).map((r) => ({ ...r, area: a.area })));
  return (
    <div className="bg-white rounded-lg shadow">
      <div className="p-4 border-b">
        <div className="flex items-center gap-2">
          <h3 className="text-[16px] font-semibold">{role.roleName}</h3>
          <span className="px-2 py-0.5 text-[12px] rounded bg-gray-100 text-gray-700">
            {role.clientId ? "This client's own role" : KIND_LABEL[role.profileKind] ?? role.profileKind}
          </span>
        </div>
        {role.description && <p className="text-[13px] text-gray-600 mt-1">{role.description}</p>}
        {role.profileKind === 'SERVICE' && (
          <p className="text-[13px] text-amber-700 mt-1">For a service account. It is not offered when inviting a person.</p>
        )}
      </div>
      <section>
        <h4 className="px-4 py-2 text-[13px] font-semibold bg-blue-50 border-l-4 border-blue-600">
          What it may do ({rows.length} of {areas.reduce((n, a) => n + a.rights.length, 0)} rights)
        </h4>
        {rows.length ? (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-gray-500 border-b">
                <th className="px-4 py-2 font-medium">Area</th>
                <th className="px-4 py-2 font-medium">Right</th>
                <th className="px-4 py-2 font-medium">Lets a person</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.code} className="border-b last:border-0 align-top">
                  <td className="px-4 py-2 text-gray-600">{i === 0 || rows[i - 1].area !== r.area ? r.area : ''}</td>
                  <td className="px-4 py-2"><span className="font-medium">{r.label}</span> <code className="text-[12px] text-gray-500">{r.code}</code></td>
                  <td className="px-4 py-2 text-gray-700">{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="px-4 py-3 text-[13px] text-gray-500">This role holds no rights.</p>
        )}
      </section>
    </div>
  );
}

function NewRolePanel({
  clientId,
  roles,
  areas,
  onCreated,
  onError,
}: {
  clientId: string;
  roles: Role[];
  areas: { area: string; rights: RightLike[] }[];
  onCreated: () => void;
  onError: (e: string | null) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const startFrom = (roleId: string) => setPicked(roles.find((r) => r.id === roleId)?.permissionCodes ?? []);
  const create = async () => {
    if (!code || !name) return;
    const result = await graphqlClient
      .mutation(CREATE_ROLE_MUTATION, { input: { clientId, roleCode: code.toUpperCase(), roleName: name, permissionCodes: picked } })
      .toPromise();
    if (result.error || !result.data?.createRole?.success) {
      onError(result.error?.message ?? result.data?.createRole?.errors?.[0]?.message ?? 'Could not create role');
      return;
    }
    onCreated();
  };
  return (
    <div className="bg-white rounded-lg shadow">
      <section>
        <h4 className="px-4 py-2 text-[13px] font-semibold bg-blue-50 border-l-4 border-blue-600">New role for this client</h4>
        <div className="p-4">
          <p className="text-[13px] text-gray-600 mb-3">
            Use a job profile where one fits. Make a role of your own only for a job none of them covers. Its code may not be a shared role&apos;s code.
          </p>
          <div className="grid grid-cols-3 gap-2 mb-4">
            <input placeholder="ROLE_CODE" value={code} onChange={(e) => setCode(e.target.value)} className="px-3 py-2 border rounded text-[13px]" />
            <input placeholder="Role name" value={name} onChange={(e) => setName(e.target.value)} className="px-3 py-2 border rounded text-[13px]" />
            <select defaultValue="" onChange={(e) => startFrom(e.target.value)} className="px-3 py-2 border rounded text-[13px]">
              <option value="">Start from…</option>
              <RoleOptions roles={roles} />
            </select>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 mb-4">
            {areas.map((a) => (
              <fieldset key={a.area}>
                <legend className="text-[12px] font-semibold uppercase tracking-wide text-gray-500 mb-1">{a.area}</legend>
                {a.rights.map((r) => (
                  <label key={r.code} className="flex items-start gap-2 text-[13px] py-0.5" title={r.description ?? undefined}>
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={picked.includes(r.code)}
                      onChange={(e) => setPicked((prev) => (e.target.checked ? [...prev, r.code] : prev.filter((x) => x !== r.code)))}
                    />
                    <span>{r.label}</span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <button onClick={create} disabled={!code || !name} className="px-4 py-2 bg-blue-600 text-white rounded disabled:bg-gray-300 text-[13px]">
            Create role
          </button>
        </div>
      </section>
    </div>
  );
}

function EntityAccessTab({ clients, onError }: { clients: Client[]; onError: (e: string | null) => void }) {
  const [clientId, setClientId] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<AccessRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingRows, setLoadingRows] = useState(false);

  const load = async (nextSearch = search) => {
    if (!clientId) return;
    setLoadingRows(true);
    const result = await graphqlClient
      .query(ENTITY_ACCESS_ROSTER_QUERY, { clientId, search: nextSearch || null }, { requestPolicy: 'network-only' })
      .toPromise();
    setLoadingRows(false);
    if (result.error) {
      onError(result.error.message);
      setRows([]);
      return;
    }
    const list: AccessRecord[] = result.data?.entityAccessRoster ?? [];
    setRows(list);
    setSelectedId((current) => (current && list.some((row) => row.entityId === current) ? current : list[0]?.entityId ?? null));
  };

  useEffect(() => {
    if (clientId || clients.length === 0) return;
    setClientId(clients.find((c) => !c.isInternal)?.id ?? clients[0].id);
  }, [clients, clientId]);

  useEffect(() => {
    if (!clientId) return;
    load('');
    // Reload when the client changes. Search is applied explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  const selected = rows.find((row) => row.entityId === selectedId) ?? null;

  return (
    <div>
      <p className="text-[13px] text-gray-600 mb-4">
        Pick an entity and choose which roles may open it. Saving a role closes the entity to everyone else in the
        client, and to every child entity under it. Leave every role on &quot;No access&quot; and save to open it again
        to anyone who can view entities.
      </p>

      <div className="flex flex-wrap gap-2 mb-4">
        <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="px-3 py-2 border rounded">
          {clients.map((c) => <option key={c.id} value={c.id}>{c.clientName}</option>)}
        </select>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') load(search); }}
          placeholder="Search by name or code"
          className="flex-1 min-w-[16rem] px-3 py-2 border rounded"
        />
        <button onClick={() => load(search)} className="px-4 py-2 bg-gray-200 rounded text-[13px]">Search</button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg shadow overflow-hidden">
          {loadingRows ? (
            <div className="p-6 text-gray-500">Loading entities…</div>
          ) : (
            <ul className="divide-y divide-gray-100 max-h-[32rem] overflow-y-auto">
              {rows.map((row) => {
                const roleLabels = row.grants.filter((g) => g.granteeType === 'ROLE').map((g) => g.granteeLabel || 'Role');
                return (
                  <li key={row.entityId}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(row.entityId)}
                      className={`w-full text-left px-4 py-3 ${selectedId === row.entityId ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                    >
                      <div className="font-medium">{row.entityName}</div>
                      <div className="text-[11px] text-gray-500">{row.entityCode} · {row.domainCode}</div>
                      <div className="text-[11px] mt-1">
                        {row.restricted
                          ? <span className="text-amber-700">Closed{roleLabels.length ? `: ${roleLabels.join(', ')}` : ' by a parent'}</span>
                          : <span className="text-gray-500">Open to the client</span>}
                      </div>
                    </button>
                  </li>
                );
              })}
              {rows.length === 0 && <li className="p-6 text-gray-500 text-[13px]">No entities match.</li>}
            </ul>
          )}
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          {selected ? (
            <EntityRoleAccess
              clientId={selected.clientId}
              entityId={selected.entityId}
              entityName={selected.entityName}
              domainCode={selected.domainCode}
              restricted={selected.restricted}
              grants={selected.grants}
              onChanged={() => load(search)}
            />
          ) : (
            <div className="text-gray-500 text-[13px]">Select an entity to assign roles.</div>
          )}
        </div>
      </div>
    </div>
  );
}

const CLIENT_COLUMNS: ColDef[] = [
  {
    colId: 'client',
    headerName: 'Client',
    flex: 1.4,
    minWidth: 180,
    valueGetter: (params) => params.data?.clientName || '',
    cellRenderer: (params: any) => (
      <span className="font-medium">
        {params.data.clientName}
        {params.data.isInternal && <span className="ml-2 text-[11px] text-gray-400">(internal)</span>}
      </span>
    ),
  },
  {
    field: 'clientCode',
    headerName: 'Code',
    minWidth: 160,
    cellRenderer: (params: any) => <code className="text-[13px] bg-gray-100 px-2 py-1 rounded">{params.value}</code>,
  },
  {
    colId: 'status',
    headerName: 'Status',
    width: 130,
    valueGetter: (params) => (params.data?.isActive ? 'Active' : 'Inactive'),
    cellRenderer: (params: any) => (
      <span className={`px-2 py-1 text-[11px] font-medium rounded ${params.data.isActive ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>
        {params.data.isActive ? 'Active' : 'Inactive'}
      </span>
    ),
  },
];

const MEMBER_COLUMNS: ColDef[] = [
  {
    colId: 'user',
    headerName: 'User',
    flex: 1.2,
    minWidth: 180,
    valueGetter: (params) => params.data?.profile?.displayName || params.data?.profile?.email || params.data?.userId || '',
  },
  {
    colId: 'roles',
    headerName: 'Roles',
    flex: 1.4,
    minWidth: 200,
    sortable: false,
    filter: false,
    autoHeight: true,
    cellRenderer: (params: any) => (
      <div className="flex flex-wrap gap-1">
        {params.data.roles.map((role: { id: string; roleName: string }) => (
          <span key={role.id} className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-blue-100 text-blue-800 rounded">
            {role.roleName}
            <button type="button" onClick={() => params.context.get().handleRevoke(params.data.userId, role.id)} className="text-blue-500 hover:text-blue-900">×</button>
          </span>
        ))}
      </div>
    ),
  },
  {
    colId: 'add',
    headerName: 'Add role',
    minWidth: 160,
    sortable: false,
    filter: false,
    cellRenderer: (params: any) => (
      <select
        defaultValue=""
        onChange={(event) => {
          params.context.get().handleAssign(params.data.userId, event.target.value);
          event.target.value = '';
        }}
        className="px-2 py-1 border rounded text-[13px]"
      >
        <option value="">+ role…</option>
        <RoleOptions
          roles={params.context.get().roles.filter((role: Role) => !params.data.roles.some((current: { id: string }) => current.id === role.id))}
        />
      </select>
    ),
  },
  {
    colId: 'status',
    headerName: 'Status',
    width: 130,
    valueGetter: (params) => (params.data?.isActive ? 'Active' : 'Removed'),
    cellRenderer: (params: any) => (
      <span className={`px-2 py-1 text-[11px] font-medium rounded ${params.data.isActive ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>
        {params.data.isActive ? 'Active' : 'Removed'}
      </span>
    ),
  },
  {
    colId: 'remove',
    headerName: '',
    width: 110,
    sortable: false,
    filter: false,
    cellRenderer: (params: any) => params.data.isActive
      ? <button type="button" onClick={() => params.context.get().handleDeactivate(params.data.userId)} className="text-red-600 hover:text-red-800">Remove</button>
      : null,
  },
];
