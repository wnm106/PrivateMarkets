'use client';

import { useMemo, useState } from 'react';
import {
  longDate,
  schemaModel,
  type KnowledgeGraph,
  type SchemaModel,
  type SchemaTable,
  type TableKind,
} from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { Derived, type Derivation, type DerivationRow } from '@/components/detail/DerivedValue';
import { ErdDiagram, type ErdSelection } from './ErdDiagram';

const KIND_LABEL: Record<TableKind, string> = {
  entity: 'Record type',
  history: 'History',
  bridge: 'Bridge',
  values: 'Values',
};

function n(value: number): string {
  return value.toLocaleString('en-US');
}

const BUSIEST = 'busiest';
const EVERYTHING = 'all';
const BUSIEST_COUNT = 16;

/** The model cut to the entity types the diagram is asked to show, with the relationships between them. */
function diagramFor(model: SchemaModel, scope: string, chosen: string | null): { model: SchemaModel; entityCount: number; lineCount: number } {
  const entities = model.tables.filter((table) => table.kind === 'entity');
  const touches = new Map<string, number>(entities.map((table) => [table.name, 0]));
  for (const link of model.links) {
    touches.set(link.parentTable, (touches.get(link.parentTable) ?? 0) + 1);
    if (link.childTable !== link.parentTable) touches.set(link.childTable, (touches.get(link.childTable) ?? 0) + 1);
  }
  let keep: Set<string>;
  if (chosen && entities.some((table) => table.name === chosen)) {
    // A chosen entity type hides every unrelated one, and every relationship that is not its own, until it is cleared.
    keep = new Set([chosen]);
    for (const link of model.links) {
      if (link.parentTable === chosen) keep.add(link.childTable);
      if (link.childTable === chosen) keep.add(link.parentTable);
    }
    const links = model.links.filter((link) => link.parentTable === chosen || link.childTable === chosen);
    const drawn = entities.filter((table) => keep.has(table.name));
    return {
      model: { ...model, tables: [...drawn, ...model.tables.filter((table) => table.kind === 'history' && keep.has(table.name.replace(/_history$/, '')))], links },
      entityCount: drawn.length,
      lineCount: links.length,
    };
  }
  if (scope === EVERYTHING) {
    keep = new Set(entities.map((table) => table.name));
  } else if (scope.startsWith('group:')) {
    const group = scope.slice(6);
    keep = new Set(entities.filter((table) => (table.groupName ?? 'Other') === group).map((table) => table.name));
    for (const link of model.links) {
      if (keep.has(link.parentTable)) keep.add(link.childTable);
      if (keep.has(link.childTable)) keep.add(link.parentTable);
    }
  } else {
    keep = new Set(
      [...entities]
        .sort((a, b) => (touches.get(b.name) ?? 0) - (touches.get(a.name) ?? 0) || (b.rows ?? 0) - (a.rows ?? 0) || a.name.localeCompare(b.name))
        .slice(0, BUSIEST_COUNT)
        .map((table) => table.name),
    );
  }
  const drawn = entities.filter((table) => keep.has(table.name));
  const links = model.links.filter((link) => keep.has(link.parentTable) && keep.has(link.childTable));
  return {
    model: { ...model, tables: [...drawn, ...model.tables.filter((table) => table.kind === 'history' && keep.has(table.name.replace(/_history$/, '')))], links },
    entityCount: drawn.length,
    lineCount: links.length,
  };
}

/**
 * The client's entity model as the tables a two-dimensional design would use. Everything here is
 * drawn from the same entity-type graph load as the Knowledge graph tab, through schemaModel, so
 * the two never disagree: the diagram, the table cards, the relationship list and the SQL.
 */
export function SchemaTab({ graph, at }: { graph: KnowledgeGraph; at: string }) {
  const model = useMemo(() => schemaModel(graph, at), [graph, at]);
  const [selection, setSelection] = useState<ErdSelection>(null);
  const [scope, setScopeState] = useState<string>(BUSIEST);
  /** The entity type chosen on the diagram: only it and what it relates to are drawn until it is cleared. */
  const [chosen, setChosen] = useState<string | null>(null);
  const setScope = (next: string) => {
    setScopeState(next);
    setSelection(null);
    setChosen(null);
  };
  const choose = (next: ErdSelection) => {
    setSelection(next);
    // Choosing a table filters to it; choosing a relationship leaves the filter as it is; choosing nothing clears it.
    if (!next) setChosen(null);
    else if (next.kind === 'table') setChosen(next.id);
  };
  const clearChoice = () => {
    setSelection(null);
    setChosen(null);
  };
  const f = model.figures;
  const entityTables = model.tables.filter((table) => table.kind === 'entity');
  const historyTables = model.tables.filter((table) => table.kind === 'history');
  const bridgeTables = model.tables.filter((table) => table.kind === 'bridge');
  const fkLinks = model.links.filter((link) => link.shape === 'foreign key');
  const tableRows = (tables: SchemaTable[]): DerivationRow[] => tables.slice(0, 10).map((table) => ({ label: table.name, sub: table.summary, value: `${table.columns.length + table.moreColumns} columns` }));

  const figures: Array<{ key: string; label: string; value: number; how: () => Derivation }> = [
    {
      key: 'entity', label: 'Record tables', value: f.entityTables,
      how: () => ({ title: 'Record tables', value: String(f.entityTables), formula: 'One table per entity type the client\'s relationships join: each record is a row and each attribute a column.', rows: tableRows(entityTables), more: Math.max(0, entityTables.length - 10) }),
    },
    {
      key: 'bridge', label: 'Bridge tables', value: f.bridgeTables,
      how: () => ({ title: 'Bridge tables', value: String(f.bridgeTables), formula: 'A relationship that can be many to many, or that names no record types, cannot be one column on a table: it needs a table of its own, one row per link, carrying its dates.', rows: tableRows(bridgeTables), more: Math.max(0, bridgeTables.length - 10) }),
    },
    {
      key: 'fk', label: 'Foreign keys', value: f.foreignKeys,
      how: () => ({
        title: 'Foreign keys', value: String(f.foreignKeys),
        formula: 'Columns that point at another table: one for each relationship stored as a foreign key, one for each attribute that holds another record, a pair on each bridge and history table, and three on the values table.',
        rows: [
          { label: 'Relationships stored as a foreign key', value: String(fkLinks.length) },
          { label: 'Attributes that hold another record', value: String(graph.domains.reduce((count, domain) => count + domain.referenceCount, 0)) },
          { label: 'Ends of bridge tables', sub: `${bridgeTables.length} bridge tables`, value: String(bridgeTables.length * 2) },
          { label: 'History tables back to their record', value: String(historyTables.length) },
          { label: 'Values table', value: '3' },
        ],
      }),
    },
    {
      key: 'history', label: 'History tables', value: f.historyTables,
      how: () => ({ title: 'History tables', value: String(f.historyTables), formula: 'An entity type whose attributes change over time needs a second table with one row per change, since the main table holds one value per column. Attributes marked as time-varying in the catalogue are counted.', rows: tableRows(historyTables), more: Math.max(0, historyTables.length - 10) }),
    },
    {
      key: 'perSource', label: 'Columns if each source kept its own', value: f.perSourceColumns,
      how: () => ({
        title: 'Columns if each source kept its own', value: n(f.perSourceColumns),
        formula: 'A wide table keeps one value per attribute. To keep what each source said, each attribute would need a column for each source: attributes times sources.',
        rows: [{ label: 'Attributes across these entity types', value: n(f.attributes) }, { label: 'Sources behind the sampled records', value: String(f.sources) }],
      }),
    },
    {
      key: 'columns', label: 'Columns in all', value: f.columns,
      how: () => ({ title: 'Columns in all', value: n(f.columns), formula: 'Every column of every table drawn here, including those a card lists as "more".', rows: [...model.tables].sort((a, b) => b.columns.length + b.moreColumns - a.columns.length - a.moreColumns).slice(0, 10).map((table) => ({ label: table.name, value: String(table.columns.length + table.moreColumns) })) }),
    },
  ];

  // A client has dozens of entity types, too many to read in one diagram: it opens on the busiest, and a group or all can be chosen.
  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const table of entityTables) counts.set(table.groupName ?? 'Other', (counts.get(table.groupName ?? 'Other') ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [entityTables]);
  const diagram = useMemo(() => diagramFor(model, scope, chosen), [model, scope, chosen]);
  const chosenTable = chosen ? entityTables.find((table) => table.name === chosen) ?? null : null;

  const selectedTable = selection?.kind === 'table' ? entityTables.find((table) => table.name === selection.id) ?? null : null;
  const selectedLine = selection?.kind === 'line' ? model.links.find((link) => link.code === selection.id) ?? null : null;
  const touching = selectedTable ? model.links.filter((link) => link.parentTable === selectedTable.name || link.childTable === selectedTable.name) : [];

  return (
    <div className="kg-schema">
      <div className="kg-figures" role="group" aria-label="What the table design needs">
        {figures.map((figure) => (
          <div key={figure.key} className="kg-figure">
            <strong><Derived name={figure.label} how={figure.how}>{n(figure.value)}</Derived></strong>
            <span>{figure.label}</span>
          </div>
        ))}
        <p className="kg-note">
          A typical two-dimensional design drawn from this client&rsquo;s own entity types, attributes and relationship types. These are not tables the database holds; the database keeps one graph.
        </p>
      </div>

      <section className="kg-block">
        <h4>Entity relationship diagram</h4>
        <div className="kg-erd-bar">
          {chosenTable ? (
            <span className="kg-pill">
              {chosenTable.title} and the {Math.max(0, diagram.entityCount - 1)} entity types it relates to
              <button type="button" onClick={clearChoice}>Clear selection</button>
            </span>
          ) : (
            <label className="kg-field kg-inline">Show
              <select value={scope} onChange={(event) => setScope(event.target.value)}>
                <option value={BUSIEST}>The {Math.min(BUSIEST_COUNT, entityTables.length)} busiest entity types</option>
                {groups.map(([group, count]) => <option key={group} value={`group:${group}`}>{group} and what it links to ({count} types)</option>)}
                <option value={EVERYTHING}>All {entityTables.length} entity types</option>
              </select>
            </label>
          )}
          <span className="kg-hint">
            <Derived name="Entity types drawn" how={() => ({
              title: 'Entity types drawn', value: String(diagram.entityCount),
              formula: chosenTable
                ? `The chosen entity type and each entity type it has a relationship with. Everything unrelated is hidden until the selection is cleared.`
                : scope === BUSIEST ? `The ${BUSIEST_COUNT} entity types with the most relationships, then the most records.` : scope === EVERYTHING ? 'Every entity type the client\'s relationships join.' : 'The group\'s entity types, and the entity types they have a relationship with.',
            })}>{diagram.entityCount}</Derived>
            {' '}of {entityTables.length} entity types, <Derived name="Relationship types drawn" how={() => ({ title: 'Relationship types drawn', value: String(diagram.lineCount), formula: chosenTable ? 'Relationship types that touch the chosen entity type.' : 'Relationship types with both ends among the entity types drawn.' })}>{diagram.lineCount}</Derived> relationship types.
          </span>
        </div>
        <div className="kg-erd">
          <ErdDiagram model={diagram.model} selection={selection} onSelect={choose} />
          <aside className="kg-erd-side" aria-label="What the diagram says">
            {selectedTable ? (
              <>
                <h5>{selectedTable.title}</h5>
                <p className="kg-hint">
                  <Derived name="Records" how={() => ({ title: `${selectedTable.title}: records`, value: selectedTable.rows == null ? 'not read' : n(selectedTable.rows), formula: 'Records of this entity type across the client, the same count the sidebar shows.' })}>{selectedTable.rows == null ? 'No count' : `${n(selectedTable.rows)} records`}</Derived>
                  {' · '}{n(selectedTable.columns.length + selectedTable.moreColumns)} columns
                  {historyTables.some((table) => table.domainCode === selectedTable.domainCode) ? ' · has a history table' : ''}
                </p>
                {touching.length === 0 && <p className="kg-hint">No relationship joins this type to another.</p>}
                <ul className="kg-says">
                  {touching.map((link) => (
                    <li key={link.code}>
                      <button type="button" onClick={() => setSelection({ kind: 'line', id: link.code })}>
                        <b>{link.name}</b>
                        <span>{link.sentence}</span>
                        <small>Stored as {link.shape}: {link.where}</small>
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="btn btn-sm" onClick={clearChoice}>{chosen ? 'Clear selection' : 'Show how to read it'}</button>
              </>
            ) : selectedLine ? (
              <>
                <h5>{selectedLine.name}</h5>
                <p className="kg-lead">{selectedLine.sentence}</p>
                <dl className="kg-facts">
                  <dt>From</dt><dd>{selectedLine.parentName}</dd>
                  <dt>To</dt><dd>{selectedLine.childName}</dd>
                  <dt>Cardinality</dt><dd>{selectedLine.cardinality.replace(/_/g, ' ').toLowerCase()}</dd>
                  <dt>Stored as</dt><dd>{selectedLine.shape}</dd>
                  <dt>Where</dt><dd className="kg-col">{selectedLine.where}</dd>
                  <dt>Links</dt>
                  <dd><Derived name={`${selectedLine.name}: links`} how={() => ({ title: `${selectedLine.name}: links`, value: n(selectedLine.links), formula: 'Individual links of this relationship type live at the As Of date, read for the whole client.' })}>{n(selectedLine.links)}</Derived></dd>
                </dl>
                <button type="button" className="btn btn-sm" onClick={clearChoice}>{chosen ? 'Clear selection' : 'Show how to read it'}</button>
              </>
            ) : (
              <>
                <h5>How to read the diagram</h5>
                <ul className="kg-reading">
                  <li><b>A box</b> is an entity type, with its key (PK), the columns that point at other tables (FK) and its busiest attributes. Its colour is its group.</li>
                  <li><b>A line</b> is a relationship type between two entity types.</li>
                  <li><b>A bar</b> at the end of a line means one; <b>a crow&rsquo;s foot</b> means many. Many Positions to one Fund has the foot at Position and the bar at Fund.</li>
                  <li><b>A dashed line marked bridge</b> cannot be one column, so a table design gives it a table of its own.</li>
                </ul>
                <p className="kg-hint">Choose a box or a line to see what it says. Right-click either for how it is built.</p>
              </>
            )}
          </aside>
        </div>
      </section>

      <section className="kg-block">
        <h4>Tables</h4>
        <p className="kg-hint">One table per entity type, a history table where attributes change, a bridge table where a relationship cannot be one column, and one table for every value from every source.</p>
        <div className="kg-tables">
          {model.tables.map((table) => (
            <article key={table.name} className={`kg-table kind-${table.kind}`}>
              <header>
                <b>{table.name}</b>
                <span className="kg-kind">{KIND_LABEL[table.kind]}</span>
                {table.rows != null && (
                  <span className="kg-rows">
                    <Derived name={`Rows in ${table.name}`} how={() => ({
                      title: `Rows in ${table.name}`, value: n(table.rows ?? 0),
                      formula: table.kind === 'entity' || table.kind === 'history'
                        ? 'Records of this entity type across the client, one row each.'
                        : 'Links of this relationship type live at the As Of date, one row each.',
                    })}>{n(table.rows)}</Derived> rows
                  </span>
                )}
              </header>
              <p className="kg-summary">{table.summary}</p>
              <table>
                <tbody>
                  {table.columns.map((column) => (
                    <tr key={column.name} title={column.note}>
                      <td className="kg-col">{column.name}</td>
                      <td className="kg-type-cell">{column.type}</td>
                      <td className="kg-key">{column.key ? <span className={`kg-badge ${column.key.toLowerCase()}`}>{column.key}</span> : null}{column.references ? <small>to {column.references}</small> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {table.moreColumns > 0 && <p className="kg-more">and {n(table.moreColumns)} more columns</p>}
            </article>
          ))}
        </div>
      </section>

      <section className="kg-block">
        <h4>How each relationship is stored</h4>
        <div className="kg-scroll">
          <table className="kg-grid">
            <thead>
              <tr><th>Relationship</th><th>What it says</th><th>Stored as</th><th>Where</th><th className="num">Links</th></tr>
            </thead>
            <tbody>
              {model.links.map((link) => (
                <tr key={link.code} className={selection?.kind === 'line' && selection.id === link.code ? 'on' : undefined}>
                  <th scope="row">{link.name}</th>
                  <td>{link.sentence}</td>
                  <td>
                    <Derived name={`${link.name}: stored as`} how={() => ({
                      title: `${link.name}: stored as`, value: link.shape,
                      formula: link.shape === 'foreign key'
                        ? `The relationship is ${link.cardinality.replace(/_/g, ' ').toLowerCase()}, so one column on the many side points at the other table. That column holds the current link only.`
                        : `The relationship is ${link.cardinality.replace(/_/g, ' ').toLowerCase()} or names no record types, so each link is a row of its own with its valid and recorded dates.`,
                    })}>{link.shape}</Derived>
                  </td>
                  <td className="kg-col">{link.where}</td>
                  <td className="num">
                    <Derived name={`${link.name}: links`} how={() => ({
                      title: `${link.name}: links`, value: n(link.links),
                      formula: 'Individual links of this relationship type live at the As Of date, read for the whole client.',
                    })}>{n(link.links)}</Derived>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {model.question && (
        <section className="kg-block">
          <h4>The same question in SQL</h4>
          <p className="kg-hint">
            Everything linked to <b>{model.question.subject}</b> on {longDate(at)}. In the graph it is one step from the record.
          </p>
          <div className="kg-compare">
            <div>
              <pre className="kg-sql">{model.question.sql}</pre>
            </div>
            <dl className="kg-facts">
              <dt>Link tables that name {model.question.subjectType}</dt>
              <dd>
                <Derived name="Link tables that name this type" how={() => ({
                  title: 'Link tables that name this type', value: String(model.question!.linkTables),
                  formula: 'Each relationship that has this entity type at either end is a separate table or column, so listing everything linked to one record is a separate query for each, joined together.',
                  rows: model.question!.touching.slice(0, 10).map((link) => ({ label: link.name, sub: link.where, value: link.shape })),
                  more: Math.max(0, model.question!.touching.length - 10),
                })}>{model.question.linkTables}</Derived>
              </dd>
              <dt>Joins to write</dt>
              <dd>
                <Derived name="Joins to write" how={() => ({
                  title: 'Joins to write', value: String(model.question!.joins),
                  formula: 'Two joins for each link table: one to the parent record and one to the child. Each further hop repeats them, and each source or date question adds more.',
                  rows: [{ label: 'Link tables', value: String(model.question!.linkTables) }, { label: 'Joins for each', value: '2' }],
                })}>{model.question.joins}</Derived>
              </dd>
              <dt>Steps in the graph</dt>
              <dd><Derived name="Steps in the graph" how={() => ({ title: 'Steps in the graph', value: '1', formula: 'The graph stores each link once, with its type and dates, so the neighbours of a record are read from the record itself: one step, whatever the relationship.' })}>1</Derived></dd>
            </dl>
          </div>
        </section>
      )}
    </div>
  );
}
