'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dependencyLoadWaves } from '@/lib/feeds/load-order';
import { describeOrphans, orphanColumns } from '@/lib/feeds/suggest';
import { SourceViewer } from '@/components/feeds/SourceViewer';
import type { SourceTarget } from '@/components/feeds/SourcePane';
import { IntakePanel, SourcePicker, TrackAttribute, type IntakeInfo, type TableChoice } from '@/components/feeds/LoadIntake';
import { useReportProgress } from '@/components/workflows/stages/useProgress';
import type { CheckProgress } from '@/lib/workflow-checklist';
import { IssueList, LoadPreview, LoadStepper, type LoadPreviewResult, type PreviewReject, type StepState } from '@/components/feeds/LoadPreview';
import { ConfirmButton } from '@/components/feeds/ConfirmButton';
import { TRANSFORM_CHIPS, TargetSelect, fieldLabel, groupTargets, namesAsIdentity } from '@/components/feeds/column-controls';
import { LoadMap } from '@/components/feeds/LoadMap';
import { buildLoadMap, needsDecision } from '@/lib/feeds/load-map';
import { EntityResolutionStep } from '@/components/feeds/EntityResolutionStep';
import { StagedBatch, type StageState } from '@/components/feeds/StagedBatch';
import {
  TRANSFORM_OPTIONS,
  applyTarget,
  domainLabel,
  feedMapFromAssignments,
  previewTransform,
  suggestListValues,
  targetKey,
  type ColumnAssignment,
  type MappingTarget,
} from '@/lib/feeds/suggest';
import type { EntityResolution, EntityResolutionDecision } from '@tapestrai/mcp-server/src/feeds/types';
import { differingColumns } from '@tapestrai/mcp-server/src/feeds/map-compare';
import { MapChoice, type SavedMapInfo } from '@/components/feeds/MapChoice';

interface ReferenceListCatalog {
  listCode: string;
  values: { code: string; label: string; synonyms?: string[] | null }[];
}

interface LoadResult {
  created: number;
  matched: number;
  failed: number;
  attributesCreated: number;
  attributesUpdated: number;
  attributesUnchanged: number;
  relationshipsMatched: number;
  relationshipsCreated?: number;
}

function formatLongDate(iso: string) {
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

function storedValue(assignment: ColumnAssignment, source: string) {
  return assignment.transform.values?.find((entry) => entry.from === source)?.to ?? '';
}

function withStoredValue(assignment: ColumnAssignment, source: string, to: string): ColumnAssignment {
  const next = (assignment.transform.values || []).filter((entry) => entry.from !== source);
  if (to) next.push({ from: source, to });
  return { ...assignment, transform: { ...assignment.transform, values: next } };
}

function defaultOtherKey(assignment: ColumnAssignment, targets: MappingTarget[]) {
  const current = targetKey(assignment);
  const words = [...new Set(
    assignment.sourceColumn.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2)
  )];
  let best: { key: string; score: number } | null = null;
  for (const target of targets) {
    if (target.key === current || target.role === 'ignore' || target.role === 'as_of' || target.role === 'source' || target.role === 'filter') continue;
    const label = target.label.toLowerCase();
    const score = words.reduce((sum, word) => sum + (label.includes(word) ? word.length : 0), 0);
    if (score > (best?.score || 0)) best = { key: target.key, score };
  }
  return best?.key
    || targets.find((target) => target.role === 'attribute' && target.domainCode === assignment.domainCode && target.key !== current)?.key
    || targets.find((target) => target.key !== current && target.key !== 'ignore' && target.role !== 'as_of' && target.role !== 'source' && target.role !== 'filter')?.key
    || 'ignore';
}

function acceptSuggestion(assignment: ColumnAssignment): ColumnAssignment {
  return {
    ...assignment,
    suggestion: {
      method: 'manual',
      confidence: 1,
      reason: assignment.suggestion.reason || 'You confirmed this field.',
    },
  };
}

export function LoadReview({
  fileId,
  fileName,
  rowCount,
  mappingRevision,
  assignments,
  targets,
  lists,
  resultText,
  lastIssues,
  errorMessage,
  mapNote,
  intake,
  tables,
  tableId,
  onSelectTable,
  sources,
  sourceCode,
  onSourceChange,
  onTrackAttribute,
  loading,
  reloading,
  asOfMode,
  asOfDate,
  chosenDate,
  onAsOfMode,
  onAsOfDate,
  onChange,
  onLoad,
  onPreview,
  onPromoted,
  guided,
  onReload,
  onClose,
  resolutions = [],
  onResolve,
  savedMap,
  mapChoice,
  mapChangeReason,
  onMapChoice,
}: {
  fileId: string;
  fileName: string;
  rowCount: number;
  mappingRevision: number;
  assignments: ColumnAssignment[];
  targets: MappingTarget[];
  lists: ReferenceListCatalog[];
  resultText: string | null;
  lastIssues?: { rejects: PreviewReject[]; total: number } | null;
  intake?: IntakeInfo | null;
  tables?: TableChoice[];
  tableId?: string | null;
  onSelectTable?: (id: string) => void;
  sources?: { code: string; name: string }[];
  sourceCode?: string | null;
  onSourceChange?: (code: string | null) => void;
  onTrackAttribute?: (input: { domainCode: string; attributeName: string; dataType: string; column: string }) => Promise<string>;
  errorMessage: string | null;
  mapNote?: string | null;
  loading: boolean;
  reloading: boolean;
  asOfMode: 'today' | 'specific';
  asOfDate: string;
  chosenDate: string;
  onAsOfMode: (mode: 'today' | 'specific') => void;
  onAsOfDate: (value: string) => void;
  onChange: (index: number, next: ColumnAssignment) => void;
  onLoad: () => void;
  onPreview: (resolutions?: EntityResolutionDecision[]) => Promise<LoadPreviewResult>;
  /**
   * Set when this screen is one stage of a guided run. The run stages and
   * promotes, so the screen ends by confirming the mapping, with the choice
   * made for any record that matched more than one.
   */
  guided?: {
    confirming: boolean;
    onConfirm: (resolutions: EntityResolutionDecision[]) => void;
    onAbandon: () => void;
    /** Points the pane beside this screen at where a column or a value sits in the file. */
    onShowSource?: (target: SourceTarget) => void;
    /** Reports what is left to do on this screen, in order, to the run's checklist. */
    onProgress?: (progress: CheckProgress) => void;
  };
  /** A staged batch was promoted or reverted, so the file and the queue have changed. */
  onPromoted?: () => void;
  onReload: () => void;
  onClose: () => void;
  resolutions?: EntityResolution[];
  onResolve?: (decisions: EntityResolutionDecision[]) => void;
  /** The saved map this file is read with, as it stands now. */
  savedMap?: SavedMapInfo | null;
  /** Whether this file's choices change the saved map (MAP) or stay on this file (FILE). */
  mapChoice?: 'MAP' | 'FILE' | null;
  mapChangeReason?: string | null;
  /** Records the choice on the file, so every way of loading it reads it. */
  onMapChoice?: (choice: 'MAP' | 'FILE', reason: string | null) => Promise<void>;
}) {
  const columnsRef = useRef<HTMLElement>(null);
  const baselineFile = useRef(fileId);
  const baselineRevision = useRef(mappingRevision);
  const baselineStore = useRef<Record<string, ColumnAssignment>>({});
  const [viewing, setViewing] = useState<SourceTarget | null>(null);
  const hasDocument = /\.(pdf|png|jpe?g)$/i.test(fileName);
  // Beside a guided run there is a pane to point; anywhere else the file opens in a drawer.
  const showSource = (target: SourceTarget) => (guided?.onShowSource ? guided.onShowSource(target) : setViewing(target));
  const showInDocument = (item: PreviewReject) => showSource({ row: item.row, column: item.column, label: [item.entityCode, item.attributeCode, item.value].filter(Boolean).join(' - ') });
  const [preview, setPreview] = useState<LoadPreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState('');
  const [stageState, setStageState] = useState<StageState>('none');
  const [stageSignal, setStageSignal] = useState(0);
  const [decisions, setDecisions] = useState<EntityResolutionDecision[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { choice: 'suggested' | 'other' | 'skip'; otherKey: string }>>({});

  if (baselineFile.current !== fileId || baselineRevision.current !== mappingRevision) {
    baselineFile.current = fileId;
    baselineRevision.current = mappingRevision;
    baselineStore.current = {};
  }
  for (const assignment of assignments) {
    if (!baselineStore.current[assignment.sourceColumn] && needsDecision(assignment)) {
      baselineStore.current[assignment.sourceColumn] = assignment;
    }
  }
  const baselines = baselineStore.current;

  useEffect(() => {
    setDrafts({});
  }, [fileId, mappingRevision]);

  const nameAsIdentity = useMemo(() => namesAsIdentity(assignments), [assignments]);

  const trackDomains = useMemo(() => {
    const seen = new Set<string>();
    const list: { code: string; label: string }[] = [];
    for (const assignment of assignments) {
      if (assignment.role !== 'identity' || !assignment.domainCode || seen.has(assignment.domainCode)) continue;
      seen.add(assignment.domainCode);
      list.push({ code: assignment.domainCode, label: domainLabel(assignment.domainCode) });
    }
    return list;
  }, [assignments]);

  const targetsByGroup = useMemo(() => groupTargets(targets), [targets]);
  const loadMap = useMemo(() => buildLoadMap(assignments, targets, nameAsIdentity), [assignments, targets, nameAsIdentity]);

  const plan = useMemo(() => {
    try {
      const map = feedMapFromAssignments(assignments);
      const waves = map.domains.length > 0 ? dependencyLoadWaves(map.domains) : [];
      const order = waves.flat();
      const steps = order.map((code) => {
        const domain = map.domains.find((item) => item.domainCode === code);
        const identity = assignments.find((assignment) => assignment.sourceColumn === domain?.identityColumn);
        const parents = [...new Set((domain?.parents || []).map((parent) => parent.parentDomainCode))];
        const identifiedBy = domain?.identityColumn && domain.identityColumn === domain.nameColumn
          ? `${domainLabel(code)} · Name`
          : identity ? fieldLabel(identity, targets) : domainLabel(code);
        return {
          code,
          count: identity?.distinctCount ?? 0,
          identifiedBy,
          parents,
        };
      });
      return { steps, hasFund: map.domains.some((domain) => domain.domainCode === 'FUND'), hasPosition: map.domains.some((domain) => domain.domainCode === 'POSITION') };
    } catch {
      return { steps: [] as { code: string; count: number; identifiedBy: string; parents: string[] }[], hasFund: false, hasPosition: false };
    }
  }, [assignments, targets]);

  const pending = assignments.filter(needsDecision);
  const confident = assignments.length - pending.length;
  const orphans = useMemo(() => orphanColumns(assignments), [assignments]);
  const mappingReady = pending.length === 0 && plan.steps.length > 0 && orphans.length === 0;
  const currentKey = useMemo(() => JSON.stringify([fileId, chosenDate, assignments.map((item) => [item.sourceColumn, item.role, item.domainCode, item.attributeCode, item.transform])]), [fileId, chosenDate, assignments]);
  const reviewed = Boolean(preview) && previewKey === currentKey;
  // A column the saved map places differently: the person says whether the map changes too, or only this file.
  const mapDiffers = useMemo(() => (savedMap ? differingColumns(assignments, savedMap.columns) : []), [assignments, savedMap]);
  const mapUndecided = Boolean(onMapChoice) && mapDiffers.length > 0 && !mapChoice;
  const ready = mappingReady && reviewed && !mapUndecided;
  const stale = Boolean(preview) && !reviewed;
  const stepState = (done: boolean, attention: boolean, current: boolean): StepState => (done ? 'done' : attention ? 'attention' : current ? 'current' : 'waiting');
  const unresolved = preview?.resolutions || [];
  const steps: { label: string; state: StepState; note?: string }[] = [
    { label: 'File read', state: 'done', note: `${rowCount.toLocaleString()} rows` },
    {
      label: 'Map columns',
      state: stepState(mappingReady, pending.length > 0 || orphans.length > 0, true),
      note: pending.length > 0 ? `${pending.length} to decide` : orphans.length > 0 ? 'identity missing' : plan.steps.length === 0 ? 'no code or name yet' : undefined,
    },
    { label: 'As-of date', state: mappingReady ? 'done' : 'waiting', note: mappingReady ? chosenDate : undefined },
    {
      label: 'Review',
      state: stepState(reviewed, stale, mappingReady),
      note: stale ? 'changed since review' : undefined,
    },
    {
      label: 'Stage and check',
      state: stepState(stageState === 'staged' || stageState === 'promoted', stageState === 'blocked', ready),
      note: stageState === 'blocked' ? 'critical checks fail' : stageState === 'staged' ? 'checked' : undefined,
    },
    { label: 'Promote', state: stageState === 'promoted' ? 'done' : stageState === 'staged' ? 'current' : 'waiting' },
  ];
  // In a guided run, the same steps are reported to the run's checklist as the parts of this decision.
  useReportProgress(guided?.onProgress, guided ? {
    parts: [
      { label: 'Map the file to records', done: pending.length === 0, note: pending.length > 0 ? `${pending.length} to decide` : `${assignments.length} columns` },
      {
        label: 'Choose the column that identifies each record',
        done: orphans.length === 0 && plan.steps.length > 0,
        note: plan.steps.length === 0 ? 'No code or name is mapped yet' : orphans.length > 0 ? describeOrphans(orphans) : undefined,
      },
      { label: 'Set the date the values are as of', done: Boolean(chosenDate), note: chosenDate || undefined },
      { label: 'Review what the load will do', done: reviewed, note: stale ? 'Changed since the review' : undefined },
      ...(reviewed && (unresolved.length > 0 || decisions.length > 0)
        ? [{ label: 'Choose the records that matched more than one', done: unresolved.length === 0, note: unresolved.length > 0 ? `${unresolved.length} to choose` : undefined }]
        : []),
      { label: 'Confirm and stage the values', done: false },
    ],
  } : null);

  async function runPreview(chosen: EntityResolutionDecision[] = decisions) {
    setPreviewing(true);
    setPreviewError(null);
    try {
      setPreview(await onPreview(chosen));
      setPreviewKey(currentKey);
    } catch (err: any) {
      setPreviewError(err?.message || 'The review could not be run');
    } finally {
      setPreviewing(false);
    }
  }
  const recordTotal = plan.steps.reduce((sum, step) => sum + step.count, 0);
  const loadCount = recordTotal > 0 ? recordTotal : rowCount;
  const decisionKeys = useMemo(() => new Set(Object.keys(baselines)), [baselines]);

  function assignTarget(assignment: ColumnAssignment, target: MappingTarget) {
    const next = applyTarget(assignment, target);
    const list = lists.find((item) => item.listCode === target.referenceListCode);
    if (list) {
      next.transform = {
        ...next.transform,
        kind: 'list',
        values: suggestListValues(next.distinctValues || [], list.values),
      };
    }
    return next;
  }

  function draftFor(assignment: ColumnAssignment) {
    const existing = drafts[assignment.sourceColumn];
    if (existing) return existing;
    // Worked out once for the column: it scores every field, so it must not run inside a scan of the fields.
    return {
      choice: (assignment.role === 'ignore' ? 'skip' : 'suggested') as 'suggested' | 'other' | 'skip',
      otherKey: defaultOtherKey(assignment, targets),
    };
  }

  function confirmDecision(index: number, assignment: ColumnAssignment) {
    const draft = draftFor(assignment);
    if (draft.choice === 'suggested') {
      onChange(index, acceptSuggestion(assignment));
      return;
    }
    if (draft.choice === 'skip') {
      const ignore = targets.find((target) => target.key === 'ignore');
      const next = ignore ? assignTarget(assignment, ignore) : { ...assignment, role: 'ignore' as const, domainCode: null, attributeCode: null, parentDomainCode: null };
      onChange(index, {
        ...next,
        suggestion: { method: 'manual', confidence: 1, reason: 'You left this column out.' },
      });
      return;
    }
    const target = targets.find((item) => item.key === draft.otherKey);
    if (target) onChange(index, assignTarget(assignment, target));
  }

  function undoDecision(index: number, assignment: ColumnAssignment) {
    const baseline = baselines[assignment.sourceColumn];
    if (baseline) onChange(index, baseline);
  }

  const typeCount = loadMap.types.filter((type) => type.key !== 'file' && type.key !== 'skip').length;
  const columnWord = `${assignments.length} column${assignments.length === 1 ? '' : 's'}`;
  const typeWord = typeCount === 0 ? 'no record type yet' : `${typeCount} record type${typeCount === 1 ? '' : 's'}`;
  const columnSummary = pending.length > 0
    ? `${columnWord} fill ${typeWord}. We’re confident about ${confident}; ${pending.length} need${pending.length === 1 ? 's' : ''} your decision. Pick a record type on the left to check its map.`
    : orphans.length > 0
      ? `${columnWord} fill ${typeWord}. ${describeOrphans(orphans)}. Use Change to map a column to that record’s code or name.`
      : typeCount === 0
        ? `${columnWord}, and no code or name is mapped yet. Use Change to map a column to a record’s code or name.`
        : `${columnWord} fill ${typeWord}, all placed. Pick a record type on the left to check its columns and records, and use Change on any column that is wrong.`;

  return (
    <div className={guided ? "load-review load-review-guided" : "load-review"}>
      <div className="load-review-body">
        <div className="load-review-inner">
          {!guided && (
            <div className="crumbs">
              <button type="button" className="crumb-link load-crumb" onClick={onClose}>Load data</button>
              <span className="sep">›</span>
              <span className="crumb-current">{fileName}</span>
            </div>
          )}
          <div className="load-title-row">
            <h1 className="load-title">Load {fileName}</h1>
            <button type="button" className="btn" disabled={reloading || loading} onClick={onReload}>
              {reloading ? 'Reading file…' : 'Reload file'}
            </button>
          </div>
          <p className="load-sub">{rowCount.toLocaleString()} rows. Map the file to records, then stage it: the values are checked against the data quality rules before anything is live. Reload file reads the stored copy again and replaces this mapping.</p>
          {mapNote && (
            <p className="load-sub" style={{ marginTop: 8 }}>
              {mapNote}
              {savedMap && <>{' '}<Link href={`/maps?map=${encodeURIComponent(savedMap.mapCode)}&tab=columns`} target="_blank">Open map</Link></>}
            </p>
          )}
          <IntakePanel intake={intake || null} tables={tables || []} tableId={tableId || null} disabled={loading || reloading} onSelectTable={(id) => onSelectTable?.(id)} onViewOriginal={hasDocument ? () => setViewing({}) : undefined} />
          {!guided && <LoadStepper steps={steps} />}
          {viewing && <SourceViewer instanceId={fileId} fileName={fileName} target={viewing} onClose={() => setViewing(null)} />}
          {resultText && (
            <p className="load-sub" style={{ marginTop: -8 }}>
              Last load: {resultText}{errorMessage ? ` ${errorMessage}` : ''}
            </p>
          )}
          {lastIssues && lastIssues.total > 0 && (
            <details style={{ marginBottom: 12 }}>
              <summary>Last load: {lastIssues.total.toLocaleString()} {lastIssues.total === 1 ? 'issue' : 'issues'} to look at</summary>
              <IssueList rejects={lastIssues.rejects} total={lastIssues.total} onShow={showInDocument} />
            </details>
          )}

          {resolutions.length > 0 && onResolve && (
            <EntityResolutionStep resolutions={resolutions} applying={loading} onApply={onResolve} />
          )}

          <section className="load-section" ref={columnsRef}>
            <LoadMap
              map={loadMap}
              fileId={fileId}
              tableId={tableId}
              rowCount={rowCount}
              targets={targets}
              targetsByGroup={targetsByGroup}
              nameAsIdentity={nameAsIdentity}
              review={reviewed && preview ? preview : null}
              confirmed={decisionKeys}
              intro={(
                <div className="load-sh">
                  <span className="load-step-n">1</span>
                  <div>
                    <h2>Map the file to records</h2>
                    <p className="load-sub">{columnSummary}</p>
                  </div>
                </div>
              )}
              typeNote={(type) => type.key === 'POSITION' && plan.hasPosition && !plan.hasFund ? (
                <div className="load-note lm-type-note">
                  <span>No fund column was found, so positions won’t be linked to a fund. Map a column to Fund · Code or Fund · Name and positions will link to that fund.</span>
                </div>
              ) : null}
              onChange={onChange}
              onAssign={assignTarget}
              onUndo={(column) => undoDecision(column.index, column.assignment)}
              onShow={(column) => showSource({ column: column.assignment.sourceColumn, label: column.assignment.sourceColumn })}
              renderDecision={(column) => (
                <DecisionCard
                  assignment={column.assignment}
                  targets={targets}
                  targetsByGroup={targetsByGroup}
                  lists={lists}
                  nameAsIdentity={nameAsIdentity}
                  draft={draftFor(column.assignment)}
                  onDraft={(next) => setDrafts((current) => ({ ...current, [column.assignment.sourceColumn]: next }))}
                  onConfirm={() => confirmDecision(column.index, column.assignment)}
                  onChange={(next) => onChange(column.index, next)}
                  trackDomains={trackDomains}
                  onTrack={onTrackAttribute ? async (input) => {
                    const key = await onTrackAttribute(input);
                    setDrafts((current) => ({ ...current, [column.assignment.sourceColumn]: { choice: 'other', otherKey: key } }));
                  } : undefined}
                />
              )}
              renderValues={(column) => {
                const assignment = column.assignment;
                if (assignment.role === 'ignore' || !(assignment.distinctCount || 0) || (assignment.distinctCount || 0) > 40) return null;
                const target = targets.find((item) => item.key === targetKey(assignment));
                const list = lists.find((item) => item.listCode === target?.referenceListCode) || null;
                return <ValueCheck assignment={assignment} list={list} fieldName={target?.label || assignment.sourceColumn} onChange={(next) => onChange(column.index, next)} />;
              }}
            />
            {savedMap && onMapChoice && mapDiffers.length > 0 && (
              <MapChoice
                savedMap={savedMap}
                changes={mapDiffers}
                targets={targets}
                choice={mapChoice || null}
                reason={mapChangeReason || null}
                disabled={loading || reloading}
                onChoose={onMapChoice}
              />
            )}
          </section>

          <section className="load-section">
            <div className="load-sh">
              <span className="load-step-n">2</span>
              <div>
                <h2>When do these values apply?</h2>
                <p className="load-sub">Pick the as-of date to stamp on everything you load.</p>
              </div>
            </div>
            <div className="load-card load-when">
              <div className="load-seg" role="radiogroup" aria-label="As-of date">
                <label>
                  <input type="radio" name="when" checked={asOfMode === 'today'} onChange={() => onAsOfMode('today')} />
                  Today
                </label>
                <label>
                  <input type="radio" name="when" checked={asOfMode === 'specific'} onChange={() => onAsOfMode('specific')} />
                  A specific date
                </label>
              </div>
              <input
                type="date"
                aria-label="As-of date"
                value={asOfMode === 'today' ? chosenDate : asOfDate}
                disabled={asOfMode === 'today'}
                onChange={(event) => onAsOfDate(event.target.value)}
              />
              <span className="load-sub">Values will be stored as of {formatLongDate(chosenDate)}.</span>
              {onSourceChange && (
                <SourcePicker sources={sources || []} value={sourceCode || null} fallbackLabel="The map’s own source" disabled={loading || reloading} onChange={onSourceChange} />
              )}
            </div>
          </section>
          {mappingReady && (
            <LoadPreview preview={preview} running={previewing} error={previewError} stale={Boolean(preview) && !reviewed} onRun={() => runPreview()} onShow={showInDocument} />
          )}
          {guided && reviewed && unresolved.length > 0 && (
            <EntityResolutionStep
              resolutions={unresolved}
              applying={previewing}
              onApply={(chosen) => {
                setDecisions(chosen);
                void runPreview(chosen);
              }}
            />
          )}
          {mappingReady && !guided && (
            <StagedBatch
              fileId={fileId}
              assignments={assignments}
              asOfDate={chosenDate}
              ready={ready}
              mappingKey={currentKey}
              stageSignal={stageSignal}
              onState={setStageState}
              onPromoted={() => onPromoted?.()}
            />
          )}
        </div>
      </div>

      <div className="load-review-bar">
        <div className="load-review-inner load-bar-row">
          <div className="load-prog">
            <p aria-live="polite">
              {pending.length > 0 ? (
                <><b>{confident} of {assignments.length}</b> columns confirmed · {pending.length} need{pending.length === 1 ? 's' : ''} a decision</>
              ) : plan.steps.length === 0 ? (
                <>Map a code or a name before loading</>
              ) : orphans.length > 0 ? (
                <>{describeOrphans(orphans)}. Pick an identity column or set it to do not load.</>
              ) : mapUndecided ? (
                <>{mapDiffers.length} {mapDiffers.length === 1 ? 'column differs' : 'columns differ'} from the saved map · choose whether to update the map or keep this to this file</>
              ) : !reviewed ? (
                <><b>{assignments.length} of {assignments.length}</b> columns confirmed · review what will happen before loading</>
              ) : (
                <><b>{assignments.length} of {assignments.length}</b> columns confirmed · reviewed · {stageState === 'none' ? 'ready to stage' : stageState === 'blocked' ? 'staged, critical checks fail' : stageState === 'staged' ? 'staged, ready to promote' : 'promoted'}</>
              )}
            </p>
            <div className="load-pb"><i style={{ width: `${assignments.length === 0 ? 0 : (confident / assignments.length) * 100}%` }} /></div>
          </div>
          <span className="load-bar-actions">
            <button type="button" className="btn" disabled={reloading || loading} onClick={onReload}>
              {reloading ? 'Reading file…' : 'Reload file'}
            </button>
            {guided ? (
              <ConfirmButton className="load-btn sec" disabled={loading || reloading || guided.confirming} confirmLabel="Yes, stop the run" title="Nothing has been staged or loaded." onConfirm={guided.onAbandon}>Stop this run</ConfirmButton>
            ) : (
              <button type="button" className="load-btn sec" disabled={loading || reloading} onClick={onClose}>Cancel</button>
            )}
            {mappingReady && !reviewed ? (
              <button type="button" className="load-btn" disabled={previewing || loading || reloading} onClick={() => runPreview()}>
                {previewing ? 'Reviewing…' : guided ? 'Review what will happen' : 'Review before loading'}
              </button>
            ) : guided ? (
              <button type="button" className="load-btn" disabled={!ready || unresolved.length > 0 || guided.confirming || loading || reloading} onClick={() => guided.onConfirm(decisions)}>
                {guided.confirming ? 'Confirming…' : unresolved.length > 0 ? 'Choose the matching records first' : 'Confirm and stage the values'}
              </button>
            ) : (
              <>
                <button type="button" className="load-btn sec" disabled={!ready || loading || reloading} onClick={onLoad} title="Write straight to live records without staging. The load can still be reverted.">
                  {loading ? 'Loading…' : `Load ${loadCount.toLocaleString()} records now`}
                </button>
                <button type="button" className="load-btn" disabled={!ready || loading || reloading} onClick={() => setStageSignal((value) => value + 1)}>
                  {stageState === 'none' || stageState === 'promoted' ? 'Stage and check' : 'Stage again'}
                </button>
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

function DecisionCard({
  assignment,
  targets,
  targetsByGroup,
  lists,
  nameAsIdentity,
  draft,
  onDraft,
  onConfirm,
  onChange,
  trackDomains,
  onTrack,
  onShow,
}: {
  onShow?: () => void;
  trackDomains: { code: string; label: string }[];
  onTrack?: (input: { domainCode: string; attributeName: string; dataType: string; column: string }) => Promise<void>;
  assignment: ColumnAssignment;
  targets: MappingTarget[];
  targetsByGroup: [string, MappingTarget[]][];
  lists: ReferenceListCatalog[];
  nameAsIdentity: Set<string>;
  draft: { choice: 'suggested' | 'other' | 'skip'; otherKey: string };
  onDraft: (next: { choice: 'suggested' | 'other' | 'skip'; otherKey: string }) => void;
  onConfirm: () => void;
  onChange: (next: ColumnAssignment) => void;
}) {
  const suggested = fieldLabel(assignment, targets, nameAsIdentity);
  const target = targets.find((item) => item.key === targetKey(assignment));
  const list = lists.find((item) => item.listCode === target?.referenceListCode) || null;
  const valueCount = assignment.distinctValues?.length || 0;
  return (
    <div className="load-attn">
      <span className="load-tag">Needs your decision</span>
      <h2 className="load-ask">Where should <em>{assignment.sourceColumn}</em> go?</h2>
      <p className="load-sub">
        {assignment.suggestion.reason}
        {onShow && <>{' '}<button type="button" className="btn" onClick={onShow}>Show in file</button></>}
      </p>
      <div className="load-opts">
        {assignment.role !== 'ignore' && (
          <label className="load-opt">
            <input type="radio" name={`decision-${assignment.sourceColumn}`} checked={draft.choice === 'suggested'} onChange={() => onDraft({ ...draft, choice: 'suggested' })} />
            <span>
              <b>Store on {suggested}</b> <span className="load-chip">Suggested</span>
              <small>Use the suggested field for this column.</small>
            </span>
          </label>
        )}
        <label className="load-opt">
          <input type="radio" name={`decision-${assignment.sourceColumn}`} checked={draft.choice === 'other'} onChange={() => onDraft({ ...draft, choice: 'other' })} />
          <span>
            <b>Choose a different field</b>
            <small>
              <TargetSelect
                ariaLabel={`Field for ${assignment.sourceColumn}`}
                value={draft.otherKey}
                targets={targets}
                targetsByGroup={targetsByGroup}
                nameAsIdentity={nameAsIdentity}
                onChange={(otherKey) => onDraft({ choice: 'other', otherKey })}
              />
            </small>
            {onTrack && (
              <TrackAttribute column={assignment.sourceColumn} samples={assignment.samples || []} domains={trackDomains} onTrack={onTrack} />
            )}
          </span>
        </label>
        <label className="load-opt">
          <input type="radio" name={`decision-${assignment.sourceColumn}`} checked={draft.choice === 'skip'} onChange={() => onDraft({ ...draft, choice: 'skip' })} />
          <span>
            <b>Don’t load this column</b>
            <small>{suggested} stays blank for these records.</small>
          </span>
        </label>
      </div>
      {valueCount > 0 && (
        <ValueCheck assignment={assignment} list={list} fieldName={target?.label || assignment.sourceColumn} onChange={onChange} />
      )}
      <p style={{ margin: '14px 0 0' }}>
        <button type="button" className="load-btn" onClick={onConfirm}>Confirm choice</button>
      </p>
    </div>
  );
}

function ValueCheck({
  assignment,
  list,
  fieldName,
  onChange,
}: {
  assignment: ColumnAssignment;
  list: ReferenceListCatalog | null;
  fieldName: string;
  onChange: (next: ColumnAssignment) => void;
}) {
  const values = assignment.distinctValues || [];
  const peak = Math.max(1, ...values.map((item) => item.count));
  const unmatched = list ? values.filter((item) => !storedValue(assignment, item.value)).length : 0;
  const shown = values.slice(0, 12);
  return (
    <details className="load-details">
      <summary>Check the {assignment.distinctCount?.toLocaleString() || values.length} value{values.length === 1 ? '' : 's'} in this column</summary>
      {list ? (
        <div className="load-value-map">
          <p className="load-sub">
            Match each value to {list.listCode.replace(/_/g, ' ').toLowerCase()}.
            {unmatched > 0 ? ` ${unmatched} are not in the list and will be stored as typed.` : ' Every value matches.'}
          </p>
          {values.map((item) => {
            const chosen = storedValue(assignment, item.value);
            return (
              <div key={item.value} className="load-value-line">
                <span>{item.value} <em>{item.count.toLocaleString()}</em></span>
                <select
                  aria-label={`Stored value for ${item.value}`}
                  value={chosen}
                  onChange={(event) => onChange(withStoredValue(assignment, item.value, event.target.value))}
                >
                  <option value="">Not in the list — store as typed</option>
                  {list.values.map((choice) => (
                    <option key={choice.code} value={choice.code}>{choice.label}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div className="load-vals">
            {shown.map((item) => (
              <div key={item.value} className="load-v">
                <span>{item.value}</span>
                <span className="load-bar"><i style={{ width: `${(item.count / peak) * 100}%` }} /></span>
                <em>{item.count.toLocaleString()}</em>
              </div>
            ))}
          </div>
          {values.length > shown.length && (
            <p className="load-sub">{(values.length - shown.length).toLocaleString()} more values are in this column.</p>
          )}
          <p className="load-sub">
            Values are saved exactly as typed. To turn them into controlled codes, link {fieldName} to a reference list in <Link href="/lists">Settings</Link>.
          </p>
        </>
      )}
    </details>
  );
}
