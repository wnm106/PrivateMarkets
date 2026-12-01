'use client';

/**
 * The Fields list. "In this report" lists what the template's formulas can name: its
 * queries' fields, named formulas, parameters and the run's own values. "From the
 * entity tree" walks the relationship graph from the template's entity type (Fund >
 * Positions > Security > Issuer), so a field no query reads yet can be dragged in; the
 * designer adds it to the query with that path, or a new one (report-engine/edit.ts).
 * Drag a field onto the page, a formula or a list, or click it to put it in the input
 * last edited.
 */
import { useEffect, useMemo, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { ATTRIBUTE_REGISTER_QUERY, RELATIONSHIP_TYPES_QUERY, type AttributeRow, type FieldChoice, type RelationshipTypeRow, type TreeHop } from '@/lib/report-builder';
import { useDesigner, type DragPayload } from './context';
import { DragChip } from './inputs';

let relationships: Promise<RelationshipTypeRow[]> | null = null;
const attributes = new Map<string, Promise<AttributeRow[]>>();

function loadRelationships(): Promise<RelationshipTypeRow[]> {
  relationships ??= graphqlQuery<{ relationshipTypes: RelationshipTypeRow[] }>(RELATIONSHIP_TYPES_QUERY, {}).then((r) => (r.data?.relationshipTypes ?? []).filter((t) => t.isActive));
  return relationships;
}
function loadAttributes(domain: string): Promise<AttributeRow[]> {
  let p = attributes.get(domain);
  if (!p) {
    p = graphqlQuery<{ attributeRegister: AttributeRow[] }>(ATTRIBUTE_REGISTER_QUERY, { domainCode: domain }).then((r) => (r.data?.attributeRegister ?? []).filter((a) => a.domainCode === domain || !a.domainCode));
    attributes.set(domain, p);
  }
  return p;
}

const words = (code: string) => {
  const s = code.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** The hops from an entity type: to parents (UP) where it is the child, to children (DOWN) where it is the parent. */
function hopsFrom(domain: string, rels: RelationshipTypeRow[], came?: TreeHop): TreeHop[] {
  const out: TreeHop[] = [];
  for (const r of rels) {
    if (came && r.relationshipCode === came.relationshipCode) continue;
    if (r.childDomainCode === domain && r.parentDomainCode) out.push({ direction: 'UP', relationshipCode: r.relationshipCode, domainCode: r.parentDomainCode, label: r.relationshipName || words(r.parentDomainCode) });
    if (r.parentDomainCode === domain && r.childDomainCode) out.push({ direction: 'DOWN', relationshipCode: r.relationshipCode, domainCode: r.childDomainCode, label: r.relationshipName || words(r.childDomainCode) });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

function useClickInsert() {
  const api = useDesigner();
  const [said, setSaid] = useState<string | null>(null);
  const click = (payload: DragPayload) => {
    if (api.readOnly) return;
    if (!api.target) {
      setSaid('Click into a formula or a text first, or drag the field where it goes.');
      return;
    }
    const target = api.target;
    api.withField(payload, target.insert);
    setSaid(`Put into ${target.label}.`);
  };
  return { click, said };
}

function TreeNode({ domain, hops, depth, rels, filter, click }: { domain: string; hops: TreeHop[]; depth: number; rels: RelationshipTypeRow[]; filter: string; click: (p: DragPayload) => void }) {
  const [open, setOpen] = useState(depth === 0);
  const [attrs, setAttrs] = useState<AttributeRow[] | null>(null);
  useEffect(() => {
    if (open && !attrs) void loadAttributes(domain).then(setAttrs);
  }, [open, attrs, domain]);
  const next = useMemo(() => (depth < 3 ? hopsFrom(domain, rels, hops[hops.length - 1]) : []), [domain, rels, hops, depth]);
  const label = hops.length ? hops[hops.length - 1].label : `The ${words(domain).toLowerCase()} itself`;
  const shown = (attrs ?? []).filter((a) => !filter || `${a.attributeName} ${a.attributeCode}`.toLowerCase().includes(filter));
  const base: Array<{ attributeCode: string; attributeName: string; dataType: string }> = [
    { attributeCode: 'entity_name', attributeName: 'Name', dataType: 'TEXT' },
    { attributeCode: 'entity_code', attributeName: 'Code', dataType: 'TEXT' },
  ];
  return (
    <li>
      <button type="button" className="rd-tree-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {label}
        <small>{words(domain)}</small>
      </button>
      {open ? (
        <ul>
          {attrs === null ? <li className="rd-hint">Loading fields…</li> : null}
          {[...base.filter((a) => !filter || a.attributeName.toLowerCase().includes(filter)), ...shown].map((a) => {
            const payload: DragPayload = { type: 'tree', hops, attribute: { code: a.attributeCode, label: a.attributeName, dataType: a.dataType } };
            return (
              <li key={a.attributeCode}>
                <DragChip payload={payload} title={`${a.attributeCode} (${a.dataType.toLowerCase()})`} onClick={() => click(payload)}>
                  {a.attributeName}
                </DragChip>
              </li>
            );
          })}
          {next.map((h) => (
            <TreeNode key={`${h.direction}|${h.relationshipCode}`} domain={h.domainCode} hops={[...hops, h]} depth={depth + 1} rels={rels} filter={filter} click={click} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function FieldsPanel() {
  const api = useDesigner();
  const { click, said } = useClickInsert();
  const [filter, setFilter] = useState('');
  const [rels, setRels] = useState<RelationshipTypeRow[] | null>(null);
  const [view, setView] = useState<'report' | 'tree'>('report');
  useEffect(() => {
    if (view === 'tree' && !rels) void loadRelationships().then(setRels);
  }, [view, rels]);
  const f = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const m = new Map<string, FieldChoice[]>();
    for (const c of api.choices) if (!f || `${c.label} ${c.ref}`.toLowerCase().includes(f)) m.set(c.group, [...(m.get(c.group) ?? []), c]);
    return [...m.entries()];
  }, [api.choices, f]);

  return (
    <div className="rd-fields">
      <div className="rd-seg" role="tablist" aria-label="Where fields come from">
        <button type="button" role="tab" aria-selected={view === 'report'} onClick={() => setView('report')}>
          In this report
        </button>
        <button type="button" role="tab" aria-selected={view === 'tree'} onClick={() => setView('tree')}>
          From the entity tree
        </button>
      </div>
      <input className="rd-search" value={filter} placeholder="Find a field" aria-label="Find a field" onChange={(e) => setFilter(e.target.value)} />
      <p className="rd-hint">{said ?? (api.target ? `Click a field to put it into ${api.target.label}, or drag it.` : 'Drag a field onto the page, a formula or a list.')}</p>
      {view === 'report' ? (
        groups.map(([g, items]) => (
          <div key={g} className="rd-field-group">
            <div className="rd-group">{g}</div>
            <div className="rd-chips">
              {items.map((c) => (
                <DragChip key={c.ref} payload={{ type: 'field', choice: c }} title={c.ref} onClick={() => click({ type: 'field', choice: c })}>
                  {c.label}
                </DragChip>
              ))}
            </div>
          </div>
        ))
      ) : rels === null ? (
        <p className="rd-hint">Loading the entity tree…</p>
      ) : (
        <ul className="rd-tree">
          <TreeNode domain={api.subjectDomain} hops={[]} depth={0} rels={rels} filter={f} click={click} />
        </ul>
      )}
    </div>
  );
}
