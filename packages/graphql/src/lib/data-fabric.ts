import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEdges } from '../resolvers/entity-resolution';
import { knowledgeCutoff } from './on-read-values';
import { knowledgeInstant, loadWinningValues, type WinningValueRow } from './temporal-attributes';
import {
  OPEN_DATE,
  pickNeighbourhood,
  timePoints,
  type KgAttribute,
  type KgDomain,
  type KgEdge,
  type KgLinkType,
  type KgNode,
  type KgSource,
  type DataFabric,
} from './data-fabric-model';

/**
 * Reads a client's entity model as one graph, for the data fabric pop-out.
 *
 * Everything is read as the caller, so the person's client, role, restricted attributes and
 * view scope decide what is in it. Links come from the graph's own link reader (loadEdges, the
 * one entityGraph uses) and values from the shared winning-value reader, so this adds no read
 * of its own to the entity tables (docs/PROVISIONAL_RECORDS.md). Links are read for the whole
 * client and cut to a connected neighbourhood around the busiest records, or the focus record;
 * that neighbourhood's winning values then say which source each came from. Both of the
 * person's dates apply: the As Of date to valid time, the Knowledge date to the time each row
 * was recorded.
 */

export interface DataFabricArgs {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
  focusEntityId?: string | null;
  maxNodes?: number | null;
}

const NODE_LIMIT = 200;

function dateOnly(value: string | null | undefined): string {
  return String(value ?? '').slice(0, 10);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

function fail(error: { message?: string } | null, what: string): void {
  if (error) throw new Error(`Could not read ${what}: ${error.message ?? 'unknown error'}`);
}

/** The most attributes of one type sent to the screen; the rest are only counted. */
const ATTRIBUTES_LISTED = 24;

/** A type's attributes: the busiest listed, and every one counted. */
function attributeSummary(all: KgAttribute[]): Pick<KgDomain, 'attributes' | 'attributeCount' | 'timeVaryingCount' | 'referenceCount'> {
  const ranked = [...all].sort((a, b) => b.values - a.values || a.name.localeCompare(b.name));
  return {
    attributes: ranked.slice(0, ATTRIBUTES_LISTED),
    attributeCount: all.length,
    timeVaryingCount: all.filter((attribute) => attribute.timeVarying).length,
    referenceCount: all.filter((attribute) => !attribute.timeVarying && attribute.refDomain).length,
  };
}

export async function loadDataFabric(supabase: SupabaseClient, args: DataFabricArgs = {}): Promise<DataFabric> {
  const asOf = dateOnly(args.asOfDate) || new Date().toISOString().slice(0, 10);
  const cutoff = knowledgeCutoff(args.knowledgeDate);
  const windowStart = timePoints(asOf)[0];
  const budget = Math.max(10, Math.min(NODE_LIMIT, Math.floor(args.maxNodes ?? 120)));

  // Links valid on the As Of date or any time since the first stop of the slider, as recorded by the Knowledge date.
  const { edges: links, truncated } = await loadEdges(supabase, { asOf, from: windowStart, known: knowledgeInstant(args.knowledgeDate) });
  const linked = new Set<string>();
  for (const link of links) {
    linked.add(link.parentEntityId);
    linked.add(link.childEntityId);
  }
  // Around one record, only that record and the records it links to: its own relationships, nothing else.
  // With no record, a connected neighbourhood of the busiest ones.
  const focus = args.focusEntityId || null;
  let ids: string[];
  let degree: Map<string, number>;
  if (focus) {
    degree = new Map();
    const around = new Set<string>();
    for (const link of links) {
      degree.set(link.parentEntityId, (degree.get(link.parentEntityId) ?? 0) + 1);
      degree.set(link.childEntityId, (degree.get(link.childEntityId) ?? 0) + 1);
      if (link.parentEntityId === focus && link.childEntityId !== focus) around.add(link.childEntityId);
      else if (link.childEntityId === focus && link.parentEntityId !== focus) around.add(link.parentEntityId);
    }
    const room = Math.max(10, Math.min(NODE_LIMIT, Math.floor(args.maxNodes ?? NODE_LIMIT))) - 1;
    const nearest = [...around].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b)).slice(0, room);
    ids = linked.has(focus) ? [focus, ...nearest] : [];
  } else {
    ({ ids, degree } = pickNeighbourhood(
      links.map((link) => ({ parentId: link.parentEntityId, childId: link.childEntityId })),
      { budget },
    ));
  }
  const chosen = new Set(ids);

  // How early each chosen record's first link begins.
  const since = new Map<string, string>();
  for (const link of links) {
    for (const id of [link.parentEntityId, link.childEntityId]) {
      if (!chosen.has(id)) continue;
      const held = since.get(id);
      if (!held || (link.validFrom ?? '') < held) since.set(id, link.validFrom ?? asOf);
    }
  }

  // The records themselves. A record the caller cannot read is left out, and so are its links.
  const masters = new Map<string, { code: string; name: string; domain: string }>();
  for (const part of chunks(ids, 100)) {
    const { data, error } = await supabase.from('entity_master').select('entity_id, entity_code, entity_name, domain_code').in('entity_id', part);
    fail(error, 'records');
    for (const row of data ?? []) masters.set(row.entity_id, { code: row.entity_code, name: row.entity_name, domain: row.domain_code });
  }
  const readableIds = ids.filter((id) => masters.has(id));

  // Their record types, groups and attributes.
  const codes = [...new Set([...masters.values()].map((master) => master.domain).filter(Boolean))];
  const [types, attributes] = codes.length
    ? await Promise.all([
      supabase.from('domain_types').select('domain_code, domain_name, group_id, parent_domain_code').in('domain_code', codes),
      supabase.from('attribute_register').select('id, attribute_code, attribute_name, data_type, is_time_varying, reference_domain_code, domain_code').in('domain_code', codes),
    ])
    : [{ data: [], error: null }, { data: [], error: null }];
  fail(types.error, 'record types');
  fail(attributes.error, 'attributes');
  const domainRows = (types.data ?? []) as any[];
  const attributeRows = (attributes.data ?? []) as any[];
  const groupIds = [...new Set(domainRows.map((row) => row.group_id).filter(Boolean))];
  const groupRows: any[] = [];
  if (groupIds.length) {
    const { data, error } = await supabase.from('domain_groups').select('id, group_name, color').in('id', groupIds);
    fail(error, 'record groups');
    groupRows.push(...(data ?? []));
  }

  // The winning value of every attribute of each record, a record type at a time, and the source each came from.
  const idsByDomain = new Map<string, string[]>();
  for (const id of readableIds) {
    const domain = masters.get(id)!.domain;
    idsByDomain.set(domain, [...(idsByDomain.get(domain) ?? []), id]);
  }
  const values: WinningValueRow[] = [];
  await Promise.all([...idsByDomain].map(async ([domain, entityIds]) => {
    const attributeIds = attributeRows.filter((row) => row.domain_code === domain).map((row) => row.id as string);
    values.push(...(await loadWinningValues(supabase as never, entityIds, attributeIds, asOf, args.knowledgeDate)));
  }));

  const sourceIds = [...new Set(values.map((value) => value.source_id).filter((id): id is string => Boolean(id)))];
  const sourceRows: any[] = [];
  for (const part of chunks(sourceIds, 100)) {
    const { data, error } = await supabase.schema('entity_instances').from('source_registry').select('id, source_code, source_name, source_type, precedence_rank').in('id', part);
    fail(error, 'sources');
    sourceRows.push(...(data ?? []));
  }
  const sourceById = new Map<string, any>(sourceRows.map((row) => [row.id, row]));

  const perNode = new Map<string, Map<string, number>>();
  const perSource = new Map<string, { values: number; entities: Set<string> }>();
  const perAttribute = new Map<string, number>();
  let valuesRead = 0;
  for (const value of values) {
    const source = value.source_id ? sourceById.get(value.source_id) : null;
    if (!source) continue;
    valuesRead += 1;
    const held = perNode.get(value.entity_id) ?? new Map<string, number>();
    held.set(source.source_code, (held.get(source.source_code) ?? 0) + 1);
    perNode.set(value.entity_id, held);
    const total = perSource.get(source.source_code) ?? { values: 0, entities: new Set<string>() };
    total.values += 1;
    total.entities.add(value.entity_id);
    perSource.set(source.source_code, total);
    perAttribute.set(value.attribute_id, (perAttribute.get(value.attribute_id) ?? 0) + 1);
  }

  const nodes: KgNode[] = readableIds.map((id) => {
    const master = masters.get(id)!;
    const used = [...(perNode.get(id) ?? [])].map(([sourceCode, count]) => ({ sourceCode, values: count })).sort((a, b) => b.values - a.values);
    return {
      id,
      code: master.code,
      name: master.name || master.code,
      domainCode: master.domain,
      since: dateOnly(since.get(id)) || asOf,
      degree: degree.get(id) ?? 0,
      valueCount: used.reduce((sum, use) => sum + use.values, 0),
      sources: used,
    };
  }).sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name));
  const nodeIds = new Set(nodes.map((node) => node.id));

  const edges: KgEdge[] = links
    .filter((link) => nodeIds.has(link.parentEntityId) && nodeIds.has(link.childEntityId))
    // Around a record, only the links that touch it, not those among the records it links to.
    .filter((link) => !focus || link.parentEntityId === focus || link.childEntityId === focus)
    .map((link) => ({
      id: link.id,
      parentId: link.parentEntityId,
      childId: link.childEntityId,
      code: link.relationshipCode,
      validFrom: link.validFrom ?? asOf,
      validTo: link.validTo || OPEN_DATE,
      knownFrom: link.knownFrom ?? '',
      knownTo: link.knownTo ?? '',
    }));

  const groupById = new Map<string, any>(groupRows.map((group) => [group.id, group]));
  const attributesByDomain = new Map<string, KgAttribute[]>();
  for (const row of attributeRows) {
    const list = attributesByDomain.get(row.domain_code) ?? [];
    list.push({
      code: row.attribute_code,
      name: row.attribute_name,
      dataType: row.data_type,
      timeVarying: Boolean(row.is_time_varying),
      refDomain: row.reference_domain_code ?? null,
      values: perAttribute.get(row.id) ?? 0,
    });
    attributesByDomain.set(row.domain_code, list);
  }
  const shownPerDomain = new Map<string, number>();
  for (const node of nodes) shownPerDomain.set(node.domainCode, (shownPerDomain.get(node.domainCode) ?? 0) + 1);
  const domains: KgDomain[] = domainRows
    .map((row): KgDomain => {
      const group = row.group_id ? groupById.get(row.group_id) : null;
      return {
        code: row.domain_code,
        name: row.domain_name,
        groupName: group?.group_name ?? 'Other',
        parentDomainCode: row.parent_domain_code ?? null,
        color: group?.color ?? '#6b7280',
        entities: shownPerDomain.get(row.domain_code) ?? 0,
        ...attributeSummary(attributesByDomain.get(row.domain_code) ?? []),
      };
    })
    .sort((a, b) => b.entities - a.entities || a.name.localeCompare(b.name));

  // The relationship types: as declared, else the record types the links themselves join.
  const edgeCodes = [...new Set(edges.map((edge) => edge.code))];
  const typeRows: any[] = [];
  if (edgeCodes.length) {
    const { data, error } = await supabase
      .from('relationship_types')
      .select('relationship_code, relationship_name, parent_domain_code, child_domain_code, cardinality')
      .in('relationship_code', edgeCodes);
    fail(error, 'relationship types');
    typeRows.push(...(data ?? []));
  }
  const domainOf = new Map(nodes.map((node) => [node.id, node.domainCode]));
  const observed = new Map<string, Map<string, number>>();
  const linkCount = new Map<string, number>();
  for (const edge of edges) {
    linkCount.set(edge.code, (linkCount.get(edge.code) ?? 0) + 1);
    const pair = `${domainOf.get(edge.parentId) ?? ''}>${domainOf.get(edge.childId) ?? ''}`;
    const held = observed.get(edge.code) ?? new Map<string, number>();
    held.set(pair, (held.get(pair) ?? 0) + 1);
    observed.set(edge.code, held);
  }
  const declared = new Map<string, any>(typeRows.map((row) => [row.relationship_code, row]));
  const linkTypes: KgLinkType[] = edgeCodes.map((code) => {
    const row = declared.get(code);
    const best = [...(observed.get(code) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0].split('>') ?? ['', ''];
    return {
      code,
      name: row?.relationship_name ?? code,
      parentDomain: row?.parent_domain_code ?? (best[0] || null),
      childDomain: row?.child_domain_code ?? (best[1] || null),
      cardinality: row?.cardinality ?? 'MANY_TO_MANY',
      declared: Boolean(row?.parent_domain_code && row?.child_domain_code),
      links: linkCount.get(code) ?? 0,
    };
  }).sort((a, b) => b.links - a.links || a.code.localeCompare(b.code));

  const sources: KgSource[] = [...perSource]
    .map(([code, total]) => {
      const row = sourceRows.find((item) => item.source_code === code);
      return { code, name: row?.source_name ?? code, type: row?.source_type ?? '', rank: row?.precedence_rank ?? null, values: total.values, entities: total.entities.size };
    })
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || b.values - a.values);

  return {
    level: 'records',
    asOfDate: asOf,
    knowledgeDate: cutoff ? cutoff.slice(0, 10) : null,
    focusId: args.focusEntityId && nodeIds.has(args.focusEntityId) ? args.focusEntityId : null,
    nodes,
    edges,
    sources,
    domains,
    linkTypes,
    totals: { linksRead: links.length, entitiesLinked: linked.size, truncated, valuesRead, sampledRecords: 0 },
  };
}

/** Records read per entity type to see which sources supply it. */
const SAMPLE_PER_TYPE = 10;
/** Links read per undeclared relationship type to see which entity types it joins. */
const SAMPLE_PER_UNDECLARED = 20;

/**
 * The client's entity model as a graph of entity types: a node is an entity type and a line a
 * relationship type between two of them. Every link the client has is read once (loadEdges) and
 * counted per relationship type, so each type is placed by the data: the date its first link
 * began, the links live at each stop of the slider, and (from a sample of its busiest records,
 * read through the shared winning-value reader) the source behind most of its values.
 * Record counts per type are the sidebar's own (domain_record_counts).
 */
export async function loadEntityTypeGraph(
  supabase: SupabaseClient,
  args: Pick<DataFabricArgs, 'asOfDate' | 'knowledgeDate'> = {},
): Promise<DataFabric> {
  const asOf = dateOnly(args.asOfDate) || new Date().toISOString().slice(0, 10);
  const cutoff = knowledgeCutoff(args.knowledgeDate);
  const points = timePoints(asOf);
  const { edges: links, truncated } = await loadEdges(supabase, { asOf, from: points[0], known: knowledgeInstant(args.knowledgeDate) });

  // Each relationship type's links: how many, when the first began, when the last ends, how many live at each stop.
  interface Tally { all: number; since: string; until: string; counts: number[]; ids: Array<[string, string]> }
  const tallies = new Map<string, Tally>();
  const linked = new Set<string>();
  for (const link of links) {
    linked.add(link.parentEntityId);
    linked.add(link.childEntityId);
    const from = link.validFrom ?? asOf;
    const to = link.validTo || OPEN_DATE;
    const held = tallies.get(link.relationshipCode) ?? { all: 0, since: from, until: to, counts: points.map(() => 0), ids: [] };
    held.all += 1;
    if (from < held.since) held.since = from;
    if (to > held.until) held.until = to;
    points.forEach((point, index) => { if (from <= point && to >= point) held.counts[index] += 1; });
    held.ids.push([link.parentEntityId, link.childEntityId]);
    tallies.set(link.relationshipCode, held);
  }
  const codes = [...tallies.keys()];

  const typeRows: any[] = [];
  for (const part of chunks(codes, 100)) {
    const { data, error } = await supabase
      .from('relationship_types')
      .select('relationship_code, relationship_name, parent_domain_code, child_domain_code, cardinality')
      .in('relationship_code', part);
    fail(error, 'relationship types');
    typeRows.push(...(data ?? []));
  }
  const declared = new Map<string, any>(typeRows.map((row) => [row.relationship_code, row]));

  // A type that names no record types joins whichever types a sample of its links join.
  const open = codes.filter((code) => !(declared.get(code)?.parent_domain_code && declared.get(code)?.child_domain_code));
  const sampleIds = [...new Set(open.flatMap((code) => tallies.get(code)!.ids.slice(0, SAMPLE_PER_UNDECLARED).flat()))];
  const domainOfRecord = new Map<string, string>();
  for (const part of chunks(sampleIds, 100)) {
    const { data, error } = await supabase.from('entity_master').select('entity_id, domain_code').in('entity_id', part);
    fail(error, 'records');
    for (const row of data ?? []) domainOfRecord.set(row.entity_id, row.domain_code);
  }
  const ends = new Map<string, { parent: string; child: string; declared: boolean }>();
  for (const code of codes) {
    const row = declared.get(code);
    if (row?.parent_domain_code && row?.child_domain_code) {
      ends.set(code, { parent: row.parent_domain_code, child: row.child_domain_code, declared: true });
      continue;
    }
    const seen = new Map<string, number>();
    for (const [parent, child] of tallies.get(code)!.ids.slice(0, SAMPLE_PER_UNDECLARED)) {
      const p = row?.parent_domain_code ?? domainOfRecord.get(parent);
      const c = row?.child_domain_code ?? domainOfRecord.get(child);
      if (p && c) seen.set(`${p}>${c}`, (seen.get(`${p}>${c}`) ?? 0) + 1);
    }
    const best = [...seen].sort((a, b) => b[1] - a[1])[0]?.[0].split('>');
    if (best) ends.set(code, { parent: best[0], child: best[1], declared: false });
  }
  const resolved = codes.filter((code) => ends.has(code));
  const domainCodes = [...new Set(resolved.flatMap((code) => [ends.get(code)!.parent, ends.get(code)!.child]))];

  // The entity types: names, groups, record counts and attributes.
  const [types, attributes, counted] = domainCodes.length
    ? await Promise.all([
      supabase.from('domain_types').select('domain_code, domain_name, group_id, parent_domain_code').in('domain_code', domainCodes),
      supabase.from('attribute_register').select('id, attribute_code, attribute_name, data_type, is_time_varying, reference_domain_code, domain_code').in('domain_code', domainCodes),
      supabase.rpc('domain_record_counts'),
    ])
    : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  fail(types.error, 'record types');
  fail(attributes.error, 'attributes');
  fail(counted.error, 'record counts');
  const domainRows = new Map<string, any>(((types.data ?? []) as any[]).map((row) => [row.domain_code, row]));
  const attributeRows = (attributes.data ?? []) as any[];
  const recordCount = new Map<string, number>(((counted.data ?? []) as any[]).map((row) => [row.domain_code, row.total_count ?? 0]));
  const groupIds = [...new Set([...domainRows.values()].map((row) => row.group_id).filter(Boolean))];
  const groupRows: any[] = [];
  if (groupIds.length) {
    const { data, error } = await supabase.from('domain_groups').select('id, group_name, color').in('id', groupIds);
    fail(error, 'record groups');
    groupRows.push(...(data ?? []));
  }
  const groupById = new Map<string, any>(groupRows.map((group) => [group.id, group]));

  // A sample of each type's busiest records: the ends of the links whose type names the record type.
  const busiest = new Map<string, Map<string, number>>();
  const bump = (domain: string, id: string) => {
    const held = busiest.get(domain) ?? new Map<string, number>();
    held.set(id, (held.get(id) ?? 0) + 1);
    busiest.set(domain, held);
  };
  for (const code of resolved) {
    const end = ends.get(code)!;
    for (const [parent, child] of tallies.get(code)!.ids) {
      bump(end.parent, parent);
      bump(end.child, child);
    }
  }
  const sampled = new Map<string, string[]>();
  for (const domain of domainCodes) {
    sampled.set(domain, [...(busiest.get(domain) ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, SAMPLE_PER_TYPE).map(([id]) => id));
  }
  const values: Array<WinningValueRow & { domain: string }> = [];
  await Promise.all([...sampled].map(async ([domain, entityIds]) => {
    const attributeIds = attributeRows.filter((row) => row.domain_code === domain).map((row) => row.id as string);
    for (const row of await loadWinningValues(supabase as never, entityIds, attributeIds, asOf, args.knowledgeDate)) values.push({ ...row, domain });
  }));
  const sourceIds = [...new Set(values.map((value) => value.source_id).filter((id): id is string => Boolean(id)))];
  const sourceRows: any[] = [];
  for (const part of chunks(sourceIds, 100)) {
    const { data, error } = await supabase.schema('entity_instances').from('source_registry').select('id, source_code, source_name, source_type, precedence_rank').in('id', part);
    fail(error, 'sources');
    sourceRows.push(...(data ?? []));
  }
  const sourceById = new Map<string, any>(sourceRows.map((row) => [row.id, row]));

  const perType = new Map<string, Map<string, number>>();
  const perSource = new Map<string, { values: number; types: Set<string> }>();
  const perAttribute = new Map<string, number>();
  let valuesRead = 0;
  for (const value of values) {
    const source = value.source_id ? sourceById.get(value.source_id) : null;
    if (!source) continue;
    valuesRead += 1;
    const held = perType.get(value.domain) ?? new Map<string, number>();
    held.set(source.source_code, (held.get(source.source_code) ?? 0) + 1);
    perType.set(value.domain, held);
    const total = perSource.get(source.source_code) ?? { values: 0, types: new Set<string>() };
    total.values += 1;
    total.types.add(value.domain);
    perSource.set(source.source_code, total);
    perAttribute.set(value.attribute_id, (perAttribute.get(value.attribute_id) ?? 0) + 1);
  }

  // Where each type begins and how many links touch it.
  const touching = new Map<string, { since: string; links: number }>();
  for (const code of resolved) {
    const end = ends.get(code)!;
    const tally = tallies.get(code)!;
    for (const domain of new Set([end.parent, end.child])) {
      const held = touching.get(domain) ?? { since: tally.since, links: 0 };
      held.links += tally.all;
      if (tally.since < held.since) held.since = tally.since;
      touching.set(domain, held);
    }
  }

  const attributesByDomain = new Map<string, KgAttribute[]>();
  for (const row of attributeRows) {
    const list = attributesByDomain.get(row.domain_code) ?? [];
    list.push({
      code: row.attribute_code,
      name: row.attribute_name,
      dataType: row.data_type,
      timeVarying: Boolean(row.is_time_varying),
      refDomain: row.reference_domain_code ?? null,
      values: perAttribute.get(row.id) ?? 0,
    });
    attributesByDomain.set(row.domain_code, list);
  }
  const domains: KgDomain[] = domainCodes.map((code): KgDomain => {
    const row = domainRows.get(code);
    const group = row?.group_id ? groupById.get(row.group_id) : null;
    return {
      code,
      name: row?.domain_name ?? code,
      groupName: group?.group_name ?? 'Other',
      parentDomainCode: row?.parent_domain_code ?? null,
      color: group?.color ?? '#6b7280',
      entities: recordCount.get(code) ?? 0,
      ...attributeSummary(attributesByDomain.get(code) ?? []),
    };
  }).sort((a, b) => b.entities - a.entities || a.name.localeCompare(b.name));

  const nodes: KgNode[] = domains.map((domain) => {
    const used = [...(perType.get(domain.code) ?? [])].map(([sourceCode, n]) => ({ sourceCode, values: n })).sort((a, b) => b.values - a.values);
    return {
      id: domain.code,
      code: domain.code,
      name: domain.name,
      domainCode: domain.code,
      since: dateOnly(touching.get(domain.code)?.since) || asOf,
      degree: touching.get(domain.code)?.links ?? 0,
      valueCount: used.reduce((sum, use) => sum + use.values, 0),
      sources: used,
      records: domain.entities,
    };
  }).sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name));

  const last = points.length - 1;
  const edges: KgEdge[] = resolved.map((code) => {
    const tally = tallies.get(code)!;
    const end = ends.get(code)!;
    return {
      id: code,
      parentId: end.parent,
      childId: end.child,
      code,
      validFrom: tally.since,
      validTo: tally.until,
      knownFrom: '',
      knownTo: '',
      links: tally.counts[last],
      counts: tally.counts,
    };
  });
  const linkTypes: KgLinkType[] = resolved.map((code) => {
    const row = declared.get(code);
    const end = ends.get(code)!;
    return {
      code,
      name: row?.relationship_name ?? code,
      parentDomain: end.parent,
      childDomain: end.child,
      cardinality: row?.cardinality ?? 'MANY_TO_MANY',
      declared: end.declared,
      links: tallies.get(code)!.counts[last],
    };
  }).sort((a, b) => b.links - a.links || a.code.localeCompare(b.code));

  const sources: KgSource[] = [...perSource]
    .map(([code, total]) => {
      const row = sourceRows.find((item) => item.source_code === code);
      return { code, name: row?.source_name ?? code, type: row?.source_type ?? '', rank: row?.precedence_rank ?? null, values: total.values, entities: total.types.size };
    })
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || b.values - a.values);

  return {
    level: 'types',
    asOfDate: asOf,
    knowledgeDate: cutoff ? cutoff.slice(0, 10) : null,
    focusId: null,
    nodes,
    edges,
    sources,
    domains,
    linkTypes,
    totals: {
      linksRead: links.length,
      entitiesLinked: linked.size,
      truncated,
      valuesRead,
      sampledRecords: [...sampled.values()].reduce((sum, ids) => sum + ids.length, 0),
    },
  };
}
