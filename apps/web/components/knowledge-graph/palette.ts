import type { KgNode, KnowledgeGraph } from '@tapestrai/graphql/src/lib/knowledge-graph-model';

export type ColorBy = 'group' | 'type' | 'source';
export type SizeBy = 'links' | 'values' | 'clientLinks' | 'records';
export type ViewMode = 'network' | 'strata' | 'timeline';

/** Twelve hues that stay apart on a white ground. Types and sources past twelve share them in turn. */
const HUES = [
  '#2563eb', '#059669', '#d97706', '#7c3aed', '#dc2626', '#0891b2',
  '#db2777', '#65a30d', '#4f46e5', '#ea580c', '#0d9488', '#9333ea',
];

/** Relationship types take a hue in the order the graph lists them (most links first). */
export function relationshipColor(graph: KnowledgeGraph, code: string): string {
  const at = graph.linkTypes.findIndex((type) => type.code === code);
  return HUES[(at < 0 ? graph.linkTypes.length : at) % HUES.length];
}

/** Shapes follow the record type's group, so a group reads at a glance whatever the hue shows. */
export function groupIndex(graph: KnowledgeGraph, domainCode: string): number {
  const groups = [...new Set(graph.domains.map((domain) => domain.groupName))];
  const domain = graph.domains.find((item) => item.code === domainCode);
  return Math.max(0, groups.indexOf(domain?.groupName ?? ''));
}

export function nodeColor(graph: KnowledgeGraph, node: KgNode, colorBy: ColorBy): string {
  if (colorBy === 'type') {
    const at = graph.domains.findIndex((domain) => domain.code === node.domainCode);
    return HUES[Math.max(0, at) % HUES.length];
  }
  if (colorBy === 'source') {
    const top = node.sources[0]?.sourceCode;
    if (!top) return '#94a3b8';
    const at = graph.sources.findIndex((source) => source.code === top);
    return HUES[Math.max(0, at) % HUES.length];
  }
  return graph.domains.find((domain) => domain.code === node.domainCode)?.color ?? '#6b7280';
}

export interface LegendEntry {
  key: string;
  label: string;
  color: string;
}

/** What each colour means under the current choice, for the records in the graph. */
export function legendFor(graph: KnowledgeGraph, colorBy: ColorBy): LegendEntry[] {
  const used = new Set(graph.nodes.map((node) => node.domainCode));
  if (colorBy === 'source') {
    const sources: LegendEntry[] = graph.sources.map((source) => ({
      key: source.code,
      label: source.name,
      color: nodeColor(graph, { sources: [{ sourceCode: source.code, values: 1 }] } as KgNode, 'source'),
    }));
    return graph.nodes.some((node) => node.sources.length === 0)
      ? [...sources, { key: '', label: 'No source values', color: '#94a3b8' }]
      : sources;
  }
  const domains = graph.domains.filter((domain) => used.has(domain.code));
  if (colorBy === 'type') {
    return domains.map((domain) => ({ key: domain.code, label: domain.name, color: nodeColor(graph, { domainCode: domain.code } as KgNode, 'type') }));
  }
  const seen = new Map<string, LegendEntry>();
  for (const domain of domains) if (!seen.has(domain.groupName)) seen.set(domain.groupName, { key: domain.groupName, label: domain.groupName, color: domain.color });
  return [...seen.values()];
}

export const SHAPE_NAMES = ['Sphere', 'Cube', 'Octahedron', 'Dodecahedron', 'Cylinder'];

/** A colour as three.js takes it. A value that is not #rrggbb falls back to slate. */
export function hex(color: string): number {
  return /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : 0x64748b;
}
