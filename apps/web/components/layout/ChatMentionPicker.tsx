'use client';

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { entityTypeName } from '@/lib/entity-groups';
import { sessionCatalogClient } from '@/components/admin/ClientFieldName';
import { MENTION_KIND_LABEL, type ChatMention } from '@/lib/chat-mentions';

/**
 * The list that opens over the assistant's message box when the person types @.
 * Entities and attributes are grouped under their entity type, each type with a
 * header; the client's people follow under People. Only entity types that are
 * searchable (Enabled for Search) are listed, for records and for fields alike, the
 * same types the search box at the top finds. The message box keeps the caret:
 * it passes the arrow keys, Enter, Tab and Escape here through `handleKey`.
 */

const SEARCH_ENTITIES = `
  query MentionEntities($query: String!, $limit: Int) {
    searchEntities(query: $query, limit: $limit) {
      id
      entityName
      domainCode
      domainName
      depth
      match
    }
  }
`;

const SEARCH_ATTRIBUTES = `
  query MentionAttributes($query: String!, $limit: Int) {
    searchAttributes(query: $query, limit: $limit, searchableOnly: true) {
      attributes { attributeCode attributeName dataType domainCode matchedAlias }
      entityTypes { domainCode domainName }
    }
  }
`;

const CLIENT_PEOPLE = `
  query MentionPeople($clientId: ID!) {
    clientUsers(clientId: $clientId) {
      userId
      isActive
      profile { email displayName isActive }
    }
  }
`;

interface EntityHit { id: string; entityName: string; domainCode: string; domainName: string; depth: number; match: string }
interface AttributeHit { attributeCode: string; attributeName: string | null; dataType: string | null; domainCode: string | null; matchedAlias: string | null }
interface Person { userId: string; isActive: boolean; profile: { email: string | null; displayName: string | null; isActive: boolean } | null }

const MIN_SEARCH = 2;
const PER_TYPE = 6;
const PEOPLE_SHOWN = 6;

/** People are read once per page load: the list is short and changes rarely. */
let peopleOnce: Promise<ChatMention[]> | null = null;
function loadPeople(): Promise<ChatMention[]> {
  if (peopleOnce) return peopleOnce;
  peopleOnce = sessionCatalogClient()
    .then(async (client) => {
      if (!client?.clientId) return [];
      const result = await graphqlQuery<{ clientUsers: Person[] }>(CLIENT_PEOPLE, { clientId: client.clientId }, 'network-only');
      return (result.data?.clientUsers || [])
        .filter((person) => person.isActive && person.profile?.isActive !== false)
        .map((person) => ({
          kind: 'user' as const,
          id: person.userId,
          label: (person.profile?.displayName || person.profile?.email || 'Someone').trim(),
          // A person with no name is listed by email once, not twice.
          detail: person.profile?.displayName ? person.profile?.email || null : null,
        }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    })
    .catch(() => []);
  // A failed read is tried again next time the list opens.
  void peopleOnce.then((list) => { if (!list.length) peopleOnce = null; });
  return peopleOnce;
}

type Row =
  | { kind: 'header'; key: string; label: string }
  | { kind: 'option'; key: string; mention: ChatMention; index: number };

export interface MentionPickerHandle {
  /** True when the key was used by the list, so the box should not act on it. */
  handleKey: (event: React.KeyboardEvent) => boolean;
}

interface Props {
  query: string;
  onPick: (mention: ChatMention) => void;
  onClose: () => void;
  /** Picks already in the message, shown as picked. */
  picked: ChatMention[];
}

export const ChatMentionPicker = forwardRef<MentionPickerHandle, Props>(function ChatMentionPicker(
  { query, onPick, onClose, picked },
  ref,
) {
  const trimmed = query.trim();
  const [entities, setEntities] = useState<EntityHit[]>([]);
  const [attributes, setAttributes] = useState<AttributeHit[]>([]);
  const [typeNames, setTypeNames] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<ChatMention[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    let live = true;
    void loadPeople().then((list) => { if (live) setPeople(list); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const requestId = ++requestRef.current;
    setActive(0);
    if (trimmed.length < MIN_SEARCH) {
      setEntities([]);
      setAttributes([]);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const [found, fields] = await Promise.all([
        graphqlQuery<{ searchEntities: EntityHit[] }>(SEARCH_ENTITIES, { query: trimmed, limit: 40 }, 'network-only', controller.signal),
        graphqlQuery<{ searchAttributes: { attributes: AttributeHit[]; entityTypes: Array<{ domainCode: string; domainName: string | null }> } }>(
          SEARCH_ATTRIBUTES, { query: trimmed, limit: 30 }, 'network-only', controller.signal,
        ),
      ]);
      if (controller.signal.aborted || requestId !== requestRef.current) return;
      if ((found.error || !found.data) && (fields.error || !fields.data)) {
        setStatus('error');
        return;
      }
      setEntities(found.data?.searchEntities || []);
      setAttributes(fields.data?.searchAttributes?.attributes || []);
      const names: Record<string, string> = {};
      for (const type of fields.data?.searchAttributes?.entityTypes || []) if (type.domainName) names[type.domainCode] = type.domainName;
      for (const hit of found.data?.searchEntities || []) if (hit.domainName) names[hit.domainCode] = hit.domainName;
      setTypeNames(names);
      setStatus('ready');
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  const rows = useMemo<Row[]>(() => {
    const groups = new Map<string, { code: string; entities: ChatMention[]; attributes: ChatMention[] }>();
    const group = (code: string) => {
      let entry = groups.get(code);
      if (!entry) {
        entry = { code, entities: [], attributes: [] };
        groups.set(code, entry);
      }
      return entry;
    };
    const seenEntity = new Set<string>();
    for (const hit of entities) {
      // A record found through a related one is listed once, under its own type.
      const id = hit.id.toLowerCase();
      if (seenEntity.has(id)) continue;
      seenEntity.add(id);
      group(hit.domainCode || '').entities.push({
        kind: 'entity',
        id: hit.id,
        label: hit.entityName,
        domainCode: hit.domainCode,
        domainName: entityTypeName(hit.domainCode || '', typeNames[hit.domainCode] || hit.domainName),
      });
    }
    const seenField = new Set<string>();
    for (const hit of attributes) {
      const key = `${hit.domainCode || ''}:${hit.attributeCode}`;
      if (seenField.has(key)) continue;
      seenField.add(key);
      const code = hit.domainCode || '';
      group(code).attributes.push({
        kind: 'attribute',
        id: hit.attributeCode,
        label: hit.attributeName || hit.attributeCode,
        domainCode: hit.domainCode,
        domainName: code ? entityTypeName(code, typeNames[code]) : null,
        detail: [hit.dataType ? hit.dataType.toLowerCase() : '', hit.matchedAlias ? `also called ${hit.matchedAlias}` : ''].filter(Boolean).join(', ') || null,
      });
    }
    const ordered = [...groups.values()].sort((a, b) => {
      if (!a.code !== !b.code) return a.code ? -1 : 1;
      return entityTypeName(a.code, typeNames[a.code]).localeCompare(entityTypeName(b.code, typeNames[b.code]));
    });

    const out: Row[] = [];
    let index = 0;
    const push = (mention: ChatMention) => {
      out.push({ kind: 'option', key: `${mention.kind}:${mention.domainCode || ''}:${mention.id}`, mention, index });
      index += 1;
    };
    for (const entry of ordered) {
      out.push({ kind: 'header', key: `type:${entry.code}`, label: entry.code ? entityTypeName(entry.code, typeNames[entry.code]) : 'Any entity type' });
      entry.entities.slice(0, PER_TYPE).forEach(push);
      entry.attributes.slice(0, PER_TYPE).forEach(push);
    }
    const needle = trimmed.toLowerCase();
    const matchingPeople = people
      .filter((person) => !needle || person.label.toLowerCase().includes(needle) || (person.detail || '').toLowerCase().includes(needle))
      .slice(0, PEOPLE_SHOWN);
    if (matchingPeople.length) {
      out.push({ kind: 'header', key: 'people', label: 'People' });
      matchingPeople.forEach(push);
    }
    return out;
  }, [entities, attributes, people, typeNames, trimmed]);

  const options = useMemo(() => rows.flatMap((row) => (row.kind === 'option' ? [row] : [])), [rows]);

  // "@Acme and its NAV" with nothing matching: the person has moved on to plain words.
  useEffect(() => {
    if (status === 'ready' && !options.length && /\s/.test(query)) onClose();
  }, [status, options.length, query, onClose]);
  const current = options[Math.min(active, Math.max(options.length - 1, 0))];

  useEffect(() => {
    if (!current) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-mention-index="${current.index}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  useImperativeHandle(ref, () => ({
    handleKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return true;
      }
      if (!options.length) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((value) => (Math.min(value, options.length - 1) + step + options.length) % options.length);
        return true;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        if (!current) return false;
        event.preventDefault();
        onPick(current.mention);
        return true;
      }
      return false;
    },
  }), [options, current, onPick, onClose]);

  const isPicked = (mention: ChatMention) => picked.some((p) => p.kind === mention.kind && p.id === mention.id);
  const note = status === 'loading' && !options.length
    ? 'Searching…'
    : status === 'error'
      ? 'Search failed. Keep typing to try again.'
      : trimmed.length < MIN_SEARCH
        ? 'Type two letters or more to find entities and attributes.'
        : status === 'ready' && !options.length
          ? 'Nothing matches.'
          : null;

  return (
    <div className="chat-mention-menu" role="listbox" aria-label="Entities, attributes and people" ref={listRef}>
      {rows.map((row) => {
        if (row.kind === 'header') return <div key={row.key} className="chat-mention-group" role="presentation">{row.label}</div>;
        const { mention } = row;
        const selected = row.index === current?.index;
        return (
          <button
            key={row.key}
            type="button"
            role="option"
            aria-selected={selected}
            data-mention-index={row.index}
            className={`chat-mention-option${selected ? ' is-active' : ''}`}
            onMouseEnter={() => setActive(row.index)}
            // Keep the caret in the message box.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(mention)}
          >
            <span className={`chat-mention-kind is-${mention.kind}`}>{MENTION_KIND_LABEL[mention.kind]}</span>
            <span className="chat-mention-copy">
              <span className="chat-mention-name">{mention.label}</span>
              <span className="chat-mention-meta">
                {mention.kind === 'attribute' ? [mention.id, mention.detail].filter(Boolean).join(' · ') : mention.detail || ''}
              </span>
            </span>
            {isPicked(mention) && <span className="chat-mention-picked">Added</span>}
          </button>
        );
      })}
      {note && <div className="chat-mention-note">{note}</div>}
    </div>
  );
});
