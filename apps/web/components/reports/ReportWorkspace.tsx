'use client';

/**
 * One report template for one record: Design, Preview, Data, Checks and Runs. The page
 * is laid out on the server and drawn here as it prints. Every figure answers
 * right-click. Design is the visual designer (ReportDesigner); in Preview a designer
 * clicks a figure to edit its formula. Changes are previewed at once, saved as a draft
 * and published.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { usePublishTabs } from '@/lib/view-context';
import { reportTabs } from '@tapestrai/graphql/src/lib/report-tabs';
import { withPointer } from '@tapestrai/graphql/src/lib/report-engine/interpret';
import {
  DISCARD_DRAFT_MUTATION,
  PUBLISH_MUTATION,
  REPORT_FILE_QUERY,
  REPORT_RUNS_QUERY,
  SAVE_DRAFT_MUTATION,
  fetchPreview,
  formulaAt,
  startRun,
  type Preview,
  type ReportDefinition,
  type ReportRunRow,
  type ReportTemplateRow,
} from '@/lib/report-builder';
import { ReportCanvas } from './ReportCanvas';
import { ReportDesigner } from './ReportDesigner';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';

export type ReportTab = 'design' | 'preview' | 'data' | 'checks' | 'runs';
export const REPORT_TABS: Array<{ key: ReportTab; label: string }> = [
  { key: 'design', label: 'Design' },
  { key: 'preview', label: 'Preview' },
  { key: 'data', label: 'Data' },
  { key: 'checks', label: 'Checks' },
  { key: 'runs', label: 'Runs' },
];

type MutationResult = { template: ReportTemplateRow | null; errors: Array<{ message: string }> };

/** A run's checks in a word: a check that could not be worked out (no data) is not a failed tie-out. */
type CheckLike = { ties: boolean; difference: number | null };
const evaluable = (checks: CheckLike[] | null | undefined) => (checks ?? []).filter((c) => c.difference !== null);
const checkSummary = (checks: CheckLike[] | null | undefined) => {
  if (!(checks ?? []).length) return 'None';
  const e = evaluable(checks);
  if (!e.length) return 'Not checked';
  const off = e.filter((c) => !c.ties).length;
  return off ? `${off} off` : 'Tie';
};
const checkTone = (checks: CheckLike[] | null | undefined) => {
  const e = evaluable(checks);
  return !e.length ? undefined : e.every((c) => c.ties) ? 'rpt-ok' : 'rpt-bad';
};

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ReportWorkspace({
  template,
  entityId,
  tab,
  onTab,
  onTemplateChanged,
  publish = true,
  band: bandProp,
  onBand,
}: {
  template: ReportTemplateRow;
  entityId: string | null;
  tab: ReportTab;
  onTab: (tab: ReportTab) => void;
  onTemplateChanged: (template: ReportTemplateRow) => void;
  /** Publish the tabs to the assistant (off when embedded in another page that publishes its own). */
  publish?: boolean;
  /** The Design tab's selected band or setting, when the page keeps it in the URL. */
  band?: string | null;
  onBand?: (band: string | null) => void;
}) {
  const asOfDate = useTemporalStore((s) => s.asOfDate);
  const knowledgeDate = useTemporalStore((s) => s.knowledgeDate);
  const [using, setUsing] = useState<'published' | 'draft'>('published');
  const [working, setWorking] = useState<ReportDefinition | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<ReportRunRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<{ origin?: string; bind?: string } | null>(null);
  const [formula, setFormula] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  /** The Design tab's zoom; 0 fits the page to the width the designer leaves it. */
  const [designZoom, setDesignZoom] = useState(0);
  const [jsonDraft, setJsonDraft] = useState<string | null>(null);
  const [bandLocal, setBandLocal] = useState<string | null>(null);
  const band = onBand ? bandProp ?? null : bandLocal;
  const setBand = onBand ?? setBandLocal;
  // Undo and redo for the designer: earlier definitions, and those undone.
  const [undo, setUndo] = useState<ReportDefinition[]>([]);
  const [redo, setRedo] = useState<ReportDefinition[]>([]);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const relayout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shown: ReportDefinition = working ?? (using === 'draft' && template.draft ? template.draft : template.definition);
  const { openDerived } = useAttributeInspect();
  /** A count on these tabs answers right-click with what it counts. */
  const counted = (title: string, value: string, formula: string) => ({
    'data-derived': '',
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      openDerived({ title, value, formula });
    },
  });

  const load = useCallback(
    async (definition?: ReportDefinition | null) => {
      if (!entityId) return;
      setLoading(true);
      setError(null);
      try {
        const p = await fetchPreview({
          templateId: template.id,
          entityId,
          asOfDate,
          knowledgeDate,
          use: definition ? 'edit' : using,
          definition: definition ?? undefined,
        });
        setPreview(p);
      } catch (e) {
        setError((e as Error).message);
        setPreview(null);
      } finally {
        setLoading(false);
      }
    },
    [template.id, entityId, asOfDate, knowledgeDate, using],
  );

  const loadRuns = useCallback(async () => {
    if (!entityId) return;
    const r = await graphqlQuery<{ reportRuns: ReportRunRow[] }>(REPORT_RUNS_QUERY, { templateId: template.id, entityId }, 'network-only');
    setRuns(r.data?.reportRuns ?? []);
  }, [template.id, entityId]);

  useEffect(() => {
    setWorking(null);
    setSelected(null);
    setUndo([]);
    setRedo([]);
    void load(null);
  }, [load]);
  useEffect(() => () => {
    if (relayout.current) clearTimeout(relayout.current);
  }, []);

  /** Lay the page out again shortly after the last change, so typing does not send a request per key. */
  const scheduleLoad = (next: ReportDefinition) => {
    if (relayout.current) clearTimeout(relayout.current);
    relayout.current = setTimeout(() => void load(next), 450);
  };
  /** A designer's change. Quick edits of one input (same key within two seconds) are one undo step. */
  const edit = (next: ReportDefinition, key?: string) => {
    const now = Date.now();
    const same = key && lastKey.current?.key === key && now - lastKey.current.at < 2000;
    if (!same) setUndo((u) => [...u.slice(-49), shown]);
    lastKey.current = key ? { key, at: now } : null;
    setRedo([]);
    setWorking(next);
    setNote(null);
    scheduleLoad(next);
  };
  const stepBack = () => {
    const prev = undo[undo.length - 1];
    if (!prev) return;
    setUndo(undo.slice(0, -1));
    setRedo((r) => [...r, shown]);
    lastKey.current = null;
    setWorking(prev);
    scheduleLoad(prev);
  };
  const stepForward = () => {
    const next = redo[redo.length - 1];
    if (!next) return;
    setRedo(redo.slice(0, -1));
    setUndo((u) => [...u, shown]);
    lastKey.current = null;
    setWorking(next);
    scheduleLoad(next);
  };
  /** The expression builder's "Try it": the formula worked out for this record against the definition being edited. */
  const probe = async (formula: string, from?: string, format?: string) => {
    if (!entityId) return null;
    try {
      const p = await fetchPreview({ templateId: template.id, entityId, asOfDate, knowledgeDate, use: 'edit', definition: shown, probes: [{ formula, from, format }] });
      return p.probes?.[0] ?? null;
    } catch (e) {
      return { formula, from, value: null, display: null, error: (e as Error).message, rows: 0 };
    }
  };
  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const story = useMemo(() => reportTabs(preview ? (preview as any) : null, runs, shown), [preview, runs, shown]);
  usePublishTabs(publish ? story : {});

  const canDesign = template.canDesign;
  const selectedBinding = selected?.bind && preview ? preview.bindings[selected.bind] : undefined;
  const marked = useMemo(() => new Set(selectedBinding?.kind === 'derived' ? selectedBinding.inputs : []), [selectedBinding]);
  const select = (box: { origin?: string; bind?: string }) => {
    setSelected(box);
    setFormula(formulaAt(shown, box.origin) ?? '');
    setNote(null);
  };

  const previewChange = async () => {
    if (!selected?.origin) return;
    const next = withPointer(shown, selected.origin, formula);
    setUndo((u) => [...u.slice(-49), shown]);
    setRedo([]);
    setWorking(next);
    await load(next);
  };

  const mutate = async (mutation: string, variables: Record<string, unknown>, done: string) => {
    const r = await graphqlMutation<Record<string, MutationResult>>(mutation, variables);
    const result = r.data ? Object.values(r.data)[0] : null;
    if (r.error || !result || result.errors.length) {
      setNote(r.error?.message ?? result?.errors.map((e) => e.message).join(' ') ?? 'It could not be saved.');
      return false;
    }
    if (result.template) onTemplateChanged(result.template);
    setNote(done);
    return true;
  };

  const saveDraft = async () => {
    if (await mutate(SAVE_DRAFT_MUTATION, { templateId: template.id, definition: shown }, 'Saved as a draft. Runs still use the published version.')) {
      setWorking(null);
      setUsing('draft');
    }
  };
  const publishNow = async () => {
    if (await mutate(PUBLISH_MUTATION, { templateId: template.id, definition: shown, note: 'Published from the preview' }, 'Published. New runs use this version.')) {
      setWorking(null);
      setUsing('published');
    }
  };
  const discard = async () => {
    setWorking(null);
    setSelected(null);
    setUndo([]);
    setRedo([]);
    if (template.draft) await mutate(DISCARD_DRAFT_MUTATION, { templateId: template.id }, 'Draft discarded.');
    // Show the published version again, even when nothing else changed to trigger a reload.
    if (using === 'published') await load(null);
    else setUsing('published');
  };

  const run = async () => {
    if (!entityId) return;
    setRunning(true);
    setNote(null);
    try {
      const r = await startRun({ templateId: template.id, entityId, asOfDate, knowledgeDate });
      setNote(
        r.status === 'COMPLETED'
          ? `Run kept: ${r.pageCount} ${template.canvas === 'deck' ? 'slides' : 'pages'}, ${r.figureCount} figures, as ${r.formats.map((f) => (f === 'pptx' ? 'PowerPoint' : f === 'xlsx' ? 'Excel' : 'PDF')).join(' and ')}.${r.error ? ` ${r.error}` : ''}`
          : `The run was kept, but its file was not: ${r.error}`,
      );
      await loadRuns();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const download = async (runId: string, format = 'pdf') => {
    const r = await graphqlQuery<{ reportRunFileUrl: string | null }>(REPORT_FILE_QUERY, { runId, format }, 'network-only');
    if (r.data?.reportRunFileUrl) window.open(r.data.reportRunFileUrl, '_blank', 'noopener');
    else setNote('The file for this run is not available.');
  };

  if (!entityId) return <p className="rpt-quiet">Choose a record to preview this report for it.</p>;

  return (
    <div className="rpt-workspace">
      <div className="da-tabs" role="tablist">
        {REPORT_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : undefined} onClick={() => onTab(t.key)}>
            {t.label}
          </button>
        ))}
        <span className="rpt-toolbar">
          {canDesign && template.draft && !working && (
            <label>
              Show
              <select value={using} onChange={(e) => setUsing(e.target.value as 'published' | 'draft')}>
                <option value="published">Published (v{template.version})</option>
                <option value="draft">Draft</option>
              </select>
            </label>
          )}
          {working && <span className="rpt-badge">Unsaved change</span>}
          {(tab === 'preview' || tab === 'design') && (
            <label>
              Zoom
              <select value={tab === 'design' ? designZoom : zoom} onChange={(e) => (tab === 'design' ? setDesignZoom : setZoom)(Number(e.target.value))}>
                {tab === 'design' && <option value={0}>Fit to width</option>}
                <option value={0.6}>60%</option>
                <option value={0.75}>75%</option>
                <option value={1}>100%</option>
                <option value={1.25}>125%</option>
              </select>
            </label>
          )}
        </span>
      </div>

      {canDesign && (working || template.draft) && (
        <div className="rpt-designer" role="region" aria-label="Unpublished changes">
          <span>{working ? 'You have an unsaved change to this template.' : `A draft is saved (${template.draftUpdatedAt ? when(template.draftUpdatedAt) : 'not yet published'}). Runs use the published version (v${template.version}).`}</span>
          {working && <button className="btn" onClick={saveDraft} disabled={loading}>Save draft</button>}
          <button className="btn btn-primary" onClick={publishNow} disabled={loading}>Publish</button>
          <button className="btn" onClick={discard} disabled={loading}>Discard changes</button>
        </div>
      )}
      {note && <p className="rpt-note">{note}</p>}
      {error && <p className="rpt-error">{error}</p>}
      {preview?.invalid.length ? (
        <div className="rpt-error">
          <strong>This definition cannot be laid out:</strong>
          <ul>{preview.invalid.slice(0, 12).map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      ) : null}

      {tab === 'design' && (
        <ReportDesigner
          definition={shown}
          preview={preview}
          loading={loading}
          readOnly={!canDesign}
          selection={band}
          onSelect={setBand}
          onChange={edit}
          onUndo={stepBack}
          onRedo={stepForward}
          canUndo={undo.length > 0}
          canRedo={redo.length > 0}
          probe={probe}
          zoom={designZoom}
        />
      )}

      {tab === 'preview' && (
        <>
          {canDesign && selected?.origin && (
            <div className="rpt-formula">
              <div className="rpt-formula-head">
                <span>
                  {selectedBinding ? selectedBinding.label : 'Text'} <code>{selected.origin}</code>
                </span>
                <button className="rpt-link" onClick={() => setSelected(null)}>Close</button>
              </div>
              <textarea value={formula} onChange={(e) => setFormula(e.target.value)} rows={formula.length > 90 ? 4 : 2} spellCheck={false} aria-label="Formula" />
              <div className="rpt-formula-actions">
                <button className="btn" onClick={previewChange} disabled={loading}>Preview change</button>
                {selectedBinding?.kind === 'derived' && <span className="rpt-quiet">{marked.size} inputs are marked on the page.</span>}
              </div>
            </div>
          )}
          {canDesign && !selected && <p className="rpt-quiet">Click a figure to see and edit its formula. Right-click it for its sources.</p>}
          {loading && !preview && <p className="rpt-quiet">Laying out the report…</p>}
          {preview?.report && preview.dates && (
            <div className={loading ? 'rpt-stale' : undefined}>
              <ReportCanvas
                report={preview.report as any}
                bindings={preview.bindings}
                zoom={zoom}
                dates={preview.dates}
                selectedOrigin={selected?.origin}
                marked={marked}
                onSelect={canDesign ? select : undefined}
              />
            </div>
          )}
        </>
      )}

      {tab === 'data' && preview && (
        <div className="rpt-panel">
          <table className="rpt-table">
            <thead>
              <tr><th>Query</th><th>Rows read</th><th>Runs for</th></tr>
            </thead>
            <tbody>
              {preview.queries.map((q) => (
                <tr key={q.key}>
                  <td>{q.label ?? q.key}</td>
                  <td className="num" {...counted(`Rows read: ${q.label ?? q.key}`, String(q.rows), q.per ? `The rows the query returned across the ${q.parents} rows of ${q.per} it ran for, read as you at these dates.` : 'The rows the query returned for this record, read as you at these dates. Records you cannot see are not counted.')}>{q.rows}</td>
                  <td>{q.per ? `each of ${q.parents} rows of ${q.per}` : 'the record'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rpt-quiet">Read in {preview.timings.readMs} ms with {preview.timings.calls} grid reads; laid out in {preview.timings.layoutMs} ms.</p>
          <h3 className="rpt-h3">Definition</h3>
          {canDesign ? (
            <>
              <textarea className="rpt-json" value={jsonDraft ?? JSON.stringify(shown, null, 2)} onChange={(e) => setJsonDraft(e.target.value)} spellCheck={false} aria-label="Definition" />
              <div className="rpt-formula-actions">
                <button
                  className="btn"
                  onClick={async () => {
                    try {
                      const next = JSON.parse(jsonDraft ?? JSON.stringify(shown));
                      setUndo((u) => [...u.slice(-49), shown]);
                      setRedo([]);
                      setWorking(next);
                      setJsonDraft(null);
                      await load(next);
                      onTab('preview');
                    } catch (e) {
                      setNote(`The definition is not valid JSON: ${(e as Error).message}`);
                    }
                  }}
                >
                  Preview this definition
                </button>
              </div>
            </>
          ) : (
            <pre className="rpt-json">{JSON.stringify(shown, null, 2)}</pre>
          )}
        </div>
      )}

      {tab === 'checks' && preview && (
        <div className="rpt-panel">
          {preview.checks.length ? (
            <table className="rpt-table">
              <thead><tr><th>Check</th><th>Result</th><th>Difference</th></tr></thead>
              <tbody>
                {preview.checks.map((c) => {
                  const how = preview.bindings[c.bind];
                  const diff = c.difference === null ? null : c.difference.toLocaleString('en-US', { maximumFractionDigits: 2 });
                  return (
                    <tr key={c.key}>
                      <td>{c.label}</td>
                      <td className={c.difference === null ? undefined : c.ties ? 'rpt-ok' : 'rpt-bad'}>{c.difference === null ? 'Not checked: no data for it' : c.ties ? 'Ties' : 'Off'}</td>
                      <td className="num" {...(diff === null ? {} : counted(`Check: ${c.label}`, diff, how?.kind === 'derived' ? `${how.formula} (should be zero; it ties within the check's tolerance)` : 'The difference the check works out; zero when it ties.'))}>{diff ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p className="rpt-quiet">This template has no tie-out checks.</p>
          )}
          <h3 className="rpt-h3">Problems</h3>
          {preview.problems.length ? <ul>{preview.problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="rpt-quiet">None: every query read and every formula worked out.</p>}
          {preview.events && (
            <p className="rpt-quiet">
              {preview.report?.pages.length} pages. Tables continued {preview.events.tableContinued} times; {preview.events.groupsMoved} groups moved to stay with their rows; {preview.events.shrunk} figures shrunk to fit their card.
            </p>
          )}
        </div>
      )}

      {tab === 'runs' && (
        <div className="rpt-panel">
          <div className="rpt-formula-actions">
            <button className="btn btn-primary" onClick={run} disabled={running}>{running ? 'Running…' : template.canvas === 'deck' ? 'Run and keep the PowerPoint and PDF' : template.canvas === 'workbook' ? 'Run and keep the Excel and PDF' : 'Run and keep the PDF'}</button>
            <span className="rpt-quiet">Runs the published version (v{template.version}) as of {asOfDate}.</span>
          </div>
          {runs === null ? (
            <p className="rpt-quiet">Loading runs…</p>
          ) : runs.length === 0 ? (
            <p className="rpt-quiet">No runs are kept for this record yet.</p>
          ) : (
            <table className="rpt-table">
              <thead>
                <tr><th>Run</th><th>By</th><th>As of</th><th>Known at</th><th>Pages</th><th>Figures</th><th>Checks</th><th>Version</th><th>File</th></tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.createdAt)}</td>
                    <td>{r.createdByLabel ?? ''}</td>
                    <td>{r.asOfDate}</td>
                    <td>{when(r.knowledgeAt)}</td>
                    <td className="num" {...counted('Pages', String(r.pageCount ?? ''), "The pages in this run's PDF, as laid out when it ran.")}>{r.pageCount ?? ''}</td>
                    <td className="num" {...counted('Figures', String(r.figureCount ?? ''), 'The figures this run printed and kept in its figure ledger, each with the record it was read from or the formula it was worked out from.')}>{r.figureCount ?? ''}</td>
                    <td className={checkTone(r.checks)}>{checkSummary(r.checks)}</td>
                    <td className="num">v{r.templateVersion}</td>
                    <td>
                      {r.hasFile
                        ? (r.formats?.length ? r.formats : ['pdf']).map((f) => (
                            <button key={f} className="rpt-link rpt-file" onClick={() => download(r.id, f)}>
                              {f === 'pptx' ? 'PowerPoint' : f === 'xlsx' ? 'Excel' : 'PDF'}
                            </button>
                          ))
                        : r.errorMessage ?? ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
