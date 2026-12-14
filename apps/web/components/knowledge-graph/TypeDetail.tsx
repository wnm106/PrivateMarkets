'use client';

import Link from 'next/link';
import {
  linkShape,
  linkShapes,
  linkShapeSentence,
  longDate,
  pointLabel,
  relationshipSentence,
  type KgEdge,
  type KgNode,
  type KnowledgeGraph,
} from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { Derived } from '@/components/detail/DerivedValue';
import { domainHref } from '@/lib/domain-routes';
import { nodeColor, relationshipColor } from './palette';

/** A derivation both the right-click panel and a figure on the page can show. */
export interface PlainDerivation {
  title: string;
  value?: string;
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string }>;
  more?: number;
}

function n(value: number): string {
  return value.toLocaleString('en-US');
}

function sourceLabel(graph: KnowledgeGraph, code: string): string {
  return graph.sources.find((source) => source.code === code)?.name ?? code;
}

function typeName(graph: KnowledgeGraph, code: string): string {
  return graph.nodes.find((node) => node.id === code)?.name ?? code;
}

function cardinalityText(value: string): string {
  return value.replace(/_/g, ' ').toLowerCase();
}

/** How a relationship type's line ends read on the graph, worked out from its cardinality and any inverse type. */
function endsText(graph: KnowledgeGraph, edge: KgEdge): string {
  const shape = linkShape(linkShapes(graph.linkTypes), edge.code);
  const inverse = shape.inverse ? graph.linkTypes.find((type) => type.code === shape.inverse)?.name ?? shape.inverse : undefined;
  return linkShapeSentence(shape, typeName(graph, edge.parentId), typeName(graph, edge.childId), inverse);
}

/** How an entity type's sources were worked out, for a right-click on its node. */
export function typeNodeDerivation(graph: KnowledgeGraph, id: string): PlainDerivation {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node) return { title: 'Entity type', formula: 'This entity type is not in the graph.' };
  return {
    title: `${node.name}: sources`,
    value: `${n(node.valueCount)} sampled values`,
    formula: `Up to ten of the busiest ${node.name} records were read, and the winning value of each of their attributes counted by the source it came from, as of ${graph.asOfDate}. The type stands on the plane of the source that supplied most. Shares are indicative, not exact.`,
    rows: node.sources.length
      ? node.sources.map((use) => ({ label: sourceLabel(graph, use.sourceCode), sub: `rank ${graph.sources.find((source) => source.code === use.sourceCode)?.rank ?? 'none'}`, value: n(use.values) }))
      : [{ label: 'No source has supplied a value', value: '0' }],
  };
}

/** What a relationship type is and how many links it holds, for a right-click on its line. */
export function typeEdgeDerivation(graph: KnowledgeGraph, id: string, index: number): PlainDerivation {
  const edge = graph.edges.find((item) => item.id === id);
  if (!edge) return { title: 'Relationship type', formula: 'This relationship type is not in the graph.' };
  const type = graph.linkTypes.find((item) => item.code === edge.code);
  return {
    title: type?.name ?? edge.code,
    value: `${n(edge.counts?.[index] ?? 0)} links`,
    formula: `${relationshipSentence(type?.cardinality ?? '', typeName(graph, edge.parentId), typeName(graph, edge.childId))} A relationship type is live from the date its first link began to the date its last ends; the count is the individual links of that type live on the slider date, among those recorded by the Known date.`,
    rows: [
      { label: 'From', value: typeName(graph, edge.parentId) },
      { label: 'To', value: typeName(graph, edge.childId) },
      { label: 'First link began', value: longDate(edge.validFrom) },
      { label: 'Last link ends', value: longDate(edge.validTo) },
      { label: 'Links live at the As Of date', value: n(edge.links ?? 0) },
    ],
  };
}

interface NodeProps {
  graph: KnowledgeGraph;
  node: KgNode;
  index: number;
  previous: string;
  edges: KgEdge[];
  onClose: () => void;
  onJump: (id: string) => void;
  onPickEdge: (id: string) => void;
  onFly: () => void;
}

/** An entity type chosen on the graph: its sources, the relationship types it takes part in, and its dates. */
export function TypeNodeDetail({ graph, node, index, previous, edges, onClose, onJump, onPickEdge, onFly }: NodeProps) {
  const domain = graph.domains.find((item) => item.code === node.domainCode);
  const mine = edges.filter((edge) => edge.parentId === node.id || edge.childId === node.id);
  const total = Math.max(1, node.valueCount);
  return (
    <>
      <section className="kg-node-head">
        <h4>{node.name}</h4>
        <button type="button" className="btn btn-sm kg-close" onClick={onClose}>Close</button>
        <p className="kg-sub">
          <span className="kg-swatch" style={{ background: domain?.color ?? '#6b7280' }} />
          {domain?.groupName ?? 'Entity type'} · {node.code}
        </p>
        <div className="kg-actions">
          <button type="button" className="btn btn-sm" onClick={onFly}>Fly to</button>
          <button type="button" className="btn btn-sm" onClick={onClose} title="Show every entity type again">Clear selection</button>
          <Link className="btn btn-sm" href={domainHref(node.domainCode)}>Open {node.name} records</Link>
        </div>
        <dl className="kg-facts">
          <dt>Records</dt>
          <dd><Derived name="Records" how={() => ({ title: `${node.name}: records`, value: n(node.records ?? 0), formula: 'Records of this entity type across the client, the same count the sidebar shows beside the type.' })}>{n(node.records ?? 0)}</Derived></dd>
          <dt>Attributes</dt>
          <dd>
            <Derived name="Attributes" how={() => ({
              title: `${node.name}: attributes`, value: n(domain?.attributeCount ?? 0),
              formula: 'Attributes the catalogue defines for this entity type. Those marked time-varying change over time and would need a history table.',
              rows: [
                { label: 'Time-varying', value: n(domain?.timeVaryingCount ?? 0) },
                { label: 'Hold another record', value: n(domain?.referenceCount ?? 0) },
              ],
            })}>{n(domain?.attributeCount ?? 0)}</Derived>
          </dd>
        </dl>
      </section>

      <section>
        <h4>Sources behind its values</h4>
        {node.sources.length === 0 ? (
          <p className="kg-hint">No source supplied a value for the records sampled at the As Of date.</p>
        ) : (
          <>
            <p className="kg-lead">
              <Derived name="Sampled values" how={() => typeNodeDerivation(graph, node.id)}>{n(node.valueCount)} sampled values</Derived>
              {' '}from {node.sources.length} {node.sources.length === 1 ? 'source' : 'sources'}
            </p>
            <ul className="kg-bars">
              {node.sources.map((use) => (
                <li key={use.sourceCode}>
                  <span className="kg-bar-label">{sourceLabel(graph, use.sourceCode)}</span>
                  <span className="kg-bar"><i style={{ width: `${Math.max(4, (use.values / total) * 100)}%`, background: nodeColor(graph, { sources: [use] } as KgNode, 'source') }} /></span>
                  <Derived name={`${sourceLabel(graph, use.sourceCode)} share`} how={() => ({
                    title: `${sourceLabel(graph, use.sourceCode)}: share of ${node.name} values`,
                    value: `${Math.round((use.values / total) * 100)}%`,
                    formula: `Winning values this source supplied among the ${n(node.valueCount)} sampled for the type: ${n(use.values)}.`,
                  })}>{Math.round((use.values / total) * 100)}%</Derived>
                </li>
              ))}
            </ul>
            <p className="kg-hint">Read from the {n(Math.min(10, node.records ?? 10))} busiest records, so shares are indicative.</p>
          </>
        )}
      </section>

      <section>
        <h4>Relationship types on {longDate(graph.asOfDate)}</h4>
        {mine.length === 0 && <p className="kg-hint">No relationship type is live at the date on the slider.</p>}
        {mine.map((edge) => {
          const type = graph.linkTypes.find((item) => item.code === edge.code);
          const otherId = edge.parentId === node.id ? edge.childId : edge.parentId;
          return (
            <div key={edge.id} className="kg-group">
              <div className="kg-group-head">
                <span className="kg-swatch" style={{ background: relationshipColor(graph, edge.code) }} />
                <button type="button" className="kg-link" onClick={() => onPickEdge(edge.id)}>{type?.name ?? edge.code}</button>
                <span>
                  <Derived name={`${type?.name ?? edge.code} links`} how={() => typeEdgeDerivation(graph, edge.id, index)}>{n(edge.counts?.[index] ?? 0)}</Derived>
                </span>
              </div>
              <button type="button" className="kg-neighbour" onClick={() => onJump(otherId)}>
                <span className="kg-arrow">{edge.parentId === node.id ? '→' : '←'}</span>
                <span>{typeName(graph, otherId)}<small>{relationshipSentence(type?.cardinality ?? '', typeName(graph, edge.parentId), typeName(graph, edge.childId))}</small></span>
              </button>
            </div>
          );
        })}
      </section>

      <section>
        <h4>Time</h4>
        <dl className="kg-facts">
          <dt>First link began</dt>
          <dd><Derived name="First link began" how={() => ({ title: `${node.name}: first link`, value: longDate(node.since), formula: 'The earliest valid-from date among links of the relationship types this entity type takes part in. The Time view stands the type at this height.' })}>{longDate(node.since)}</Derived></dd>
          <dt>Links touching it</dt>
          <dd><Derived name="Links touching" how={() => ({ title: `${node.name}: links touching`, value: n(node.degree), formula: 'Individual links, across the client, of every relationship type that has this entity type at either end.' })}>{n(node.degree)}</Derived></dd>
          <dt>Since {pointLabel(previous, false)}</dt>
          <dd>{node.since > previous ? 'new' : 'not new'}</dd>
        </dl>
      </section>
    </>
  );
}

interface EdgeProps {
  graph: KnowledgeGraph;
  edge: KgEdge;
  index: number;
  points: readonly string[];
  onClose: () => void;
  onJump: (id: string) => void;
}

/** A relationship type chosen on the graph: what it says, its links and how they came on over time. */
export function TypeEdgeDetail({ graph, edge, index, points, onClose, onJump }: EdgeProps) {
  const type = graph.linkTypes.find((item) => item.code === edge.code);
  const counts = edge.counts ?? [];
  const peak = Math.max(1, ...counts);
  return (
    <section>
      <h4>{type?.name ?? edge.code}</h4>
      <button type="button" className="btn btn-sm kg-close" onClick={onClose}>Close</button>
      <p className="kg-lead">{relationshipSentence(type?.cardinality ?? '', typeName(graph, edge.parentId), typeName(graph, edge.childId))}</p>
      <dl className="kg-facts">
        <dt>From</dt><dd><button type="button" className="kg-link" onClick={() => onJump(edge.parentId)}>{typeName(graph, edge.parentId)}</button></dd>
        <dt>To</dt><dd><button type="button" className="kg-link" onClick={() => onJump(edge.childId)}>{typeName(graph, edge.childId)}</button></dd>
        <dt>Cardinality</dt><dd>{cardinalityText(type?.cardinality ?? 'unknown')}</dd>
        <dt>Ends</dt><dd>{endsText(graph, edge)}</dd>
        <dt>Links on this date</dt>
        <dd><Derived name="Links on this date" how={() => typeEdgeDerivation(graph, edge.id, index)}>{n(counts[index] ?? 0)}</Derived></dd>
        <dt>First link began</dt><dd>{longDate(edge.validFrom)}</dd>
        <dt>Last link ends</dt><dd>{longDate(edge.validTo)}</dd>
      </dl>
      <ul className="kg-bars">
        {points.map((point, i) => (
          <li key={point} className={i === index ? 'on' : undefined}>
            <span className="kg-bar-label">{pointLabel(point, i === points.length - 1)}</span>
            <span className="kg-bar"><i style={{ width: `${Math.max(counts[i] ? 4 : 0, ((counts[i] ?? 0) / peak) * 100)}%`, background: relationshipColor(graph, edge.code) }} /></span>
            <Derived name={`Links at ${longDate(point)}`} how={() => ({
              title: `${type?.name ?? edge.code}: links at ${longDate(point)}`, value: n(counts[i] ?? 0),
              formula: `Individual links of this relationship type whose valid dates include ${longDate(point)}, among those recorded by the Known date.`,
            })}>{n(counts[i] ?? 0)}</Derived>
          </li>
        ))}
      </ul>
      <p className="kg-hint">Links live at each stop of the slider. A relationship type is drawn from its first link to its last.</p>
    </section>
  );
}
