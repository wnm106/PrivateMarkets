'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { COMPARE_LIMIT, type ComparisonMatrix, type MatrixCell, type MatrixRow } from '@tapestrai/graphql/src/lib/document-analysis/compare';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlQuery } from '@/lib/graphql';
import { shortDate, type DocumentTypeRow } from './shared';

/** At most this many documents are compared at once; the server holds the same limit. */
export const COMPARE_MAX = COMPARE_LIMIT;

const INDEX_QUERY = `query($knowledgeDate: DateTime) { documentAnalysisIndex(knowledgeDate: $knowledgeDate) }`;
const COMPARE_QUERY = `query($documentIds: [ID!]!, $asOfDate: Date, $knowledgeDate: DateTime) { documentComparison(documentIds: $documentIds, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

export interface AnalysisIndexRow {
  documentId: string;
  title: string;
  typeId: string;
  documentDate: string | null;
  readAt: string | null;
  familyId: string | null;
  familyTitle: string | null;
  role: string | null;
  roleLabel: string | null;
  effectiveDate: string | null;
}

export interface Compared {
  matrix: ComparisonMatrix | null;
  problems: string[];
  leftOut: string[];
}

type RowsShown = 'all' | 'criteria' | 'fields' | 'differ';
const ROWS_SHOWN: Array<{ key: RowsShown; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'criteria', label: 'Criteria' },
  { key: 'fields', label: 'Fields' },
  { key: 'differ', label: 'Only differences' },
];

/** Roles whose text is a whole agreement: the member a family is chosen by. */
const BASE_ROLES = ['ORIGINAL', 'AMENDED_AND_RESTATED'];

interface FamilyGroup {
  familyId: string;
  title: string;
  members: AnalysisIndexRow[];
}

interface TypeGroup {
  typeId: string;
  typeName: string;
  families: FamilyGroup[];
  loose: AnalysisIndexRow[];
}

const num = (value: number | null | undefined, places = 1) =>
  value === null || value === undefined || Number.isNaN(value) ? '—' : (Math.round(value * 10 ** places) / 10 ** places).toLocaleString(undefined, { maximumFractionDigits: places });
const signed = (value: number | null | undefined, places = 1) => (value !== null && value !== undefined && value > 0 ? `+${num(value, places)}` : num(value, places));

function familyPick(family: FamilyGroup): string {
  return (family.members.find((member) => BASE_ROLES.includes(member.role || '')) || family.members[0]).documentId;
}

function groupIndex(index: AnalysisIndexRow[], typeName: (typeId: string) => string): TypeGroup[] {
  const types = new Map<string, TypeGroup>();
  for (const row of index) {
    if (!types.has(row.typeId)) types.set(row.typeId, { typeId: row.typeId, typeName: typeName(row.typeId), families: [], loose: [] });
    const group = types.get(row.typeId)!;
    if (row.familyId) {
      let family = group.families.find((item) => item.familyId === row.familyId);
      if (!family) {
        family = { familyId: row.familyId, title: row.familyTitle || 'Family', members: [] };
        group.families.push(family);
      }
      family.members.push(row);
    } else {
      group.loose.push(row);
    }
  }
  for (const group of types.values()) {
    group.families.sort((a, b) => a.title.localeCompare(b.title));
    for (const family of group.families) family.members.sort((a, b) => String(a.effectiveDate || a.documentDate || '').localeCompare(String(b.effectiveDate || b.documentDate || '')));
    group.loose.sort((a, b) => a.title.localeCompare(b.title));
  }
  return [...types.values()].sort((a, b) => a.typeName.localeCompare(b.typeName));
}

function readHow(row: AnalysisIndexRow): () => Derivation {
  return () => ({
    title: row.title,
    value: row.readAt ? shortDate(row.readAt) : 'Not read',
    formula: 'The reading on file at your Known date: when the document was read into the framework\'s fields. A document in a family is compared as its family\'s agreement in force at the As Of date.',
    rows: [
      { label: 'Read', value: row.readAt ? shortDate(row.readAt) : 'Not read' },
      { label: 'Document date', value: row.documentDate ? shortDate(row.documentDate) : 'None given' },
      { label: 'Family', value: row.familyTitle || 'Not in a family' },
      ...(row.roleLabel ? [{ label: 'Role in the family', value: row.roleLabel }] : []),
      ...(row.effectiveDate ? [{ label: 'Effective', value: shortDate(row.effectiveDate) }] : []),
    ],
  });
}

function cellHow(row: MatrixRow, cell: MatrixCell, dealTitle: string): () => Derivation {
  return () => {
    const citation = cell.citation;
    const evidence = [
      ...(citation ? [
        { label: 'Quote', value: citation.quote },
        { label: 'Page', value: citation.page === null ? 'Not known' : String(citation.page) },
        { label: 'Section', value: citation.section || 'Not known' },
        { label: 'Quote checked', value: citation.verified ? 'Found word for word in the passage cited' : 'Not found word for word' },
      ] : [{ label: 'Quote', value: 'No passage cited' }]),
      ...(cell.fromDocumentTitle ? [{ label: 'From document', value: cell.fromDocumentTitle }] : []),
    ];
    if (row.kind === 'criterion') {
      return {
        title: `${row.label}: ${dealTitle}`,
        value: cell.text,
        formula: 'The rubric tries each tier\'s test in order on the fields the criterion reads; the first that passes is the tier, and it earns that tier\'s share of the criterion\'s points from the playbook. Absent means nothing in the document settled it.',
        rows: [
          { label: 'Tier', value: cell.tier ? cell.tier.charAt(0) + cell.tier.slice(1).toLowerCase() : '—' },
          { label: 'Points', value: cell.points === undefined ? '—' : num(cell.points, 2) },
          { label: 'House target', value: row.houseText || 'None set' },
          { label: 'Material drift', value: cell.materialDrift ? 'Yes: short of the house by at least the playbook\'s material shortfall' : 'No' },
          ...evidence,
        ],
      };
    }
    return {
      title: `${row.label}: ${dealTitle}`,
      value: cell.text,
      formula: 'The value read from the document into this field, in the document\'s own words. A deal in a family takes it from the member that last set it at the As Of date.',
      rows: [{ label: 'Status', value: cell.status || 'Not read' }, ...evidence],
    };
  };
}

function spreadHow(row: MatrixRow, matrix: ComparisonMatrix): () => Derivation {
  return () => ({
    title: `Spread of ${row.label}`,
    value: row.spread ? `${num(row.spread.min, 2)} / ${num(row.spread.median, 2)} / ${num(row.spread.max, 2)}` : '—',
    formula: 'The lowest, middle and highest figure stated across the deals. Deals where the field is not found are left out.',
    rows: row.cells.map((cell, index) => ({ label: matrix.columns[index].title, value: cell.text })),
  });
}

/**
 * The Compare tab: analyzed agreements chosen in the rail, side by side in the panel. The chosen
 * documents are in the URL (?compare=); the comparison loads only once the tab is open, and is
 * handed back to the page (onCompared) so the page publishes it through documentsTabs.
 */
export function DocumentsCompare({ chosen, onChoose, types, asOfDate, knowledgeDate, onCompared }: {
  chosen: string[];
  onChoose: (ids: string[]) => void;
  types: DocumentTypeRow[];
  asOfDate: string;
  knowledgeDate: string;
  /** Undefined while it loads; null when nothing is chosen. */
  onCompared: (result: Compared | null | undefined) => void;
}) {
  const [index, setIndex] = useState<AnalysisIndexRow[] | null>(null);
  const [indexError, setIndexError] = useState('');
  const [filter, setFilter] = useState('');
  const [result, setResult] = useState<Compared | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rowsShown, setRowsShown] = useState<RowsShown>('all');

  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{ documentAnalysisIndex: AnalysisIndexRow[] | null }, { knowledgeDate: string }>(INDEX_QUERY, { knowledgeDate }, 'network-only').then(({ data, error: problem, aborted }) => {
      if (cancelled || aborted) return;
      setIndexError(problem ? problem.message : '');
      setIndex(data?.documentAnalysisIndex ?? []);
    });
    return () => { cancelled = true; };
  }, [knowledgeDate]);

  const key = chosen.join(',');
  useEffect(() => {
    let cancelled = false;
    if (!key) {
      setResult(null);
      setError('');
      onCompared(null);
      return undefined;
    }
    setLoading(true);
    onCompared(undefined);
    graphqlQuery<{ documentComparison: Compared | null }, { documentIds: string[]; asOfDate: string; knowledgeDate: string }>(
      COMPARE_QUERY, { documentIds: key.split(','), asOfDate, knowledgeDate }, 'network-only',
    ).then(({ data, error: problem, aborted }) => {
      if (cancelled || aborted) return;
      setLoading(false);
      setError(problem ? problem.message : '');
      const read = data?.documentComparison ?? null;
      setResult(read);
      onCompared(read ?? { matrix: null, problems: problem ? [problem.message] : [], leftOut: [] });
    });
    return () => { cancelled = true; };
    // onCompared is the page's state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, asOfDate, knowledgeDate]);

  const groups = useMemo(
    () => groupIndex(index || [], (typeId) => types.find((type) => type.id === typeId)?.typeName || 'Other documents'),
    [index, types],
  );
  const byId = useMemo(() => new Map((index || []).map((row) => [row.documentId, row])), [index]);
  const chosenType = chosen.map((id) => byId.get(id)?.typeId).find(Boolean) || null;
  const full = chosen.length >= COMPARE_MAX;
  const text = filter.trim().toLowerCase();

  const toggle = (ids: string[], pick: string, on: boolean) => {
    if (on) onChoose([...chosen.filter((id) => !ids.includes(id)), pick]);
    else onChoose(chosen.filter((id) => !ids.includes(id)));
  };

  const matrix = result?.matrix ?? null;
  const shownRows = useMemo(() => {
    if (!matrix) return [];
    const rows = matrix.rows.filter((row) => rowsShown === 'all' || (rowsShown === 'criteria' ? row.kind === 'criterion' : rowsShown === 'fields' ? row.kind === 'field' : row.distinct > 1));
    // Criteria first, by pillar; then fields, by domain. Groups keep the framework's order.
    const out: Array<{ key: string; label: string; kind: MatrixRow['kind']; rows: MatrixRow[] }> = [];
    for (const kind of ['criterion', 'field'] as const) {
      for (const row of rows.filter((item) => item.kind === kind)) {
        const groupKey = `${kind}:${row.group}`;
        let group = out.find((item) => item.key === groupKey);
        if (!group) {
          group = { key: groupKey, label: row.groupLabel, kind, rows: [] };
          out.push(group);
        }
        group.rows.push(row);
      }
    }
    return out;
  }, [matrix, rowsShown]);

  const pillarPoints = (dealIndex: number) => {
    const pillars = new Map<string, number>();
    for (const row of matrix?.rows ?? []) {
      if (row.kind !== 'criterion') continue;
      pillars.set(row.groupLabel, (pillars.get(row.groupLabel) || 0) + (row.cells[dealIndex]?.points || 0));
    }
    return [...pillars.entries()].map(([label, points]) => ({ label, value: num(points, 2) }));
  };
  const driftRows = (dealIndex: number) => (matrix?.rows ?? [])
    .filter((row) => row.kind === 'criterion' && row.cells[dealIndex]?.materialDrift)
    .map((row) => ({ label: row.label, sub: `House: ${row.houseText || 'none set'}`, value: row.cells[dealIndex].text }));

  const differing = matrix ? matrix.rows.filter((row) => row.distinct > 1).length : 0;

  return (
    <div className="resp-split dw-split">
      <div className="resp-pane dw-pane">
        <div className="da-cmp-railhead">
          <strong>Documents to compare</strong>
          <span className="dw-meta">
            <Derived name="Documents chosen" how={() => ({
              title: 'Documents chosen',
              value: `${chosen.length} of ${COMPARE_MAX}`,
              formula: `The documents ticked, at most ${COMPARE_MAX}. A family counts once and is shown as its agreement in force at the As Of date.`,
              rows: chosen.map((id) => ({ label: byId.get(id)?.title || id, sub: byId.get(id)?.familyTitle || undefined, value: byId.get(id)?.readAt ? `Read ${shortDate(byId.get(id)!.readAt)}` : 'Not on file' })),
            })}>{chosen.length} of {COMPARE_MAX}</Derived> chosen
          </span>
          {chosen.length > 0 && <button type="button" className="dw-linkbtn" onClick={() => onChoose([])}>Clear</button>}
        </div>
        <div className="dw-search">
          <input className="text-input" type="search" value={filter} placeholder="Find a document or family" aria-label="Find a document or family" onChange={(event) => setFilter(event.target.value)} />
        </div>
        {indexError && <p className="dw-alert">{indexError}</p>}
        {!index && <p className="resp-tree-note dw-note">Loading analyzed documents…</p>}
        {index && index.length === 0 && (
          <p className="resp-tree-note dw-note">No document has been analyzed yet. Open an agreement and choose Analyze on its Scorecard tab.</p>
        )}
        <ul className="da-cmp-pick" aria-label="Analyzed documents">
          {groups.map((group) => {
            const otherType = Boolean(chosenType && chosenType !== group.typeId);
            const families = group.families.filter((family) => !text || family.title.toLowerCase().includes(text) || family.members.some((member) => member.title.toLowerCase().includes(text)));
            const loose = group.loose.filter((row) => !text || row.title.toLowerCase().includes(text));
            if (families.length === 0 && loose.length === 0) return null;
            return (
              <li key={group.typeId}>
                {groups.length > 1 && <div className="da-cmp-type">{group.typeName}{otherType ? <span className="dw-meta"> · compare one type at a time</span> : null}</div>}
                <ul>
                  {families.map((family) => {
                    const ids = family.members.map((member) => member.documentId);
                    const on = chosen.some((id) => ids.includes(id));
                    return (
                      <li key={family.familyId} className="da-cmp-family">
                        <label className="da-cmp-item">
                          <input type="checkbox" checked={on} disabled={!on && (full || otherType)} onChange={(event) => toggle(ids, familyPick(family), event.target.checked)} />
                          <span>
                            <span className="da-cmp-name">{family.title}</span>
                            <span className="dw-meta"> · family of {family.members.length}</span>
                          </span>
                        </label>
                        <ul className="da-cmp-members">
                          {family.members.map((member) => (
                            <li key={member.documentId}>
                              <Link href={`/documents/${member.documentId}`}>{member.title}</Link>
                              <span className="dw-meta">
                                {' '}{member.roleLabel || ''}{member.effectiveDate ? ` · effective ${shortDate(member.effectiveDate)}` : ''}
                                {' · '}<Derived name={`Read: ${member.title}`} how={readHow(member)}>{member.readAt ? `read ${shortDate(member.readAt)}` : 'not read'}</Derived>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </li>
                    );
                  })}
                  {loose.map((row) => {
                    const on = chosen.includes(row.documentId);
                    return (
                      <li key={row.documentId}>
                        <label className="da-cmp-item">
                          <input type="checkbox" checked={on} disabled={!on && (full || otherType)} onChange={(event) => toggle([row.documentId], row.documentId, event.target.checked)} />
                          <span>
                            <span className="da-cmp-name">{row.title}</span>
                            <span className="dw-meta"> · <Derived name={`Read: ${row.title}`} how={readHow(row)}>{row.readAt ? `read ${shortDate(row.readAt)}` : 'not read'}</Derived></span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="resp-detail dw-detail">
        <div className="dw-head">
          <div>
            <h2 className="resp-detail-title">Comparison</h2>
            <p className="dw-sub">
              {matrix
                ? <>{matrix.columns.length} {matrix.columns.length === 1 ? 'deal' : 'deals'} at As Of {asOfDate}, Known {knowledgeDate}; <Derived name="Rows that differ" how={() => ({
                  title: 'Rows that differ',
                  value: String(differing),
                  formula: 'Criteria and fields whose value is not the same across every deal.',
                  rows: matrix.rows.filter((row) => row.distinct > 1).slice(0, 40).map((row) => ({ label: row.label, sub: row.groupLabel, value: `${row.distinct} values` })),
                  more: Math.max(0, differing - 40),
                })}>{differing}</Derived> of {matrix.rows.length} rows differ</>
                : 'Analyzed agreements side by side.'}
            </p>
          </div>
          {matrix && (
            <div className="dw-tagpick">
              <span>Rows</span>
              <div className="dw-seg" role="group" aria-label="Rows">
                {ROWS_SHOWN.map((item) => (
                  <button key={item.key} type="button" className={rowsShown === item.key ? 'on' : ''} aria-pressed={rowsShown === item.key} onClick={() => setRowsShown(item.key)}>{item.label}</button>
                ))}
              </div>
            </div>
          )}
        </div>

        {error && <div role="alert" className="dw-alert">{error}</div>}
        {result && result.problems.length > 0 && (
          <div role="alert" className="dw-warn">
            {result.problems.map((problem) => <div key={problem}>{problem}</div>)}
          </div>
        )}
        {result && result.leftOut.length > 0 && (
          <div role="status" className="dw-notice">
            <strong>Left out:</strong> {result.leftOut.join('; ')}
          </div>
        )}
        {chosen.length === 0 && <p className="dw-empty">Tick up to {COMPARE_MAX} analyzed documents on the left to set them side by side.</p>}
        {chosen.length > 0 && loading && !matrix && <p className="dw-empty">Comparing…</p>}

        {matrix && (
          <div className="da-cmp-frame">
            <table className="da-cmp-table">
              <thead>
                <tr>
                  <th className="da-cmp-rowhead">Deal</th>
                  {matrix.columns.map((column) => (
                    <th key={column.documentId}>
                      <Link href={`/documents/${column.documentId}`}>{column.title}</Link>
                    </th>
                  ))}
                  <th className="da-cmp-spread">Spread (low / mid / high)</th>
                </tr>
              </thead>
              <tbody>
                <tr className="da-cmp-band"><th colSpan={matrix.columns.length + 2}>Summary</th></tr>
                <tr>
                  <th className="da-cmp-rowhead">Basis</th>
                  {matrix.columns.map((column) => (
                    <td key={column.documentId}>
                      <Derived name={`Basis: ${column.title}`} how={() => ({ title: `Basis: ${column.title}`, value: column.basis, formula: 'What the column scores: a document as read, or a family\'s agreement in force at the As Of date (its base text with the amendments laid over it).', rows: [{ label: 'Basis', value: column.basis }] })}>
                        <span className="da-cmp-basis">{column.basis}</span>
                      </Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Score</th>
                  {matrix.columns.map((column, at) => (
                    <td key={column.documentId}>
                      <Derived name={`Score: ${column.title}`} how={() => ({
                        title: `Score: ${column.title}`,
                        value: num(column.score),
                        formula: 'Each criterion earns its tier\'s share of its points; the points add up to the raw score, out of 100. A hard cap that applies holds the score at or below its ceiling.',
                        rows: [
                          ...pillarPoints(at),
                          { label: 'Raw score', value: num(column.rawScore) },
                          ...column.capsBinding.map((cap) => ({ label: 'Hard cap binding', value: cap })),
                          { label: 'Score', value: num(column.score) },
                        ],
                      })}><strong className="da-cmp-score">{num(column.score)}</strong></Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Raw score</th>
                  {matrix.columns.map((column, at) => (
                    <td key={column.documentId}>
                      <Derived name={`Raw score: ${column.title}`} how={() => ({ title: `Raw score: ${column.title}`, value: num(column.rawScore), formula: 'The rubric\'s points added up over every criterion, before hard caps.', rows: pillarPoints(at) })}>{num(column.rawScore)}</Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">House score</th>
                  {matrix.columns.map((column) => (
                    <td key={column.documentId}>
                      <Derived name={`House score: ${column.title}`} how={() => ({ title: `House score: ${column.title}`, value: num(column.houseScore), formula: 'The points the deal would earn if every criterion met the house playbook\'s target tier.', rows: [{ label: 'House score', value: num(column.houseScore) }, { label: 'Raw score', value: num(column.rawScore) }] })}>{num(column.houseScore)}</Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Downside variance</th>
                  {matrix.columns.map((column, at) => (
                    <td key={column.documentId}>
                      <Derived name={`Downside variance: ${column.title}`} how={() => ({
                        title: `Downside variance: ${column.title}`,
                        value: num(column.riskVariance),
                        formula: 'The points the deal falls short of the house, added up over the criteria where it is short; read against the playbook\'s risk bands. Material drifts are listed.',
                        rows: [{ label: 'Band', value: column.riskBand || 'None' }, ...driftRows(at)],
                      })}>{num(column.riskVariance)}</Derived>
                      {column.riskBand && <div className="dw-meta">{column.riskBand}</div>}
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Net variance</th>
                  {matrix.columns.map((column) => (
                    <td key={column.documentId}>
                      <Derived name={`Net variance: ${column.title}`} how={() => ({ title: `Net variance: ${column.title}`, value: signed(column.netVariance), formula: 'Deal less house over every criterion: above zero beats the house.', rows: [{ label: 'Raw score', value: num(column.rawScore) }, { label: 'House score', value: num(column.houseScore) }] })}>{signed(column.netVariance)}</Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Leakage</th>
                  {matrix.columns.map((column) => (
                    <td key={column.documentId}>
                      <Derived name={`Leakage: ${column.title}`} how={() => ({
                        title: `Leakage: ${column.title}`,
                        value: column.leakageMultiple === null ? 'Not sized' : `${num(column.leakageMultiple, 2)}x`,
                        formula: 'Day-one capacity of the framework\'s leakage baskets (free-and-clear debt, unrestricted subsidiary capacity, day-one restricted payments) over EBITDA, in turns; read against the playbook\'s leakage bands. Open the deal\'s Scorecard for each basket.',
                        rows: [{ label: 'Multiple', value: column.leakageMultiple === null ? 'Not sized' : `${num(column.leakageMultiple, 2)}x` }, { label: 'Band', value: column.leakageBand || 'None' }],
                      })}>{column.leakageMultiple === null ? 'Not sized' : `${num(column.leakageMultiple, 2)}x`}</Derived>
                      {column.leakageBand && <div className="dw-meta">{column.leakageBand}</div>}
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Caps binding</th>
                  {matrix.columns.map((column) => (
                    <td key={column.documentId}>
                      <Derived name={`Caps binding: ${column.title}`} how={() => ({ title: `Caps binding: ${column.title}`, value: String(column.capsBinding.length), formula: 'Hard caps that apply and hold the score below the raw score.', rows: column.capsBinding.length ? column.capsBinding.map((cap) => ({ label: cap, value: 'Binding' })) : [{ label: 'None', value: '' }] })}>
                        {column.capsBinding.length ? column.capsBinding.join('; ') : 'None'}
                      </Derived>
                    </td>
                  ))}
                  <td />
                </tr>
                <tr>
                  <th className="da-cmp-rowhead">Material drifts</th>
                  {matrix.columns.map((column, at) => (
                    <td key={column.documentId}>
                      <Derived name={`Material drifts: ${column.title}`} how={() => ({ title: `Material drifts: ${column.title}`, value: String(column.materialDrifts), formula: 'Criteria where the deal is short of the house by at least the playbook\'s material shortfall share of the criterion\'s points.', rows: driftRows(at) })}>
                        {column.materialDrifts}
                      </Derived>
                    </td>
                  ))}
                  <td />
                </tr>

                {shownRows.map((group) => (
                  <GroupRows key={group.key} label={group.label} rows={group.rows} matrix={matrix} />
                ))}
                {shownRows.length === 0 && (
                  <tr><td colSpan={matrix.columns.length + 2} className="dw-empty">No row differs across these deals.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function GroupRows({ label, rows, matrix }: { label: string; rows: MatrixRow[]; matrix: ComparisonMatrix }) {
  return (
    <>
      <tr className="da-cmp-band"><th colSpan={matrix.columns.length + 2}>{label}</th></tr>
      {rows.map((row) => (
        <tr key={`${row.kind}:${row.code}`} className={row.distinct > 1 ? 'da-cmp-differs' : undefined}>
          <th className="da-cmp-rowhead">
            {row.label}
            {row.kind === 'criterion' && (
              <div className="dw-meta">
                House:{' '}
                <Derived name={`House target: ${row.label}`} how={() => ({ title: `House target: ${row.label}`, value: row.houseText || 'None set', formula: 'The tier the house playbook expects on this criterion (the shared playbook with the client\'s own laid over it).', rows: [{ label: 'Target', value: row.houseText || 'None set' }] })}>
                  {row.houseText || 'none set'}
                </Derived>
                {row.materialDrifts > 0 && (
                  <>
                    {' · '}
                    <Derived name={`Material drifts: ${row.label}`} how={() => ({ title: `Material drifts: ${row.label}`, value: String(row.materialDrifts), formula: 'Deals short of the house on this criterion by at least the playbook\'s material shortfall share of its points.', rows: row.cells.map((cell, index) => ({ label: matrix.columns[index].title, value: cell.materialDrift ? `Drift: ${cell.text}` : cell.text })) })}>
                      {row.materialDrifts} drifting
                    </Derived>
                  </>
                )}
              </div>
            )}
          </th>
          {row.cells.map((cell, index) => (
            <td key={cell.documentId + index} className={row.kind === 'criterion' && cell.tier ? `da-cmp-tier da-cmp-tier-${cell.tier.toLowerCase()}` : undefined}>
              <Derived name={`${row.label}: ${matrix.columns[index].title}`} how={cellHow(row, cell, matrix.columns[index].title)}>{cell.text}</Derived>
              {cell.materialDrift && <span className="da-cmp-drift">Material drift</span>}
            </td>
          ))}
          <td className="da-cmp-spread">
            {row.spread ? <Derived name={`Spread: ${row.label}`} how={spreadHow(row, matrix)}>{row.spreadText ?? `${num(row.spread.min, 2)} / ${num(row.spread.median, 2)} / ${num(row.spread.max, 2)}`}</Derived> : null}
          </td>
        </tr>
      ))}
    </>
  );
}
