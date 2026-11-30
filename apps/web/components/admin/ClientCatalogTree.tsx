'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  graphqlMutation,
  graphqlQuery,
  CLIENT_CATALOG_TREE_QUERY,
  CLIENT_CATALOG_TYPE_QUERY,
  CLIENT_FIELD_USAGE_QUERY,
  SET_CLIENT_TYPE_HIDDEN_MUTATION,
  SET_CLIENT_FIELDS_HIDDEN_MUTATION,
  SET_CLIENT_TYPE_NAME_MUTATION,
  ADD_CLIENT_TYPE_WORD_MUTATION,
  REMOVE_CLIENT_TYPE_WORD_MUTATION,
  CLIENT_FEATURES_QUERY,
  SET_CLIENT_FEATURE_MUTATION,
} from '@/lib/graphql';
import type { ClientFeatures, FeatureKind } from '@/lib/client-features';
import { ClientFeatureGroups } from '@/components/admin/ClientFeatureGroups';
import {
  fieldLock,
  fieldOn,
  fieldsState,
  fieldsToSet,
  filterTypes,
  groupsOf,
  matchedWords,
  nextOn,
  sectionsOf,
  shownName,
  typeState,
  typeSummary,
  unusedFieldIds,
  usageLabel,
  withType,
  type CatalogTree,
  type CheckState,
  type TreeField,
  type TreeType,
} from '@/lib/client-catalog';
import { sessionCatalogClient } from '@/components/admin/ClientFieldName';

interface ClientOption {
  id: string;
  clientCode: string;
  clientName: string;
}

interface TypeResult {
  success: boolean;
  errors: Array<{ message: string }>;
  type: TreeType | null;
}

/** Records of one entity type holding a value in each field, when the session is working in the client. */
interface Usage {
  recordCount: number | null;
  byField: Map<string, number>;
}

/** The words of a refusal, without the transport's own prefix. */
function plain(message: string | null | undefined, fallback: string): string {
  const text = String(message || '').replace(/^\[(GraphQL|Network)\]\s*/i, '').trim();
  return text || fallback;
}

const WORD_NOTE: Record<string, string> = {
  name: 'its name here',
  catalog: 'catalog name',
  shared: 'shared',
};

/** A box that can also show "part of what is under it". */
function TriCheck({ state, disabled, label, onChange }: { state: CheckState; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="h-4 w-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
      checked={state === 'on'}
      aria-checked={state === 'some' ? 'mixed' : state === 'on'}
      aria-label={label}
      disabled={disabled}
      onChange={() => onChange(nextOn(state))}
    />
  );
}

/**
 * One client's entity types, sections and fields as a tree. A ticked box is on
 * for that client; clearing an entity type turns the whole type off, and
 * clearing a section or a field turns off just that part. Turning something off
 * only hides it: its records and values stay stored and are still calculated
 * and checked.
 */
export function ClientCatalogTree({
  clients,
  selectedClientId,
  onSelectClient,
}: {
  clients: ClientOption[];
  selectedClientId: string;
  onSelectClient: (id: string) => void;
}) {
  const [tree, setTree] = useState<CatalogTree | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [closedSections, setClosedSections] = useState<Set<string>>(new Set());
  const [usage, setUsage] = useState<Map<string, Usage>>(new Map());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [words, setWords] = useState<Record<string, string>>({});
  const [features, setFeatures] = useState<ClientFeatures | null>(null);

  const loadFeatures = useCallback(async (clientId: string) => {
    const result = await graphqlQuery<{ clientFeatures: ClientFeatures }>(CLIENT_FEATURES_QUERY, { clientId }, 'network-only');
    if (result.error || !result.data?.clientFeatures) {
      setError(plain(result.error?.message, 'The client\'s surfaces and tools could not be read.'));
      return null;
    }
    setFeatures(result.data.clientFeatures);
    return result.data.clientFeatures;
  }, []);

  const load = useCallback(async (clientId: string) => {
    setTree(null);
    setFeatures(null);
    setOpen(new Set());
    setUsage(new Map());
    setDrafts({});
    setError(null);
    if (!clientId) return;
    setLoading(true);
    const [result] = await Promise.all([
      graphqlQuery<{ clientCatalogTree: CatalogTree }>(CLIENT_CATALOG_TREE_QUERY, { clientId }, 'network-only'),
      loadFeatures(clientId),
    ]);
    if (result.error || !result.data?.clientCatalogTree) {
      setError(plain(result.error?.message, 'The client\'s catalog could not be read.'));
    } else {
      setTree(result.data.clientCatalogTree);
    }
    setLoading(false);
  }, [loadFeatures]);

  // A session working in one client (staff simulating it, or someone in one client) can see only
  // that client's catalog, so the tree follows it. Staff who are not simulating choose any client.
  const [sessionClientId, setSessionClientId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void sessionCatalogClient().then((answer) => {
      if (live) setSessionClientId(answer?.clientId ?? null);
    });
    return () => { live = false; };
  }, []);
  const activeClientId = sessionClientId || selectedClientId;
  const shownClients = sessionClientId ? clients.filter((client) => client.id === sessionClientId) : clients;

  useEffect(() => {
    if (sessionClientId === undefined) return;
    void load(activeClientId);
  }, [load, activeClientId, sessionClientId]);

  const replaceType = useCallback((type: TreeType) => {
    setTree((current) => (current ? withType(current, type) : current));
  }, []);

  /** Open a type: read its sections and fields, and how many records hold a value when that can be counted. */
  const openType = async (type: TreeType) => {
    setOpen((current) => new Set(current).add(type.domainCode));
    if (!tree) return;
    if (!type.fieldsLoaded) {
      const result = await graphqlQuery<{ clientCatalogType: TreeType | null }>(
        CLIENT_CATALOG_TYPE_QUERY,
        { clientId: tree.clientId, domainCode: type.domainCode },
        'network-only',
      );
      if (result.error || !result.data?.clientCatalogType) {
        setError(plain(result.error?.message, `The fields of ${type.catalogName} could not be read.`));
        return;
      }
      replaceType(result.data.clientCatalogType);
    }
    if (tree.sessionClient && !usage.has(type.domainCode)) {
      const counted = await graphqlQuery<{ clientCatalogSettings: { recordCount: number | null; fields: Array<{ attributeId: string; recordsWithValue: number | null }> } }>(
        CLIENT_FIELD_USAGE_QUERY,
        { domainCode: type.domainCode },
        'network-only',
      );
      const settings = counted.data?.clientCatalogSettings;
      if (settings && settings.fields.some((field) => field.recordsWithValue !== null)) {
        const byField = new Map<string, number>();
        for (const field of settings.fields) {
          if (field.recordsWithValue !== null) byField.set(field.attributeId, field.recordsWithValue);
        }
        setUsage((current) => new Map(current).set(type.domainCode, { recordCount: settings.recordCount, byField }));
      }
    }
  };

  const toggleOpen = (type: TreeType) => {
    if (open.has(type.domainCode)) {
      setOpen((current) => {
        const next = new Set(current);
        next.delete(type.domainCode);
        return next;
      });
    } else {
      void openType(type);
    }
  };

  /** Send one change and take the entity type as it now stands. */
  const change = async (mutation: string, key: string, variables: Record<string, unknown>): Promise<TreeType | null> => {
    if (!tree) return null;
    setSaving(true);
    setError(null);
    const result = await graphqlMutation<Record<string, TypeResult>>(mutation, { clientId: tree.clientId, ...variables });
    const answer = result.data?.[key];
    setSaving(false);
    if (result.error || !answer || !answer.success || !answer.type) {
      setError(plain(answer?.errors?.[0]?.message || result.error?.message, 'The change could not be saved.'));
      return null;
    }
    replaceType(answer.type);
    return answer.type;
  };

  const setFieldsOn = (type: TreeType, attributeIds: string[], on: boolean) => {
    if (attributeIds.length === 0) return Promise.resolve(null);
    return change(SET_CLIENT_FIELDS_HIDDEN_MUTATION, 'setClientFieldsHidden', { domainCode: type.domainCode, attributeIds, hidden: !on });
  };

  /**
   * The box of an entity type. Clearing it turns the whole type off. Ticking a
   * type that is off turns it on; ticking one that is on with some fields off
   * turns those fields back on.
   */
  const setTypeOn = async (type: TreeType, on: boolean) => {
    if (!tree) return;
    if (!on || type.hidden) {
      await change(SET_CLIENT_TYPE_HIDDEN_MUTATION, 'setClientTypeHidden', { domainCode: type.domainCode, hidden: !on });
      return;
    }
    let loaded = type;
    if (!type.fieldsLoaded) {
      const result = await graphqlQuery<{ clientCatalogType: TreeType | null }>(
        CLIENT_CATALOG_TYPE_QUERY,
        { clientId: tree.clientId, domainCode: type.domainCode },
        'network-only',
      );
      if (result.error || !result.data?.clientCatalogType) {
        setError(plain(result.error?.message, `The fields of ${type.catalogName} could not be read.`));
        return;
      }
      loaded = result.data.clientCatalogType;
      replaceType(loaded);
    }
    await setFieldsOn(loaded, fieldsToSet(loaded.fields, true), true);
  };

  /**
   * Switch one surface, tool, workflow or entity type on or off for a curated client.
   * A surface's page link goes with it. An entity type switched on is read again so its
   * box and badges follow.
   */
  const switchFeature = async (kind: FeatureKind, code: string, on: boolean) => {
    if (!tree) return;
    setSaving(true);
    setError(null);
    const items: Array<[FeatureKind, string]> = kind === 'surface' ? [[kind, code], ['tool', `/s/${code}`]] : [[kind, code]];
    for (const [itemKind, itemCode] of items) {
      const result = await graphqlMutation<{ setClientFeature: { success: boolean; errors: Array<{ message: string }> } }>(
        SET_CLIENT_FEATURE_MUTATION,
        { clientId: tree.clientId, kind: itemKind, code: itemCode, on },
      );
      if (result.error || !result.data?.setClientFeature?.success) {
        setError(plain(result.data?.setClientFeature?.errors?.[0]?.message || result.error?.message, 'The change could not be saved.'));
        break;
      }
    }
    await loadFeatures(tree.clientId);
    if (kind === 'domain') {
      const result = await graphqlQuery<{ clientCatalogType: TreeType | null }>(
        CLIENT_CATALOG_TYPE_QUERY,
        { clientId: tree.clientId, domainCode: code },
        'network-only',
      );
      if (result.data?.clientCatalogType) replaceType(result.data.clientCatalogType);
    }
    setSaving(false);
  };

  const saveName = async (type: TreeType, name: string) => {
    const saved = await change(SET_CLIENT_TYPE_NAME_MUTATION, 'setClientTypeName', { domainCode: type.domainCode, displayName: name.trim() });
    if (saved) setDrafts((current) => ({ ...current, [type.domainCode]: saved.displayName || '' }));
  };

  const addWord = async (type: TreeType) => {
    const label = (words[type.domainCode] || '').trim();
    if (!label) return;
    const saved = await change(ADD_CLIENT_TYPE_WORD_MUTATION, 'addClientTypeWord', { domainCode: type.domainCode, label });
    if (saved) setWords((current) => ({ ...current, [type.domainCode]: '' }));
  };

  const groups = useMemo(() => groupsOf(filterTypes(tree?.types || [], search)), [tree, search]);
  const who = tree?.clientName || 'this client';
  const readOnly = !tree?.canEdit;
  const canSwitch = !!features?.canEdit && !!features?.curated;
  const clientCode = clients.find((client) => client.id === activeClientId)?.clientCode ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <label className="block">
          <span className="block text-[12px] font-medium text-gray-600 mb-1">Client</span>
          <select
            className="border border-gray-300 rounded px-3 py-1.5 text-[13px] min-w-[240px]"
            value={activeClientId}
            disabled={Boolean(sessionClientId)}
            onChange={(event) => onSelectClient(event.target.value)}
          >
            {shownClients.map((client) => (
              <option key={client.id} value={client.id}>{client.clientName}</option>
            ))}
          </select>
          {sessionClientId && (
            <span className="block text-[12px] text-gray-500 mt-1">The client you are working in. Stop simulating to choose another.</span>
          )}
        </label>
        <label className="block">
          <span className="block text-[12px] font-medium text-gray-600 mb-1">Find a surface, tool or entity type</span>
          <input
            type="search"
            className="border border-gray-300 rounded px-3 py-1.5 text-[13px] min-w-[240px]"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>

      <p className="text-[13px] text-gray-600 max-w-3xl">
        A ticked box is on for {who}. Surfaces, tools and workflows come first, then entity types. Clear an entity
        type to turn the whole type off, or open it and clear a section or single fields. Turning something off only
        hides it from {who}&apos;s menus, lists, record pages and import targets: the records and values stay stored,
        and calculations and compliance still read them.
      </p>
      {features && !features.curated && (
        <div className="text-[13px] text-gray-600">
          {who} uses the full catalog, so every surface, tool and workflow is on. To turn some off, choose Curated
          experience for {who} under Client experience on the Clients tab.
        </div>
      )}
      {features?.curated && features.canEdit && (
        <div className="text-[13px] text-gray-600">
          {who} is curated: it has what its modules on the Clients tab give it. Any box here switches one item on or
          off apart from those modules, and the choice is kept when the modules are saved again.
        </div>
      )}

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded text-[13px] text-red-800" role="alert">{error}</div>
      )}
      {tree && readOnly && (
        <div className="text-[13px] text-gray-600">You can see {who}&apos;s catalog. Changing it needs permission to edit entities.</div>
      )}

      {loading ? (
        <div className="text-[13px] text-gray-500 py-8">Loading {clients.find((client) => client.id === activeClientId)?.clientName || 'the client'}&apos;s catalog&hellip;</div>
      ) : !tree ? (
        !error && <div className="text-[13px] text-gray-500 py-8">Choose a client.</div>
      ) : groups.length === 0 && !features ? (
        <div className="text-[13px] text-gray-500 py-8">No entity type matches.</div>
      ) : (
        <div className="border border-gray-200 rounded bg-white" role="tree" aria-label={`${who}'s surfaces, tools, workflows, entity types and fields`}>
          {features && (
            <ClientFeatureGroups
              features={features}
              clientCode={clientCode}
              who={who}
              search={search}
              saving={saving}
              onSwitch={(kind, code, on) => void switchFeature(kind, code, on)}
            />
          )}
          {groups.map((group) => (
            <div key={group.groupCode || 'other'} role="group" aria-label={group.groupName}>
              <div className="px-4 py-2 bg-gray-50 border-b border-gray-200 text-[12px] font-semibold text-gray-600">
                {group.groupName}
              </div>
              {group.types.map((type) => {
                const isOpen = open.has(type.domainCode);
                const state = type.inModules ? typeState(type) : 'off';
                const typeUsage = usage.get(type.domainCode) || null;
                const unused = isOpen && type.fieldsLoaded ? unusedFieldIds(type.fields, typeUsage?.byField || null) : [];
                const draft = drafts[type.domainCode] ?? (type.displayName || '');
                return (
                  <div key={type.domainCode} role="treeitem" aria-expanded={isOpen} aria-selected={false} className="border-b border-gray-100 last:border-b-0">
                    <div className="flex items-center gap-3 px-4 py-2" style={{ paddingLeft: `${16 + type.depth * 24}px` }}>
                      <button
                        type="button"
                        className="w-5 text-gray-500 text-[13px]"
                        aria-label={`${isOpen ? 'Close' : 'Open'} ${shownName(type)}`}
                        onClick={() => toggleOpen(type)}
                      >
                        {isOpen ? '\u25be' : '\u25b8'}
                      </button>
                      <TriCheck
                        state={state}
                        disabled={saving || (type.inModules ? readOnly : !canSwitch)}
                        label={`${shownName(type)} on for ${who}`}
                        onChange={(on) => void (type.inModules ? setTypeOn(type, on) : switchFeature('domain', type.domainCode, true))}
                      />
                      <button type="button" className="text-left min-w-0" onClick={() => toggleOpen(type)}>
                        <span className={`text-[13px] font-medium ${type.hidden ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{shownName(type)}</span>
                        {type.displayName && <span className="text-[12px] text-gray-500"> ({type.catalogName})</span>}
                        <span className="text-[12px] text-gray-500 font-mono"> {type.domainCode}</span>
                      </button>
                      <span className="text-[12px] text-gray-500">{typeSummary(type)}</span>
                      {type.hidden && <span className="text-[12px] text-gray-600 bg-gray-100 rounded px-2 py-0.5">Off</span>}
                      {type.clientOwned && <span className="text-[12px] text-blue-700 bg-blue-50 rounded px-2 py-0.5">{who}&apos;s own</span>}
                      {!type.inModules && <span className="text-[12px] text-amber-800 bg-amber-50 rounded px-2 py-0.5">{canSwitch ? "Not in this client's modules: tick to turn on" : "Not in this client's modules"}</span>}
                      {!type.catalogIsActive && <span className="text-[12px] text-gray-600 bg-gray-100 rounded px-2 py-0.5">Inactive in the catalog</span>}
                    </div>

                    {isOpen && (
                      <div className="pb-3" style={{ paddingLeft: `${52 + type.depth * 24}px`, paddingRight: '16px' }}>
                        <div className="flex flex-wrap items-center gap-2 py-2">
                          <label htmlFor={`type-name-${type.domainCode}`} className="text-[13px] text-gray-700">{who} calls it</label>
                          <input
                            id={`type-name-${type.domainCode}`}
                            type="text"
                            className="border border-gray-300 rounded px-2 py-1 text-[13px] min-w-[200px]"
                            value={draft}
                            maxLength={200}
                            placeholder={type.catalogName}
                            disabled={readOnly || saving}
                            onChange={(event) => setDrafts((current) => ({ ...current, [type.domainCode]: event.target.value }))}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void saveName(type, draft);
                            }}
                          />
                          <button
                            type="button"
                            className="btn"
                            disabled={readOnly || saving || draft.trim() === (type.displayName || '')}
                            onClick={() => void saveName(type, draft)}
                          >
                            Save name
                          </button>
                          {type.displayName && (
                            <button type="button" className="btn" disabled={readOnly || saving} onClick={() => void saveName(type, '')}>
                              Use the catalog name
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 py-1">
                          <span className="text-[13px] text-gray-700">Words that mean it</span>
                          <ul className="flex flex-wrap gap-2 list-none m-0 p-0" aria-label={`Words that mean ${shownName(type)}`}>
                            {matchedWords(type).map((word) => (
                              <li key={word.key} className="flex items-center gap-2 border border-gray-200 rounded bg-gray-50 px-2 py-0.5">
                                <span className="text-[13px]">{word.label}</span>
                                {WORD_NOTE[word.kind] && <span className="text-[12px] text-gray-500">{WORD_NOTE[word.kind]}</span>}
                                {word.kind === 'own' && word.id && (
                                  <button
                                    type="button"
                                    className="text-[12px] text-red-700 underline"
                                    aria-label={`Remove ${word.label}`}
                                    disabled={readOnly || saving}
                                    onClick={() => void change(REMOVE_CLIENT_TYPE_WORD_MUTATION, 'removeClientTypeWord', { domainCode: type.domainCode, aliasId: word.id })}
                                  >
                                    Remove
                                  </button>
                                )}
                              </li>
                            ))}
                          </ul>
                          <input
                            type="text"
                            className="border border-gray-300 rounded px-2 py-1 text-[13px] w-[180px]"
                            aria-label={`Add a word that means ${shownName(type)}`}
                            placeholder="Add a word"
                            value={words[type.domainCode] || ''}
                            maxLength={200}
                            disabled={readOnly || saving}
                            onChange={(event) => setWords((current) => ({ ...current, [type.domainCode]: event.target.value }))}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void addWord(type);
                            }}
                          />
                          <button type="button" className="btn" disabled={readOnly || saving || !(words[type.domainCode] || '').trim()} onClick={() => void addWord(type)}>
                            Add
                          </button>
                        </div>

                        {!type.fieldsLoaded ? (
                          <div className="text-[13px] text-gray-500 py-2">Loading fields&hellip;</div>
                        ) : type.fields.length === 0 ? (
                          <div className="text-[13px] text-gray-500 py-2">This entity type has no fields of its own.</div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-3 py-2">
                              {typeUsage ? (
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={readOnly || saving || unused.length === 0}
                                  onClick={() => void setFieldsOn(type, unused, false)}
                                >
                                  Turn off {unused.length} with no value
                                </button>
                              ) : (
                                <span className="text-[12px] text-gray-500">
                                  {tree.sessionClient
                                    ? 'Counting which fields hold values\u2026'
                                    : `To see which fields hold values, simulate ${who} and open this tab again.`}
                                </span>
                              )}
                            </div>
                            {sectionsOf(type).map((section) => {
                              const sectionKey = `${type.domainCode}::${section.sectionName}`;
                              const sectionOpen = !closedSections.has(sectionKey);
                              const sectionCheck = fieldsState(section.fields);
                              return (
                                <div key={sectionKey} role="group" aria-label={section.sectionName} className="border-t border-gray-100">
                                  <div className="flex items-center gap-3 py-1.5">
                                    <button
                                      type="button"
                                      className="w-5 text-gray-500 text-[13px]"
                                      aria-label={`${sectionOpen ? 'Close' : 'Open'} ${section.sectionName}`}
                                      aria-expanded={sectionOpen}
                                      onClick={() => setClosedSections((current) => {
                                        const next = new Set(current);
                                        if (next.has(sectionKey)) next.delete(sectionKey); else next.add(sectionKey);
                                        return next;
                                      })}
                                    >
                                      {sectionOpen ? '\u25be' : '\u25b8'}
                                    </button>
                                    <TriCheck
                                      state={sectionCheck}
                                      disabled={readOnly || saving || fieldsToSet(section.fields, nextOn(sectionCheck)).length === 0}
                                      label={`${section.sectionName} fields of ${shownName(type)} on for ${who}`}
                                      onChange={(on) => void setFieldsOn(type, fieldsToSet(section.fields, on), on)}
                                    />
                                    <span className="text-[13px] font-medium text-gray-800">{section.sectionName}</span>
                                    <span className="text-[12px] text-gray-500">
                                      {section.fields.filter(fieldOn).length} of {section.fields.length} on
                                    </span>
                                  </div>
                                  {sectionOpen && (
                                    <ul className="list-none m-0 p-0 pl-8">
                                      {section.fields.map((field: TreeField) => {
                                        const lock = fieldLock(field);
                                        return (
                                          <li key={field.attributeId} role="treeitem" aria-selected={false} className="flex items-center gap-3 py-1">
                                            <input
                                              type="checkbox"
                                              className="h-4 w-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                                              checked={fieldOn(field)}
                                              aria-label={`${shownName(field)} on for ${who}`}
                                              title={lock || undefined}
                                              disabled={readOnly || saving || Boolean(lock)}
                                              onChange={(event) => void setFieldsOn(type, [field.attributeId], event.target.checked)}
                                            />
                                            <span className={`text-[13px] ${fieldOn(field) ? 'text-gray-900' : 'text-gray-400 line-through'}`}>{shownName(field)}</span>
                                            <span className="text-[12px] text-gray-500 font-mono">{field.attributeCode}</span>
                                            {field.displayName && <span className="text-[12px] text-gray-500">Catalog name: {field.catalogName}</span>}
                                            {field.isDerived && <span className="text-[12px] text-gray-500">Calculated</span>}
                                            {lock && <span className="text-[12px] text-gray-500">{lock}</span>}
                                            {typeUsage && (
                                              <span className="ml-auto text-[12px] text-gray-600 tabular-nums">
                                                {usageLabel(typeUsage.byField.get(field.attributeId), typeUsage.recordCount)}
                                              </span>
                                            )}
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  )}
                                </div>
                              );
                            })}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
