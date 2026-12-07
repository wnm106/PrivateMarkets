/**
 * Where a record sits: the chain of records above it, read from the catalog.
 *
 * Many record types are children of another (a covenant of a deal, a tranche of a
 * capital structure of a statement period of an issuer). Their names repeat across
 * parents ("Maximum net leverage" on every deal), so a list of them is unreadable
 * by name alone. The catalog already says which type each type sits under
 * (domain_types.parent_domain_code) and which relationship types join two types
 * (relationship_types), so the chain is worked out from data and never names a type.
 *
 * Links are read through the shared `links` and `loadEntities` helpers, so no new
 * direct read of the entity tables is added.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { links, loadEntities, type EntityRow, type Rel } from './fund-surface';
import { knowledgeInstant } from './temporal-attributes';

/** How many records up the chain is followed. Deeper chains stop at the third. */
export const CONTEXT_DEPTH = 3;
/** The most records one request works out, so a page cannot ask for every record. */
export const CONTEXT_LIMIT = 2000;

export interface ContextStep {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

export interface RecordContext {
  entityId: string;
  domainCode: string;
  /** The type this record's type sits under, or null for a top-level type. */
  parentDomainCode: string | null;
  /** The records above this one, outermost first. Empty when none is linked. */
  path: ContextStep[];
  /** Other records of the parent type this record is also linked to. */
  otherParents: number;
}

export interface RelationshipTypeRow {
  relationship_code: string;
  parent_domain_code: string | null;
  child_domain_code: string | null;
  is_active?: boolean | null;
}

/** One way to read the link from a record of `from` to a record of `to`. */
export interface LinkRead {
  code: string;
  /** The column that holds the record we start from. */
  column: 'parent_entity_id' | 'child_entity_id';
}

/**
 * The link reads that join a record of `from` to its parent of type `to`, in either
 * direction the relationship type was declared. A type that sits under itself is not
 * followed, so a chain cannot loop on one type.
 */
export function linkReads(types: readonly RelationshipTypeRow[], from: string, to: string): LinkRead[] {
  if (!from || !to || from === to) return [];
  const out: LinkRead[] = [];
  const seen = new Set<string>();
  for (const type of types) {
    if (type.is_active === false) continue;
    const parent = (type.parent_domain_code || '').toUpperCase();
    const child = (type.child_domain_code || '').toUpperCase();
    let column: LinkRead['column'] | null = null;
    if (parent === from && child === to) column = 'parent_entity_id';
    else if (child === from && parent === to) column = 'child_entity_id';
    if (!column) continue;
    const key = `${type.relationship_code}|${column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ code: type.relationship_code, column });
  }
  return out;
}

/** Pick one parent among several: the one named first, so the choice is stable. */
export function pickParent(candidates: readonly EntityRow[]): { parent: EntityRow | null; others: number } {
  if (candidates.length === 0) return { parent: null, others: 0 };
  const sorted = [...candidates].sort((a, b) => (a.entity_name || '').localeCompare(b.entity_name || '') || a.id.localeCompare(b.id));
  return { parent: sorted[0], others: sorted.length - 1 };
}

/** The parent chain as one line: "Issuer › Period". */
export function contextLabel(path: readonly ContextStep[]): string {
  return path.map((step) => step.entityName).join(' › ');
}

const step = (row: EntityRow): ContextStep => ({
  id: row.id,
  entityCode: row.entity_code,
  entityName: row.entity_name,
  domainCode: String(row.domain_code || ''),
});

export interface ContextReader {
  domainParents(): Promise<Map<string, string | null>>;
  relationshipTypes(): Promise<RelationshipTypeRow[]>;
  entities(ids: string[]): Promise<EntityRow[]>;
  links(read: LinkRead, ids: string[]): Promise<Rel[]>;
}

/** The parent chain of each record, worked out level by level. */
export async function workOutContexts(reader: ContextReader, entityIds: readonly string[]): Promise<RecordContext[]> {
  const wanted = [...new Set(entityIds.filter(Boolean))].slice(0, CONTEXT_LIMIT);
  if (!wanted.length) return [];
  const [parents, types, own] = await Promise.all([reader.domainParents(), reader.relationshipTypes(), reader.entities(wanted)]);
  const rows = new Map<string, EntityRow>();
  for (const row of own) rows.set(row.id, row);

  const out = new Map<string, RecordContext>();
  // Where each record's chain has reached: the record whose parent is read next.
  let frontier = new Map<string, EntityRow>();
  for (const id of wanted) {
    const row = rows.get(id);
    if (!row) continue;
    const domain = String(row.domain_code || '').toUpperCase();
    out.set(id, { entityId: id, domainCode: domain, parentDomainCode: parents.get(domain) ?? null, path: [], otherParents: 0 });
    if (parents.get(domain)) frontier.set(id, row);
  }

  for (let depth = 0; depth < CONTEXT_DEPTH && frontier.size > 0; depth += 1) {
    // Group the records whose parent is read next by the pair of types to join.
    const byPair = new Map<string, { from: string; to: string; ids: Set<string> }>();
    for (const row of frontier.values()) {
      const from = String(row.domain_code || '').toUpperCase();
      const to = parents.get(from);
      if (!to) continue;
      const key = `${from}>${to}`;
      const group = byPair.get(key) ?? { from, to, ids: new Set<string>() };
      group.ids.add(row.id);
      byPair.set(key, group);
    }
    // Every linked record of the parent type, for each record read.
    const linked = new Map<string, Set<string>>();
    const reads: Promise<void>[] = [];
    for (const group of byPair.values()) {
      for (const read of linkReads(types, group.from, group.to)) {
        reads.push(reader.links(read, [...group.ids]).then((found) => {
          for (const rel of found) {
            const self = read.column === 'parent_entity_id' ? rel.parent_entity_id : rel.child_entity_id;
            const other = read.column === 'parent_entity_id' ? rel.child_entity_id : rel.parent_entity_id;
            const set = linked.get(self) ?? new Set<string>();
            set.add(other);
            linked.set(self, set);
          }
        }));
      }
    }
    await Promise.all(reads);
    const unknown = [...new Set([...linked.values()].flatMap((set) => [...set]))].filter((id) => !rows.has(id));
    for (const row of unknown.length ? await reader.entities(unknown) : []) rows.set(row.id, row);

    const next = new Map<string, EntityRow>();
    for (const [startId, at] of frontier) {
      const context = out.get(startId);
      if (!context) continue;
      const wantedType = parents.get(String(at.domain_code || '').toUpperCase());
      const candidates = [...(linked.get(at.id) ?? [])]
        .map((id) => rows.get(id))
        .filter((row): row is EntityRow => Boolean(row) && String(row!.domain_code || '').toUpperCase() === wantedType);
      const { parent, others } = pickParent(candidates);
      if (!parent) continue;
      // Stop at a record already on the chain, so linked data with a cycle cannot loop.
      if (parent.id === startId || context.path.some((item) => item.id === parent.id)) continue;
      context.path.unshift(step(parent));
      if (depth === 0) context.otherParents = others;
      if (parents.get(String(parent.domain_code || '').toUpperCase())) next.set(startId, parent);
    }
    frontier = next;
  }
  return wanted.map((id) => out.get(id)).filter((context): context is RecordContext => Boolean(context));
}

/** The reader over the caller's own client, so row security applies as on every read. */
export function supabaseContextReader(supabase: SupabaseClient, asOf: string, knowledge: string): ContextReader {
  const known = knowledgeInstant(knowledge);
  return {
    async domainParents() {
      const { data, error } = await supabase.from('domain_types').select('domain_code, parent_domain_code');
      if (error) throw new Error(error.message);
      const map = new Map<string, string | null>();
      for (const row of (data || []) as Array<{ domain_code: string; parent_domain_code: string | null }>) {
        map.set(String(row.domain_code).toUpperCase(), row.parent_domain_code ? String(row.parent_domain_code).toUpperCase() : null);
      }
      return map;
    },
    async relationshipTypes() {
      const { data, error } = await supabase.from('relationship_types').select('relationship_code, parent_domain_code, child_domain_code, is_active');
      if (error) throw new Error(error.message);
      return (data || []) as RelationshipTypeRow[];
    },
    entities: (ids) => loadEntities(supabase, ids),
    links: (read, ids) => links(supabase, read.code, read.column, ids, asOf, known),
  };
}
