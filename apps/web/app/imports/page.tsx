'use client';

import type { SavedMapInfo } from '@/components/feeds/MapChoice';
import type { ICellRendererParams } from 'ag-grid-community';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { LoadReview } from '@/components/feeds/LoadReview';
import { usePublishViewContext } from '@/lib/view-context';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { RUNNABLE_WORKFLOWS_QUERY, START_RUN, type WorkflowSummary } from '@/lib/workflows';
import type { ColumnAssignment, MappingTarget } from '@/lib/feeds/suggest';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';

interface InstanceSummary {
  id: string;
  fileName: string;
  rowCount: number;
  status: string;
  receivedAt: string;
  completedAt: string | null;
  asOfDate: string | null;
  errorMessage: string | null;
  mapName: string | null;
  mapSaved: boolean;
  resolutions?: { domainCode: string; fileCode: string; fileName: string; asOf: string; via: 'code' | 'identifier' | 'name'; message: string; candidates: { id: string; code: string; name: string }[]; identifiers: { attributeCode: string; value: string }[] }[];
  runs: { startedAt: string; completedAt: string; asOfDate: string; status: string; created: number; matched: number; failed: number }[];
  resultSummary: {
    created: number;
    matched: number;
    failed: number;
    attributesCreated: number;
    attributesUpdated: number;
    attributesUnchanged: number;
    relationshipsMatched: number;
    relationshipsCreated?: number;
  } | null;
}

interface InstanceDetail extends InstanceSummary {
  sourceCode?: string | null;
  intake?: { method: string; note: string | null; profile: { format: string; pages: number | null; route: string; reasons: string[] } | null } | null;
  tables?: { id: string; name: string; rowCount: number; columnCount: number }[];
  tableId?: string | null;
  lastIssues?: { rejects: { kind: 'record' | 'value' | 'link'; domainCode: string; entityCode: string; attributeCode?: string; value?: string; message: string }[]; total: number } | null;
  columnMappings: ColumnAssignment[];
  loadWaves: string[][];
  savedMap?: SavedMapInfo | null;
  mapChoice?: 'MAP' | 'FILE' | null;
  mapChangeReason?: string | null;
}

interface ReferenceListCatalog {
  listCode: string;
  values: { code: string; label: string; synonyms?: string[] | null }[];
}

interface QueueResponse {
  sourceCode: string;
  name: string;
  description: string;
  targets: MappingTarget[];
  lists: ReferenceListCatalog[];
  sources?: { code: string; name: string }[];
  instances: InstanceSummary[];
}

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function formatWhen(value: string | null) {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function resultText(instance: InstanceSummary) {
  if (instance.status === 'NEEDS_RESOLUTION') {
    const count = instance.resolutions?.length || 0;
    return count ? `${count} ${count === 1 ? 'row matches' : 'rows match'} more than one record` : 'Needs a decision';
  }
  if (!instance.resultSummary) return instance.status === 'READY' ? 'Stored, not processed' : instance.status;
  const summary = instance.resultSummary;
  const entities = summary.created === 0 && summary.failed === 0
    ? `${summary.matched} matched`
    : `${summary.created} created · ${summary.matched} matched${summary.failed ? ` · ${summary.failed} failed` : ''}`;
  const attributes = summary.attributesUpdated
    ? `attributes updated ${summary.attributesUpdated}`
    : summary.attributesCreated
      ? `attributes created ${summary.attributesCreated}`
      : `attributes unchanged ${summary.attributesUnchanged}`;
  const links = summary.relationshipsCreated ? ` · ${summary.relationshipsCreated.toLocaleString()} links` : '';
  return `${entities} · ${attributes}${links}`;
}

export default function PositionFilePage() {
  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [asOfMode, setAsOfMode] = useState<'today' | 'specific'>('specific');
  const [asOfDate, setAsOfDate] = useState(todayIso());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mappingRevision, setMappingRevision] = useState(0);
  const router = useRouter();

  /** Starts the File intake workflow on a stored file and opens the run, which steps through mapping, checks and promote. */
  async function startGuided(instanceId: string) {
    setBusy('guide');
    setError(null);
    try {
      const found = await graphqlQuery<{ workflows: WorkflowSummary[] }>(RUNNABLE_WORKFLOWS_QUERY, {}, 'network-only');
      if (found.error) throw new Error(found.error.message);
      const intake = (found.data?.workflows || []).find((workflow) => workflow.code === 'FILE_INTAKE' && workflow.publishedVersion);
      if (!intake) throw new Error('The File intake workflow is not published for this client. Create it from New workflow, File intake, and publish it.');
      const started = await graphqlMutation<{ startWorkflowRun: { run: { id: string } | null; errors: Array<{ message: string }> } }>(START_RUN, { workflowId: intake.id, input: { importInstanceId: instanceId } });
      const runId = started.data?.startWorkflowRun.run?.id;
      if (!runId) throw new Error(started.error?.message || started.data?.startWorkflowRun.errors[0]?.message || 'The run could not be started');
      router.push(`/workflows/runs/${runId}`);
    } catch (err: any) {
      setError(err.message);
      setBusy(null);
    }
  }

  usePublishViewContext(
    detail
      ? {
          activity: 'viewing',
          kind: 'import-file',
          label: detail.fileName,
          id: detail.id,
          summary: `${detail.status} · ${detail.rowCount} rows`,
          snapshot: {
            fileName: detail.fileName,
            status: detail.status,
            rowCount: detail.rowCount,
            asOfDate: detail.asOfDate,
            sourceCode: queue?.sourceCode,
            resultSummary: detail.resultSummary,
            mappedColumns: detail.columnMappings.length,
          },
        }
      : queue
        ? {
            activity: 'viewing',
            kind: 'import',
            label: queue.name || 'Load data',
            summary: `${queue.instances.length} files`,
          }
        : null
  );

  async function refreshQueue() {
    const response = await fetch('/api/feeds/position-file');
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The import queue is unavailable');
    setQueue(body);
    return body as QueueResponse;
  }

  useEffect(() => {
    refreshQueue().catch((err) => setError(err.message));
    // A link from Import maps opens one file: /imports?file=<id>.
    const file = new URLSearchParams(window.location.search).get('file');
    if (file) void selectInstance(file);
    // Read once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openDetail(instance: InstanceDetail) {
    setDetail(instance);
    setError(null);
    if (instance.asOfDate) {
      setAsOfDate(instance.asOfDate);
      setAsOfMode('specific');
    }
  }

  async function selectInstance(id: string) {
    setBusy('open');
    setError(null);
    try {
      const response = await fetch(`/api/feeds/position-file/${id}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'The instance could not be opened');
      openDetail(body);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  const fileColumns = useMemo<ColDef<InstanceSummary>[]>(() => [
    { field: 'receivedAt', headerName: 'Received', minWidth: 180, valueFormatter: (params) => formatWhen(params.value) },
    { field: 'fileName', headerName: 'File', minWidth: 200, flex: 1.2 },
    {
      colId: 'map',
      headerName: 'Map',
      minWidth: 160,
      valueGetter: (params) => params.data ? (params.data.mapSaved ? (params.data.mapName || 'Saved map') : (params.data.mapName || 'New file')) : '',
    },
    { field: 'rowCount', headerName: 'Rows', minWidth: 100, filter: 'agNumberColumnFilter' },
    { field: 'status', headerName: 'Status', minWidth: 120 },
    {
      colId: 'result',
      headerName: 'Result',
      minWidth: 220,
      flex: 1.2,
      autoHeight: true,
      wrapText: true,
      valueGetter: (params) => params.data ? resultText(params.data) : '',
    },
    {
      colId: 'review',
      headerName: '',
      width: 210,
      sortable: false,
      filter: false,
      cellRenderer: (params: ICellRendererParams<InstanceSummary>) => {
        const row = params.data;
        if (!row) return null;
        const opening = params.context?.busy != null;
        return (
          <span style={{ display: 'flex', gap: 6, alignItems: 'center', height: '100%' }}>
            <button type="button" className="btn btn-sm" disabled={opening} onClick={() => params.context?.open(row.id)}>
              {params.context?.busy === 'open' ? 'Opening…' : 'Review'}
            </button>
            <button type="button" className="btn btn-sm" disabled={opening} title="Step through mapping, checks and promote as one guided run" onClick={() => params.context?.guide(row.id)}>
              {params.context?.busy === 'guide' ? 'Starting…' : 'Guided run'}
            </button>
          </span>
        );
      },
    },
  ], []);

  function chosenDate() {
    return asOfMode === 'today' ? todayIso() : asOfDate;
  }

  function updateAssignment(index: number, next: ColumnAssignment) {
    setDetail((current) => {
      if (!current) return current;
      const columnMappings = current.columnMappings.slice();
      columnMappings[index] = next;
      return { ...current, columnMappings };
    });
  }

  async function reloadFile(instanceId: string) {
    setBusy('reload');
    setError(null);
    try {
      const response = await fetch(`/api/feeds/position-file/${instanceId}/refresh`, { method: 'POST' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'The file could not be read again');
      setMappingRevision((revision) => revision + 1);
      openDetail(body);
      await refreshQueue();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function selectTable(instanceId: string, tableId: string) {
    setBusy('reload');
    setError(null);
    try {
      const response = await fetch(`/api/feeds/position-file/${instanceId}/table`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'The table could not be opened');
      setMappingRevision((revision) => revision + 1);
      openDetail(body);
      await refreshQueue();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function changeSource(instanceId: string, sourceCode: string | null) {
    const response = await fetch(`/api/feeds/position-file/${instanceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceCode }),
    });
    const body = await response.json();
    if (!response.ok) {
      setError(body.error || 'The source could not be saved');
      return;
    }
    setDetail((current) => (current ? { ...current, sourceCode: body.sourceCode } : current));
  }

  /** Whether this file's column choices change its saved map, recorded on the file so every way of loading it reads it. */
  async function chooseMap(id: string, choice: 'MAP' | 'FILE', reason: string | null) {
    const response = await fetch(`/api/feeds/position-file/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapChoice: choice, mapChangeReason: reason }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The choice could not be saved');
    setDetail((current) => (current ? { ...current, mapChoice: body.mapChoice, mapChangeReason: body.mapChangeReason } : current));
  }

  async function trackAttribute(input: { domainCode: string; attributeName: string; dataType: string; column: string }) {
    const response = await fetch('/api/feeds/position-file/attributes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The field could not be added');
    await refreshQueue();
    return `attribute:${body.domainCode}:${body.attributeCode}`;
  }

  async function previewInstance(instanceId: string, mappings: ColumnAssignment[]) {
    const response = await fetch(`/api/feeds/position-file/${instanceId}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ columnMappings: mappings, asOfDate: chosenDate() }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The review could not be run');
    return body;
  }

  async function processInstance(instanceId: string, mappings?: ColumnAssignment[], resolutions?: { domainCode: string; fileCode: string; action: 'map' | 'create' | 'ignore'; entityId?: string }[]) {
    setBusy(instanceId);
    setError(null);
    try {
      const response = await fetch(`/api/feeds/position-file/${instanceId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          columnMappings: mappings,
          asOfDate: mappings ? chosenDate() : undefined,
          resolutions,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Process failed');
      openDetail(body);
      await refreshQueue();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={`view-fade${detail ? ' load-review-page' : ''}`}>
      {error && <div className="filter-bar" style={{ color: '#b42318', borderColor: '#f0c2bc' }}>{error}</div>}
      {detail ? (
        <LoadReview
          fileId={detail.id}
          fileName={detail.fileName}
          rowCount={detail.rowCount}
          assignments={detail.columnMappings}
          targets={queue?.targets || []}
          lists={queue?.lists || []}
          resultText={detail.resultSummary ? resultText(detail) : null}
          lastIssues={detail.lastIssues}
          errorMessage={detail.errorMessage}
          loading={busy === detail.id}
          reloading={busy === 'reload'}
          mappingRevision={mappingRevision}
          asOfMode={asOfMode}
          asOfDate={asOfDate}
          chosenDate={chosenDate()}
          onAsOfMode={setAsOfMode}
          onAsOfDate={setAsOfDate}
          onChange={updateAssignment}
          onLoad={() => processInstance(detail.id, detail.columnMappings)}
          onPreview={() => previewInstance(detail.id, detail.columnMappings)}
          onPromoted={() => { void selectInstance(detail.id); void refreshQueue(); }}
          intake={detail.intake}
          tables={detail.tables}
          tableId={detail.tableId}
          onSelectTable={(tableId) => selectTable(detail.id, tableId)}
          sources={queue?.sources}
          sourceCode={detail.sourceCode}
          onSourceChange={(code) => changeSource(detail.id, code)}
          onTrackAttribute={trackAttribute}
          resolutions={detail.resolutions}
          onResolve={(decisions) => processInstance(detail.id, detail.columnMappings, decisions)}
          onReload={() => reloadFile(detail.id)}
          savedMap={detail.savedMap}
          mapChoice={detail.mapChoice}
          mapChangeReason={detail.mapChangeReason}
          onMapChoice={(choice, reason) => chooseMap(detail.id, choice, reason)}
          mapNote={detail.mapSaved || detail.savedMap
            ? `This file matches the saved map${detail.mapName ? ` ${detail.mapName}` : ''}. Columns already on that map are confirmed. Anything new still needs a decision. If you change a column the map places, you choose whether the map changes too.`
            : 'This file shape is new. Suggestions come from the column names and, where those are not enough, from an AI review. Loading saves the map for the next file with these columns.'}
          onClose={() => { setDetail(null); setError(null); }}
        />
      ) : (
      <>
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Load data</span>
      </div>

      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: '#1b3a4b' }} />
          <div>
            <div className="page-title">Load data</div>
            <div className="page-meta">CSV, Excel, JSON, PDF, scans, and Word files · a confirmed map is saved for the next file with the same columns · <Link href="/maps">Import maps</Link></div>
          </div>
        </div>
        <label className="btn" title="Upload a file and step through mapping, checks and promote as one guided run">
          {busy === 'guided-upload' ? 'Reading file…' : busy === 'guide' ? 'Starting…' : 'Guided intake'}
          <input
            type="file"
            accept=".csv,.xlsx,.xls,.json,.txt,.html,.htm,.pdf,.png,.jpg,.jpeg,.tif,.tiff,.docx,.doc"
            style={{ display: 'none' }}
            disabled={busy !== null}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setBusy('guided-upload');
              setError(null);
              const form = new FormData();
              form.set('file', file);
              try {
                const response = await fetch('/api/feeds/position-file', { method: 'POST', body: form });
                const body = await response.json();
                if (!response.ok) throw new Error(body.error || 'The file could not be stored');
                await startGuided(body.id);
              } catch (err: any) {
                setError(err.message);
                setBusy(null);
              }
            }}
          />
        </label>
        <label className="btn btn-primary">
          {busy === 'upload' ? 'Reading file…' : 'Upload file'}
          <input
            type="file"
            accept=".csv,.xlsx,.xls,.json,.txt,.html,.htm,.pdf,.png,.jpg,.jpeg,.tif,.tiff,.docx,.doc"
            style={{ display: 'none' }}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setBusy('upload');
              setError(null);
              const form = new FormData();
              form.set('file', file);
              try {
                const response = await fetch('/api/feeds/position-file', { method: 'POST', body: form });
                const body = await response.json();
                if (!response.ok) throw new Error(body.error || 'The file could not be stored');
                openDetail(body);
                await refreshQueue();
              } catch (err: any) {
                setError(err.message);
              } finally {
                setBusy(null);
              }
            }}
          />
        </label>
      </div>

      <p className="hero-sub" style={{ maxWidth: 820, marginTop: 0 }}>
        Upload any file: CSV, Excel, JSON, a PDF, a scan, or a Word document. Tapestr reads it, finds the tables, and suggests where each column goes, using a saved map when the columns have been seen before and an AI review when they have not. Loading saves that map.
        Each upload is an instance on the {queue?.sourceCode || 'POSITION_FILE'} source. The original file is kept, so you can change the column mapping and reprocess without losing the source values.
      </p>

      <div className="section-title">
        <h2>Files</h2>
        <span className="hint">Each file keeps its rows. A confirmed column map is reused for the same columns.</span>
      </div>
      <div className="data-table" style={{ marginBottom: 22, minHeight: 280 }}>
        <AppGrid
          rows={queue?.instances || []}
          columns={fileColumns}
          getRowId={(row) => row.id}
          autoHeight={false}
          height="100%"
          loading={!queue}
          emptyMessage="No files stored yet. Upload a file to add an instance."
          onRowClicked={(row) => selectInstance(row.id)}
          context={{ busy, open: selectInstance, guide: startGuided }}
        />
      </div>
      </>
      )}
    </div>
  );
}
