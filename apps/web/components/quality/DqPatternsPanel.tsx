'use client';

import type { ICellRendererParams } from 'ag-grid-community';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  kindWords,
  patternCounts,
  patternsTab,
  patternTree,
  type PatternFinding,
  type PatternState,
  type PatternTreeNode,
} from '@tapestrai/graphql/src/lib/dq-patterns';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { DATA_PATTERNS_QUERY, REQUEST_DATA_PROFILE_MUTATION, SET_DATA_PATTERN_STATUS_MUTATION, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { domainLabel } from '@/lib/dq-model';
import { useTemporalStore } from '@/lib/store';
import { usePublishTab } from '@/lib/view-context';

type Shown = 'OPEN' | 'NORMAL';
type MutationErrors = Array<{ message: string }>;

const POLL_MS = 10_000;

function findingsHow(title: string, formula: string, findings: readonly PatternFinding[]): () => Derivation {
  return () => ({
    title,
    value: findings.length.toLocaleString(),
    formula,
    rows: findings.slice(0, 40).map((finding) => ({ label: finding.label, sub: `${domainLabel(finding.domainCode)} · ${kindWords(finding.kind)}`, value: finding.kind === 'UNMEASURED' ? 'no rule' : `${finding.records.toLocaleString()} of ${finding.population.toLocaleString()}` })),
    more: Math.max(0, findings.length - 40),
  });
}

function recordsHow(finding: PatternFinding): () => Derivation {
  return () => ({
    title: `${finding.label}: records`,
    value: finding.records.toLocaleString(),
    formula: `Records of ${domainLabel(finding.domainCode)} the profile found with this pattern, out of ${finding.population.toLocaleString()} with a value. The first few are listed with the value read${finding.members.some((member) => member.with) ? ' and what it is read with' : ''}.`,
    rows: finding.members.map((member) => ({ label: member.name || member.code || member.id, sub: member.with ? `with ${member.with}` : member.code || undefined, value: member.value ?? '(no value)' })),
    more: Math.max(0, finding.records - finding.members.length),
  });
}

function strengthHow(finding: PatternFinding): () => Derivation {
  const evidence = Object.entries(finding.evidence || {})
    .filter(([, value]) => value !== null && (typeof value !== 'object'))
    .slice(0, 12)
    .map(([key, value]) => ({ label: key, value: String(value) }));
  return () => ({
    title: `${finding.label}: strength`,
    value: String(Math.round(finding.strength)),
    formula: 'How sure the pattern is, 0 to 100: how far the values sit from the usual ones (or how clearly the kinds split), weighted up when a compliance test, calculation or report reads the attribute. The figures the profile read are listed.',
    rows: evidence,
  });
}

function ruleHow(finding: PatternFinding): () => Derivation {
  return () => ({
    title: `${finding.label}: candidate rule`,
    value: finding.expression || 'none',
    formula: finding.expression
      ? 'A rule expression, TRUE for a failing record, that would catch the records found. The reviewer previews it on every record before it suggests it; nothing is filed until a person approves.'
      : 'No rule can be written for this today: rules read one point in time, and this pattern is a move between two dates.',
    rows: finding.members.slice(0, 8).map((member) => ({ label: member.name || member.code || member.id, value: member.value ?? '(no value)' })),
  });
}

function textHow(title: string, value: string, formula: string): () => Derivation {
  return () => ({ title, value, formula });
}

function nodeMatches(node: PatternTreeNode, finding: PatternFinding): boolean {
  return node.findings.some((item) => item.key === finding.key);
}

/**
 * The Patterns tab of Data quality: what looks wrong in data no rule measures yet. The latest
 * data profile's findings, chosen by record type then attribute in the tree beside the panel
 * (?pattern=TYPE or TYPE/ATTRIBUTE), with "Profile the data" to run a new profile at the dates
 * on screen and "Normal for this data" to set a finding aside with a reason.
 * Published as the page's `dq-patterns` tab whether or not it is open.
 */
export function DqPatternsPanel({ active }: { active: boolean }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = params.get('pattern');
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);

  const [state, setState] = useState<PatternState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown>('OPEN');
  const [search, setSearch] = useState('');
  const [deciding, setDeciding] = useState<PatternFinding | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await graphqlQuery<{ dataPatterns: PatternState }, { status: string }>(DATA_PATTERNS_QUERY, { status: 'ALL' }, 'network-only');
      if (result.error) setError(result.error.message);
      else setError(null);
      const body = result.data?.dataPatterns;
      setState(body ? { ...body, findings: body.findings.filter((finding) => finding.status !== 'GONE') } : { available: true, run: null, job: null, findings: [] });
    } catch (err: any) {
      setError(err?.message || 'Could not read the data patterns.');
      setState({ available: true, run: null, job: null, findings: [] });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // While a profile is queued or running, read again until it finishes.
  const running = !!state?.job && ['QUEUED', 'RUNNING'].includes(state.job.status);
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => { void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  usePublishTab('dq-patterns', patternsTab(state, selected));

  const choose = (next: string | null) => {
    const query = new URLSearchParams(params.toString());
    if (next) query.set('pattern', next);
    else query.delete('pattern');
    // In place (History API): router.replace would render the server page again first.
    window.history.replaceState(null, '', `${pathname}?${query.toString()}`);
  };

  const findings = useMemo(() => (state?.findings || []).filter((finding) => finding.status === shown), [state, shown]);
  const tree = useMemo(() => patternTree(findings, shown === 'OPEN' ? state?.run?.coverage || [] : []), [findings, shown, state]);
  const shownTree = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return tree;
    return tree
      .map((node) => {
        const typeHit = node.id.toLowerCase().includes(term) || domainLabel(node.id).toLowerCase().includes(term);
        const children = typeHit ? node.children : node.children.filter((child) => child.label.toLowerCase().includes(term));
        return typeHit || children.length ? { ...node, children } : null;
      })
      .filter((node): node is PatternTreeNode => node !== null);
  }, [tree, search]);
  const selectedNode = useMemo(() => {
    if (!selected) return null;
    for (const node of tree) {
      if (node.id === selected) return node;
      const child = node.children.find((item) => item.id === selected);
      if (child) return child;
    }
    return null;
  }, [tree, selected]);
  const listed = useMemo(() => (selectedNode ? findings.filter((finding) => nodeMatches(selectedNode, finding)) : findings), [findings, selectedNode]);
  const counts = useMemo(() => (state ? patternCounts(state) : null), [state]);
  const coverage = state?.run?.coverage || [];
  const openFindings = useMemo(() => (state?.findings || []).filter((finding) => finding.status === 'OPEN'), [state]);
  const normalCount = (state?.findings || []).filter((finding) => finding.status === 'NORMAL').length;

  const profile = async () => {
    setBusy(true);
    setNotice(null);
    const result = await graphqlMutation<{ requestDataProfile: { status: string | null; errors: MutationErrors } }>(REQUEST_DATA_PROFILE_MUTATION, {
      asOfDate,
      knowledgeDate: knowledgeDate || null,
    });
    setBusy(false);
    const errors = result.data?.requestDataProfile.errors || [];
    if (result.error || errors.length) {
      setNotice(errors[0]?.message || result.error?.message || 'Could not start a profile.');
      return;
    }
    setNotice(result.data?.requestDataProfile.status === 'ALREADY_RUNNING' ? 'A profile is already running. This page reads it again when it finishes.' : 'Profile started. It reads every attribute of every record type, so it can take a few minutes.');
    await load();
  };

  const decide = async (finding: PatternFinding, status: 'NORMAL' | 'OPEN', why: string | null) => {
    setBusy(true);
    setNotice(null);
    const result = await graphqlMutation<{ setDataPatternStatus: { status: string | null; errors: MutationErrors } }>(SET_DATA_PATTERN_STATUS_MUTATION, {
      key: finding.key,
      status,
      reason: why,
    });
    setBusy(false);
    const errors = result.data?.setDataPatternStatus.errors || [];
    if (result.error || errors.length) {
      setNotice(errors[0]?.message || result.error?.message || 'Could not save the decision.');
      return;
    }
    setDeciding(null);
    setReason('');
    await load();
  };

  const columns = useMemo<ColDef<PatternFinding>[]>(() => [
    {
      colId: 'finding',
      headerName: 'Finding',
      minWidth: 280,
      flex: 2.2,
      autoHeight: true,
      wrapText: true,
      valueGetter: (cell) => cell.data?.label || '',
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        <div className="dq-pat-finding">
          <Derived className="dq-pat-label" name={cell.data.label} how={textHow(cell.data.label, cell.data.summary, `What the profile found on ${domainLabel(cell.data.domainCode)}${cell.data.attributeCode ? `, ${cell.data.attributeCode}` : ''}${cell.data.otherAttributeCode ? ` read with ${cell.data.otherAttributeCode}` : ''}.`)}>
            <strong>{cell.data.label}</strong>
          </Derived>
          <Derived className="dq-pat-sum" name="What was found" how={textHow('What was found', cell.data.summary, 'The profile\u2019s own words for the pattern, from the figures it read.')}>
            {cell.data.summary}
          </Derived>
          {cell.data.status === 'NORMAL' && cell.data.decidedReason && (
            <Derived className="dq-pat-sum" name="Why it is normal" how={textHow('Why it is normal', cell.data.decidedReason, 'The reason given when the finding was marked normal for this data. It comes back if more records show it.')}>
              <em>Normal: {cell.data.decidedReason}</em>
            </Derived>
          )}
        </div>
      ) : null,
    },
    {
      colId: 'kind',
      headerName: 'Kind',
      minWidth: 170,
      flex: 1,
      autoHeight: true,
      wrapText: true,
      valueGetter: (cell) => (cell.data ? kindWords(cell.data.kind) : ''),
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        <div className="dq-pat-wrap"><Derived name="Kind" how={textHow('Kind', kindWords(cell.data.kind), 'The kind of pattern: how the profile looked at the values to find it.')}>{kindWords(cell.data.kind)}</Derived></div>
      ) : null,
    },
    {
      colId: 'records',
      headerName: 'Records',
      width: 120,
      type: 'numericColumn',
      valueGetter: (cell) => (cell.data ? (cell.data.kind === 'UNMEASURED' ? -1 : cell.data.records) : null),
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        cell.data.kind === 'UNMEASURED'
          ? <Derived name="Records" how={textHow('Records', 'no rule', 'No records look wrong: no rule checks this attribute, and something reads it.')}>no rule</Derived>
          : <Derived name="Records" how={recordsHow(cell.data)}>{cell.data.records.toLocaleString()} of {cell.data.population.toLocaleString()}</Derived>
      ) : null,
    },
    {
      colId: 'strength',
      headerName: 'Strength',
      width: 130,
      type: 'numericColumn',
      sort: 'desc',
      valueGetter: (cell) => cell.data?.strength ?? null,
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        <Derived name="Strength" how={strengthHow(cell.data)}>{Math.round(cell.data.strength)}</Derived>
      ) : null,
    },
    {
      colId: 'rule',
      headerName: 'Candidate rule',
      minWidth: 220,
      flex: 1.4,
      autoHeight: true,
      wrapText: true,
      valueGetter: (cell) => cell.data?.expression || '',
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        <div className="dq-pat-wrap">
          <Derived name="Candidate rule" how={ruleHow(cell.data)}>
            {cell.data.expression ? <code className="dq-pat-rule">{cell.data.expression}</code> : <span className="dq-pat-quiet">None today</span>}
          </Derived>
        </div>
      ) : null,
    },
    {
      colId: 'decide',
      headerName: '',
      width: 190,
      sortable: false,
      cellRenderer: (cell: ICellRendererParams<PatternFinding>) => cell.data ? (
        cell.data.status === 'OPEN'
          ? <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setDeciding(cell.data!); setReason(''); }}>Normal for this data</button>
          : <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { void decide(cell.data!, 'OPEN', null); }}>Open again</button>
      ) : null,
    },
  ], [busy]);

  const run = state?.run;
  const job = state?.job;
  const datesDiffer = !!run && (run.asOf !== asOfDate);

  return (
    <div className="dq-pat" hidden={!active}>
      <div className="dq-pat-bar">
        <div className="dq-pat-status">
          {!state && 'Reading the latest data profile\u2026'}
          {state && !state.available && 'Data profiles are not set up in this database yet.'}
          {state?.available && !run && !running && 'No data profile yet. Profile the data to look at every attribute of every record type.'}
          {run && (
            <>
              Profiled as of{' '}
              <Derived name="Profiled as of" how={textHow('Profiled as of', run.asOf, `The As Of date the profile read values at. Known: ${run.knowledge}. Moves were measured against ${run.compareTo || 'no earlier date'}.`)}><strong>{run.asOf}</strong></Derived>
              , known{' '}
              <Derived name="Profiled known" how={textHow('Profiled known', run.knowledge, 'The Known (knowledge) instant the profile read values at: only what had arrived by then.')}><strong>{run.knowledge.slice(0, 10)}</strong></Derived>
              {' '}· finished {run.finishedAt.slice(0, 16).replace('T', ' ')}
              {datesDiffer && <span className="dq-pat-warn"> · the dates on screen differ; profile again to read at {asOfDate}</span>}
            </>
          )}
          {running && <span className="dq-pat-running"> · a profile is {job!.status === 'QUEUED' ? 'waiting to start' : 'running'}</span>}
          {job?.status === 'FAILED' && <span className="dq-pat-warn"> · the last profile failed: {job.error || 'no reason given'}</span>}
        </div>
        <div className="dq-seg" role="group" aria-label="Show findings">
          <button type="button" className={shown === 'OPEN' ? 'active' : ''} aria-pressed={shown === 'OPEN'} onClick={() => setShown('OPEN')}>Open</button>
          <button type="button" className={shown === 'NORMAL' ? 'active' : ''} aria-pressed={shown === 'NORMAL'} onClick={() => setShown('NORMAL')}>Marked normal</button>
        </div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || running || state?.available === false} onClick={() => { void profile(); }}>Profile the data</button>
      </div>

      {(error || notice) && <div className={error ? 'dq-error' : 'dq-pat-notice'}>{error || notice}</div>}

      {deciding && (
        <form className="dq-pat-decide" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) void decide(deciding, 'NORMAL', reason.trim()); }}>
          <h4>Normal for this data: {deciding.label}</h4>
          <p>Say why this is normal here. The finding is set aside, and comes back only if more records show it.</p>
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="For example: our fixed-rate notes carry a spread over the swap curve" aria-label="Why it is normal" />
          <div className="dq-pat-decide-actions">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !reason.trim()}>Save</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDeciding(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="dq-pat-layout">
        <nav className="dq-pat-tree" aria-label="Record types and attributes">
          <input type="search" value={search} placeholder="Search types and attributes" aria-label="Search types and attributes" onChange={(event) => setSearch(event.target.value)} />
          <div role="tree" aria-label="Record types and attributes">
            <button type="button" role="treeitem" aria-selected={!selected} className={`dq-pat-item${!selected ? ' is-selected' : ''}`} onClick={() => choose(null)}>
              All record types
            </button>
            {shownTree.length === 0 && <div className="dq-pat-none">{search ? 'Nothing matches.' : shown === 'OPEN' ? 'No open findings.' : 'Nothing marked normal.'}</div>}
            {shownTree.map((node) => {
              const open = !!selected && (selected === node.id || selected.startsWith(`${node.id}/`)) || !!search.trim();
              return (
                <div key={node.id} role="group">
                  <button type="button" role="treeitem" aria-expanded={open} aria-selected={selected === node.id} className={`dq-pat-item${selected === node.id ? ' is-selected' : ''}`} onClick={() => choose(node.id)}>
                    <span className="dq-pat-chev" aria-hidden>{open ? '\u25BE' : '\u25B8'}</span>
                    {domainLabel(node.id)}
                  </button>
                  {open && node.children.map((child) => (
                    <button key={child.id} type="button" role="treeitem" aria-selected={selected === child.id} className={`dq-pat-item dq-pat-child${selected === child.id ? ' is-selected' : ''}`} onClick={() => choose(child.id)}>
                      {child.label}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </nav>

        <section className="dq-pat-panel">
          {counts && run && shown === 'OPEN' && (
            <div className="dq-pat-facts">
              <div>
                <span>Open findings</span>
                <strong><Derived name="Open findings" how={findingsHow('Open findings', 'Findings of the latest profile nobody has marked normal, strongest first.', openFindings)}>{counts.open.toLocaleString()}</Derived></strong>
              </div>
              <div>
                <span>Records involved</span>
                <strong><Derived name="Records involved" how={findingsHow('Records involved', 'The records each open finding involves, added up (a record in two findings counts twice). Attributes with no rule count none.', openFindings.filter((finding) => finding.kind !== 'UNMEASURED'))}>{counts.records.toLocaleString()}</Derived></strong>
              </div>
              <div>
                <span>Attributes measured</span>
                <strong>
                  <Derived name="Attributes measured" how={() => ({
                    title: 'Attributes measured',
                    value: `${counts.measured} of ${counts.attributes}`,
                    formula: 'Attributes holding data, counted once per record type. Measured means an active rule checks it or it is required. By type, the most unmeasured first.',
                    rows: coverage.slice().sort((a, b) => b.unmeasured - a.unmeasured).slice(0, 40).map((row) => ({ label: domainLabel(row.domainCode), sub: `${row.records.toLocaleString()} records`, value: `${row.measured} of ${row.attributes}` })),
                    more: Math.max(0, coverage.length - 40),
                  })}>{counts.measured.toLocaleString()} of {counts.attributes.toLocaleString()}</Derived>
                </strong>
              </div>
              <div>
                <span>Marked normal</span>
                <strong><Derived name="Marked normal" how={findingsHow('Marked normal', 'Findings a person or an approved review marked normal for this data, with a reason.', (state?.findings || []).filter((finding) => finding.status === 'NORMAL'))}>{normalCount.toLocaleString()}</Derived></strong>
              </div>
            </div>
          )}
          {run && run.notes.length > 0 && shown === 'OPEN' && <p className="dq-pat-note">{run.notes.join(' ')}</p>}
          <AppGrid<PatternFinding>
            rows={listed}
            columns={columns}
            getRowId={(row) => row.key}
            autoRowHeight
            rowGroupPanelShow="never"
            autoHeight
            suppressContextMenu
            loading={!state}
            emptyMessage={shown === 'OPEN' ? (run ? 'No open findings here.' : 'Profile the data to see what looks wrong where no rule checks it.') : 'Nothing marked normal here.'}
          />
        </section>
      </div>
    </div>
  );
}
