'use client';

import { useEffect, useRef, useState } from 'react';
import { sources, type FieldDrilldown, type SourceKey } from '@/lib/data';
import { formatReceipt, isCalculationSource, isStaleReceipt, receiptAgeDays } from '@/lib/receipt-freshness';
import { PIN_GOLDEN_SOURCE_MUTATION, UNPIN_GOLDEN_SOURCE_MUTATION, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { AttributeValueInput, useAttributeDisplay, useAttributeListOptions, type ListOption } from '@/components/forms/AttributeValueInput';
import { CalcBreakdownPanel } from './CalcBreakdownPanel';
import { AttributeTimeline } from './AttributeTimeline';
import { formatAttributeValue, isNumericAttribute, type FieldData, type SourceDocument } from './attribute-source';
import { SourceViewer, type SourceTarget } from '@/components/feeds/SourceViewer';

/** Where the value is boxed when its file opens: the place on the page, or the cell of the table read. */
function documentTarget(document: SourceDocument, label: string): SourceTarget {
  if (document.page != null && document.x != null && document.y != null && document.w != null && document.h != null) {
    const precision = document.precision === 'row' || document.precision === 'table' ? document.precision : 'cell';
    return { label, box: { page: document.page, x: document.x, y: document.y, w: document.w, h: document.h, precision } };
  }
  return { label, tableId: document.tableId || undefined, row: document.row ?? undefined, column: document.column || undefined };
}

/** File names already asked for, by upload, so each is asked once a visit. */
const fileNames = new Map<string, Promise<string | null>>();

/** The name of the upload a value was read from: as the value's pointer gives it, else as the upload's route reads it for this client. */
function useFileName(document: SourceDocument | null): string | null {
  const [name, setName] = useState<string | null>(document?.fileName ?? null);
  useEffect(() => {
    if (!document) return;
    if (document.fileName) {
      setName(document.fileName);
      return;
    }
    let live = true;
    let asked = fileNames.get(document.instanceId);
    if (!asked) {
      asked = fetch(`/api/feeds/position-file/${document.instanceId}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => (body && typeof body.fileName === 'string' ? body.fileName : null))
        .catch(() => null);
      fileNames.set(document.instanceId, asked);
    }
    asked.then((found) => { if (live) setName(found); });
    return () => { live = false; };
  }, [document?.instanceId, document?.fileName]);
  return name;
}

/** Under a source value read from a file: the file and the place, opening the file boxed there. */
function DocumentLine({ document, label, onOpen }: { document: SourceDocument; label: string; onOpen: (document: SourceDocument & { fileName: string }, target: SourceTarget) => void }) {
  const fileName = useFileName(document);
  return (
    <div className="sa-drill-document" onClick={(event) => event.stopPropagation()}>
      <span>Read from</span>
      <button
        type="button"
        className="sa-drill-document-link"
        title="Open the file at the place this value was read"
        disabled={!fileName}
        onClick={() => fileName && onOpen({ ...document, fileName }, documentTarget(document, label))}
      >
        {fileName || 'the loaded file'}, {documentWhere(document)}
      </button>
    </div>
  );
}

/** The file a value was read from, and where in it, in words. */
function documentWhere(document: SourceDocument): string {
  if (document.page != null) return `page ${document.page}`;
  if (document.row != null) return `row ${document.row + 1}${document.column ? `, ${document.column}` : ''}`;
  return 'the file';
}

export interface SourceOption {
  key: SourceKey;
  name: string;
  hex: string;
}

interface AttributeSourcePanelProps {
  field: FieldData;
  entityId?: string;
  asOfDate?: string;
  knowledgeDate?: string;
  calcRefreshKey?: string;
  onAddSourceValue?: (attributeCode: string, source: SourceKey, value: string) => void | Promise<void>;
  onDeleteSourceValue?: (attributeCode: string, sourceCode: string) => void;
  /** Reloads the field after a source is pinned or unpinned. Pin and Unpin show only when it is given. */
  onPinChanged?: () => void | Promise<void>;
  availableSources?: SourceOption[];
  /** Drops the inline left border when the panel is the body of a dialog. */
  standalone?: boolean;
}

/** Delete on a value that starts on the As Of date removes it outright; the server lets the prior value run on. */
function startsOnAsOf(validFrom: string | null | undefined, asOfDate: string | undefined): boolean {
  if (!validFrom || !asOfDate || !/^\d{4}-\d{2}-\d{2}/.test(validFrom)) return false;
  return validFrom.slice(0, 10) >= asOfDate.slice(0, 10);
}

export function AttributeSourcePanel({
  field,
  entityId,
  asOfDate,
  knowledgeDate,
  calcRefreshKey,
  onAddSourceValue,
  onDeleteSourceValue,
  onPinChanged,
  availableSources: availableSourcesProp,
  standalone = false,
}: AttributeSourcePanelProps) {
  // A calculated field opens on its calculation. Its source values, the calculation's among them, are one tab over.
  const [drillTab, setDrillTab] = useState<'calculation' | 'sources' | 'timeline'>(field.calculated ? 'calculation' : 'sources');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  /** The source a pin is being asked for, its reason, and the last pin error. */
  const [pendingPin, setPendingPin] = useState<string | null>(null);
  const [pinReason, setPinReason] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [showAddSource, setShowAddSource] = useState(false);
  const [newSource, setNewSource] = useState<SourceKey>('manual');
  const [newSourceValue, setNewSourceValue] = useState('');
  const [fetchedSources, setFetchedSources] = useState<SourceOption[]>([]);
  /** The file open beside the panel, at the place a source value was read from. */
  const [viewing, setViewing] = useState<{ document: SourceDocument & { fileName: string }; target: SourceTarget } | null>(null);

  useEffect(() => {
    if (availableSourcesProp) return;
    let cancelled = false;
    graphqlQuery<{ dataSources: Array<{ sourceCode: string; sourceName: string; color: string | null; metadata: any }> }>(
      `query { dataSources { sourceCode sourceName color metadata } }`,
      {},
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const rows = result.data?.dataSources;
      const next = rows?.length
        ? rows.map((ds) => {
            const key = ds.sourceCode.toLowerCase() as SourceKey;
            const metadata = ds.metadata || {};
            return {
              key,
              name: ds.sourceName,
              hex: ds.color || metadata.color || sources[key]?.hex || '#475569',
            };
          })
        : Object.entries(sources).map(([key, src]) => ({
            key: key as SourceKey,
            name: src.name,
            hex: src.hex,
          }));
      setFetchedSources(next);
      if (next.length > 0 && !next.find((source) => source.key === 'manual')) setNewSource(next[0].key);
    }).catch(() => {
      if (cancelled) return;
      const next = Object.entries(sources).map(([key, src]) => ({
        key: key as SourceKey,
        name: src.name,
        hex: src.hex,
      }));
      setFetchedSources(next);
    });
    return () => { cancelled = true; };
  }, [availableSourcesProp]);

  const allSources = availableSourcesProp ?? fetchedSources;
  // Values typed or reported here come from a real source. Only the calculation writes under its own source.
  const availableSources = allSources.filter((source) => !isCalculationSource(source.key));
  const normalizedFieldSource = (field.source || '').toLowerCase() as SourceKey;
  const dbSource = allSources.find((source) => source.key === normalizedFieldSource);
  const src = dbSource
    ? { name: dbSource.name, hex: dbSource.hex }
    : (sources[normalizedFieldSource] ?? { name: field.source, hex: '#475569' });

  const drilldown: FieldDrilldown = field.competingValues
    ? {
        rule: field.resolutionRule || 'Domain default precedence rule applies',
        candidates: field.competingValues.map((cv) => {
          const normalizedCvSource = (cv.source || '').toLowerCase();
          // A value held at the gate never wins, whatever it equals.
          const isWinner = !cv.heldBy && normalizedCvSource === normalizedFieldSource && cv.value === field.value;
          const hasData = Boolean(cv.value && cv.value !== '—' && cv.value !== '');
          return {
            src: cv.source as SourceKey,
            value: cv.value,
            updated: cv.validFrom !== '9999-12-31' ? cv.validFrom : '—',
            synced: '—',
            receivedAt: cv.receivedAt,
            reliability: cv.confidenceScore,
            status: isWinner ? 'winner' as const : cv.heldBy && hasData ? 'skipped' as const : hasData ? 'eligible' as const : 'no-data' as const,
            divergent: !isWinner && hasData && cv.value !== field.value ? true : undefined,
            muted: !hasData ? true : undefined,
          };
        }),
      }
    : {
        rule: field.formula || field.resolutionRule || 'No other source values are stored for this attribute.',
        candidates: [
          {
            src: field.source as SourceKey,
            value: field.value,
            updated: '—',
            synced: '—',
            receivedAt: field.receivedAt,
            reliability: null,
            status: 'winner' as const,
          },
        ],
      };

  const pin = field.pinnedSource || null;
  const pinnedKey = pin ? pin.sourceCode.toLowerCase() : null;
  const canPin = Boolean(onPinChanged && entityId && field.attributeCode && field.editable !== false);
  const sourceName = (code: string) => {
    const key = code.toLowerCase();
    return allSources.find((source) => source.key === key)?.name || sources[key as SourceKey]?.name || code;
  };

  const changePin = async (sourceCode: string | null) => {
    if (!entityId || !field.attributeCode) return;
    setPinBusy(true);
    setPinError(null);
    const result = sourceCode
      ? await graphqlMutation<{ pinGoldenSource: { success: boolean; errors: Array<{ message: string }> } }>(
          PIN_GOLDEN_SOURCE_MUTATION,
          { entityId, attributeCode: field.attributeCode, sourceCode: sourceCode.toUpperCase(), reason: pinReason.trim() },
        )
      : await graphqlMutation<{ unpinGoldenSource: { success: boolean; errors: Array<{ message: string }> } }>(
          UNPIN_GOLDEN_SOURCE_MUTATION,
          { entityId, attributeCode: field.attributeCode },
        );
    const outcome = sourceCode
      ? (result.data as { pinGoldenSource?: { success: boolean; errors: Array<{ message: string }> } } | null)?.pinGoldenSource
      : (result.data as { unpinGoldenSource?: { success: boolean; errors: Array<{ message: string }> } } | null)?.unpinGoldenSource;
    setPinBusy(false);
    const message = result.error?.message || outcome?.errors?.[0]?.message;
    if (message || !outcome?.success) {
      setPinError(message || (sourceCode ? 'Could not pin the source.' : 'Could not unpin the source.'));
      return;
    }
    setPendingPin(null);
    setPinReason('');
    await onPinChanged?.();
  };

  const saveNewValue = () => {
    const trimmed = newSourceValue.trim();
    if (!trimmed) return;
    const sourceExists = availableSources.find((source) => source.key === newSource);
    if (!sourceExists) return;
    void Promise.resolve(onAddSourceValue?.(field.attributeCode || field.label, newSource, trimmed)).catch(() => undefined);
    setNewSourceValue('');
    setShowAddSource(false);
  };

  return (
    <div
      className={`sa-drilldown${standalone ? ' sa-drilldown-standalone' : ''}`}
      style={{ '--field-color': src.hex } as React.CSSProperties}
    >
      <div className="sa-drill-tabs" onClick={(event) => event.stopPropagation()}>
        {field.calculated && (
          <button
            type="button"
            className={`sa-drill-tab${drillTab === 'calculation' ? ' active' : ''}`}
            onClick={() => setDrillTab('calculation')}
          >
            Calculation
          </button>
        )}
        <button
          type="button"
          className={`sa-drill-tab${drillTab === 'sources' ? ' active' : ''}`}
          onClick={() => setDrillTab('sources')}
        >
          Data Source Sequence
        </button>
        <button
          type="button"
          className={`sa-drill-tab${drillTab === 'timeline' ? ' active' : ''}`}
          onClick={() => setDrillTab('timeline')}
        >
          Timeline
        </button>
      </div>
      {drillTab === 'timeline' && entityId && field.attributeCode ? (
        <AttributeTimeline
          embedded
          entityId={entityId}
          attributes={[{ code: field.attributeCode, name: field.label }]}
          canDelete={Boolean(onDeleteSourceValue) && field.editable !== false}
        />
      ) : drillTab === 'calculation' && field.calculated && entityId && field.attributeCode ? (
        <CalcBreakdownPanel
          entityId={entityId}
          attributeCode={field.attributeCode}
          asOfDate={asOfDate}
          knowledgeDate={knowledgeDate}
          refreshKey={calcRefreshKey}
          formula={field.formula}
          displayedValue={field.value}
          displayedSource={{ code: field.source, name: dbSource?.name || field.storedSourceName || src.name, hex: src.hex, receivedAt: field.receivedAt }}
          onShowSources={() => setDrillTab('sources')}
          reported={(field.competingValues || [])
            .filter((cv) => !isCalculationSource(String(cv.source || '').toLowerCase()) && cv.value && cv.value !== '—')
            .map((cv) => ({
              sourceName: allSources.find((source) => source.key === String(cv.source || '').toLowerCase())?.name || cv.sourceName || String(cv.source),
              value: String(cv.value),
            }))}
        />
      ) : (
        <>
          {pin && (
            <div className={`sa-pin-note${pin.inForce === false ? ' idle' : ''}`} onClick={(event) => event.stopPropagation()}>
              <span>
                <strong>Pinned to {sourceName(pin.sourceCode)}</strong>
                {pin.pinnedBy ? ` by ${pin.pinnedBy}` : ''}
                {pin.pinnedAt ? ` on ${formatReceipt(pin.pinnedAt)}` : ''}: {/[.!?]$/.test(pin.reason.trim()) ? pin.reason.trim() : `${pin.reason.trim()}.`}
                {pin.inForce === false && (pin.heldBy
                  ? ` ${sourceName(pin.sourceCode)}'s value is held: it fails ${pin.heldBy}, so the source order decides until it sends a value that passes.`
                  : ` ${sourceName(pin.sourceCode)} has no current value, so the source order decides until it sends one.`)}
              </span>
              {canPin && (
                <button type="button" className="btn btn-sm" disabled={pinBusy} onClick={() => void changePin(null)}>
                  Unpin
                </button>
              )}
            </div>
          )}
          {pinError && <div className="sa-pin-note error">{pinError}</div>}
          <div className="sa-drill-table sa-source-seq">
            <div className="sa-drill-thead">
              <div className="sa-drill-th"></div>
              <div className="sa-drill-th">Source</div>
              <div className="sa-drill-th">Value</div>
              <div className="sa-drill-th sa-drill-received">Last received</div>
              <div className="sa-drill-th">Status</div>
            </div>
            {drilldown.candidates.map((c, i) => {
              const normalizedSrc = (c.src || '').toLowerCase();
              const dbCandidate = allSources.find((source) => source.key === normalizedSrc);
              // The calculation's own row is read only: change its inputs or add a reported value instead.
              const calculationRow = isCalculationSource(c.src);
              const cSrc = dbCandidate
                ? { name: dbCandidate.name, hex: dbCandidate.hex }
                : (sources[normalizedSrc as SourceKey] ?? { name: c.src, hex: '#475569' });
              const receivedAge = receiptAgeDays(c.receivedAt);
              const receivedStale = isStaleReceipt(c.receivedAt, c.src);
              const deletable = Boolean(onDeleteSourceValue) && !calculationRow && Boolean(c.value) && c.value !== '—';
              const confirming = deletable && pendingDelete === String(c.src);
              const pinnedRow = pinnedKey === normalizedSrc;
              // A manual value already wins while open, and a calculation's own row is not a source to pin.
              const pinnable = canPin && !pinnedRow && !calculationRow && normalizedSrc !== 'manual' && Boolean(c.value) && c.value !== '—';
              const askingPin = pinnable && pendingPin === normalizedSrc;
              // The candidates are the field's source values in the same order, so the same index names its file.
              const document = field.competingValues?.[i]?.document || null;
              const held = field.competingValues?.[i]?.heldBy || null;

              return (
                <div key={i} className={`sa-drill-trow ${c.status}`} style={{ '--row-color': cSrc.hex } as React.CSSProperties}>
                  <div className="sa-drill-td sa-drill-row-num">{i + 1}</div>
                  <div className="sa-drill-td sa-drill-source">
                    {canPin && (
                      pinnedRow || pinnable ? (
                        <button
                          type="button"
                          className={`sa-pin-toggle${pinnedRow ? ' active' : ''}${askingPin ? ' asking' : ''}`}
                          aria-pressed={pinnedRow}
                          aria-label={pinnedRow ? `Unpin ${cSrc.name}` : `Pin ${cSrc.name}`}
                          title={pinnedRow
                            ? `Pinned: ${pin?.reason || ''} Choose to unpin.`
                            : `Pin ${cSrc.name}: always take its value for this field on this record, whatever the source order says`}
                          disabled={pinBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (pinnedRow) {
                              void changePin(null);
                              return;
                            }
                            setPinError(null);
                            setPinReason('');
                            setPendingPin(askingPin ? null : normalizedSrc);
                          }}
                        >
                          <PinIcon />
                        </button>
                      ) : (
                        <span className="sa-pin-toggle-space" aria-hidden="true" />
                      )
                    )}
                    <span
                      className="src-pill-sm"
                      style={{
                        color: c.muted ? 'var(--ink-4)' : `color-mix(in srgb, ${cSrc.hex} 70%, #000)`,
                        background: c.muted ? 'var(--bg-alt)' : `color-mix(in srgb, ${cSrc.hex} 14%, #fff)`,
                      }}
                    >
                      {cSrc.name}
                    </span>
                  </div>
                  <div className={`sa-drill-td sa-drill-value ${c.muted ? 'muted' : ''} ${c.divergent ? 'divergent' : ''}`}>
                    {c.muted || !c.value || c.value === '—' ? (
                      '— Not covered'
                    ) : (
                      <SourceValueEditor
                        value={c.value}
                        dataType={field.dataType}
                        attributeCode={field.attributeCode}
                        onSave={onAddSourceValue && field.attributeCode && !calculationRow
                          ? (next) => onAddSourceValue(field.attributeCode || field.label, c.src, next)
                          : undefined}
                      />
                    )}
                  </div>
                  <div className="sa-drill-td sa-drill-updated">
                    {c.receivedAt ? (
                      <>
                        <span>{formatReceipt(c.receivedAt)}</span>
                        {receivedAge != null && (
                          <span className={`sa-drill-rel-time${receivedStale ? ' stale' : ''}`}>
                            {receivedStale ? `Stale ${receivedAge}d` : receivedAge === 0 ? 'Today' : `${receivedAge}d ago`}
                          </span>
                        )}
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                  <div className="sa-drill-td sa-drill-status">
                    {c.status === 'winner' && <span className="sa-status-badge winner">WINNER</span>}
                    {c.status === 'eligible' && <span className="sa-status-badge eligible">ELIGIBLE</span>}
                    {c.status === 'no-data' && <span className="sa-status-badge no-data">NO DATA</span>}
                    {c.status === 'skipped' && (
                      <span className="sa-status-badge skipped" title={held ? `Held: fails ${held.ruleCode}${held.message ? ` (${held.message})` : ''}` : undefined}>
                        {held ? 'HELD' : 'SKIPPED'}
                      </span>
                    )}
                    {c.status === 'applied' && <span className="sa-status-badge applied">APPLIED</span>}
                    {deletable && !confirming && (
                      <button
                        className="btn btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDelete(String(c.src));
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  {held && (
                    <div className="sa-drill-document" onClick={(event) => event.stopPropagation()}>
                      Held: fails <span className="mono">{held.ruleCode}</span>{held.message ? ` (${held.message})` : ''}. It is not golden; the next source in order won.
                      {held.status === 'RAISED' ? ' Raised with the source.' : ''}
                    </div>
                  )}
                  {document && (
                    <DocumentLine document={document} label={`${field.label}, ${cSrc.name}`} onOpen={(opened, target) => setViewing({ document: opened, target })} />
                  )}
                  {askingPin && (
                    <div className="sa-drill-confirm" onClick={(e) => e.stopPropagation()}>
                      <input
                        className="text-input sa-pin-reason"
                        placeholder={`Why pin ${cSrc.name}?`}
                        aria-label={`Why pin ${cSrc.name}`}
                        value={pinReason}
                        autoFocus
                        onChange={(e) => setPinReason(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && pinReason.trim()) void changePin(normalizedSrc);
                          if (e.key === 'Escape') setPendingPin(null);
                        }}
                      />
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={pinBusy || !pinReason.trim()}
                        onClick={() => void changePin(normalizedSrc)}
                      >
                        Pin {cSrc.name}
                      </button>
                      <button className="btn btn-sm" onClick={() => setPendingPin(null)}>Cancel</button>
                    </div>
                  )}
                  {confirming && (
                    <div className="sa-drill-confirm" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="btn btn-sm"
                        onClick={() => onDeleteSourceValue?.(field.attributeCode || field.label, String(c.src))}
                        title={startsOnAsOf(c.updated, asOfDate)
                          ? 'This value starts on the As Of date. It is removed and this source\'s prior value runs on.'
                          : 'Ends this source\'s value the day before the As Of date. Earlier dates keep it.'}
                      >
                        {startsOnAsOf(c.updated, asOfDate) ? 'Remove, prior value resumes' : `End as of ${asOfDate || 'today'}`}
                      </button>
                      <button className="btn btn-sm" onClick={() => setPendingDelete(null)}>Cancel</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!showAddSource ? (
            <div style={{ padding: '12px 20px', borderTop: '1px solid var(--line)' }}>
              <button
                className="btn btn-sm"
                style={{ width: '100%', textAlign: 'center' }}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowAddSource(true);
                }}
              >
                + Add Source Value
              </button>
            </div>
          ) : (
            <div style={{ padding: '16px 20px', borderTop: '1px solid var(--line)', background: 'var(--bg)' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '10px', color: 'var(--ink-2)' }}>
                Add Competing Source Value
              </div>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                <select
                  className="select"
                  style={{ flex: 1, fontSize: '13px', padding: '6px 8px' }}
                  value={newSource}
                  onChange={(e) => setNewSource(e.target.value as SourceKey)}
                  onClick={(e) => e.stopPropagation()}
                >
                  {availableSources.length === 0 ? (
                    <option value="">Loading sources...</option>
                  ) : (
                    availableSources.map((option) => (
                      <option key={option.key} value={option.key}>{option.name}</option>
                    ))
                  )}
                </select>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <AttributeValueInput
                  attributeCode={field.attributeCode}
                  dataType={field.dataType}
                  className="text-input"
                  style={{ flex: 1, fontSize: '13px', padding: '6px 8px' }}
                  placeholder="Enter value..."
                  value={newSourceValue}
                  onChange={setNewSourceValue}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveNewValue();
                  }}
                />
                <button className="btn btn-sm btn-primary" onClick={(e) => { e.stopPropagation(); saveNewValue(); }}>
                  Add
                </button>
                <button
                  className="btn btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAddSource(false);
                    setNewSourceValue('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {viewing && (
        <SourceViewer
          instanceId={viewing.document.instanceId}
          fileName={viewing.document.fileName}
          target={viewing.target}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

/** A pin, drawn at 14px. Outlined until its source is pinned, then filled by .sa-pin-toggle.active. */
function PinIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M9 3h6l-1 6 3 3v2h-4v6l-1 1-1-1v-6H7v-2l3-3-1-6z"
        fill="var(--pin-fill, none)"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function choiceLabel(value: string, options: ListOption[] | null): string | null {
  if (!value || !options?.length) return null;
  const match = options.find((option) => option.value === value || option.displayLabel === value || option.label === value);
  return match?.label || null;
}

function SourceValueEditor({
  value,
  dataType,
  attributeCode,
  onSave,
}: {
  value: string;
  dataType?: string;
  attributeCode?: string;
  onSave?: (value: string) => void | Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [pending, setPending] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const skipCommit = useRef(false);
  const pendingRef = useRef<string | null>(null);
  const options = useAttributeListOptions(attributeCode);
  const displayMeta = useAttributeDisplay(attributeCode);
  const listReady = Boolean(options && options.length > 0);
  const numeric = isNumericAttribute(dataType);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const normalize = (raw: string) => (numeric ? raw.replace(/,/g, '') : raw).trim();

  useEffect(() => {
    if (!editing) setDraft(pending ?? value);
  }, [value, editing, pending]);

  useEffect(() => {
    if (pending == null) return;
    if (normalize(value) === pending) {
      pendingRef.current = null;
      setPending(null);
    }
  }, [value, pending, numeric]);

  const shown = pending ?? value;
  const display = choiceLabel(shown, options) || formatAttributeValue(shown, dataType, displayMeta);
  if (!onSave) return <>{display}</>;

  const persist = (raw: string) => {
    const next = normalize(raw);
    const current = normalize(pendingRef.current ?? value);
    setEditing(false);
    if (!next || next === current) return;
    pendingRef.current = next;
    setPending(next);
    setSaving(true);
    void Promise.resolve(onSave(next))
      .catch(() => {
        pendingRef.current = null;
        setPending(null);
      })
      .finally(() => setSaving(false));
  };

  const commit = () => {
    if (skipCommit.current) {
      skipCommit.current = false;
      return;
    }
    persist(draftRef.current);
  };

  const editValue = (next: string) => {
    draftRef.current = next;
    setDraft(next);
  };

  if (!editing && !listReady) {
    return (
      <span className="sa-source-value-wrap">
        <button
          type="button"
          className="sa-source-value"
          title="Edit this source value"
          disabled={saving}
          onClick={(event) => {
            event.stopPropagation();
            setDraft(shown);
            setEditing(true);
          }}
        >
          {display}
        </button>
        {saving && (
          <svg className="sa-save-spin" viewBox="0 0 16 16" width="14" height="14" role="status" aria-label="Saving">
            <path
              fill="currentColor"
              d="M13.7 2.3A7 7 0 0 0 2.4 6.2l1.5.4a5.4 5.4 0 0 1 8.7-2.4L11 6h4V2l-1.3.3zM2.3 13.7A7 7 0 0 0 13.6 9.8l-1.5-.4a5.4 5.4 0 0 1-8.7 2.4L5 10H1v4l1.3-.3z"
            />
          </svg>
        )}
      </span>
    );
  }

  return (
    <span className="sa-source-value-wrap">
      <AttributeValueInput
        attributeCode={attributeCode}
        dataType={dataType}
        className="text-input sa-source-editor"
        style={{ fontSize: '13px', padding: '4px 6px', width: '100%', minWidth: 0, boxSizing: 'border-box' }}
        value={draft}
        autoFocus={editing && !listReady}
        ariaLabel="Source value"
        onClick={(event) => event.stopPropagation()}
        onChange={editValue}
        onSelect={(next) => {
          editValue(next);
          persist(next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            skipCommit.current = true;
            draftRef.current = value;
            setDraft(value);
            setEditing(false);
          }
        }}
        onBlur={commit}
      />
      {saving && (
        <svg className="sa-save-spin" viewBox="0 0 16 16" width="14" height="14" role="status" aria-label="Saving">
          <path
            fill="currentColor"
            d="M13.7 2.3A7 7 0 0 0 2.4 6.2l1.5.4a5.4 5.4 0 0 1 8.7-2.4L11 6h4V2l-1.3.3zM2.3 13.7A7 7 0 0 0 13.6 9.8l-1.5-.4a5.4 5.4 0 0 1-8.7 2.4L5 10H1v4l1.3-.3z"
          />
        </svg>
      )}
    </span>
  );
}
