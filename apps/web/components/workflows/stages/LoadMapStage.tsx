'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadReview } from '@/components/feeds/LoadReview';
import { NewRecordType } from '@/components/feeds/NewRecordType';
import { fileFit, proposeRecordType } from '@/lib/feeds/record-type-fit';
import { SourcePane, type SourceTarget } from '@/components/feeds/SourcePane';
import type { SavedMapInfo } from '@/components/feeds/MapChoice';
import type { ColumnAssignment, MappingTarget } from '@/lib/feeds/suggest';
import type { EntityResolutionDecision } from '@tapestrai/mcp-server/src/feeds/types';
import type { StageScreenProps } from './index';

interface FileDetail {
  id: string;
  fileName: string;
  rowCount: number;
  asOfDate: string | null;
  sourceCode?: string | null;
  mapName: string | null;
  mapSaved: boolean;
  intake?: { method: string; note: string | null; profile: { format: string; pages: number | null; route: string; reasons: string[] } | null } | null;
  tables?: { id: string; name: string; rowCount: number; columnCount: number }[];
  tableId?: string | null;
  columnMappings: ColumnAssignment[];
  /** A file with less than this share of its columns placed does not fit the record types there are. */
  poorFitShare?: number;
  savedMap?: SavedMapInfo | null;
  mapChoice?: 'MAP' | 'FILE' | null;
  mapChangeReason?: string | null;
}

interface Catalog {
  targets: MappingTarget[];
  lists: { listCode: string; values: { code: string; label: string; synonyms?: string[] | null }[] }[];
  sources?: { code: string; name: string }[];
}

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'That could not be done');
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/**
 * The mapping stage of a guided run: the stored file beside where each column
 * goes. Confirming saves the mapping and the date on the file and hands the run
 * on to stage the values.
 */
export function LoadMapStage({ stage, busy, onComplete, onProgress }: StageScreenProps) {
  const fileId = String(stage.args.importInstanceId || '');
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [asOfMode, setAsOfMode] = useState<'today' | 'specific'>('specific');
  const [asOfDate, setAsOfDate] = useState(todayIso());
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pointing, setPointing] = useState<SourceTarget | null>(null);

  const open = useCallback((file: FileDetail) => {
    setDetail(file);
    if (file.asOfDate) {
      setAsOfDate(file.asOfDate);
      setAsOfMode('specific');
    }
  }, []);

  useEffect(() => {
    if (!fileId) {
      setError('This stage was not given a file.');
      return;
    }
    let live = true;
    Promise.all([json<FileDetail>(`/api/feeds/position-file/${fileId}`), json<Catalog>('/api/feeds/position-file')])
      .then(([file, queue]) => {
        if (!live) return;
        open(file);
        setCatalog(queue);
      })
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [fileId, open]);

  const chosenDate = asOfMode === 'today' ? todayIso() : asOfDate;

  // Judged from the mapping as it stands on screen, so it goes away once the person finds the columns a home.
  const [keptMapping, setKeptMapping] = useState(false);
  const fit = useMemo(() => (detail ? fileFit(detail.columnMappings, { poorShare: detail.poorFitShare }) : null), [detail]);
  const newRecordType = useMemo(() => {
    if (!detail || !fit?.poor) return null;
    const tables = detail.tables || [];
    // One of several tables is named for what it holds. A file with one table is named by the file.
    const tableName = tables.length > 1 ? (tables.find((table) => table.id === detail.tableId) || tables[0])?.name : null;
    return proposeRecordType(detail.columnMappings, { fileName: detail.fileName, tableName, rowCount: detail.rowCount });
  }, [detail, fit]);

  async function replaceFile(url: string, body?: unknown) {
    setWorking('reload');
    setError(null);
    try {
      open(await json<FileDetail>(url, post(body ?? {})));
      setRevision((value) => value + 1);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setWorking(null);
    }
  }

  async function confirm(resolutions: EntityResolutionDecision[]) {
    if (!detail) return;
    setWorking('confirm');
    setError(null);
    try {
      await json(`/api/feeds/position-file/${detail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ columnMappings: detail.columnMappings, asOfDate: chosenDate }),
      });
      await onComplete('confirmed', { asOfDate: chosenDate, ...(resolutions.length > 0 ? { resolutions } : {}) });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setWorking(null);
    }
  }

  if (error && !detail) return <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>;
  if (!detail || !catalog) return <div style={{ color: 'var(--ink-3)' }}>Opening the file…</div>;

  return (
    <div style={{ display: 'grid', gap: 12 }}>
    {fit && newRecordType && !keptMapping && (
      <NewRecordType
        key={newRecordType.columns.map((item) => item.column).join('|')}
        fileId={detail.id}
        fit={fit}
        proposal={newRecordType}
        disabled={busy || working !== null}
        // What the person has already chosen on this screen is stored first, so it is not lost.
        beforeAdd={() => json(`/api/feeds/position-file/${detail.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ columnMappings: detail.columnMappings, asOfDate: chosenDate }),
        })}
        onAdded={async (file: FileDetail) => {
          // The new record type and its fields have to be among the places a column can go.
          setCatalog(await json<Catalog>('/api/feeds/position-file'));
          open(file);
          setRevision((value) => value + 1);
        }}
        onKeep={() => setKeptMapping(true)}
        onShowColumn={(column) => setPointing({ column, label: column })}
      />
    )}
    <div className="stage-split">
      <div style={{ minWidth: 0 }}>
      {error && <div role="alert" style={{ color: 'var(--red)', marginBottom: 8 }}>{error}</div>}
      <LoadReview
        fileId={detail.id}
        fileName={detail.fileName}
        rowCount={detail.rowCount}
        assignments={detail.columnMappings}
        targets={catalog.targets}
        lists={catalog.lists}
        resultText={null}
        errorMessage={null}
        loading={busy || working === 'confirm'}
        reloading={working === 'reload'}
        mappingRevision={revision}
        asOfMode={asOfMode}
        asOfDate={asOfDate}
        chosenDate={chosenDate}
        onAsOfMode={setAsOfMode}
        onAsOfDate={setAsOfDate}
        onChange={(index, next) => setDetail((current) => {
          if (!current) return current;
          const columnMappings = current.columnMappings.slice();
          columnMappings[index] = next;
          return { ...current, columnMappings };
        })}
        onLoad={() => undefined}
        onPreview={(resolutions) => json(`/api/feeds/position-file/${detail.id}/preview`, post({ columnMappings: detail.columnMappings, asOfDate: chosenDate, resolutions }))}
        intake={detail.intake}
        tables={detail.tables}
        tableId={detail.tableId}
        onSelectTable={(tableId) => replaceFile(`/api/feeds/position-file/${detail.id}/table`, { tableId })}
        sources={catalog.sources}
        sourceCode={detail.sourceCode}
        onSourceChange={async (code) => {
          try {
            const saved = await json<{ sourceCode: string | null }>(`/api/feeds/position-file/${detail.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sourceCode: code }),
            });
            setDetail((current) => (current ? { ...current, sourceCode: saved.sourceCode } : current));
          } catch (err: any) {
            setError(err.message);
          }
        }}
        onTrackAttribute={async (input) => {
          const added = await json<{ domainCode: string; attributeCode: string }>('/api/feeds/position-file/attributes', post(input));
          setCatalog(await json<Catalog>('/api/feeds/position-file'));
          return `attribute:${added.domainCode}:${added.attributeCode}`;
        }}
        onReload={() => replaceFile(`/api/feeds/position-file/${detail.id}/refresh`)}
        savedMap={detail.savedMap}
        mapChoice={detail.mapChoice}
        mapChangeReason={detail.mapChangeReason}
        onMapChoice={async (choice, reason) => {
          const saved = await json<FileDetail>(`/api/feeds/position-file/${detail.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mapChoice: choice, mapChangeReason: reason }),
          });
          setDetail((current) => (current ? { ...current, mapChoice: saved.mapChoice, mapChangeReason: saved.mapChangeReason } : current));
        }}
        mapNote={detail.mapSaved || detail.savedMap
          ? `This file matches the saved map${detail.mapName ? ` ${detail.mapName}` : ''}. Columns already on that map are confirmed. If you change a column the map places, you choose whether the map changes too.`
          : 'This file shape is new. Suggestions come from the column names and, where those are not enough, from an AI review.'}
        onClose={() => undefined}
        guided={{
          confirming: busy || working === 'confirm',
          onConfirm: confirm,
          onAbandon: () => void onComplete('abandoned', {}),
          onShowSource: setPointing,
          onProgress,
        }}
      />
      </div>
      <div className="stage-source">
        <SourcePane instanceId={detail.id} fileName={detail.fileName} target={pointing} revision={revision} height="min(72vh, 660px)" />
        <p className="load-sub" style={{ margin: '6px 2px 0' }}>Click a column name, or Show in file, to see where it is read from.</p>
      </div>
    </div>
    </div>
  );
}
