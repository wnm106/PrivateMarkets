'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ChartFrame, labelStride } from '@tapestrai/ui';
import type { DocumentAnalysisView, FamilyView, VersionDiffView } from '@tapestrai/graphql/src/lib/document-analysis-store';
import { MEMBER_ROLES, VARIANCE_WORDS, type DriftPoint, type FieldVariance, type VarianceClass } from '@tapestrai/graphql/src/lib/document-analysis';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { shortDate, type DocumentRow } from '@/components/documents/shared';
import { VarianceBadge, multipleWords, pts, signed } from './analysis-shared';
import { TIER_WORDS } from './ScorecardTab';

const DIFF_QUERY = `
  query DocumentVersionDiff($beforeId: ID!, $afterId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    documentVersionDiff(beforeId: $beforeId, afterId: $afterId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;
const FAMILIES_QUERY = `query($knowledgeDate: DateTime) { documentFamilies(knowledgeDate: $knowledgeDate) { id title typeId members { documentId } } }`;
const DOCUMENTS_QUERY = `query { documents(first: 500) { id title typeName documentDate } }`;
const SAVE_FAMILY = `mutation($input: SaveDocumentFamilyInput!) { saveDocumentFamily(input: $input) { family { id } errors { message } } }`;
const SET_MEMBER = `mutation($input: SetDocumentFamilyMemberInput!) { setDocumentFamilyMember(input: $input) { family { id } errors { message } } }`;
const REMOVE_MEMBER = `mutation($documentId: ID!) { removeDocumentFamilyMember(documentId: $documentId) { success errors { message } } }`;
const DELETE_FAMILY = `mutation($id: ID!) { deleteDocumentFamily(id: $id) { success errors { message } } }`;

const CLASSES: VarianceClass[] = ['MATERIAL_DRIFT', 'MINOR_DEVIATION', 'FAVORABLE', 'EXACT_MATCH'];

type Member = FamilyView['members'][number];

interface MemberDraft { role: string; label: string; effectiveDate: string; seq: string }

function RoleSelect({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <select className="text-input" value={value} aria-label={label} onChange={(event) => onChange(event.target.value)}>
      {MEMBER_ROLES.map((role) => <option key={role.code} value={role.code}>{role.label}</option>)}
    </select>
  );
}

function readWords(member: Member): string {
  if (member.readingStatus === 'QUEUED') return 'Queued to be analyzed';
  if (member.readingStatus === 'RUNNING') return 'Being analyzed';
  if (member.readingStatus === 'FAILED' && !member.read) return 'Analysis failed';
  return member.read ? 'Analyzed' : 'Not analyzed';
}

function memberHow(member: Member): Derivation {
  return {
    title: member.title,
    value: member.roleLabel,
    formula: member.effect === 'FULL'
      ? 'A whole text in force from its effective date: the agreement is read from it, with later amendments laid over it.'
      : member.effect === 'OVERLAY'
      ? 'Laid over the agreement in force from its effective date, changing only the terms it addresses.'
      : 'A version to compare (a draft, term sheet or commitment letter). It is not in force.',
    rows: [
      { label: 'Role', value: member.roleLabel },
      { label: 'Label', value: member.label || '–' },
      { label: 'Order in the family', value: String(member.seq) },
      { label: 'Effective date', value: member.effectiveDate ? shortDate(member.effectiveDate) : 'Not set: the document date is used' },
      { label: 'Reading', value: readWords(member) },
      ...(member.readingMessage ? [{ label: 'Note', value: member.readingMessage }] : []),
    ],
  };
}

function driftHow(point: DriftPoint, what: 'score' | 'delta' | 'risk'): Derivation {
  if (what === 'risk') {
    return {
      title: `${point.label}: downside variance`, value: pts(point.riskVariance),
      formula: 'House points less deal points where the deal is short of the house, added up over the criteria.',
      rows: [{ label: 'Net variance', value: signed(point.netVariance) }, { label: 'Day-one leakage', value: multipleWords(point.leakageMultiple) }],
    };
  }
  if (what === 'delta') {
    return {
      title: `${point.label}: change in score`, value: point.scoreDelta === null ? 'First point' : signed(point.scoreDelta),
      formula: 'This point\'s score less the point before. The criteria below changed points between them.',
      rows: point.moved.length
        ? point.moved.map((move) => ({ label: move.label, sub: `${TIER_WORDS[move.from] ?? move.from} to ${TIER_WORDS[move.to] ?? move.to}`, value: signed(move.delta) }))
        : [{ label: 'Moved', value: point.scoreDelta === null ? 'Nothing before it to compare' : 'No criterion changed points' }],
    };
  }
  return {
    title: `${point.label}: score`, value: pts(point.score),
    formula: `${point.kind}. The rubric's points added up, then held down by any hard cap that binds.`,
    rows: [
      { label: 'Raw score', value: pts(point.rawScore) },
      { label: 'Binding caps', value: point.capsBinding.length ? point.capsBinding.join(', ') : 'None' },
      { label: 'Score', value: pts(point.score) },
      ...(point.date ? [{ label: 'Date', value: shortDate(point.date) }] : []),
    ],
  };
}

function DriftChart({ points }: { points: DriftPoint[] }) {
  const top = Math.max(100, ...points.map((point) => Math.max(point.score, point.riskVariance)));
  const ticks = [0, top / 2, top];
  return (
    <div className="da-chart">
      <div className="da-legend">
        <span><i /> Score</span>
        <span><i className="net" /> Downside variance</span>
      </div>
      {/* Drawn in pixels at the size it is shown (docs/CHARTS.md). */}
      <ChartFrame label="Score and downside variance across the family's versions" min={180} max={260}>
        {({ width, height }) => {
          const pad = { l: 40, r: 24, t: 14, b: 30 };
          const span = width - pad.l - pad.r;
          const x = (index: number) => pad.l + (points.length === 1 ? span / 2 : (index / (points.length - 1)) * span);
          const y = (value: number) => pad.t + (1 - value / top) * (height - pad.t - pad.b);
          const path = (key: 'score' | 'riskVariance') => points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ');
          const stride = labelStride(points.length > 1 ? span / (points.length - 1) : span, 72);
          const last = points.length - 1;
          return (
            <>
              {ticks.map((tick) => (
                <g key={tick}>
                  <line x1={pad.l} x2={width - pad.r} y1={y(tick)} y2={y(tick)} stroke="#d5dde6" />
                  <text x={pad.l - 8} y={y(tick) + 4} textAnchor="end" fill="#5c6b7a" fontSize="12">{pts(tick)}</text>
                </g>
              ))}
              <path d={path('score')} fill="none" stroke="#0b5d73" strokeWidth="2.5" />
              <path d={path('riskVariance')} fill="none" stroke="#b85c74" strokeWidth="2.5" strokeDasharray="6 5" />
              {points.map((point, index) => (
                <g key={point.key}>
                  <circle cx={x(index)} cy={y(point.score)} r="4" fill="#0b5d73"><title>{`${point.label}: score ${pts(point.score)}`}</title></circle>
                  <circle cx={x(index)} cy={y(point.riskVariance)} r="3.5" fill="#b85c74"><title>{`${point.label}: downside variance ${pts(point.riskVariance)}`}</title></circle>
                  {(last - index) % stride === 0 && (
                    <text x={x(index)} y={height - 8} textAnchor={points.length > 1 && index === 0 ? 'start' : points.length > 1 && index === last ? 'end' : 'middle'} fill="#5c6b7a" fontSize="12">
                      {`${index + 1}${point.date ? ` · ${shortDate(point.date)}` : ''}`}
                    </text>
                  )}
                </g>
              ))}
            </>
          );
        }}
      </ChartFrame>
    </div>
  );
}

function DriftTable({ points, first }: { points: DriftPoint[]; first: string }) {
  return (
    <table className="dw-table">
      <thead><tr><th>{first}</th><th>Kind</th><th>Date</th><th>Score</th><th>Change</th><th>Downside</th><th>Caps</th><th>Criteria that moved</th></tr></thead>
      <tbody>
        {points.map((point, index) => (
          <tr key={point.key}>
            <td>{index + 1}. {point.label}</td>
            <td>{point.kind}</td>
            <td className="dw-nowrap">{point.date ? shortDate(point.date) : '–'}</td>
            <td><Derived name={`${point.label} score`} how={() => driftHow(point, 'score')}>{pts(point.score)}</Derived></td>
            <td><Derived name={`${point.label} change`} how={() => driftHow(point, 'delta')}>{point.scoreDelta === null ? '–' : signed(point.scoreDelta)}</Derived></td>
            <td><Derived name={`${point.label} downside variance`} how={() => driftHow(point, 'risk')}>{pts(point.riskVariance)}</Derived></td>
            <td>{point.capsBinding.length ? <Derived name={`${point.label} caps`} how={() => driftHow(point, 'score')}>{point.capsBinding.join(', ')}</Derived> : <span className="dw-meta">None</span>}</td>
            <td>
              {point.moved.length ? (
                <Derived name={`${point.label} moved`} how={() => driftHow(point, 'delta')}>
                  {point.moved.map((move) => `${move.label} ${signed(move.delta)}`).join('; ')}
                </Derived>
              ) : <span className="dw-meta">{index === 0 ? 'First point' : 'None'}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function sideHow(field: FieldVariance, side: 'before' | 'after', diff: VersionDiffView): Derivation {
  const citation = side === 'before' ? field.beforeCitation : field.afterCitation;
  const doc = side === 'before' ? diff.before : diff.after;
  return {
    title: `${field.label}: ${side}`,
    value: side === 'before' ? field.before : field.after,
    formula: `${doc.title}, ${doc.basis.toLowerCase()}. ${field.why}`,
    rows: [
      { label: 'Status', value: (side === 'before' ? field.beforeStatus : field.afterStatus) ?? 'Not read' },
      ...(citation ? [{
        label: 'Quote',
        sub: [citation.page ? `Page ${citation.page}` : null, citation.section ? `Section ${citation.section}` : null, citation.verified ? 'Verified' : 'Not verified'].filter(Boolean).join(' · '),
        value: `“${citation.quote}”`,
      }] : [{ label: 'Quote', value: 'None cited' }]),
      { label: 'Class', value: VARIANCE_WORDS[field.class] },
    ],
  };
}

function FamilyForms({ document, view, onDone }: { document: DocumentRow; view: DocumentAnalysisView; onDone: (message: string) => void }) {
  const [families, setFamilies] = useState<Array<{ id: string; title: string; typeId: string; members: Array<{ documentId: string }> }> | null>(null);
  const [title, setTitle] = useState(document.title);
  const [startDate, setStartDate] = useState(document.documentDate || '');
  const [familyId, setFamilyId] = useState('');
  const [role, setRole] = useState('AMENDMENT');
  const [label, setLabel] = useState('');
  const [joinDate, setJoinDate] = useState(document.documentDate || '');
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{ documentFamilies: Array<{ id: string; title: string; typeId: string; members: Array<{ documentId: string }> }> }>(FAMILIES_QUERY, {}, 'network-only').then(({ data, error }) => {
      if (cancelled) return;
      if (error) setProblem(error.message);
      setFamilies(data?.documentFamilies ?? []);
    });
    return () => { cancelled = true; };
  }, []);

  const start = async () => {
    setWorking(true);
    const saved = await graphqlMutation<{ saveDocumentFamily: { family: { id: string } | null; errors: Array<{ message: string }> } }>(SAVE_FAMILY, {
      input: { typeId: view.document.typeId, title: title.trim() },
    });
    const id = saved.data?.saveDocumentFamily.family?.id;
    let message = saved.error?.message || saved.data?.saveDocumentFamily.errors[0]?.message || (id ? '' : 'The family was not saved.');
    if (!message && id) {
      const joined = await graphqlMutation<{ setDocumentFamilyMember: { errors: Array<{ message: string }> } }>(SET_MEMBER, {
        input: { familyId: id, documentId: document.id, role: 'ORIGINAL', label: null, effectiveDate: startDate || null },
      });
      message = joined.error?.message || joined.data?.setDocumentFamilyMember.errors[0]?.message || '';
    }
    setWorking(false);
    setProblem(message);
    if (!message) onDone(`Started the family ${title.trim()} with this document as the original agreement.`);
  };

  const join = async () => {
    setWorking(true);
    const joined = await graphqlMutation<{ setDocumentFamilyMember: { errors: Array<{ message: string }> } }>(SET_MEMBER, {
      input: { familyId, documentId: document.id, role, label: label.trim() || null, effectiveDate: joinDate || null },
    });
    setWorking(false);
    const message = joined.error?.message || joined.data?.setDocumentFamilyMember.errors[0]?.message || '';
    setProblem(message);
    if (!message) onDone('Added to the family.');
  };

  return (
    <>
      <p className="dw-meta">This document is not in a family. A family is an agreement with its amendments, side letters and drafts; the scorecard then reads the agreement in force, and versions can be compared.</p>
      {problem && <div role="alert" className="dw-alert">{problem}</div>}
      <div className="da-an-forms">
        <form className="da-an-form" onSubmit={(event) => { event.preventDefault(); void start(); }}>
          <b className="da-an-wide">Start a family with this document as the original agreement</b>
          <label className="da-an-wide">Family name<input className="text-input" value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>Effective date<input className="text-input" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
          <span className="da-an-inline da-an-wide"><button type="submit" className="btn btn-primary" disabled={working || !title.trim()}>Start a family</button></span>
        </form>
        <form className="da-an-form" onSubmit={(event) => { event.preventDefault(); void join(); }}>
          <b className="da-an-wide">Join a family</b>
          <label className="da-an-wide">Family
            {families === null ? <span className="dw-meta">Reading the families…</span> : families.length === 0 ? <span className="dw-meta">No families yet. Start one.</span> : (
              <select className="text-input" value={familyId} onChange={(event) => setFamilyId(event.target.value)}>
                <option value="">Choose a family…</option>
                {families.map((family) => <option key={family.id} value={family.id}>{family.title} ({family.members.length} {family.members.length === 1 ? 'document' : 'documents'})</option>)}
              </select>
            )}
          </label>
          <label>Role<RoleSelect value={role} onChange={setRole} label="Role" /></label>
          <label>Label<input className="text-input" value={label} placeholder="e.g. Amendment No. 2" onChange={(event) => setLabel(event.target.value)} /></label>
          <label>Effective date<input className="text-input" type="date" value={joinDate} onChange={(event) => setJoinDate(event.target.value)} /></label>
          <span className="da-an-inline da-an-wide"><button type="submit" className="btn btn-primary" disabled={working || !familyId}>Join the family</button></span>
        </form>
      </div>
    </>
  );
}

function FamilyMembers({ family, document, onDone }: { family: FamilyView; document: DocumentRow; onDone: (message: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<MemberDraft>({ role: 'AMENDMENT', label: '', effectiveDate: '', seq: '' });
  const [adding, setAdding] = useState(false);
  const [documents, setDocuments] = useState<Array<{ id: string; title: string; typeName: string; documentDate: string | null }> | null>(null);
  const [add, setAdd] = useState({ documentId: '', role: 'AMENDMENT', label: '', effectiveDate: '' });
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!adding || documents) return;
    let cancelled = false;
    graphqlQuery<{ documents: Array<{ id: string; title: string; typeName: string; documentDate: string | null }> }>(DOCUMENTS_QUERY, {}, 'network-only').then(({ data, error }) => {
      if (cancelled) return;
      if (error) setProblem(error.message);
      setDocuments(data?.documents ?? []);
    });
    return () => { cancelled = true; };
  }, [adding, documents]);

  const inFamily = new Set(family.members.map((member) => member.documentId));
  const run = async (mutation: string, name: string, variables: Record<string, unknown>, done: string) => {
    setWorking(true);
    const { data, error } = await graphqlMutation<Record<string, { errors: Array<{ message: string }> }>>(mutation, variables);
    setWorking(false);
    const message = error?.message || data?.[name]?.errors[0]?.message || '';
    setProblem(message);
    if (!message) onDone(done);
    return !message;
  };

  const inForce = family.inForce;
  const inForceHow = (): Derivation => ({
    title: 'In force at your As Of date',
    value: inForce.score === null ? 'Not scored' : pts(inForce.score),
    formula: 'The last whole text in force at the As Of date (the original, or an amendment and restatement) with every later amendment in force laid over it in order. Drafts and term sheets are never in force.',
    rows: [
      { label: 'As Of', value: inForce.asOfDate ? shortDate(inForce.asOfDate) : 'Today' },
      { label: 'Base text', value: inForce.base || 'None in force yet' },
      ...inForce.applied.map((title, index) => ({ label: index === 0 ? 'Laid over it' : '', value: title })),
      ...inForce.pending.map((title, index) => ({ label: index === 0 ? 'Effective later' : '', value: title })),
      ...inForce.unread.map((title, index) => ({ label: index === 0 ? 'In force, not analyzed' : '', value: title })),
      { label: 'Score', value: inForce.score === null ? 'Not scored' : pts(inForce.score) },
      { label: 'Downside variance', value: inForce.riskVariance === null ? '–' : pts(inForce.riskVariance) },
    ],
  });

  return (
    <>
      {problem && <div role="alert" className="dw-alert">{problem}</div>}
      <p className="da-an-inforce">
        <Derived name="In force" how={inForceHow}>
          {inForce.base
            ? `In force at ${inForce.asOfDate ? shortDate(inForce.asOfDate) : 'today'}: ${inForce.base}${inForce.applied.length ? ` as amended by ${inForce.applied.join(', ')}` : ''}. Score ${inForce.score === null ? 'not worked out' : pts(inForce.score)}${inForce.riskVariance === null ? '' : `, downside variance ${pts(inForce.riskVariance)}`}.`
            : 'Nothing in this family is in force at your As Of date.'}
        </Derived>
        {inForce.pending.length > 0 && <span className="dw-meta"> Effective later: {inForce.pending.join(', ')}.</span>}
        {inForce.unread.length > 0 && <span className="dw-meta"> In force but not analyzed, so left out: {inForce.unread.join(', ')}.</span>}
      </p>
      <table className="dw-table">
        <thead><tr><th>Document</th><th>Role</th><th>Label</th><th>Effective</th><th>Order</th><th>Reading</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          {family.members.map((member) => (editing === member.documentId ? (
            <tr key={member.documentId} className="da-an-edit">
              <td>{member.title}</td>
              <td><RoleSelect value={draft.role} onChange={(role) => setDraft({ ...draft, role })} label={`Role of ${member.title}`} /></td>
              <td><input className="text-input" value={draft.label} aria-label={`Label of ${member.title}`} onChange={(event) => setDraft({ ...draft, label: event.target.value })} /></td>
              <td><input className="text-input" type="date" value={draft.effectiveDate} aria-label={`Effective date of ${member.title}`} onChange={(event) => setDraft({ ...draft, effectiveDate: event.target.value })} /></td>
              <td><input className="text-input da-an-count" type="number" step="1" value={draft.seq} aria-label={`Order of ${member.title}`} onChange={(event) => setDraft({ ...draft, seq: event.target.value })} /></td>
              <td />
              <td className="dw-nowrap">
                <button type="button" className="btn btn-sm btn-primary" disabled={working} onClick={async () => {
                  if (await run(SET_MEMBER, 'setDocumentFamilyMember', {
                    input: { familyId: family.id, documentId: member.documentId, role: draft.role, label: draft.label.trim() || null, effectiveDate: draft.effectiveDate || null, seq: draft.seq.trim() === '' ? null : Number(draft.seq) },
                  }, `${member.title} saved.`)) setEditing(null);
                }}>Save</button>{' '}
                <button type="button" className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
              </td>
            </tr>
          ) : (
            <tr key={member.documentId}>
              <td>{member.documentId === document.id ? <b>{member.title} (this document)</b> : <Link href={`/documents/${member.documentId}?tab=versions`} className="crumb-link">{member.title}</Link>}</td>
              <td><Derived name={`${member.title} role`} how={() => memberHow(member)}>{member.roleLabel}</Derived></td>
              <td>{member.label ? <Derived name={`${member.title} label`} how={() => memberHow(member)}>{member.label}</Derived> : <span className="dw-meta">–</span>}</td>
              <td className="dw-nowrap">{member.effectiveDate ? <Derived name={`${member.title} effective date`} how={() => memberHow(member)}>{shortDate(member.effectiveDate)}</Derived> : <span className="dw-meta">Not set</span>}</td>
              <td><Derived name={`${member.title} order`} how={() => memberHow(member)}>{member.seq}</Derived></td>
              <td><Derived name={`${member.title} reading`} how={() => memberHow(member)}>{readWords(member)}</Derived></td>
              <td className="dw-nowrap">
                <button type="button" className="btn btn-sm" onClick={() => {
                  setEditing(member.documentId);
                  setDraft({ role: member.role, label: member.label || '', effectiveDate: member.effectiveDate || '', seq: String(member.seq) });
                }}>Edit</button>{' '}
                <button type="button" className="btn btn-sm" disabled={working} onClick={() => {
                  if (window.confirm(`Take ${member.title} out of ${family.title}? The document and its reading are kept.`)) {
                    void run(REMOVE_MEMBER, 'removeDocumentFamilyMember', { documentId: member.documentId }, `${member.title} was taken out of the family.`);
                  }
                }}>Remove</button>
              </td>
            </tr>
          )))}
        </tbody>
      </table>
      <div className="dw-toolbar da-an-after">
        {!adding ? (
          <button type="button" className="btn" onClick={() => setAdding(true)}>Add a document</button>
        ) : (
          <form className="da-an-form da-an-addrow" onSubmit={async (event) => {
            event.preventDefault();
            if (await run(SET_MEMBER, 'setDocumentFamilyMember', {
              input: { familyId: family.id, documentId: add.documentId, role: add.role, label: add.label.trim() || null, effectiveDate: add.effectiveDate || null },
            }, 'Added to the family.')) {
              setAdding(false);
              setAdd({ documentId: '', role: 'AMENDMENT', label: '', effectiveDate: '' });
            }
          }}>
            <label className="da-an-wide">Document
              {documents === null ? <span className="dw-meta">Reading the documents…</span> : (
                <select className="text-input" value={add.documentId} onChange={(event) => {
                  const picked = documents.find((item) => item.id === event.target.value);
                  setAdd({ ...add, documentId: event.target.value, effectiveDate: add.effectiveDate || picked?.documentDate || '' });
                }}>
                  <option value="">Choose a document…</option>
                  {documents.filter((item) => !inFamily.has(item.id)).map((item) => (
                    <option key={item.id} value={item.id}>{item.title} ({item.typeName}{item.documentDate ? `, ${shortDate(item.documentDate)}` : ''})</option>
                  ))}
                </select>
              )}
            </label>
            <label>Role<RoleSelect value={add.role} onChange={(role) => setAdd({ ...add, role })} label="Role" /></label>
            <label>Label<input className="text-input" value={add.label} placeholder="e.g. Amendment No. 2" onChange={(event) => setAdd({ ...add, label: event.target.value })} /></label>
            <label>Effective date<input className="text-input" type="date" value={add.effectiveDate} onChange={(event) => setAdd({ ...add, effectiveDate: event.target.value })} /></label>
            <span className="da-an-inline">
              <button type="submit" className="btn btn-primary" disabled={working || !add.documentId}>Add to the family</button>
              <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
            </span>
          </form>
        )}
        <button type="button" className="btn da-an-push" disabled={working} onClick={() => {
          if (window.confirm(`Delete the family ${family.title}? Its documents and their readings are kept; only the grouping goes.`)) {
            void run(DELETE_FAMILY, 'deleteDocumentFamily', { id: family.id }, `The family ${family.title} was deleted.`);
          }
        }}>Delete the family</button>
      </div>
    </>
  );
}

function Differences({ family, view, diff, onDiff, asOfDate, knowledgeDate }: {
  family: FamilyView;
  view: DocumentAnalysisView;
  diff: VersionDiffView | null;
  onDiff: (diff: VersionDiffView | null) => void;
  asOfDate: string;
  knowledgeDate: string;
}) {
  const members = family.members;
  const defaults = useMemo(() => {
    const at = members.findIndex((member) => member.documentId === view.document.id);
    if (at > 0) return [members[at - 1].documentId, members[at].documentId];
    return members.length >= 2 ? [members[0].documentId, members[members.length - 1].documentId] : ['', ''];
  }, [members, view.document.id]);
  const [pair, setPair] = useState<[string, string] | null>(null);
  // A pick that names a document no longer in the family falls back to the default pair.
  const [beforeId, afterId] = pair && pair.every((id) => members.some((member) => member.documentId === id)) ? pair : defaults;
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');
  const [matches, setMatches] = useState(false);
  // Read again when anything the diff is worked out from changes.
  const stamp = JSON.stringify([family.drift.map((point) => [point.key, point.score, point.riskVariance]), members.map((member) => [member.documentId, member.role, member.seq, member.effectiveDate, member.read]), view.own.map((field) => field.recordedAt)]);

  useEffect(() => {
    if (!beforeId || !afterId || beforeId === afterId) {
      onDiff(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    graphqlQuery<{ documentVersionDiff: VersionDiffView }>(DIFF_QUERY, { beforeId, afterId, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null }, 'network-only').then(({ data, error, aborted }) => {
      if (cancelled || aborted) return;
      setLoading(false);
      setProblem(error?.message || '');
      onDiff(error ? null : data?.documentVersionDiff ?? null);
    });
    return () => { cancelled = true; };
  }, [beforeId, afterId, asOfDate, knowledgeDate, stamp, onDiff]);

  if (members.length < 2) return <p className="dw-empty">The family has one document. Add another to compare versions.</p>;
  const comparison = diff && diff.before.documentId === beforeId && diff.after.documentId === afterId ? diff.comparison : null;
  const moved = comparison?.criteria.filter((criterion) => criterion.class !== 'EXACT_MATCH') ?? [];
  const rows = comparison?.fields.filter((field) => matches || field.class !== 'EXACT_MATCH') ?? [];

  return (
    <>
      <div className="dw-toolbar">
        <label className="da-an-inline">Before
          <select className="text-input" value={beforeId} onChange={(event) => setPair([event.target.value, afterId])}>
            {members.map((member) => <option key={member.documentId} value={member.documentId}>{member.label || member.title}</option>)}
          </select>
        </label>
        <label className="da-an-inline">After
          <select className="text-input" value={afterId} onChange={(event) => setPair([beforeId, event.target.value])}>
            {members.map((member) => <option key={member.documentId} value={member.documentId}>{member.label || member.title}</option>)}
          </select>
        </label>
        <label className="da-an-inline"><input type="checkbox" checked={matches} onChange={(event) => setMatches(event.target.checked)} /> Show matches</label>
        {loading && <span className="dw-meta">Comparing…</span>}
      </div>
      {problem && <div role="alert" className="dw-alert">{problem}</div>}
      {beforeId === afterId ? (
        <p className="dw-empty">Choose two different documents to compare.</p>
      ) : !comparison || !diff ? (
        !loading && !problem ? <p className="dw-empty">Nothing compared yet.</p> : null
      ) : (
        <>
          <p className="dw-meta">{diff.before.title} ({diff.before.basis}) against {diff.after.title} ({diff.after.basis}).</p>
          <dl className="dw-facts da-an-facts">
            <div>
              <dt>Score</dt>
              <dd><Derived name="Score change" how={() => ({
                title: 'Score, before and after', value: `${pts(comparison.scoreBefore)} to ${pts(comparison.scoreAfter)}`,
                formula: 'Each side scored on the rubric as the scorecard reads it, and the change between them.',
                rows: [{ label: 'Before', value: pts(comparison.scoreBefore) }, { label: 'After', value: pts(comparison.scoreAfter) }, { label: 'Change', value: signed(comparison.scoreDelta) }],
              })}>{pts(comparison.scoreBefore)} → {pts(comparison.scoreAfter)}</Derived> <small>{signed(comparison.scoreDelta)}</small></dd>
            </div>
            <div>
              <dt>Downside variance</dt>
              <dd><Derived name="Downside variance change" how={() => ({
                title: 'Downside variance, before and after', value: `${pts(comparison.riskBefore)} to ${pts(comparison.riskAfter)}`,
                formula: 'House points less deal points where each side is short of the house, added up.',
                rows: [{ label: 'Before', value: pts(comparison.riskBefore) }, { label: 'After', value: pts(comparison.riskAfter) }],
              })}>{pts(comparison.riskBefore)} → {pts(comparison.riskAfter)}</Derived></dd>
            </div>
            <div>
              <dt>Day-one leakage</dt>
              <dd><Derived name="Leakage change" how={() => ({
                title: 'Day-one leakage, before and after', value: `${multipleWords(comparison.leakageBefore)} to ${multipleWords(comparison.leakageAfter)}`,
                formula: 'The leakage baskets\' day-one capacity over EBITDA, on each side.',
                rows: [{ label: 'Before', value: multipleWords(comparison.leakageBefore) }, { label: 'After', value: multipleWords(comparison.leakageAfter) }],
              })}>{multipleWords(comparison.leakageBefore)} → {multipleWords(comparison.leakageAfter)}</Derived></dd>
            </div>
            {CLASSES.map((cls) => (
              <div key={cls}>
                <dt>{VARIANCE_WORDS[cls]}</dt>
                <dd><Derived name={VARIANCE_WORDS[cls]} how={() => ({
                  title: VARIANCE_WORDS[cls], value: String(comparison.counts[cls]),
                  formula: 'Fields in this class. The rubric decides first; a figure it does not score is material when it moved against the lender by at least its material change.',
                  rows: comparison.fields.filter((field) => field.class === cls).slice(0, 40).map((field) => ({ label: field.label, sub: field.why, value: `${field.before} → ${field.after}` })),
                  more: Math.max(0, comparison.counts[cls] - 40),
                })}>{comparison.counts[cls]}</Derived> <small>fields</small></dd>
              </div>
            ))}
          </dl>

          {moved.length > 0 && (
            <>
              <div className="dw-srchead">Criteria that moved</div>
              <table className="dw-table">
                <thead><tr><th>Criterion</th><th>Class</th><th>Before</th><th>After</th><th>Change</th></tr></thead>
                <tbody>
                  {moved.map((criterion) => {
                    const how = (): Derivation => ({
                      title: criterion.label, value: signed(criterion.delta),
                      formula: 'The criterion\'s tier and points on each side, and the change. A loss of at least the playbook\'s material share of its points is a material drift.',
                      rows: [
                        { label: 'Before', sub: TIER_WORDS[criterion.beforeTier], value: `${pts(criterion.beforePoints)} of ${pts(criterion.maxPoints)}` },
                        { label: 'After', sub: TIER_WORDS[criterion.afterTier], value: `${pts(criterion.afterPoints)} of ${pts(criterion.maxPoints)}` },
                        { label: 'Class', value: VARIANCE_WORDS[criterion.class] },
                      ],
                    });
                    return (
                      <tr key={criterion.code}>
                        <td>{criterion.label}</td>
                        <td><VarianceBadge value={criterion.class} /></td>
                        <td className="dw-nowrap"><Derived name={`${criterion.label} before`} how={how}>{TIER_WORDS[criterion.beforeTier]} ({pts(criterion.beforePoints)})</Derived></td>
                        <td className="dw-nowrap"><Derived name={`${criterion.label} after`} how={how}>{TIER_WORDS[criterion.afterTier]} ({pts(criterion.afterPoints)})</Derived></td>
                        <td><Derived name={`${criterion.label} change`} how={how}>{signed(criterion.delta)}</Derived></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}

          <div className="dw-srchead">{matches ? 'Every field' : 'Fields that differ'}</div>
          {rows.length === 0 ? (
            <p className="dw-empty">Every field says the same in both.</p>
          ) : (
            <table className="dw-table">
              <thead><tr><th>Field</th><th>Class</th><th>Before</th><th>After</th><th>Why</th></tr></thead>
              <tbody>
                {rows.map((field) => (
                  <tr key={field.code}>
                    <td>{field.label}</td>
                    <td><VarianceBadge value={field.class} /></td>
                    <td><Derived name={`${field.label} before`} how={() => sideHow(field, 'before', diff)}>{field.before}</Derived></td>
                    <td><Derived name={`${field.label} after`} how={() => sideHow(field, 'after', diff)}>{field.after}</Derived></td>
                    <td className="dw-meta">{field.why}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}

export function VersionsTab({ view, loading, error, reload, document, diff, onDiff, asOfDate, knowledgeDate }: {
  view: DocumentAnalysisView | null;
  loading: boolean;
  error: string;
  reload: () => unknown;
  document: DocumentRow;
  diff: VersionDiffView | null;
  onDiff: (diff: VersionDiffView | null) => void;
  asOfDate: string;
  knowledgeDate: string;
}) {
  const [notice, setNotice] = useState('');

  if (!view) {
    return (
      <div>
        {error && <div role="alert" className="dw-alert">{error}</div>}
        <div className="dw-empty">{loading || !error ? 'Reading the analysis…' : 'The analysis could not be read.'}</div>
      </div>
    );
  }
  const family = view.family;
  const done = (message: string) => {
    setNotice(message);
    onDiff(null);
    void reload();
  };

  return (
    <div className="da-an">
      {error && <div role="alert" className="dw-alert">{error}</div>}
      {notice && <div role="status" className="dw-notice">{notice}</div>}

      <section className="dw-sec">
        <h3>{family ? `Family: ${family.title}` : 'Family'}</h3>
        {family ? <FamilyMembers family={family} document={document} onDone={done} /> : <FamilyForms document={document} view={view} onDone={done} />}
      </section>

      <section className="dw-sec">
        <h3>Score drift</h3>
        {!family ? (
          <p className="dw-empty">Not in a family, so there are no versions to follow. Each reading of this document is below.</p>
        ) : family.drift.length === 0 ? (
          <p className="dw-empty">No member of the family has been analyzed yet, so there is no score to follow.</p>
        ) : (
          <>
            <DriftChart points={family.drift} />
            <DriftTable points={family.drift} first="Version" />
          </>
        )}
        <div className="dw-srchead">Readings of this document</div>
        {view.runs.length === 0 ? (
          <p className="dw-empty">This document has not been analyzed yet.</p>
        ) : (
          <>
            {view.runs.length === 1 && <p className="dw-meta">Read once so far. When it is analyzed again, each reading is listed here with how its score moved.</p>}
            <DriftTable points={view.runs} first="Reading" />
          </>
        )}
      </section>

      <section className="dw-sec">
        <h3>Differences</h3>
        {family ? (
          <Differences family={family} view={view} diff={diff} onDiff={onDiff} asOfDate={asOfDate} knowledgeDate={knowledgeDate} />
        ) : (
          <p className="dw-empty">Add this document to a family to compare it with its other versions.</p>
        )}
      </section>
    </div>
  );
}
