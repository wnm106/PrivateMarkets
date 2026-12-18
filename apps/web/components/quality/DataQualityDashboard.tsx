'use client';

import Link from 'next/link';
import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ColDef } from 'ag-grid-community';
import { AppGrid } from '@/components/grid/AppGrid';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { InspectValue, useInspectBind, type AttrBind } from '@/components/detail/InspectValue';
import { StoredValueText } from '@/components/detail/StoredValueText';
import { readAttributeText, useAttributeText, type AttributeText } from '@/components/detail/useAttributeText';
import { compareAttributeValues, tableCellAlign, type StoredValue } from '@/lib/attribute-display';
import { dashboardValues } from '@/lib/dq-values';
import { AVAILABILITY_TARGET, QUALITY_TARGET, dqFigures, staleBind, valueBind, valueMovement, type Dimension, type DqFigures } from '@/lib/dq-derivations';
import { usePublishTabs, usePublishViewContext, type TabPayload } from '@/lib/view-context';
import { DQ_REVIEWER_QUERY, REVIEWER_TAB_INFO, type Reviewer } from '@/lib/dq-reviewer';
import { reviewerFigures } from '@/lib/dq-reviewer-derivations';
import { resolveEntityRefs } from '@/lib/entity-reference';
import { contextLine, contextSearchText, sharedLabels, useRecordContexts, type RecordContext } from '@/lib/record-context';
import { DqReviewerPanel } from './DqReviewerPanel';
import { DqGatedPanel } from './DqGatedPanel';
import { DQ_GATE_SUMMARY_QUERY, GATE_READING, gateFigures, gateLine, gateTabData, type GateSummary } from '@/lib/dq-gate';
import { GroupDecisions, RuleSuggestionsStrip, onlyChoices, SuggestionLines, SuggestionMark, SuggestionTypeHead, SuggestionsProvider, itemKey, useSuggestions, type SuggestionsApi } from './DqSuggestions';
import { FIX_NOUN, RULE_NOUN, fixesFor, forRule, indexSuggestions, ruleInUniverse, splitFixes, suggestionTypes, suggestionsInUniverse, suggestionsSummary, undecided, universeOf, withChoice, type DashboardAsk, type MarkNoun, type Suggestion } from '@/lib/dq-suggestions';
import { CHOOSE_REVIEW_ITEMS } from '@/lib/workflows';
import { useTemporalStore } from '@/lib/store';
import { recallPage, rememberPage } from '@/lib/page-memory';
import { CLEAR_MANUAL_OVERRIDE_MUTATION, DATA_QUALITY_DASHBOARD_QUERY, DATA_QUALITY_DASHBOARD_WITH_ENTITIES_QUERY, DQ_AVAILABILITY_DETAIL_QUERY, DQ_OVERRIDE_MATCHES_QUERY, FIELD_LINEAGE_QUERY, STALE_ATTRIBUTES_QUERY, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { CommittedDateInput } from '@/components/forms/CommittedDateInput';
import { TypeaheadSelect, type TypeaheadOption } from '@/components/forms/TypeaheadSelect';
import { STALE_AFTER_DAYS, formatReceipt } from '@/lib/receipt-freshness';
import { recordViewHref } from '@/lib/record-surfaces';
import { nestDomainLinks, type DomainNavItem } from '@/lib/domain-nav';
import { AttributeValueInput } from '@/components/forms/AttributeValueInput';
import { groupByEntityType, splitChangesByEntityType, splitRulesByEntityType } from '@/lib/dq-groups';
import { fieldsForEntity, valuesAgree, type LineageField, type ResolutionField } from '@/lib/conflict-resolution';
import { DEFAULT_RESOLUTION_NOTE, RESOLUTION_REASONS, keepConsensusValue } from '@/lib/keep-consensus-value';
import { compareScores, knowledgeArgument, scoreFromWeights, type ScoreWeights } from '@/lib/dq-scores';
import { displayValue, domainLabel, formatDay, formatPercent, parseIso, type AvailabilityDetailData, type ConsensusConflict, type Dashboard, type EntityRef, type MeasureShift, type OverrideMatch, type QualityEntity, type StaleAttribute, type StaleReport } from '@/lib/dq-model';

/** What the panel below the cards shows: one card's results, or the reviewer (opened from the page header). */
type Section = 'availability' | 'quality' | 'trajectory' | 'handoff' | 'freshness' | 'consensus' | 'reviewer';
type Period = 'day' | 'week' | 'month' | 'quarter' | 'custom';
/** Which rows a list shows: failing ones, ones with a reviewer suggestion, all, or (Quality only) the gating rules and what they hold. */
type RowScope = 'exceptions' | 'suggested' | 'all' | 'gated';

const PAGE_SIZE = 40;
const DETAIL_PAGE = 25;
/** How often the page rereads its figures in the background while it is in view. */
const BACKGROUND_REFRESH_MS = 120_000;
/** The figures each ask last showed, for coming back to the page (lib/page-memory.ts). */
const QUALITY_MEMORY = 'data-quality-dashboard';
interface RememberedQuality {
  dashboard: Dashboard;
  staleReport: StaleReport;
}
function slicePage<T>(items: readonly T[], page: number) {
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const current = Math.min(Math.max(0, page), pageCount - 1);
  return {
    rows: items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE),
    page: current,
    pageCount,
  };
}

function isoDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function shiftBack(toIso: string, period: Exclude<Period, 'custom'>) {
  const date = parseIso(toIso);
  if (period === 'day') date.setDate(date.getDate() - 1);
  if (period === 'week') date.setDate(date.getDate() - 7);
  if (period === 'month') date.setMonth(date.getMonth() - 1);
  if (period === 'quarter') date.setMonth(date.getMonth() - 3);
  return isoDate(date);
}

function qualityError(message: string | undefined, fallback: string) {
  const text = message || '';
  if (/timeout|canceling statement|statement timeout/i.test(text)) {
    return 'That date was stopped because it took too long. The refresh icon stays up while a run is still going. Wait until it finishes, then choose the date again.';
  }
  return text || fallback;
}

/** Re-reads the dashboard after a value is changed from its source panel. */
const ChangedContext = createContext<(() => void) | undefined>(undefined);

/** A value that comes from an attribute. Right-click opens its sources. */
function Value({ bind, value, children }: { bind: AttrBind; value?: string | number | null; children: ReactNode }) {
  const changed = useContext(ChangedContext);
  return <InspectValue bind={bind} value={value} onChanged={changed}>{children}</InspectValue>;
}

/** An input that writes an attribute. Right-click opens its sources, unless it is already being typed in. */
function BoundInput({ bind, children }: { bind: AttrBind; children: ReactNode }) {
  const open = useInspectBind(useContext(ChangedContext));
  return (
    <span
      className="attr-inspectable dq-input"
      data-attr={bind.code}
      title="Right-click to view sources"
      onMouseDown={(event) => {
        // A right press would put the cursor in the box before the menu is asked for.
        if (event.button === 2 && event.target !== document.activeElement) event.preventDefault();
      }}
      onContextMenu={(event) => {
        if (event.target instanceof HTMLInputElement && event.target === document.activeElement) return;
        open(event, bind);
      }}
    >
      {children}
    </span>
  );
}

function TypeHead({ name, count, singular, plural, score, scoreHow, countHow }: {
  /** The type's name as this client calls it. */
  name: string;
  count: number;
  singular: string;
  plural?: string;
  score?: number | null;
  scoreHow: () => Derivation;
  countHow: () => Derivation;
}) {
  const noun = count === 1 ? singular : (plural ?? `${singular}s`);
  return (
    <div className="dq-type-head">
      <h2>{name}</h2>
      <span className="dq-type-meta">
        {score !== undefined && (
          <Derived name="Type score" how={scoreHow}>
            <strong className="dq-type-score" title="Score for the records of this type that are covered here">{formatPercent(score)} type score</strong>
          </Derived>
        )}
        <Derived name={`${noun} listed`} how={countHow}><span>{count.toLocaleString()} {noun}</span></Derived>
      </span>
    </div>
  );
}

function GroupPager({ page, pageCount, onPage }: { page: number; pageCount: number; onPage: (page: number) => void }) {
  if (pageCount <= 1) return null;
  return (
    <div className="dq-head">
      <span className="dq-sub">Page {page + 1} of {pageCount}</span>
      <div className="dq-seg">
        <button type="button" disabled={page === 0} onClick={() => onPage(Math.max(0, page - 1))}>Previous</button>
        <button type="button" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

const SCORE_DIMENSIONS: Array<[Dimension, string]> = [
  ['availability', 'Availability'],
  ['quality', 'Quality'],
  ['freshness', 'Freshness'],
  ['consensus', 'Consensus'],
];

function scoreLine(weights: ScoreWeights) {
  const score = scoreFromWeights(weights);
  return SCORE_DIMENSIONS.map(([key, label]) => `${label} ${formatPercent(score[key])}`).join(' · ');
}

/** One record's four dimensions, each opening what it was checked on. */
function RecordScoreLine({ entity, figures }: { entity: QualityEntity; figures: DqFigures }) {
  const score = scoreFromWeights(entity);
  return (
    <span className="dq-sub">
      {SCORE_DIMENSIONS.map(([key, label], index) => (
        <span key={key}>
          {index > 0 ? ' · ' : ''}
          {label}{' '}
          <Derived name={`${label} of ${entity.entityName}`} how={figures.dimension(score.weights, key, entity.entityName, { entity })}>{formatPercent(score[key])}</Derived>
        </span>
      ))}
    </span>
  );
}

function RefreshMark() {
  return (
    <svg className="dq-refresh" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 12a9 9 0 0 0-9-9 9 9 0 0 0-8.3 5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M3 12a9 9 0 0 0 9 9 9 9 0 0 0 8.3-5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M3 4v5h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M21 20v-5h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PillarHead({ label, tone, refreshing, rule }: { label: string; tone: 'attention' | 'success' | 'quiet'; refreshing?: boolean; /** When the pillar reads Success, in words. */ rule?: string }) {
  const word = tone === 'success' ? 'Success' : 'Attention';
  return (
    <div className="pillar-top">
      <div className="pillar-lbl">{label}</div>
      {refreshing ? (
        <RefreshMark />
      ) : tone === 'quiet' ? (
        <span className="pillar-dot" aria-hidden />
      ) : (
        <Derived name={`${label} status`} how={() => ({ title: `${label} status`, value: word, formula: rule || '' })}>
          <span className={`pillar-chip ${tone}`}>
            <span className="pillar-chip-mark" aria-hidden />
            {word}
          </span>
        </Derived>
      )}
    </div>
  );
}

/** A figure that is only bound once it has been read. Until then it shows as it is. */
function Figure({ name, how, children }: { name: string; how: (() => Derivation) | false | null | undefined; children: ReactNode }) {
  return how ? <Derived name={name} how={how}>{children}</Derived> : <span>{children}</span>;
}

function barColor(value: number | null) {
  if (value == null) return 'var(--ink-3)';
  if (value >= 95) return 'var(--green)';
  if (value >= 80) return 'var(--accent-2)';
  return 'var(--amber)';
}

function entityHref(domainCode: string, id: string) {
  return recordViewHref(domainCode, id);
}

function severityClass(severity: string) {
  const key = severity.toLowerCase();
  if (key === 'critical' || key === 'high') return 'sev-high';
  if (key === 'medium' || key === 'med') return 'sev-med';
  return 'sev-low';
}

const top = <T,>(rows: T[], limit: number) => rows.slice(0, limit);

/**
 * What each pillar of the dashboard tells the assistant, from the one load that feeds
 * all of them, so the assistant sees every pillar and not only the open one.
 */
/** How to read `within` on a listed record: its parent chain, which tells apart records whose names repeat. */
const WITHIN_READING = 'A listed record may carry within: the records above it, outermost first (a covenant\'s deal, a period\'s issuer), followed from the parent type the catalog sets for its type. Records whose names repeat (the same covenant on many deals) are told apart by it. "No deal linked" (or another type) means a record of a child type has no parent linked. After " · " come the fields of the type\'s identifier (a reporting obligation\'s due date, a principal movement\'s date and type), which tell apart records with the same name under the same parent.';
const SCORE_READING = 'The score averages availability, quality, freshness, and consensus. A dimension with no checks is left out. The firm score and each entity-type score add up the checks underneath; they are not the average of the record scores. Quality weights a critical check as 8, high as 4, medium as 2, and low as 1, and leaves out a failure a person has accepted. Freshness passes when a sourced value was received within 30 days of the end date; derived and calculated values are left out. Consensus passes when every other active source value agrees with the golden source. An attribute with no second active value is left out. A conflict is one active value that disagrees with the golden source. The availability and quality percentages in each panel count each check once.';

function publishedScore(weights: ScoreWeights | null | undefined) {
  if (!weights) return null;
  const score = scoreFromWeights(weights);
  return {
    score: score.score,
    availability: score.availability,
    quality: score.quality,
    freshness: score.freshness,
    consensus: score.consensus,
    dimensionsApplied: score.dimensionsApplied,
    acceptedFailuresLeftOut: score.waivedChecks,
    checks: {
      availability: `${score.weights.availabilityPassing} of ${score.weights.availabilityApplicable}`,
      qualityWeight: `${score.weights.qualityPassing} of ${score.weights.qualityApplicable}`,
      freshness: `${score.weights.freshnessPassing} of ${score.weights.freshnessApplicable}`,
      consensus: `${score.weights.consensusPassing} of ${score.weights.consensusApplicable}`,
    },
  };
}

/** Who the dashboard covers, in words. `typeNames` gives each type its client name. */
function qualityScope(scope: { domainCode: string; entityId?: string; mine?: boolean }, typeNames?: Record<string, string>) {
  const named = scope.domainCode ? domainLabel(scope.domainCode, typeNames) : '';
  if (scope.entityId) return 'this record';
  if (scope.mine) return scope.domainCode ? `the ${named} records the user is accountable for` : 'the records the user is accountable for';
  return scope.domainCode ? `every ${named} record` : 'every record';
}

const SUGGESTION_READING = 'reviewerSuggestions covers only the reviewer\'s open suggestions for records and entity types in this scope; suggestions for others are left out. fixesByType groups fixes by value and reason, since the reason is what a person approves on: why is the reason shown once for the group; whyFrom REASON is the reviewer\'s own short reason, WORDING means an older run gave none and records whose rationales say the same in other words were put together.';

const MINE_READING ='My records is selected: every figure is limited to the records the user is accountable for under Data quality (the nearest assignment names them, on the record, a record above it, or its entity type). The firm score here is the score of those records, not of the firm.';

/** The name, purpose and reading notes of each tab, published whether or not the dashboard has loaded. */
function qualityTabInfo(where: string) {
  return {
    'dq-availability': {
      label: 'Data quality: Availability',
      purpose: `Whether the required attributes have values for ${where}, by attribute.`,
      howToRead: `Required attributes come from the entity template. missing is a required value with no value. resolved means a gap at the start of the period now has a value. introduced means a value at the start is now missing. ${SUGGESTION_READING} ${SCORE_READING} ${WITHIN_READING}`,
    },
    'dq-quality': {
      label: 'Data quality: Quality',
      purpose: `Whether ${where} pass the data quality rules, by rule, and which source values gating rules held out of the golden record.`,
      howToRead: `A rule expression describes the exception: a record fails when it meets every condition of any group. A blank value meets no condition about its value, so blanks are counted under availability, not here. failing counts records failing the rule, accepted are failures someone has accepted. resolved and introduced compare with the start of the period. gate covers gating rules: ${GATE_READING} ${SUGGESTION_READING} ${SCORE_READING} ${WITHIN_READING}`,
    },
    'dq-trajectory': {
      label: 'Data quality: Trajectory',
      purpose: `Which attribute values changed over the period for ${where}.`,
      howToRead: `changeCount counts values that differ between the start and the end of the period. Each example shows the previous and current value. ${SCORE_READING} ${WITHIN_READING}`,
    },
    'dq-handoff': {
      label: 'Data quality: Handoff',
      purpose: `Manual overrides on ${where} that can be released because a priority source now matches the manual value.`,
      howToRead: `ready means the priority source's value matches the override as of the end of the period, so the manual value can be cleared. ${SCORE_READING} ${WITHIN_READING}`,
    },
    'dq-freshness': {
      label: 'Data quality: Freshness',
      purpose: `Which prevailing values for ${where} have not been received recently.`,
      howToRead: `A value is stale when its source has not sent it in olderThanDays days as of the date shown. ageDays is days since it was received. The freshness used in the score is fixed at 30 days and does not follow this panel's older-than control. ${SCORE_READING} ${WITHIN_READING}`,
    },
    'dq-consensus': {
      label: 'Data quality: Consensus',
      purpose: `Where the golden source for ${where} disagrees with another active value of the same attribute.`,
      howToRead: `A conflict is one active source value that does not match the golden source. Resolve on a conflict row opens its source values; Keep this value accepts the golden value, or saves another as a manual override. The consensus score counts an attribute as passing only when every other active value agrees, and leaves out an attribute that has no second active value. ${SCORE_READING} ${WITHIN_READING}`,
    },
  } satisfies Record<string, Omit<TabPayload, 'data'>>;
}

/**
 * The dashboard's tabs for a page that holds it on a tab the user has not opened. The
 * dashboard reads its figures only once that tab is selected, so until then the page
 * publishes these: each tab's name and purpose, and a note that it has not been read.
 */
export function unopenedQualityTabs(scope: { domainCode: string; entityId?: string }, typeNames?: Record<string, string>): Record<string, TabPayload> {
  const info = qualityTabInfo(qualityScope(scope, typeNames));
  const note = { note: 'Not read yet. Data quality figures are read when the user opens the Data Quality tab. Ask them to open it; do not estimate these figures.' };
  return {
    ...Object.fromEntries(Object.entries(info).map(([key, tab]) => [key, { ...tab, data: note }])),
    'dq-reviewer': { ...REVIEWER_TAB_INFO, data: note },
  };
}

/** Every record the dashboard lists: any object that carries a record's name and id. Conflicts first, as the most-read list. */
function shownRecordIds(dashboard: Dashboard | null, stale: StaleReport | null): string[] {
  const out = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!value || typeof value !== 'object') return;
    const row = value as Record<string, unknown>;
    if (typeof row.entityName === 'string') {
      const id = typeof row.entityId === 'string' ? row.entityId : typeof row.id === 'string' ? row.id : '';
      if (id) out.add(id);
    }
    for (const child of Object.values(row)) if (child && typeof child === 'object') walk(child);
  };
  walk(dashboard?.consensusConflicts);
  walk(dashboard);
  walk(stale?.attributes);
  return [...out];
}

const RecordContextsCtx = createContext<{ contexts: ReadonlyMap<string, RecordContext>; typeNames: Record<string, string>; asOf?: string }>({ contexts: new Map(), typeNames: {} });

/**
 * A record's parent chain under its name ("Project Linden" under "Maximum net leverage"),
 * then its key where its type has one ("20 Dec 2026" for a reporting obligation), so
 * records whose names repeat can be told apart. Each parent is a link; each key value
 * opens its sources on right-click. With `code`, the record code follows, for the rare
 * rows whose name, chain and key all repeat.
 */
function RecordWithin({ id, name, code, inline = false }: {
  id: string;
  /** The record's name, for the key's sources panel. */
  name?: string;
  code?: string | null;
  /** In a grid cell of one line: beside the name, not under it. */
  inline?: boolean;
}) {
  const { contexts, typeNames, asOf } = useContext(RecordContextsCtx);
  const context = contexts.get(id);
  const path = context?.path ?? [];
  const key = context?.key ?? [];
  const missing = context && path.length === 0 && context.parentDomainCode ? `No ${domainLabel(context.parentDomainCode, typeNames).toLowerCase()} linked` : null;
  if (!path.length && !missing && !key.length && !code) return null;
  return (
    <span className={`dq-within${inline ? ' inline' : ''}`} onClick={(event) => event.stopPropagation()}>
      {path.map((step, index) => (
        <Fragment key={step.id}>
          {index > 0 && <span className="dq-within-sep" aria-hidden="true">›</span>}
          <Link href={entityHref(step.domainCode, step.id)} title={`${domainLabel(step.domainCode, typeNames)}: ${step.entityName}`}>{step.entityName}</Link>
        </Fragment>
      ))}
      {missing && <span className="dq-within-none">{missing}</span>}
      {context && context.otherParents > 0 && <span className="dq-within-none"> +{context.otherParents} more</span>}
      {key.map((part, index) => (
        <Fragment key={part.attributeCode}>
          {(index > 0 || path.length > 0 || missing) && <span className="dq-within-sep" aria-hidden="true">·</span>}
          <Bound bind={valueBind({ id, entityName: name || '', domainCode: context?.domainCode || '' }, part.attributeCode, part.attributeName, asOf)} value={part.value}>
            <span className="dq-within-key" title={part.attributeName}><StoredValueText attributeCode={part.attributeCode} value={part.value} /></span>
          </Bound>
        </Fragment>
      ))}
      {code && <span className="dq-within-code">{code}</span>}
    </span>
  );
}

function qualityTabs(
  dashboard: Dashboard | null,
  stale: StaleReport | null,
  scope: { fromDate: string; toDate: string; domainCode: string; entityId?: string; mine?: boolean },
  suggestions: readonly Suggestion[] = [],
  /** Writes a stored value as the tabs do, by its attribute's format. */
  valueText: (attributeCode: string, value: string | null) => string = (_code, value) => displayValue(value),
  /** The client's name for each entity type, so a renamed type reads its name in the tabs too. */
  typeNames?: Record<string, string>,
  /** What gating rules hold, read beside the dashboard. */
  gate: GateSummary | null = null,
  /** Each record's parent chain, so a covenant reads with its deal. */
  contexts: ReadonlyMap<string, RecordContext> = new Map(),
): Record<string, TabPayload> {
  const where = qualityScope(scope, typeNames);
  // A blank stays blank, and a value no single attribute holds is told as it is.
  const told = (attributeCode: string | null, value: string | null) => (attributeCode && value ? valueText(attributeCode, value) : value);
  // `within` is the record's parent chain ("Project Linden"), which tells apart records whose names repeat.
  const ref = (row: { id?: string; entityId?: string; entityCode: string; entityName: string; domainCode: string }) => {
    const within = contextLine(contexts.get(row.id || row.entityId || ''), typeNames, (code, value) => valueText(code, value));
    return { code: row.entityCode, name: row.entityName, domain: row.domainCode, ...(within ? { within } : {}) };
  };
  const base = qualityTabInfo(where);
  const info = !scope.mine
    ? base
    : (Object.fromEntries(Object.entries(base).map(([key, tab]) => [key, { ...tab, howToRead: `${MINE_READING} ${tab.howToRead}` }])) as typeof base);
  // The freshness tab loads on its own, so it can publish before the dashboard does.
  const freshness = stale ? {
    scope: where, asOfDate: stale.asOfDate, olderThanDays: stale.olderThanDays, staleValues: stale.count,
    values: top(stale.attributes, 80).map((row) => ({ ...ref(row), attribute: row.attributeName, source: row.sourceName, value: told(row.attributeCode, row.value), receivedAt: row.receivedAt, ageDays: row.ageDays })),
  } : null;
  if (!dashboard) {
    return Object.fromEntries(Object.entries(info).map(([key, tab]) => [key, { ...tab, data: key === 'dq-freshness' ? freshness : null }]));
  }
  const { summary } = dashboard;
  const entityTypeScores = [...(dashboard.entityTypeScores ?? [])]
    .map((row) => ({
      domain: row.domainCode,
      label: row.domainCode ? domainLabel(row.domainCode, typeNames) : 'All types',
      records: row.entityCount,
      ...publishedScore(row),
    }))
    .sort((a, b) => compareScores({ score: a.score ?? null, label: a.label }, { score: b.score ?? null, label: b.label }));
  const entityScores = dashboard.entities
    ? {
        note: 'The lowest record scores among records with something open. A record with nothing open still counts in the firm and entity-type scores.',
        records: top(
          dashboard.entities
            .map((entity) => ({
              ...ref(entity),
              ...publishedScore(entity),
            }))
            .sort((a, b) => compareScores(
              { score: a.score ?? null, label: a.name },
              { score: b.score ?? null, label: b.name },
            )),
          40,
        ),
      }
    : null;
  const common = {
    period: `${scope.fromDate} to ${scope.toDate}`,
    scope: where,
    entityCount: summary.entityCount,
    score: publishedScore(dashboard.scores),
    entityTypeScores,
    entityScores,
  };
  return {
    'dq-availability': {
      ...info['dq-availability'],
      data: {
        ...common, availabilityPercent: summary.availabilityPercent, requiredValues: summary.requiredSlots, populated: summary.populatedSlots, missing: summary.missingSlots,
        entitiesMissingRequired: summary.entitiesMissingRequired, filledIn: summary.availabilityResolvedCount, nowMissing: summary.availabilityIntroducedCount,
        reviewerSuggestions: suggestionsSummary(suggestions.filter((item) => item.kind === 'FIX')),
        attributes: top(dashboard.availability.filter((row) => row.missingCount > 0 || row.resolvedCount > 0 || row.introducedCount > 0), 80).map((row) => ({
          attribute: row.attributeName, domain: row.domainCode, required: row.requiredCount, missing: row.missingCount, availabilityPercent: row.availabilityPercent, resolved: row.resolvedCount, introduced: row.introducedCount,
        })),
      },
    },
    'dq-quality': {
      ...info['dq-quality'],
      data: {
        ...common, qualityPercent: summary.qualityPercent, rulesEvaluated: summary.rulesEvaluated, passingChecks: summary.passingChecks, failingChecks: summary.failingChecks,
        entitiesFailingRules: summary.entitiesFailingRules, nowPassing: summary.qualityResolvedCount, nowFailing: summary.qualityIntroducedCount,
        gate: gateTabData(gate),
        reviewerSuggestions: suggestionsSummary(suggestions),
        rules: top(dashboard.quality.filter((rule) => rule.failingCount > 0 || rule.resolvedCount > 0 || rule.introducedCount > 0), 60).map((rule) => ({
          rule: rule.ruleName, code: rule.ruleCode, severity: rule.severity, domain: rule.domainCode, attribute: rule.attributeName, evaluated: rule.evaluated,
          records: rule.entityCount, failing: rule.failingCount, passing: rule.passingCount, accepted: rule.acceptedCount, resolved: rule.resolvedCount, introduced: rule.introducedCount,
          failingExamples: top(rule.failingEntities, 5).map((row) => ({ ...ref(row), message: row.message, value: told(row.attributeCode || rule.attributeCode, row.actualValue) })),
        })),
      },
    },
    'dq-trajectory': {
      ...info['dq-trajectory'],
      data: {
        ...common, valuesChanged: summary.attributeChangeCount, recordsChanged: summary.changedEntityCount, attributesChanged: summary.changedAttributeCount,
        attributes: top(dashboard.trajectory, 60).map((row) => ({
          attribute: row.attributeName, domain: row.domainCode, changeCount: row.changeCount,
          examples: top(row.changes, 5).map((change) => ({ ...ref(change), previous: told(row.attributeCode, change.previousValue), current: told(row.attributeCode, change.currentValue) })),
        })),
      },
    },
    'dq-handoff': {
      ...info['dq-handoff'],
      data: {
        ...common, overridesReady: summary.overrideMatchCount,
        overrides: top(dashboard.overrideMatches, 80).map((row) => ({ ...ref(row), attribute: row.attributeName, override: told(row.attributeCode, row.overrideValue), reason: row.overrideReason, prioritySource: row.prioritySourceName, priorityValue: told(row.attributeCode, row.priorityValue), ready: row.ready })),
      },
    },
    'dq-freshness': {
      ...info['dq-freshness'],
      data: freshness,
    },
    'dq-consensus': {
      ...info['dq-consensus'],
      data: {
        ...common,
        conflictCount: (dashboard.consensusConflicts ?? []).length,
        conflicts: top(dashboard.consensusConflicts ?? [], 80).map((row) => ({
          ...ref({ id: row.id, entityCode: row.entityCode, entityName: row.entityName, domainCode: row.domainCode }),
          attribute: row.attributeName,
          goldenSource: row.goldenSourceName,
          goldenValue: told(row.attributeCode, row.goldenValue),
          otherSource: row.sourceName,
          otherValue: told(row.attributeCode, row.value),
        })),
      },
    },
  };
}

export function DataQualityDashboard({
  domainCode: fixedDomain,
  entityId,
  active = true,
  rulesLink = true,
}: {
  domainCode?: string;
  entityId?: string;
  /** False on the Data quality page, whose Rules tab replaces the link. */
  rulesLink?: boolean;
  /** False when the dashboard is mounted on a hidden tab. It still publishes its figures but does not take over the page's focus. */
  active?: boolean;
} = {}) {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const setAsOfDate = useTemporalStore((state) => state.setAsOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const knownAt = useMemo(() => knowledgeArgument(knowledgeDate), [knowledgeDate]);
  const today = useMemo(() => isoDate(new Date()), []);
  const [period, setPeriod] = useState<Period>('day');
  const [toDate, setToDate] = useState(today);
  const [fromDate, setFromDate] = useState(shiftBack(today, 'day'));
  const [domainCode, setDomainCode] = useState(fixedDomain || '');
  /** "My records": only the records the signed-in person is accountable for. Never on one record's dashboard. */
  const [mine, setMine] = useState(false);
  const [knownDomains, setKnownDomains] = useState<string[]>([]);
  const [domainCatalog, setDomainCatalog] = useState<DomainNavItem[]>([]);
  /** The client's name for each entity type, from the same catalog the domain picker reads. */
  const [domainNames, setDomainNames] = useState<Record<string, string>>({});
  const typeName = useCallback((code?: string | null) => domainLabel(code, domainNames), [domainNames]);
  const [section, setSection] = useState<Section>('availability');
  const [view, setView] = useState<'measures' | 'entities'>('measures');
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [detailLimit, setDetailLimit] = useState(DETAIL_PAGE);
  const [entityQuery, setEntityQuery] = useState('');
  const [entityPages, setEntityPages] = useState<Record<string, number>>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const [handoffScope, setHandoffScope] = useState<'ready' | 'all'>('ready');
  const [measureQuery, setMeasureQuery] = useState('');
  const [rowScope, setRowScope] = useState<RowScope>('exceptions');
  /** What gating rules hold, read beside the dashboard with the same filters. */
  const [gate, setGate] = useState<GateSummary | null>(null);
  const [reviewer, setReviewer] = useState<Reviewer | null>(null);
  const [reviewerError, setReviewerError] = useState('');
  const waitingReviews = useMemo(() => reviewer?.runs.filter((run) => run.waitingForReview) ?? [], [reviewer]);
  /** How the reviewer's counts are worked out, for the header's waiting count. */
  const reviewerCounts = useMemo(() => reviewerFigures(resolveEntityRefs, domainNames), [domainNames]);
  const [savingChoices, setSavingChoices] = useState<Set<string>>(new Set());
  const [staleDays, setStaleDays] = useState(STALE_AFTER_DAYS);
  const [staleReport, setStaleReport] = useState<StaleReport | null>(null);
  const [entitiesNeeded, setEntitiesNeeded] = useState(false);
  /** What the figures on screen were asked for, which trails the filters while the next read is on its way. */
  const [loadedAsk, setLoadedAsk] = useState<DashboardAsk | null>(null);
  const openRule = openKey?.startsWith('rule-')
    ? dashboard?.quality.find((rule) => `rule-${rule.ruleId}` === openKey)
    : undefined;

  // The reviewer is read here, not in its card, so the card and the rows show the same suggestions and choices.
  const loadReviewer = useCallback(async () => {
    const result = await graphqlQuery<{ dqReviewer: Reviewer }>(DQ_REVIEWER_QUERY, undefined, 'network-only');
    if (result.error || !result.data) setReviewerError(result.error?.message || 'The reviewer could not be loaded.');
    else {
      setReviewerError('');
      setReviewer(result.data.dqReviewer);
    }
  }, []);
  useEffect(() => {
    if (active) void loadReviewer();
  }, [active, loadReviewer]);
  // Only the suggestions for the records and entity types in the query on screen, here, on the cards and for the assistant.
  const universe = useMemo(() => (loadedAsk ? universeOf(loadedAsk, dashboard, staleReport) : null), [loadedAsk, dashboard, staleReport]);
  const openItems = useMemo(() => suggestionsInUniverse(reviewer?.openItems ?? [], universe), [reviewer, universe]);
  const filedRuleSuggestions = useMemo(
    () => (reviewer?.suggestions ?? []).filter((item) => item.status === 'OPEN' && ruleInUniverse({ ruleCode: item.ruleCode, domainCode: item.domainCode, ruleKind: item.kind }, universe)).length,
    [reviewer, universe],
  );
  // Under My records, a record that only has a value missing is named in the per-record list, so load it when a fix could be for one.
  useEffect(() => {
    if (universe?.ask.mine && (reviewer?.openItems ?? []).some((item) => item.kind === 'FIX' && (!item.domainCode || universe.types.has(item.domainCode.toUpperCase())))) setEntitiesNeeded(true);
  }, [universe, reviewer]);
  const suggestionIndex = useMemo(() => indexSuggestions(openItems), [openItems]);
  const chooseSuggestion = useCallback((item: Suggestion, choice: Suggestion['choice']) => {
    const key = itemKey(item);
    const before = item.choice;
    setSavingChoices((current) => new Set(current).add(key));
    setReviewer((current) => (current ? { ...current, openItems: withChoice(current.openItems, item, choice) } : current));
    void graphqlMutation<{ chooseWorkflowReviewItems: { errors: Array<{ message: string }> } }>(CHOOSE_REVIEW_ITEMS, {
      reviewId: item.reviewId,
      items: { [item.itemId]: choice ? { decision: choice } : null },
    }).then(({ data, error }) => {
      const problem = error?.message || data?.chooseWorkflowReviewItems.errors?.[0]?.message;
      if (problem) {
        setReviewer((current) => (current ? { ...current, openItems: withChoice(current.openItems, item, before) } : current));
        setReviewerError(`Your choice was not saved: ${problem}`);
      }
      setSavingChoices((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    });
  }, []);
  const pillarFixes = useMemo(() => splitFixes(suggestionIndex, dashboard?.quality ?? []), [suggestionIndex, dashboard]);
  const chooseSuggestions = useCallback((items: readonly Suggestion[], choice: Suggestion['choice']) => {
    const byReview = new Map<string, Suggestion[]>();
    for (const item of items) byReview.set(item.reviewId, [...(byReview.get(item.reviewId) ?? []), item]);
    for (const [reviewId, list] of byReview) {
      const keys = list.map(itemKey);
      const before = new Map(list.map((item) => [itemKey(item), item.choice]));
      setSavingChoices((current) => new Set([...current, ...keys]));
      setReviewer((current) => (current ? { ...current, openItems: list.reduce((all, item) => withChoice(all, item, choice), current.openItems) } : current));
      void graphqlMutation<{ chooseWorkflowReviewItems: { errors: Array<{ message: string }> } }>(CHOOSE_REVIEW_ITEMS, {
        reviewId,
        items: Object.fromEntries(list.map((item) => [item.itemId, choice ? { decision: choice } : null])),
      }).then(({ data, error }) => {
        const problem = error?.message || data?.chooseWorkflowReviewItems.errors?.[0]?.message;
        if (problem) {
          setReviewer((current) => (current ? { ...current, openItems: list.reduce((all, item) => withChoice(all, item, before.get(itemKey(item)) ?? null), current.openItems) } : current));
          setReviewerError(`Your choices were not saved: ${problem}`);
        }
        setSavingChoices((current) => new Set([...current].filter((key) => !keys.includes(key))));
      });
    }
  }, []);
  const suggestionsApi = useMemo<SuggestionsApi>(() => ({
    index: suggestionIndex,
    reviews: new Map((reviewer?.openReviews ?? []).map((review) => [review.id, review])),
    choose: chooseSuggestion,
    chooseMany: chooseSuggestions,
    saving: savingChoices,
    asOf: toDate,
  }), [suggestionIndex, reviewer, chooseSuggestion, chooseSuggestions, savingChoices, toDate]);

  usePublishViewContext(!active ? null : {
    activity: 'viewing',
    kind: 'data-quality',
    label: openRule?.ruleName || (domainCode ? `${typeName(domainCode)} data quality` : 'Data quality'),
    domainCode: domainCode || undefined,
    summary: `${mine ? 'my records, ' : ''}${section}, ${view}, ${fromDate} to ${toDate}`,
    snapshot: {
      records: mine ? 'my records' : 'all records',
      section,
      view,
      period,
      fromDate,
      toDate,
      domainCode: domainCode || null,
      openRule: openRule
        ? {
            ruleCode: openRule.ruleCode,
            ruleName: openRule.ruleName,
            severity: openRule.severity,
            domainCode: openRule.domainCode,
            entityCount: openRule.entityCount,
            failingCount: openRule.failingCount,
          }
        : null,
    },
  });

  useEffect(() => {
    if (view === 'entities' && section !== 'freshness' && section !== 'consensus' && section !== 'reviewer') setEntitiesNeeded(true);
  }, [view, section]);

  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{
      domainTypes: Array<{
        domainCode: string;
        domainName: string;
        isActive: boolean;
        displayOrder: number;
        parentDomainCode?: string | null;
        group?: { groupName: string; displayOrder: number } | null;
      }>;
    }, Record<string, never>>(
      `query QualityDomains {
        domainTypes {
          domainCode
          domainName
          isActive
          displayOrder
          parentDomainCode
          group { groupName displayOrder }
        }
      }`,
      {},
      'network-only',
    ).then((result) => {
      if (cancelled || result.error || !result.data) return;
      const domains = result.data.domainTypes || [];
      setDomainNames(Object.fromEntries(domains.map((domain) => [domain.domainCode, domain.domainName])));
      setDomainCatalog(
        domains
          .filter((domain) => domain.isActive)
          .map((domain) => ({
            code: domain.domainCode,
            name: domain.domainName,
            groupName: domain.group?.groupName || 'Other',
            groupOrder: domain.group?.displayOrder ?? 9999,
            displayOrder: domain.displayOrder || 0,
            parentCode: domain.parentDomainCode || null,
          })),
      );
    });
    return () => { cancelled = true; };
  }, []);

  const refreshJob = useRef({ domainCode, entityId, mine, fromDate, toDate, knownAt, staleDays, refreshToken, entitiesNeeded });
  refreshJob.current = { domainCode, entityId, mine, fromDate, toDate, knownAt, staleDays, refreshToken, entitiesNeeded };
  const refreshPump = useRef(false);
  const refreshApplied = useRef('');
  const refreshAlive = useRef(true);
  /** The refresh token the background refresh asked for. That load swaps the figures in place, with no loading state. */
  const quietToken = useRef(-1);
  /** The figures on screen: what was asked for, leaving out the refresh token, and when it was read. */
  const shownAsk = useRef('');
  const shownAt = useRef(0);

  useEffect(() => {
    refreshAlive.current = true;
    return () => {
      refreshAlive.current = false;
    };
  }, []);

  // Values saved elsewhere (a record page, a sources panel, the assistant) do not tell this page.
  // Reread the figures every two minutes while the page is in view, and on coming back to it.
  useEffect(() => {
    const refresh = (olderThan: number) => {
      if (document.visibilityState !== 'visible' || refreshPump.current || !shownAt.current) return;
      if (Date.now() - shownAt.current < olderThan) return;
      setRefreshToken((token) => {
        quietToken.current = token + 1;
        return token + 1;
      });
    };
    const timer = window.setInterval(() => refresh(BACKGROUND_REFRESH_MS), 15_000);
    const onReturn = () => refresh(15_000);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, []);

  useEffect(() => {
    const askOf = (job: typeof refreshJob.current) => JSON.stringify({ ...job, refreshToken: 0 });
    const job = refreshJob.current;
    let quietNow = job.refreshToken === quietToken.current && askOf(job) === shownAsk.current;
    if (!quietNow) {
      // Figures this tab showed for the same ask in the last ten minutes show at once; a read
      // runs behind them only once they are older than the background refresh would allow.
      const remembered = recallPage<RememberedQuality>(QUALITY_MEMORY, askOf(job));
      if (remembered) {
        setError(null);
        setLoadedAsk({ domainCode: job.domainCode, entityId: job.entityId, mine: job.mine });
        setDashboard(remembered.value.dashboard);
        setKnownDomains(remembered.value.dashboard.domains || []);
        setStaleReport(remembered.value.staleReport);
        setLoading(false);
        shownAsk.current = askOf(job);
        shownAt.current = remembered.at;
        refreshApplied.current = JSON.stringify(job);
        // A read already running for another ask swaps this one in quietly when it gets to it.
        quietToken.current = job.refreshToken;
        if (Date.now() - remembered.at < BACKGROUND_REFRESH_MS) return;
        quietNow = true;
      }
    }
    if (!quietNow) {
      setLoading(true);
      setError(null);
    }

    const pump = () => {
      if (refreshPump.current || !refreshAlive.current) return;
      refreshPump.current = true;
      const run = async () => {
        try {
          while (refreshAlive.current) {
            const job = refreshJob.current;
            const key = JSON.stringify(job);
            const dashboardQuery = job.entitiesNeeded ? DATA_QUALITY_DASHBOARD_WITH_ENTITIES_QUERY : DATA_QUALITY_DASHBOARD_QUERY;
            const ask = {
              domainCode: job.domainCode || null,
              knowledgeDate: job.knownAt,
              entityId: job.entityId || null,
              mine: job.mine,
            };
            // A background refresh of the figures already shown: read the full period in one
            // call and swap it in, so nothing blanks or flickers. A failure keeps what is shown.
            if (job.refreshToken === quietToken.current && askOf(job) === shownAsk.current) {
              const [quiet, quietStale] = await Promise.all([
                graphqlQuery<{ dataQualityDashboard: Dashboard }>(dashboardQuery, { ...ask, fromDate: job.fromDate, toDate: job.toDate }, 'network-only'),
                graphqlQuery<{ staleAttributes: StaleReport }>(STALE_ATTRIBUTES_QUERY, { ...ask, olderThanDays: job.staleDays, asOfDate: job.toDate }, 'network-only'),
              ]);
              if (!refreshAlive.current) return;
              if (JSON.stringify(refreshJob.current) !== key) continue;
              if (quiet.aborted || quietStale.aborted) continue;
              if (quiet.data?.dataQualityDashboard && !quiet.error) {
                setDashboard(quiet.data.dataQualityDashboard);
                setKnownDomains(quiet.data.dataQualityDashboard.domains || []);
                if (quietStale.data?.staleAttributes && !quietStale.error) {
                  rememberPage<RememberedQuality>(QUALITY_MEMORY, askOf(job), { dashboard: quiet.data.dataQualityDashboard, staleReport: quietStale.data.staleAttributes });
                }
              }
              if (quietStale.data?.staleAttributes && !quietStale.error) setStaleReport(quietStale.data.staleAttributes);
              shownAt.current = Date.now();
              refreshApplied.current = key;
              return;
            }
            setLoading(true);
            setComparing(false);
            const [dashboardResult, staleResult] = await Promise.all([
              graphqlQuery<{ dataQualityDashboard: Dashboard }, { domainCode: string | null; fromDate: string; toDate: string; knowledgeDate: string | null; entityId: string | null; mine: boolean }>(
                dashboardQuery,
                {
                  // The whole period in one read. Reading the To date alone first and the
                  // period after it cost two full dashboard runs in a row (8.4 s then 6.0 s
                  // on hosted, page audit 2026-12-08); the period read holds the To date's
                  // figures as well, as the background refresh above already relies on.
                  domainCode: job.domainCode || null,
                  fromDate: job.fromDate,
                  toDate: job.toDate,
                  knowledgeDate: job.knownAt,
                  entityId: job.entityId || null,
                  mine: job.mine,
                },
                'network-only',
              ),
              graphqlQuery<{ staleAttributes: StaleReport }, { domainCode: string | null; olderThanDays: number; asOfDate: string; knowledgeDate: string | null; entityId: string | null; mine: boolean }>(
                STALE_ATTRIBUTES_QUERY,
                {
                  domainCode: job.domainCode || null,
                  olderThanDays: job.staleDays,
                  asOfDate: job.toDate,
                  knowledgeDate: job.knownAt,
                  entityId: job.entityId || null,
                  mine: job.mine,
                },
                'network-only',
              ),
            ]);
            if (!refreshAlive.current) return;
            if (JSON.stringify(refreshJob.current) !== key) continue;
            if (dashboardResult.aborted || staleResult.aborted) continue;
            if (dashboardResult.error || !dashboardResult.data?.dataQualityDashboard) {
              setError(qualityError(dashboardResult.error?.message, 'Could not load the data quality dashboard.'));
              setDashboard(null);
              setLoading(false);
              shownAsk.current = '';
              refreshApplied.current = key;
              return;
            }
            setError(null);
            setLoadedAsk({ domainCode: job.domainCode, entityId: job.entityId, mine: job.mine });
            setDashboard(dashboardResult.data.dataQualityDashboard);
            setKnownDomains(dashboardResult.data.dataQualityDashboard.domains || []);
            if (staleResult.error || !staleResult.data?.staleAttributes) {
              setStaleReport(null);
              setError(qualityError(staleResult.error?.message, 'Could not load stale attributes.'));
            } else {
              setStaleReport(staleResult.data.staleAttributes);
              rememberPage<RememberedQuality>(QUALITY_MEMORY, askOf(job), { dashboard: dashboardResult.data.dataQualityDashboard, staleReport: staleResult.data.staleAttributes });
            }
            setLoading(false);
            shownAsk.current = askOf(job);
            shownAt.current = Date.now();
            refreshApplied.current = key;
            if (JSON.stringify(refreshJob.current) !== key) continue;
            return;
          }
        } finally {
          refreshPump.current = false;
          if (refreshAlive.current && JSON.stringify(refreshJob.current) !== refreshApplied.current) pump();
        }
      };
      void run();
    };

    pump();
  }, [domainCode, entityId, mine, fromDate, toDate, knownAt, refreshToken, staleDays, entitiesNeeded]);

  // The last card's results. Opening the reviewer keeps that card's open rule, so the
  // reviewer's plan starts from it, and coming back to the card finds it still open.
  const lastResults = useRef<Exclude<Section, 'reviewer'>>('availability');
  if (section !== 'reviewer') lastResults.current = section;
  const resultsSection = lastResults.current;
  useEffect(() => {
    setOpenKey(null);
    setDetailLimit(DETAIL_PAGE);
    setEntityPages({});
  }, [domainCode, mine, fromDate, toDate, resultsSection, view]);

  useEffect(() => {
    setToDate(asOfDate);
    setFromDate((current) => (period === 'custom' && current <= asOfDate ? current : shiftBack(asOfDate, period === 'custom' ? 'day' : period)));
  }, [asOfDate, period]);

  const choosePeriod = (next: Period) => {
    setPeriod(next);
    if (next === 'custom') return;
    setToDate(asOfDate);
    setFromDate(shiftBack(asOfDate, next));
  };

  const chooseRecords = (next: boolean) => {
    if (next === mine) return;
    // Figures for one choice must not show, or be published, under the other while the next load runs.
    setDashboard(null);
    setStaleReport(null);
    setMine(next);
  };

  const summary = dashboard?.summary;
  const noneMine = mine && !loading && dashboard?.summary.entityCount === 0;
  const scopeScore = useMemo(() => (dashboard?.scores ? scoreFromWeights(dashboard.scores) : null), [dashboard]);
  const typeScoreCards = useMemo(() => (
    [...(dashboard?.entityTypeScores ?? [])]
      .map((row) => ({
        code: row.domainCode ?? '',
        label: row.domainCode ? typeName(row.domainCode) : 'All types',
        entityCount: row.entityCount,
        scored: scoreFromWeights(row),
      }))
      .sort((a, b) => compareScores({ score: a.scored.score, label: a.label }, { score: b.scored.score, label: b.label }))
  ), [dashboard, typeName]);
  const typeScoreByCode = useMemo(() => new Map(typeScoreCards.map((row) => [row.code, row.scored])), [typeScoreCards]);
  const shownValues = useMemo(() => dashboardValues(dashboard, staleReport), [dashboard, staleReport]);
  const written = useAttributeText(shownValues);
  const contextIds = useMemo(() => shownRecordIds(dashboard, staleReport), [dashboard, staleReport]);
  const contexts = useRecordContexts(contextIds, toDate, knownAt);
  const recordContexts = useMemo(() => ({ contexts, typeNames: domainNames, asOf: toDate }), [contexts, domainNames, toDate]);
  usePublishTabs(qualityTabs(dashboard, staleReport, { fromDate, toDate, domainCode, entityId, mine }, openItems, written.text, domainNames, gate, contexts));

  // Gating is read on its own, beside the dashboard: it is a small log, not a scan of the records.
  useEffect(() => {
    if (!active) return;
    let live = true;
    void graphqlQuery<{ dqGateSummary: GateSummary }>(DQ_GATE_SUMMARY_QUERY, {
      domainCode: domainCode || null, fromDate, toDate, knowledgeDate: knownAt, entityId: entityId || null, mine: mine || null,
    }, 'network-only').then(({ data }) => {
      if (live) setGate(data?.dqGateSummary ?? null);
    });
    return () => { live = false; };
  }, [active, domainCode, fromDate, toDate, knownAt, entityId, mine, refreshToken]);
  const gateScope = useMemo(() => ({ domainCode, entityId, mine, fromDate, toDate, knownAt }), [domainCode, entityId, mine, fromDate, toDate, knownAt]);
  // The dashboard carries only the overrides ready to clear. Every override in effect (one per
  // value from a manual source, tens of thousands) is read on its own when All is picked.
  const [allOverrides, setAllOverrides] = useState<{ key: string; rows: OverrideMatch[] } | null>(null);
  const [allOverridesError, setAllOverridesError] = useState<string | null>(null);
  const allOverridesKey = JSON.stringify({ domainCode, entityId, mine, fromDate, toDate, knownAt, refreshToken });
  useEffect(() => {
    if (!active || handoffScope !== 'all' || allOverrides?.key === allOverridesKey) return;
    const controller = new AbortController();
    setAllOverridesError(null);
    graphqlQuery<{ dqOverrideMatches: OverrideMatch[] }>(
      DQ_OVERRIDE_MATCHES_QUERY,
      { domainCode: domainCode || null, fromDate, toDate, knowledgeDate: knownAt, entityId: entityId || null, mine },
      'network-only',
      controller.signal,
    ).then((result) => {
      if (result.aborted || controller.signal.aborted) return;
      if (result.error || !result.data?.dqOverrideMatches) setAllOverridesError(qualityError(result.error?.message, 'Could not load every override.'));
      else setAllOverrides({ key: allOverridesKey, rows: result.data.dqOverrideMatches });
    });
    return () => controller.abort();
  }, [active, handoffScope, allOverrides, allOverridesKey, domainCode, entityId, mine, fromDate, toDate, knownAt]);
  /** The overrides the Overrides card lists under the chosen scope; null while every override is being read. */
  const overrideRows = useMemo(
    () => (handoffScope === 'all'
      ? (allOverrides?.key === allOverridesKey ? allOverrides.rows : null)
      : (dashboard?.overrideMatches ?? []).filter((match) => match.ready)),
    [handoffScope, allOverrides, allOverridesKey, dashboard],
  );
  const gateHow = useMemo(() => (gate ? gateFigures(gate, gateScope) : null), [gate, gateScope]);
  const gatingRuleIds = useMemo(() => new Set((gate?.rules ?? []).map((rule) => rule.ruleId)), [gate]);
  // Gated is a Quality list; another card shows its exceptions.
  useEffect(() => {
    if (section !== 'quality' && rowScope === 'gated') setRowScope('exceptions');
  }, [section, rowScope]);
  const filteredEntities = useMemo(() => {
    const rows = (dashboard?.entities ?? []).filter((entity) => {
      if (section === 'availability') return entity.missingCount > 0 || entity.availabilityResolvedCount > 0 || entity.availabilityIntroducedCount > 0;
      if (section === 'quality') return entity.failingRuleCount > 0 || entity.qualityResolvedCount > 0 || entity.qualityIntroducedCount > 0;
      if (section === 'handoff') return handoffScope === 'all' ? entity.overrideCount > 0 : entity.overrideMatchCount > 0;
      return entity.changeCount > 0;
    });
    const query = entityQuery.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((entity) =>
      entity.entityName.toLowerCase().includes(query) ||
      entity.entityCode.toLowerCase().includes(query) ||
      entity.domainCode.toLowerCase().includes(query) ||
      contextSearchText(contexts.get(entity.id)).toLowerCase().includes(query)
    );
  }, [dashboard, entityQuery, handoffScope, section, contexts]);

  const entityGroups = useMemo(
    () => groupByEntityType(filteredEntities, (entity) => entity.domainCode, typeName),
    [filteredEntities, typeName],
  );
  const availabilityGroups = useMemo(
    () => groupByEntityType(
      (dashboard?.availability ?? []).filter((row) =>
        (rowScope === 'all' || (rowScope === 'suggested' ? (suggestionIndex.byAttribute.get(row.attributeCode.toUpperCase()) ?? []).length > 0 : row.missingCount > 0)) &&
          row.attributeName.toLowerCase().includes(measureQuery.trim().toLowerCase())),
      (row) => row.domainCode,
      typeName,
    ),
    [dashboard, rowScope, measureQuery, suggestionIndex, typeName],
  );
  const qualityGroups = useMemo(
    () => groupByEntityType(
      splitRulesByEntityType(dashboard?.quality ?? []).filter(
        (rule) => (rowScope === 'all' || (rowScope === 'suggested' ? forRule(suggestionIndex, rule).length > 0 : !rule.evaluated || rule.failingCount > 0)) &&
          rule.ruleName.toLowerCase().includes(measureQuery.trim().toLowerCase()),
      ),
      (rule) => rule.domainCode,
      typeName,
    ).map((group) => ({
      ...group,
      // Gating rules lead their entity type.
      items: [...group.items].sort((a, b) => Number(gatingRuleIds.has(b.ruleId)) - Number(gatingRuleIds.has(a.ruleId))),
    })),
    [dashboard, rowScope, measureQuery, suggestionIndex, typeName, gatingRuleIds],
  );
  const trajectoryGroups = useMemo(
    () => groupByEntityType(
      splitChangesByEntityType(dashboard?.trajectory ?? []),
      (row) => row.domainCode,
      typeName,
    ),
    [dashboard, typeName],
  );
  const handoffGroups = useMemo(() => {
    return groupByEntityType(overrideRows ?? [], (match) => match.domainCode, typeName).map((group) => ({
      ...group,
      attributes: groupMatchesByAttribute(group.items),
    }));
  }, [overrideRows, typeName]);

  const freshnessEntities = useMemo(() => {
    const query = entityQuery.trim().toLowerCase();
    return groupStaleByEntity(staleReport?.attributes ?? []).filter((entity) =>
      !query ||
      entity.entityName.toLowerCase().includes(query) ||
      entity.entityCode.toLowerCase().includes(query) ||
      entity.domainCode.toLowerCase().includes(query)
    );
  }, [entityQuery, staleReport]);
  const freshnessGroups = useMemo(
    () => groupByEntityType(staleReport?.attributes ?? [], (row) => row.domainCode, typeName).map((group) => ({
      ...group,
      attributes: groupStaleByAttribute(group.items),
    })),
    [staleReport, typeName],
  );
  const freshnessEntityGroups = useMemo(
    () => groupByEntityType(freshnessEntities, (entity) => entity.domainCode, typeName),
    [freshnessEntities, typeName],
  );
  const consensusRows = dashboard?.consensusConflicts ?? [];
  const consensusGroups = useMemo(() => {
    const query = measureQuery.trim().toLowerCase();
    const rows = consensusRows.filter((row) => !query || row.attributeName.toLowerCase().includes(query) || row.entityName.toLowerCase().includes(query) || contextSearchText(contexts.get(row.id)).toLowerCase().includes(query));
    return groupByEntityType(rows, (row) => row.domainCode, typeName).map((group) => ({
      ...group,
      attributes: groupConflictsByAttribute(group.items),
    }));
  }, [consensusRows, measureQuery, typeName, contexts]);
  const consensusEntities = useMemo(() => {
    const query = entityQuery.trim().toLowerCase();
    return groupConflictsByEntity(consensusRows).filter((entity) =>
      !query ||
      entity.entityName.toLowerCase().includes(query) ||
      entity.entityCode.toLowerCase().includes(query) ||
      entity.domainCode.toLowerCase().includes(query) ||
      contextSearchText(contexts.get(entity.entityId)).toLowerCase().includes(query)
    );
  }, [consensusRows, entityQuery, contexts]);
  const consensusEntityGroups = useMemo(
    () => groupByEntityType(consensusEntities, (entity) => entity.domainCode, typeName),
    [consensusEntities, typeName],
  );
  const pageFor = (code: string) => entityPages[code] ?? 0;

  const toggle = (key: string) => {
    setDetailLimit(DETAIL_PAGE);
    setOpenKey((current) => (current === key ? null : key));
  };

  const refresh = () => setRefreshToken((token) => token + 1);
  const readAvailability = async (attributeCode: string, rowDomain: string | null) => {
    const result = await graphqlQuery<{ dqAvailabilityDetail: AvailabilityDetailData }>(
      DQ_AVAILABILITY_DETAIL_QUERY,
      { attributeCode, domainCode: rowDomain || null, fromDate, toDate, knowledgeDate: knownAt, entityId: entityId || null, mine },
      'network-only',
    );
    if (result.error || !result.data?.dqAvailabilityDetail) {
      throw new Error(qualityError(result.error?.message, 'Could not load the entities for this attribute.'));
    }
    const detail = result.data.dqAvailabilityDetail;
    await readAttributeText([...detail.resolvedEntities, ...detail.introducedEntities].flatMap((row) => changedValues(attributeCode, row)));
    return detail;
  };
  // What each figure opens on right-click, read from the same load the figure is drawn from.
  const figures = dqFigures({ dashboard, stale: staleReport, fromDate, toDate, readAvailability, valueText: written.text, typeNames: domainNames });
  const typeScoreHow = (code: string) => figures.score(typeScoreByCode.get(code)?.weights, `${code ? typeName(code) : 'All types'} type score`, { domain: code || undefined });
  const typeCountHow = <T,>(title: string, items: readonly T[], formula: string, row: (item: T) => { label: string; value: string; how: () => Derivation }) =>
    () => figures.listed(title, items.length.toLocaleString(), formula, items, row);
  const entityCountHow = (code: string, items: readonly QualityEntity[]) => typeCountHow(
    `${code ? typeName(code) : 'All types'}: records`, items, 'Records of this type listed here, with each record’s score.',
    (entity) => ({ label: entity.entityName, value: formatPercent(scoreFromWeights(entity).score), how: figures.score(entity, entity.entityName, { entity }) }),
  );
  const shownHow = (count: number, formula: string) => figures.stated('Records shown', count.toLocaleString(), formula);
  const staleShown = staleReport && staleReport.count > staleReport.attributes.length && (
    <>
      {' '}Showing the <Derived name="Values shown" how={figures.stated('Values shown', staleReport.attributes.length.toLocaleString(), 'The load reads the oldest values only, up to this many.')}>{staleReport.attributes.length.toLocaleString()}</Derived> oldest of <Derived name="Stale values" how={figures.staleCount}>{staleReport.count.toLocaleString()}</Derived>.
    </>
  );

  const domainOptions = useMemo(() => {
    const catalog = domainCatalog.length > 0
      ? domainCatalog
      : knownDomains.map((code) => ({
          code,
          name: typeName(code),
          groupName: '',
          groupOrder: 0,
          displayOrder: 0,
          parentCode: null,
        }));
    const rows = nestDomainLinks(catalog);
    const options: TypeaheadOption[] = fixedDomain ? [] : [{ value: '', label: 'All domains' }];
    if (fixedDomain && !catalog.some((domain) => domain.code === fixedDomain)) {
      options.push({ value: fixedDomain, label: typeName(fixedDomain), search: fixedDomain });
    }
    for (const row of rows) {
      options.push({
        value: row.domain.code,
        label: row.domain.name,
        group: row.domain.groupName || undefined,
        depth: row.depth,
        search: row.domain.code,
      });
    }
    return options;
  }, [domainCatalog, knownDomains, fixedDomain, typeName]);

  // Right-click opens how a figure is worked out in the assistant's panel, as on every page.
  return (
    <SuggestionsProvider value={suggestionsApi}>
    <ChangedContext.Provider value={refresh}>
    <RecordContextsCtx.Provider value={recordContexts}>
    <div className="view-fade da dq-dash">
      <div className="da-sechead">
        <p>{comparing ? `Comparing ${formatDay(fromDate)} to ${formatDay(toDate)}` : `As of ${formatDay(toDate)}`}</p>
        <div className="page-actions">
          {(loading || comparing) && (
            <div className="dq-refreshing" role="status" aria-live="polite">
              <RefreshMark />
              <span>{comparing ? 'Comparing' : 'Refreshing'}</span>
            </div>
          )}
          <button
            type="button"
            className="btn dq-reviewer-btn"
            aria-pressed={section === 'reviewer'}
            title={section === 'reviewer' ? 'Back to the results of the card you had open' : 'Ask the data quality reviewer to look at what is on screen, and decide what it proposed'}
            onClick={() => setSection(section === 'reviewer' ? lastResults.current : 'reviewer')}
          >
            Reviewer
            {waitingReviews.length > 0 && (
              <Derived name="Reviews waiting" className="dq-reviewer-count" how={reviewerCounts.waitingReviews(waitingReviews)}>
                {waitingReviews.length.toLocaleString()} waiting
              </Derived>
            )}
          </button>
          {rulesLink && <Link href="/quality?tab=rules" className="btn">Rules</Link>}
        </div>
      </div>

      <div className="dq-toolbar">
        {!entityId && (
          <div className="dq-field dq-domain">
            <label htmlFor="dq-domain">Domain</label>
            <TypeaheadSelect
              id="dq-domain"
              options={domainOptions}
              value={domainCode}
              onChange={setDomainCode}
              placeholder="All domains"
              disabled={Boolean(fixedDomain)}
            />
          </div>
        )}
        <div className="dq-field">
          <label>Period</label>
          <div className="dq-seg" role="group" aria-label="Comparison period">
            {([
              ['day', 'Day'],
              ['week', 'Week'],
              ['month', 'Month'],
              ['quarter', 'Quarter'],
              ['custom', 'Custom'],
            ] as Array<[Period, string]>).map(([value, label]) => (
              <button key={value} type="button" className={period === value ? 'active' : ''} onClick={() => choosePeriod(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="dq-field">
          <label htmlFor="dq-from">From</label>
          <CommittedDateInput
            id="dq-from"
            className="select"
            value={fromDate}
            title="Typed dates apply when you press Enter or leave the field; Escape undoes. Choosing a day in the calendar applies it at once."
            onCommit={(value) => {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
              setPeriod('custom');
              setFromDate(value);
            }}
          />
        </div>
        <div className="dq-field">
          <label htmlFor="dq-to">To</label>
          <CommittedDateInput
            id="dq-to"
            className="select"
            value={toDate}
            title="Typed dates apply when you press Enter or leave the field; Escape undoes. Choosing a day in the calendar applies it at once."
            onCommit={(value) => {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
              setPeriod('custom');
              setToDate(value);
              setAsOfDate(value);
            }}
          />
        </div>
        <div className="dq-field" hidden={section === 'reviewer'}>
          <label>View</label>
          <div className="dq-seg" role="group" aria-label="Dashboard view">
            <button type="button" className={view === 'measures' ? 'active' : ''} onClick={() => setView('measures')}>{section === 'quality' ? 'Rule' : 'Attribute'}</button>
            <button type="button" className={view === 'entities' ? 'active' : ''} onClick={() => setView('entities')}>Entity</button>
          </div>
        </div>
        {!entityId && (
          <div className="dq-field dq-mine">
            <button
              type="button"
              role="switch"
              className="dq-switch"
              aria-checked={mine}
              title={mine ? 'Showing only the records you are accountable for. Click to show all records.' : 'Show only the records you are accountable for.'}
              onClick={() => chooseRecords(!mine)}
            >
              <span className="dq-switch-track" aria-hidden />
              My Records
            </button>
          </div>
        )}
        <div className="dq-score">
          <div className="da-holdtop">
            <span>Score</span>
            <b><Figure name="Score" how={scopeScore && figures.score(scopeScore.weights, 'Score of the records covered')}>{loading && !scopeScore ? '—' : formatPercent(scopeScore?.score)}</Figure></b>
          </div>
          <div
            className="da-bar"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={scopeScore?.score ?? 0}
            aria-label={scopeScore ? `Score ${formatPercent(scopeScore.score)}. ${scoreLine(scopeScore.weights)}` : 'Score'}
          >
            <i style={{ width: `${Math.min(100, Math.max(0, scopeScore?.score ?? 0))}%` }} />
          </div>
        </div>
      </div>

      {error && <div className="dq-error">{error}</div>}

      <div className={`pillar-grid${loading ? ' is-refreshing' : ''}`} aria-busy={loading}>
        <button
          type="button"
          className={`pillar ${section === 'availability' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--accent-2)' } as React.CSSProperties}
          aria-pressed={section === 'availability'}
          onClick={() => setSection('availability')}
        >
          <PillarHead label="Availability" refreshing={loading} tone={!summary || noneMine ? 'quiet' : (summary.availabilityPercent ?? 0) >= AVAILABILITY_TARGET ? 'success' : 'attention'} rule={`Success when availability is at least ${AVAILABILITY_TARGET}%. It is ${formatPercent(summary?.availabilityPercent)}.`} />
          <div className="pillar-val">
            <Figure name="Availability" how={summary && figures.availabilityPercent}>{loading && !summary ? '…' : formatPercent(summary?.availabilityPercent)}</Figure>
            {summary && (
              <Derived name="Availability change" how={figures.stated('Availability change', `${summary.availabilityResolvedCount.toLocaleString()} filled in, ${summary.availabilityIntroducedCount.toLocaleString()} now missing`, `Required values filled in since ${formatDay(fromDate)} against those that went blank. The arrow points the way most went.`)}>
                <DirectionMark up={summary.availabilityResolvedCount} down={summary.availabilityIntroducedCount} pending={comparing} upLabel="filled in" downLabel="now missing" />
              </Derived>
            )}
          </div>
          <div className="pillar-sub">required attributes populated</div>
          <div className="pillar-det">
            {summary ? (
              <>
                <Derived name="Populated" how={figures.populated}>{summary.populatedSlots.toLocaleString()}</Derived> of <Derived name="Required" how={figures.required}>{summary.requiredSlots.toLocaleString()}</Derived> required values
                {comparing ? ' · comparing the prior date' : (
                  <>
                    {' · '}<Derived name="Filled in" how={figures.filledIn}>{summary.availabilityResolvedCount.toLocaleString()}</Derived> filled in
                    {' · '}<Derived name="Now missing" how={figures.nowMissing}>{summary.availabilityIntroducedCount.toLocaleString()}</Derived> now missing
                  </>
                )}
              </>
            ) : 'Loading required attributes'}
          </div>
          <PillarSuggestions items={pillarFixes.other} what="missing and other values" noun={FIX_NOUN} />
        </button>
        <button
          type="button"
          className={`pillar ${section === 'quality' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--green)' } as React.CSSProperties}
          aria-pressed={section === 'quality'}
          onClick={() => setSection('quality')}
        >
          <PillarHead label="Quality" refreshing={loading} tone={!summary || noneMine ? 'quiet' : (summary.qualityPercent ?? 0) >= QUALITY_TARGET && !gate?.held ? 'success' : 'attention'} rule={`Success when quality is at least ${QUALITY_TARGET}% and no source value is held at the gate. It is ${formatPercent(summary?.qualityPercent)}${gate?.held ? `, with ${gate.held.toLocaleString()} held` : ''}.`} />
          <div className="pillar-val">
            <Figure name="Quality" how={summary && figures.qualityPercent}>{loading && !summary ? '…' : formatPercent(summary?.qualityPercent)}</Figure>
            {summary && (
              <Derived name="Quality change" how={figures.stated('Quality change', `${summary.qualityResolvedCount.toLocaleString()} now passing, ${summary.qualityIntroducedCount.toLocaleString()} now failing`, `Checks that started passing since ${formatDay(fromDate)} against those that started failing. The arrow points the way most went.`)}>
                <DirectionMark up={summary.qualityResolvedCount} down={summary.qualityIntroducedCount} pending={comparing} upLabel="now passing" downLabel="now failing" />
              </Derived>
            )}
          </div>
          <div className="pillar-sub">rule checks passing</div>
          <div className="pillar-det">
            {summary ? (
              <>
                <Derived name="Failing checks" how={figures.failingChecks}>{summary.failingChecks.toLocaleString()}</Derived> failing
                {comparing ? ' · comparing the prior date' : (
                  <>
                    {' · '}<Derived name="Now passing" how={figures.nowPassing}>{summary.qualityResolvedCount.toLocaleString()}</Derived> now passing
                    {' · '}<Derived name="Now failing" how={figures.nowFailing}>{summary.qualityIntroducedCount.toLocaleString()}</Derived> now failing
                  </>
                )}
              </>
            ) : 'Loading rules'}
          </div>
          {gate && gateHow && gate.gatingRules > 0 && (
            <div className="pillar-det">
              <Derived name="Values held at the gate" how={gateHow.held}>{gateLine(gate).split(' · ')[0]}</Derived>
              {' · '}<Derived name="Sources held" how={gateHow.sources}>{gateLine(gate).split(' · ')[1]}</Derived>
            </div>
          )}
          <PillarSuggestions items={pillarFixes.quality} what="values failing a rule" noun={FIX_NOUN} />
          <PillarSuggestions items={suggestionIndex.rules} what="rules" noun={RULE_NOUN} />
        </button>
        <button
          type="button"
          className={`pillar ${section === 'trajectory' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--accent)' } as React.CSSProperties}
          aria-pressed={section === 'trajectory'}
          onClick={() => setSection('trajectory')}
        >
          <PillarHead label="Trajectory" refreshing={loading || comparing} tone="quiet" />
          <div className="pillar-val">
            <Figure name="Values changed" how={summary && !comparing && figures.valuesChanged}>{(loading && !summary) || comparing ? '…' : (summary?.attributeChangeCount ?? 0).toLocaleString()}</Figure>
            {summary && !comparing && (
              <Derived name="Direction of change" how={figures.movement('Direction of change', allChanges(dashboard))}>
                <ValueDirection changes={(dashboard?.trajectory ?? []).flatMap((row) => row.changes)} />
              </Derived>
            )}
            {comparing && <DirectionArrow direction="wait" label="Comparing the prior date" />}
          </div>
          <div className="pillar-sub">attribute values changed</div>
          <div className="pillar-det">
            {comparing ? `Comparing ${formatDay(fromDate)} to ${formatDay(toDate)}` : summary ? (
              <>
                <Derived name="Records changed" how={figures.recordsChanged}>{summary.changedEntityCount.toLocaleString()}</Derived> entities
                {' · '}<Derived name="Attributes changed" how={figures.attributesChanged}>{summary.changedAttributeCount.toLocaleString()}</Derived> attributes
                {' · '}{formatDay(fromDate)} to {formatDay(toDate)}
              </>
            ) : 'Comparing periods'}
          </div>
        </button>
        <button
          type="button"
          className={`pillar ${section === 'handoff' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--amber)' } as React.CSSProperties}
          aria-pressed={section === 'handoff'}
          onClick={() => setSection('handoff')}
        >
          <PillarHead label="Handoff" refreshing={loading} tone="quiet" />
          <div className="pillar-val">
            <Figure name="Overrides ready" how={summary && figures.readyOverrides}>{loading && !summary ? '…' : (summary?.overrideMatchCount ?? 0).toLocaleString()}</Figure>
          </div>
          <div className="pillar-sub">overrides ready to release</div>
          <div className="pillar-det">
            {summary ? `Priority source matches the manual value as of ${formatDay(toDate)}` : 'Comparing overrides'}
          </div>
        </button>
        <button
          type="button"
          className={`pillar ${section === 'freshness' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--gold)' } as React.CSSProperties}
          aria-pressed={section === 'freshness'}
          onClick={() => setSection('freshness')}
        >
          <PillarHead label="Freshness" refreshing={loading} tone={!staleReport || noneMine ? 'quiet' : staleReport.count > 0 ? 'attention' : 'success'} rule={`Success when no prevailing value is stale. Stale values: ${(staleReport?.count ?? 0).toLocaleString()}.`} />
          <div className="pillar-val">
            <Figure name="Stale values" how={staleReport && figures.staleCount}>{loading && !staleReport ? '…' : (staleReport?.count ?? 0).toLocaleString()}</Figure>
          </div>
          <div className="pillar-sub">stale prevailing values</div>
          <div className="pillar-det">
            {loading
              ? `Refreshing as of ${formatDay(toDate)}`
              : staleReport
                ? `Not received in ${staleReport.olderThanDays} days as of ${formatDay(staleReport.asOfDate)}`
                : 'Checking last receipt'}
          </div>
        </button>
        <button
          type="button"
          className={`pillar ${section === 'consensus' ? 'active' : ''}`}
          style={{ '--pillar-color': 'var(--red)' } as React.CSSProperties}
          aria-pressed={section === 'consensus'}
          onClick={() => setSection('consensus')}
        >
          <PillarHead label="Consensus" refreshing={loading} tone={!dashboard || noneMine ? 'quiet' : consensusRows.length > 0 ? 'attention' : 'success'} rule={`Success when no value disagrees with the golden source. Disagreements: ${consensusRows.length.toLocaleString()}.`} />
          <div className="pillar-val">
            <Figure name="Disagreements" how={dashboard && figures.conflictCount}>{loading && !dashboard ? '…' : consensusRows.length.toLocaleString()}</Figure>
          </div>
          <div className="pillar-sub">values disagree with the golden source</div>
          <div className="pillar-det">
            {scopeScore
              ? <><Derived name="Share that agree" how={figures.consensusShare}>{formatPercent(scopeScore.consensus)}</Derived> of attributes with a second active value agree</>
              : `Comparing sources as of ${formatDay(toDate)}`}
          </div>
        </button>
      </div>

      {/* Always mounted, so it publishes its tab and follows a running review while a card's results are shown. */}
      <div className="dq-reviewer-slot" hidden={section !== 'reviewer'}>
        <DqReviewerPanel
          domainCode={domainCode || null}
          entityId={entityId || null}
          openRule={openRule ?? null}
          rules={dashboard?.quality ?? null}
          reviewer={reviewer}
          loadError={reviewerError}
          onReviewer={setReviewer}
          reload={loadReviewer}
          typeNames={domainNames}
        />
      </div>

      {section === 'reviewer' ? null : noneMine ? (
        <section className="dq-panel">
          <div className="dq-empty">
            No {domainCode ? `${typeName(domainCode)} ` : ''}records are yours for data quality, so there is nothing to score. Assignments for Data quality, or for every activity, are made on the{' '}
            <Link href="/admin/responsibilities">Responsibilities</Link> page.
          </div>
        </section>
      ) : (
        <>
      {view === 'measures' && section === 'availability' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Data availability by attribute</div>
              <p>Required attributes come from the entity template. Resolved means a gap on {formatDay(fromDate)} now has a value. Introduced means a value then is missing on {formatDay(toDate)}.</p>
            </div>
            <div className="dq-head-tools">
              <input className="text-input" placeholder="Search attributes" value={measureQuery} onChange={(event) => setMeasureQuery(event.target.value)} aria-label="Search attributes" />
              <ExceptionScopeRadios name="dq-scope-availability" value={rowScope} onChange={setRowScope} />
            </div>
          </div>
          {loading && !dashboard && <div className="dq-empty">Loading availability…</div>}
          {dashboard && availabilityGroups.length === 0 && (
            <div className="dq-empty">
              {rowScope === 'exceptions' && (dashboard.availability?.length ?? 0) > 0
                ? 'Every required attribute is fully populated.'
                : 'No required attributes are defined for this selection. Mark attributes required on the template or the attribute register.'}
            </div>
          )}
          {availabilityGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.items.length} singular="attribute" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Attributes listed', group.items, 'The required attributes listed for this type, with their availability.', (row) => ({ label: row.attributeName, value: formatPercent(row.availabilityPercent), how: figures.attributePercent(row) }))} />
              <div className="dq-grid dq-avail">
                <div />
                <div>Attribute</div>
                <div>Required</div>
                <div>Missing</div>
                <div>Change</div>
                <div>Availability</div>
              </div>
              {group.items.map((row) => {
            const key = `avail-${group.code}-${row.attributeCode}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-avail" aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {row.attributeName}
                    {comparing && <span className="dq-sub">Comparing the prior date</span>}
                    <SuggestionMark items={(suggestionIndex.byAttribute.get(row.attributeCode.toUpperCase()) ?? []).filter((item) => !row.domainCode || !item.domainCode || item.domainCode === row.domainCode)} title={`${row.attributeName}: reviewer suggestions`} />
                  </span>
                  <Derived name="Required" className="dq-num" how={figures.attributeRequired(row)}>{row.requiredCount.toLocaleString()}</Derived>
                  <Derived name="Missing" className={`dq-num ${row.missingCount ? 'dq-bad' : 'dq-good'}`} how={figures.attributeMissing(row)}>{row.missingCount.toLocaleString()}</Derived>
                  <Derived name="Change" how={figures.attributeChange(row)}>
                    <DirectionMark up={row.resolvedCount} down={row.introducedCount} pending={comparing} upLabel="filled in" downLabel="now missing" />
                  </Derived>
                  <Derived name="Availability" className="qm-bar-wrap" how={figures.attributePercent(row)}>
                    <span className="qm-bar"><span style={{ background: barColor(row.availabilityPercent), width: `${row.availabilityPercent ?? 0}%` }} /></span>
                    <span className="qm-pct">{formatPercent(row.availabilityPercent)}</span>
                  </Derived>
                </button>
                {open && (
                  <AvailabilityDetail
                    figures={figures}
                    attributeCode={row.attributeCode}
                    attributeName={row.attributeName}
                    domainCode={row.domainCode}
                    entityId={entityId}
                    mine={mine}
                    fromDate={fromDate}
                    toDate={toDate}
                    knownAt={knownAt}
                    refreshToken={refreshToken}
                    limit={detailLimit}
                    onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                    onDone={() => setRefreshToken((token) => token + 1)}
                  />
                )}
              </div>
            );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'measures' && section === 'quality' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Data quality by rule</div>
              <p>Each active rule is checked as of {formatDay(toDate)}{knownAt ? `, using what was known at ${new Date(knownAt).toLocaleString()}` : ''}. Resolved means it failed on {formatDay(fromDate)} and passes on {formatDay(toDate)}. Introduced means it passed then and fails on {formatDay(toDate)}. Waived results stay off the failing list.</p>
            </div>
            <div className="dq-head-tools">
              <input className="text-input" placeholder="Search rules" value={measureQuery} onChange={(event) => setMeasureQuery(event.target.value)} aria-label="Search rules" />
              <ExceptionScopeRadios name="dq-scope-quality" value={rowScope} onChange={setRowScope} gated />
            </div>
          </div>
          {rowScope === 'gated' && (
            <DqGatedPanel summary={gate} scope={gateScope} query={measureQuery} onChanged={() => setRefreshToken((token) => token + 1)} />
          )}
          {rowScope !== 'gated' && <RuleSuggestionsStrip filed={filedRuleSuggestions} />}
          {rowScope !== 'gated' && loading && !dashboard && <div className="dq-empty">Loading rules…</div>}
          {rowScope !== 'gated' && dashboard && qualityGroups.length === 0 && (
            <div className="dq-empty">
              {rowScope === 'exceptions' && (dashboard.quality?.length ?? 0) > 0
                ? 'Every active rule is passing.'
                : 'No active data quality rules match this selection.'}
            </div>
          )}
          {rowScope !== 'gated' && qualityGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.items.length} singular="rule" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Rules listed', group.items, 'The rules listed for this type, with the records failing each.', (rule) => ({ label: rule.ruleName, value: `${rule.failingCount.toLocaleString()} failing`, how: figures.ruleFailing(rule) }))} />
              <div className="dq-grid dq-qual">
                <div />
                <div>Rule</div>
                <div>Severity</div>
                <div>Checked</div>
                <div>Failing</div>
                <div>Change</div>
              </div>
              {group.items.map((rule) => {
            const key = `rule-${group.code}-${rule.ruleId}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-qual" aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {rule.ruleName}
                    {gatingRuleIds.has(rule.ruleId) && <span className="dq-sub">Gates golden values · see Gated</span>}
                    {comparing && <span className="dq-sub">Comparing the prior date</span>}
                    <SuggestionMark items={forRule(suggestionIndex, rule)} title={`${rule.ruleName}: reviewer suggestions`} />
                  </span>
                  <Derived name="Severity" how={figures.ruleSeverity(rule)}><span className={`sev-dot ${severityClass(rule.severity)}`} />{rule.severity}</Derived>
                  <Derived name="Checked" className="dq-num" how={figures.ruleChecked(rule)}>{rule.checkedKnown === false ? '—' : rule.entityCount.toLocaleString()}</Derived>
                  <Derived name="Failing" className={`dq-num ${rule.failingCount ? 'dq-bad' : 'dq-good'}`} how={figures.ruleFailing(rule)}>
                    {rule.evaluated ? rule.failingCount.toLocaleString() : '—'}
                  </Derived>
                  <Derived name="Change" how={figures.ruleChange(rule)}>
                    <DirectionMark up={rule.resolvedCount} down={rule.introducedCount} pending={comparing} upLabel="now passing" downLabel="now failing" />
                  </Derived>
                </button>
                {open && (
                  <div className="dq-detail">
                    <GroupDecisions items={forRule(suggestionIndex, rule)} records={(groupItems) => <GroupRecords items={groupItems} failing={rule.failingEntities} />} />
                    {rule.ruleDescription && <p>{rule.ruleDescription}</p>}
                    {!rule.evaluated && <div className="dq-empty">{rule.evaluationMessage || 'This expression is not evaluated automatically.'}</div>}
                    {rule.evaluated && rule.failingEntities.length === 0 && rule.acceptedEntities.length === 0 && (
                      <div className="dq-empty">No entities are failing this rule.</div>
                    )}
                    {(rule.failingEntities.length > 0 || rule.acceptedEntities.length > 0) && (
                      <div className="ex-card">
                        <div className="ex-grid ex-grid-head">
                          <div>Entity</div>
                          <div>Actual</div>
                          <div>Corrected value</div>
                        </div>
                        {rule.failingEntities.slice(0, detailLimit).map((entity) => (
                          <ExceptionRow
                            key={entity.id}
                            record={entity}
                            ruleId={rule.ruleId}
                            ruleName={entity.entityName}
                            severity={rule.severity}
                            severityHow={figures.ruleSeverity(rule)}
                            attributeCode={entity.attributeCode || rule.attributeCode}
                            attributeName={entity.attributeName || rule.attributeName}
                            actualHow={figures.actualValue(rule.ruleName, displayValue(entity.actualValue), entity.message)}
                            actualValue={entity.actualValue}
                            asOf={toDate}
                            href={entityHref(entity.domainCode, entity.id)}
                            onDone={() => setRefreshToken((token) => token + 1)}
                          />
                        ))}
                        {rule.acceptedEntities.map((entity) => (
                          <div className="ex-grid ex-row" key={entity.id}>
                            <div>
                              <Link href={entityHref(entity.domainCode, entity.id)} className="ex-rule">{entity.entityName}</Link>
                              <RecordWithin id={entity.id} name={entity.entityName} />
                              <Disposition record={entity.entityName} rule={rule.ruleName} status={entity.status} notes={entity.notes} />
                            </div>
                            <DispositionNote record={entity.entityName} rule={rule.ruleName} notes={entity.notes} />
                            <div>
                              <button type="button" className="btn btn-sm dq-cta" onClick={() => reopenRule(entity.id, rule.ruleId, toDate, () => setRefreshToken((token) => token + 1))}>Reopen</button>
                            </div>
                          </div>
                        ))}
                        {rule.failingEntities.length > detailLimit && (
                          <button type="button" className="dq-more" onClick={() => setDetailLimit((count) => count + DETAIL_PAGE)}>
                            Show more ({rule.failingEntities.length - detailLimit} remaining)
                          </button>
                        )}
                        <div className="ex-foot">Edits stay in the row until you save. Waive and Not an issue ask for a short reason and are kept with the exception.</div>
                      </div>
                    )}
                    <ShiftTables
                      attribute={rule.attributeCode ? { code: rule.attributeCode, name: rule.attributeName || rule.attributeCode } : null}
                      ruleName={rule.ruleName}
                      figures={figures}
                      resolved={rule.resolvedEntities}
                      introduced={rule.introducedEntities}
                      fromDate={fromDate}
                      toDate={toDate}
                      limit={detailLimit}
                      onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                    />
                  </div>
                )}
              </div>
            );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'measures' && section === 'trajectory' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Data trajectory by attribute</div>
              <p>Golden values that differ between {formatDay(fromDate)} and {formatDay(toDate)}. The count is the number of entities whose value changed.</p>
            </div>
          </div>
          {loading && !dashboard && <div className="dq-empty">Loading the current date…</div>}
          {comparing && dashboard && trajectoryGroups.length === 0 && <div className="dq-empty">Comparing {formatDay(fromDate)} to {formatDay(toDate)}…</div>}
          {!comparing && dashboard && trajectoryGroups.length === 0 && <div className="dq-empty">No attribute values changed in this period.</div>}
          {trajectoryGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.items.length} singular="attribute" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Attributes changed', group.items, 'The attributes of this type with a changed value.', (row) => ({ label: row.attributeName, value: `${row.changeCount.toLocaleString()} changed`, how: figures.attributeChanged(row) }))} />
              <div className="dq-grid dq-traj">
                <div />
                <div>Attribute</div>
                <div>Entities changed</div>
                <div>Change</div>
              </div>
              {group.items.map((row) => {
            const key = `traj-${group.code}-${row.attributeCode}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-traj" aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {row.attributeName}
                  </span>
                  <Derived name="Records changed" className="dq-num" how={figures.attributeChanged(row)}>{row.changeCount.toLocaleString()}</Derived>
                  <Derived name="Direction" how={figures.movement(`${row.attributeName}: direction`, row.changes.map((change) => ({ attributeCode: row.attributeCode, attributeName: row.attributeName, record: change, change })))}>
                    <ValueDirection changes={row.changes} />
                  </Derived>
                </button>
                {open && (
                  <div className="dq-detail">
                    <ChangeGrid
                      rows={row.changes.slice(0, detailLimit)}
                      attributeOf={() => row.attributeCode}
                      columns={(values) => trajectoryChangeColumns(fromDate, toDate, row, figures, values)}
                      getRowId={(change) => change.id}
                    />
                    {row.changes.length > detailLimit && (
                      <button type="button" className="dq-more" onClick={() => setDetailLimit((count) => count + DETAIL_PAGE)}>
                        Show more ({row.changes.length - detailLimit} remaining)
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'measures' && section === 'handoff' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Overrides by attribute</div>
              <p>
                {handoffScope === 'ready'
                  ? `Attributes where the highest-ranked system source now has the same value as the manual override. Clearing the override keeps it on earlier as-of dates and lets that source own the value from ${formatDay(toDate)} forward.`
                  : `Every manual override in effect as of ${formatDay(toDate)}. Ready rows match the highest-ranked system source and can be cleared. The others still differ from that source, or have no other source.`}
              </p>
            </div>
            <HandoffScopeToggle value={handoffScope} onChange={(next) => { setHandoffScope(next); setEntityPages({}); }} />
          </div>
          {loading && !dashboard && <div className="dq-empty">Comparing overrides…</div>}
          {dashboard && overrideRows === null && !allOverridesError && <div className="dq-empty">Reading every override…</div>}
          {allOverridesError && handoffScope === 'all' && <div className="dq-empty">{allOverridesError}</div>}
          {dashboard && overrideRows !== null && handoffGroups.length === 0 && (
            <div className="dq-empty">
              {handoffScope === 'ready'
                ? 'No manual override currently matches its priority source.'
                : `No manual override is in effect as of ${formatDay(toDate)}.`}
            </div>
          )}
          {handoffGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.attributes.length} singular="attribute" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Attributes listed', group.attributes, 'The attributes of this type with an override shown here.', (attribute) => ({ label: attribute.attributeName, value: attribute.matches.length.toLocaleString(), how: figures.overrides(attribute.attributeName, attribute.matches, 'Manual overrides on this attribute.') }))} />
              <div className="dq-grid dq-hand-attr">
                <div />
                <div>Attribute</div>
                <div>{handoffScope === 'ready' ? 'Ready' : 'Overrides'}</div>
              </div>
              {group.attributes.map((attribute) => {
            const key = `hand-${group.code}-${attribute.attributeCode}`;
            const open = isBranchOpen(openKey, key);
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-hand-attr" aria-expanded={open} onClick={() => toggle(open && openKey ? openKey : key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {attribute.attributeName}
                  </span>
                  <span className="dq-num">
                    <Derived name="Overrides" how={figures.overrides(`${attribute.attributeName}: ${handoffScope === 'ready' ? 'ready' : 'overrides'}`, attribute.matches, handoffScope === 'ready' ? 'Manual overrides on this attribute that match the priority source.' : 'Manual overrides in effect on this attribute.')}>{attribute.matches.length.toLocaleString()}</Derived>
                    {handoffScope === 'all' && (
                      <Derived name="Ready" className="dq-sub" how={figures.overrides(`${attribute.attributeName}: ready`, attribute.matches.filter((match) => match.ready), 'Manual overrides on this attribute that match the priority source.')}>{attribute.matches.filter((match) => match.ready).length.toLocaleString()} ready</Derived>
                    )}
                  </span>
                </button>
                {open && (
                  <div className="dq-detail">
                    <div className={`dq-grid dq-hand ${handoffScope === 'all' ? 'dq-hand-all' : ''}`}>
                      <div />
                      {handoffScope === 'all' && <div>Status</div>}
                      <div>Entity</div>
                      <div>Attribute</div>
                      <div>Priority source</div>
                      <div>{handoffScope === 'all' ? 'Override' : 'Value'}</div>
                      {handoffScope === 'all' && <div>Source</div>}
                      <div />
                    </div>
                    {attribute.matches.slice(0, detailLimit).map((match) => {
                      const matchKey = `${key}::${match.id}`;
                      return (
                        <HandoffMatch
                          key={matchKey}
                          match={match}
                          statusHow={figures.matchStatus(match)}
                          open={openKey === matchKey}
                          asOf={toDate}
                          showStatus={handoffScope === 'all'}
                          onToggle={() => setOpenKey(openKey === matchKey ? key : matchKey)}
                          onDone={() => setRefreshToken((token) => token + 1)}
                        />
                      );
                    })}
                    {attribute.matches.length > detailLimit && (
                      <button type="button" className="dq-more" onClick={() => setDetailLimit((count) => count + DETAIL_PAGE)}>
                        Show more ({attribute.matches.length - detailLimit} remaining)
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'measures' && section === 'freshness' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Stale values by attribute</div>
              <p>
                The winning source last delivered these values more than {staleDays} days ago. Reloading the same value still counts as received. Calculated values are left out.
                {staleShown}
              </p>
            </div>
            <div className="dq-field">
              <label htmlFor="stale-days">Older than</label>
              <select id="stale-days" className="select" value={staleDays} onChange={(event) => setStaleDays(Number(event.target.value))}>
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={180}>180 days</option>
              </select>
            </div>
          </div>
          {loading && !staleReport && <div className="dq-empty">Checking receipts…</div>}
          {staleReport && freshnessGroups.length === 0 && (
            <div className="dq-empty">No prevailing value is older than {staleDays} days.</div>
          )}
          {freshnessGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.attributes.length} singular="attribute" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Attributes listed', group.attributes, 'The attributes of this type with a stale value.', (attribute) => ({ label: attribute.attributeName, value: `${attribute.rows.length.toLocaleString()} stale`, how: figures.staleList(attribute.attributeName, attribute.rows) }))} />
              <div className="dq-grid dq-fresh">
                <div />
                <div>Attribute</div>
                <div>Stale</div>
                <div>Oldest</div>
              </div>
              {group.attributes.map((attribute) => {
            const key = `fresh-${group.code}-${attribute.attributeCode}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-fresh" aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {attribute.attributeName}
                  </span>
                  <Derived name="Stale" className="dq-num" how={figures.staleList(`${attribute.attributeName}: stale`, attribute.rows)}>{attribute.rows.length.toLocaleString()}</Derived>
                  <Derived name="Oldest" className="dq-num" how={figures.oldest(`${attribute.attributeName}: oldest`, attribute.rows)}>{oldestAge(attribute.rows)}d</Derived>
                </button>
                {open && (
                  <StaleTable
                    rows={attribute.rows}
                    asOf={toDate}
                    figures={figures}
                    limit={detailLimit}
                    showEntity
                    onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                    onConfirmed={() => setRefreshToken((token) => token + 1)}
                  />
                )}
              </div>
            );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'entities' && section === 'freshness' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Stale values by entity</div>
              <p>
                Entities whose prevailing source last delivered a value more than {staleDays} days ago. Reloading the same value still counts as received. Calculated values are left out.
                {staleShown}
                {staleReport && <>{' '}<Derived name="Records shown" how={shownHow(freshnessEntities.length, 'Records with a stale value that match the search.')}>{freshnessEntities.length.toLocaleString()}</Derived> shown.</>}
              </p>
            </div>
            <div className="dq-head-tools">
              <input
                className="text-input"
                placeholder="Search entities"
                value={entityQuery}
                onChange={(event) => { setEntityQuery(event.target.value); setEntityPages({}); }}
                aria-label="Search entities"
              />
              <div className="dq-field">
                <label htmlFor="stale-days-entity">Older than</label>
                <select id="stale-days-entity" className="select" value={staleDays} onChange={(event) => setStaleDays(Number(event.target.value))}>
                  <option value={7}>7 days</option>
                  <option value={30}>30 days</option>
                  <option value={90}>90 days</option>
                  <option value={180}>180 days</option>
                </select>
              </div>
            </div>
          </div>
          {loading && !staleReport && <div className="dq-empty">Checking receipts…</div>}
          {staleReport && freshnessEntityGroups.length === 0 && (
            <div className="dq-empty">
              {entityQuery.trim() ? 'No entities match that search.' : `No prevailing value is older than ${staleDays} days.`}
            </div>
          )}
          {freshnessEntityGroups.map((group) => {
            const slice = slicePage(group.items, pageFor(group.code));
            return (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.items.length} singular="entity" plural="entities" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Records listed', group.items, 'Records of this type with a stale value.', (entity) => ({ label: entity.entityName, value: `${entity.rows.length.toLocaleString()} stale`, how: figures.staleList(entity.entityName, entity.rows) }))} />
              <div className="dq-grid dq-fresh">
                <div />
                <div>Entity</div>
                <div>Stale</div>
                <div>Oldest</div>
              </div>
              {slice.rows.map((entity) => {
            const key = `fresh-ent-${entity.entityId}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className="dq-open dq-fresh" aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name dq-name-stack">
                    {entity.entityName}
                    <RecordWithin id={entity.entityId} name={entity.entityName} />
                  </span>
                  <Derived name="Stale" className="dq-num" how={figures.staleList(`${entity.entityName}: stale`, entity.rows)}>{entity.rows.length.toLocaleString()}</Derived>
                  <Derived name="Oldest" className="dq-num" how={figures.oldest(`${entity.entityName}: oldest`, entity.rows)}>{oldestAge(entity.rows)}d</Derived>
                </button>
                {open && (
                  <StaleTable
                    rows={entity.rows}
                    asOf={toDate}
                    figures={figures}
                    limit={detailLimit}
                    showAttribute
                    entityHref={entityHref(entity.domainCode, entity.entityId)}
                    onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                    onConfirmed={() => setRefreshToken((token) => token + 1)}
                  />
                )}
              </div>
            );
              })}
              <GroupPager page={slice.page} pageCount={slice.pageCount} onPage={(page) => setEntityPages((current) => ({ ...current, [group.code]: page }))} />
            </div>
            );
          })}
        </section>
      )}

      {view === 'measures' && section === 'consensus' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Consensus by attribute</div>
              <p>
                Active values that disagree with the golden source as of {formatDay(toDate)}. An attribute passes consensus when every other active value matches the golden source. An attribute with only the golden source is left out of the score. Choose Resolve on a row to pick the value to keep.
              </p>
            </div>
            <div className="dq-head-tools">
              <input className="text-input" placeholder="Search attributes" value={measureQuery} onChange={(event) => setMeasureQuery(event.target.value)} aria-label="Search attributes" />
            </div>
          </div>
          {loading && !dashboard && <div className="dq-empty">Comparing sources…</div>}
          {dashboard && consensusGroups.length === 0 && (
            <div className="dq-empty">
              {measureQuery.trim()
                ? 'No conflicts match that search.'
                : scopeScore?.weights.consensusApplicable
                  ? 'Every other active value agrees with the golden source.'
                  : 'No attribute has a golden source and another active value.'}
            </div>
          )}
          {consensusGroups.map((group) => (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.attributes.length} singular="attribute" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Attributes listed', group.attributes, 'The attributes of this type with a disagreement.', (attribute) => ({ label: attribute.attributeName, value: attribute.rows.length.toLocaleString(), how: figures.conflictList(attribute.attributeName, attribute.rows) }))} />
              <div className="dq-grid dq-hand-attr">
                <div />
                <div>Attribute</div>
                <div>Conflicts</div>
              </div>
              {group.attributes.map((attribute) => {
                const key = `cons-${group.code}-${attribute.attributeCode}`;
                const open = isBranchOpen(openKey, key);
                return (
                  <div className="dq-line" key={key}>
                    <button type="button" className="dq-open dq-hand-attr" aria-expanded={open} onClick={() => toggle(open && openKey ? openKey : key)}>
                      <span>{open ? '▾' : '▸'}</span>
                      <span className="dq-name">{attribute.attributeName}</span>
                      <Derived name="Conflicts" className="dq-num" how={figures.conflictList(`${attribute.attributeName}: conflicts`, attribute.rows)}>{attribute.rows.length.toLocaleString()}</Derived>
                    </button>
                    {open && (
                      <ConflictList
                        rows={attribute.rows}
                        limit={detailLimit}
                        first="entity"
                        parentKey={key}
                        openKey={openKey}
                        onOpen={setOpenKey}
                        asOf={toDate}
                        knownAt={knownAt}
                        onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                        onDone={() => setRefreshToken((token) => token + 1)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}

      {view === 'entities' && section === 'consensus' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Consensus by entity</div>
              <p>
                Records whose golden source disagrees with another active value as of {formatDay(toDate)}. Choose Resolve on a row to pick the value to keep.
                {dashboard && <>{' '}<Derived name="Records shown" how={shownHow(consensusEntities.length, 'Records with a disagreement that match the search.')}>{consensusEntities.length.toLocaleString()}</Derived> shown.</>}
              </p>
            </div>
            <input
              className="text-input"
              placeholder="Search entities"
              value={entityQuery}
              onChange={(event) => { setEntityQuery(event.target.value); setEntityPages({}); }}
              aria-label="Search entities"
            />
          </div>
          {loading && !dashboard && <div className="dq-empty">Comparing sources…</div>}
          {dashboard && consensusEntityGroups.length === 0 && (
            <div className="dq-empty">
              {entityQuery.trim() ? 'No entities match that search.' : 'No golden source disagrees with another active value.'}
            </div>
          )}
          {consensusEntityGroups.map((group) => {
            const slice = slicePage(group.items, pageFor(group.code));
            const repeated = sharedLabels(group.items, (entity) => entity.entityId, (entity) => entity.entityName, contexts);
            return (
              <div className="dq-type" key={group.code || 'all'}>
                <TypeHead name={typeName(group.code)} count={group.items.length} singular="entity" plural="entities" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={typeCountHow('Records listed', group.items, 'Records of this type with a disagreement.', (entity) => ({ label: entity.entityName, value: entity.rows.length.toLocaleString(), how: figures.conflictList(entity.entityName, entity.rows) }))} />
                <div className="dq-grid dq-hand-attr">
                  <div />
                  <div>Entity</div>
                  <div>Conflicts</div>
                </div>
                {slice.rows.map((entity) => {
                  const key = `cons-ent-${entity.entityId}`;
                  const open = isBranchOpen(openKey, key);
                  return (
                    <div className="dq-line" key={key}>
                      <button type="button" className="dq-open dq-hand-attr" aria-expanded={open} onClick={() => toggle(open && openKey ? openKey : key)}>
                        <span>{open ? '▾' : '▸'}</span>
                        <span className="dq-name dq-name-stack">{entity.entityName}<RecordWithin id={entity.entityId} name={entity.entityName} code={repeated.has(entity.entityId) ? entity.entityCode : null} /></span>
                        <Derived name="Conflicts" className="dq-num" how={figures.conflictList(`${entity.entityName}: conflicts`, entity.rows)}>{entity.rows.length.toLocaleString()}</Derived>
                      </button>
                      {open && (
                        <ConflictList
                          rows={entity.rows}
                          limit={detailLimit}
                          first="attribute"
                          parentKey={key}
                          openKey={openKey}
                          onOpen={setOpenKey}
                          asOf={toDate}
                          knownAt={knownAt}
                          onMore={() => setDetailLimit((count) => count + DETAIL_PAGE)}
                          onDone={() => setRefreshToken((token) => token + 1)}
                        />
                      )}
                    </div>
                  );
                })}
                <GroupPager page={slice.page} pageCount={slice.pageCount} onPage={(page) => setEntityPages((current) => ({ ...current, [group.code]: page }))} />
              </div>
            );
          })}
        </section>
      )}

      {view === 'entities' && section !== 'freshness' && section !== 'consensus' && (
        <section className="dq-panel">
          <div className="dq-head">
            <div>
              <div className="qm-title">Results by entity</div>
              <p>
                {section === 'availability' && `Entities with a required-attribute gap, or a gap that was resolved or introduced between ${formatDay(fromDate)} and ${formatDay(toDate)}. The score is that record's score across every check.`}
                {section === 'quality' && `Entities failing a rule, or whose rule result was resolved or introduced between ${formatDay(fromDate)} and ${formatDay(toDate)}.`}
                {section === 'trajectory' && `Entities whose values changed between ${formatDay(fromDate)} and ${formatDay(toDate)}.`}
                {section === 'handoff' && handoffScope === 'ready' && `Entities whose manual override matches the priority source as of ${formatDay(toDate)}.`}
                {section === 'handoff' && handoffScope === 'all' && `Entities with a manual override in effect as of ${formatDay(toDate)}.`}
                {summary && <>{' '}<Derived name="Records shown" how={shownHow(filteredEntities.length, 'Records with something to show on this pillar that match the search.')}>{filteredEntities.length.toLocaleString()}</Derived> shown.</>}
              </p>
            </div>
            <div className="dq-head-tools">
              {section === 'handoff' && (
                <HandoffScopeToggle value={handoffScope} onChange={(next) => { setHandoffScope(next); setEntityPages({}); }} />
              )}
              <input
                className="text-input"
                placeholder="Search entities"
                value={entityQuery}
                onChange={(event) => { setEntityQuery(event.target.value); setEntityPages({}); }}
                aria-label="Search entities"
              />
            </div>
          </div>
          {!dashboard?.entities && !error && <div className="dq-empty">Loading entities…</div>}
          {comparing && entityGroups.length === 0 && section === 'trajectory' && <div className="dq-empty">Comparing {formatDay(fromDate)} to {formatDay(toDate)}…</div>}
          {!comparing && dashboard?.entities && entityGroups.length === 0 && (
            <div className="dq-empty">
              {section === 'availability' && 'No required-attribute gaps opened or closed in this period.'}
              {section === 'quality' && 'No rule results opened or closed in this period.'}
              {section === 'trajectory' && 'No entity values changed in this period.'}
              {section === 'handoff' && (handoffScope === 'ready'
                ? 'No manual override matches its priority source.'
                : `No manual override is in effect as of ${formatDay(toDate)}.`)}
            </div>
          )}
          {entityGroups.map((group) => {
            const slice = slicePage(group.items, pageFor(`ent-${group.code}`));
            return (
            <div className="dq-type" key={group.code || 'all'}>
              <TypeHead name={typeName(group.code)} count={group.items.length} singular="entity" plural="entities" score={typeScoreByCode.get(group.code)?.score} scoreHow={typeScoreHow(group.code)} countHow={entityCountHow(group.code, group.items)} />
              <div className={`dq-grid ${section === 'handoff' ? 'dq-ent-hand' : 'dq-ent-one'}`}>
                <div />
                <div>Entity</div>
                <div>Score</div>
                {section === 'handoff' && <div>{handoffScope === 'ready' ? 'Ready' : 'Overrides'}</div>}
                {section === 'availability' && <div>Missing</div>}
                {section === 'quality' && <div>Failing</div>}
                {section === 'trajectory' && <div>Changes</div>}
              </div>
              {slice.rows.map((entity) => {
            const key = `ent-${entity.id}`;
            const open = openKey === key;
            return (
              <div className="dq-line" key={key}>
                <button type="button" className={`dq-open ${section === 'handoff' ? 'dq-ent-hand' : 'dq-ent-one'}`} aria-expanded={open} onClick={() => toggle(key)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {entity.entityName}
                    <RecordWithin id={entity.id} name={entity.entityName} />
                    <RecordScoreLine entity={entity} figures={figures} />
                    <SuggestionMark items={suggestionIndex.byEntity.get(entity.id) ?? []} title={`${entity.entityName}: reviewer suggestions`} />
                  </span>
                  <Derived name="Score" className="dq-num" how={figures.score(entity, entity.entityName, { entity })}>{formatPercent(scoreFromWeights(entity).score)}</Derived>
                  {section === 'handoff' && (
                    <span className="dq-num">
                      <Derived name="Overrides" how={figures.overrides(`${entity.entityName}: ${handoffScope === 'all' ? 'overrides' : 'ready'}`, recordMatches(overrideRows, entity.id), handoffScope === 'all' ? 'Manual overrides in effect on this record.' : 'Manual overrides on this record that match the priority source.')}>{(handoffScope === 'all' ? entity.overrideCount : entity.overrideMatchCount).toLocaleString()}</Derived>
                      {handoffScope === 'all' && entity.overrideMatchCount > 0 && (
                        <Derived name="Ready" className="dq-sub" how={figures.overrides(`${entity.entityName}: ready`, recordMatches(dashboard?.overrideMatches ?? null, entity.id, true), 'Manual overrides on this record that match the priority source.')}>{entity.overrideMatchCount.toLocaleString()} ready</Derived>
                      )}
                    </span>
                  )}
                  {section === 'availability' && (
                    <Derived name="Missing" className="dq-num" how={figures.dimension(entity, 'availability', entity.entityName, { entity })}>{entity.requiredCount === 0 ? '—' : `${entity.missingCount} missing`}</Derived>
                  )}
                  {section === 'quality' && (
                    <Derived name="Failing" className="dq-num" how={figures.dimension(entity, 'quality', entity.entityName, { entity })}>{entity.ruleCount === 0 ? '—' : `${entity.failingRuleCount} failing`}</Derived>
                  )}
                  {section === 'trajectory' && (
                    <Derived name="Changes" className="dq-num" how={figures.movement(`${entity.entityName}: values changed`, entity.changes.map((change) => ({ attributeCode: change.attributeCode, attributeName: change.attributeName, record: entity, change })))}>{entity.changeCount.toLocaleString()}</Derived>
                  )}
                </button>
                {open && section === 'handoff' && (
                  <div className="dq-detail">
                    {recordMatches(overrideRows, entity.id).map((match) => {
                      const bind = valueBind(match, match.attributeCode, match.attributeName, toDate);
                      return (
                      <div className="dq-case" key={match.attributeCode}>
                        <div>
                          <strong>{match.attributeName}</strong>
                          <span className="dq-sub">
                            {handoffScope === 'all' && <><Derived name="Status" how={figures.matchStatus(match)}>{handoffStatusLabel(match)}</Derived> · </>}
                            {match.prioritySourceName
                              ? <><Value bind={bind}>{match.prioritySourceName}</Value> has <Value bind={bind} value={match.priorityValue}><StoredValueText attributeCode={match.attributeCode} value={match.priorityValue} /></Value></>
                              : 'No other source'}
                            {handoffScope === 'all' && <> · override <Value bind={bind} value={match.overrideValue}><StoredValueText attributeCode={match.attributeCode} value={match.overrideValue} /></Value></>}
                          </span>
                        </div>
                        <HandoffSources
                          record={match}
                          attributeName={match.attributeName}
                          attributeCode={match.attributeCode}
                          asOf={toDate}
                          prioritySourceCode={match.prioritySourceCode}
                        />
                        {match.ready && (
                          <ClearOverrideButton
                            entityId={match.id}
                            attributeCode={match.attributeCode}
                            asOf={toDate}
                            onDone={() => setRefreshToken((token) => token + 1)}
                          />
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
                {open && section === 'availability' && (
                  <div className="dq-detail">
                    {entity.missingAttributes.length === 0 ? (
                      <div className="dq-sub">{entity.requiredCount === 0 ? 'No required attributes for this entity.' : 'All required attributes are populated.'}</div>
                    ) : entity.missingAttributes.map((attribute) => (
                      <div className="dq-check" key={attribute.attributeCode}>
                        <div>
                          <div className="dq-check-name">{attribute.attributeName}</div>
                        </div>
                        <ResolveForm
                          record={entity}
                          attributeCode={attribute.attributeCode}
                          attributeName={attribute.attributeName}
                          actualValue=""
                          asOf={toDate}
                          onDone={() => setRefreshToken((token) => token + 1)}
                        />
                        <SuggestionLines items={fixesFor(suggestionIndex, entity.id, attribute.attributeCode)} />
                      </div>
                    ))}
                  </div>
                )}
                {open && section === 'quality' && (
                  <ExceptionBoard
                    entity={entity}
                    figures={figures}
                    asOf={toDate}
                    onDone={() => setRefreshToken((token) => token + 1)}
                  />
                )}
                {open && section === 'trajectory' && (
                  <div className="dq-detail">
                    {entity.changes.length === 0 ? (
                      <div className="dq-sub">No attribute values changed between {formatDay(fromDate)} and {formatDay(toDate)}.</div>
                    ) : (
                      <ChangeGrid
                        rows={entity.changes}
                        attributeOf={(change) => change.attributeCode}
                        columns={(values) => entityChangeColumns(fromDate, toDate, entity, figures, values)}
                        getRowId={(change) => change.attributeCode}
                      />
                    )}
                    <div><Link href={entityHref(entity.domainCode, entity.id)}>Open entity</Link></div>
                  </div>
                )}
              </div>
            );
              })}
              <GroupPager page={slice.page} pageCount={slice.pageCount} onPage={(page) => setEntityPages((current) => ({ ...current, [`ent-${group.code}`]: page }))} />
            </div>
            );
          })}
        </section>
      )}
        </>
      )}
    </div>
    </RecordContextsCtx.Provider>
    </ChangedContext.Provider>
    </SuggestionsProvider>
  );
}

function isBranchOpen(openKey: string | null, key: string) {
  return openKey === key || (openKey?.startsWith(`${key}::`) ?? false);
}

/** Every changed value, with the attribute and record it belongs to. */
function allChanges(dashboard: Dashboard | null) {
  return (dashboard?.trajectory ?? []).flatMap((row) => row.changes.map((change) => ({ attributeCode: row.attributeCode, attributeName: row.attributeName, record: change, change })));
}

/** The overrides one record shows under the chosen scope. */
function recordMatches(rows: readonly OverrideMatch[] | null, recordId: string, readyOnly = false) {
  return (rows ?? []).filter((match) => match.id === recordId && (!readyOnly || match.ready));
}

/**
 * The records one grouped decision covers: each with its value now and the value
 * the reviewer proposes, and its own Approve and Reject, so a record can be left
 * out before Approve all. The grid scrolls in its own frame and draws only the
 * rows in view, so a group of thousands stays usable.
 */
export function GroupRecords({ items, failing }: { items: Suggestion[]; failing: ReadonlyArray<{ id: string; actualValue: string | null }> }) {
  const { choose, saving, reviews, asOf } = useSuggestions();
  const current = useMemo(() => new Map(failing.map((entity) => [entity.id, entity.actualValue] as const)), [failing]);
  const attributeCode = items[0]?.attributeCode ?? '';
  const shown = useMemo(() => items.slice().sort((a, b) => (a.entityName || '').localeCompare(b.entityName || '')), [items]);
  const values = useAttributeText(useMemo(
    () => shown.slice(0, 400).flatMap((item) => [{ attributeCode, value: item.value }, { attributeCode, value: current.get(item.entityId || '') ?? null }]),
    [shown, current, attributeCode],
  ));
  const bindOf = (item: Suggestion) => valueBind({ id: item.entityId || '', entityName: item.entityName || '', domainCode: item.domainCode || '' }, item.attributeCode || attributeCode, item.attributeCode || attributeCode, asOf);
  const columns = useMemo<ColDef<Suggestion>[]>(() => [
    {
      colId: 'record',
      headerName: 'Record',
      flex: 1.4,
      minWidth: 220,
      valueGetter: (params) => params.data?.entityName || '',
      cellRenderer: (params: any) => (
        <div className="dqs-rec-name">
          {params.data.entityId && params.data.domainCode
            ? <Link href={entityHref(params.data.domainCode, params.data.entityId)}>{params.data.entityName}</Link>
            : params.data.entityName}
          {params.data.entityId && <RecordWithin id={params.data.entityId} name={params.data.entityName || ''} inline />}
        </div>
      ),
    },
    {
      colId: 'now',
      headerName: 'Current value',
      flex: 1,
      minWidth: 160,
      valueGetter: (params) => values.text(attributeCode, current.get(params.data?.entityId || '') ?? null),
      cellRenderer: (params: any) => (
        <Value bind={bindOf(params.data)} value={current.get(params.data.entityId || '') ?? null}>{params.value || '—'}</Value>
      ),
    },
    {
      colId: 'proposed',
      headerName: 'Proposed value',
      flex: 1,
      minWidth: 160,
      valueGetter: (params) => values.text(attributeCode, params.data?.value ?? null),
      cellRenderer: (params: any) => (
        <Value bind={bindOf(params.data)} value={params.data.value}><strong>{params.value || '—'}</strong></Value>
      ),
    },
    {
      colId: 'choice',
      headerName: 'Decision',
      width: 110,
      valueGetter: (params) => (params.data?.choice === 'APPROVE' ? 'Approved' : params.data?.choice === 'REJECT' ? 'Rejected' : 'To choose'),
    },
    {
      colId: 'act',
      headerName: '',
      width: 190,
      sortable: false,
      filter: false,
      cellRenderer: (params: any) => {
        const item: Suggestion = params.data;
        const review = reviews.get(item.reviewId);
        const blocked = review ? !review.canReview : false;
        const busy = saving.has(itemKey(item));
        return item.choice ? (
          <button type="button" className="btn btn-sm dq-cta" disabled={busy || blocked} onClick={() => choose(item, null)}>Undo</button>
        ) : (
          <span className="dqs-rec-actions">
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy || blocked} onClick={() => choose(item, 'APPROVE')}>Approve</button>
            <button type="button" className="btn btn-sm dq-cta" title="Leave this record out of Approve all" disabled={busy || blocked} onClick={() => choose(item, 'REJECT')}>Reject</button>
          </span>
        );
      },
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [values.version, current, attributeCode, reviews, saving, choose, asOf]);
  return (
    <AppGrid
      rows={shown}
      columns={columns}
      getRowId={(row) => itemKey(row)}
      layoutKey={values.version}
      autoHeight={shown.length <= 8}
      height={Math.min(360, 64 + shown.length * 36)}
      suppressContextMenu
      emptyMessage="No records."
    />
  );
}

/** A short grid grows with its rows. A longer one scrolls in its own frame, so its header stays in view. */
function gridHeight(rows: number) {
  return rows > 8 ? { autoHeight: false, height: 460 } : { autoHeight: true };
}

/** A grid cell holding one attribute's value. */
function cell(bind: AttrBind, text: string) {
  return <Value bind={bind} value={text}>{text}</Value>;
}

/**
 * A grid column of stored values: written, sorted and aligned as the attribute stipulates.
 * A long value wraps and its row grows, so it never runs into the next column. Name the
 * attribute when the whole column holds one, so its numbers and dates line up on the right.
 */
function storedValueColumn<T>(values: AttributeText, read: (data: T) => StoredValue, oneAttribute?: string): ColDef {
  const right = Boolean(oneAttribute) && tableCellAlign(values.kind(oneAttribute as string)) === 'right';
  const sortValue = (data: T) => {
    const { attributeCode, value } = read(data);
    return { kind: values.kind(attributeCode), raw: value, text: values.text(attributeCode, value) };
  };
  return {
    minWidth: 160,
    flex: 1,
    wrapText: true,
    autoHeight: true,
    type: right ? 'rightAligned' : undefined,
    // A column's own cell class replaces the one its type would add, so both are named here.
    cellClass: right ? ['dq-value-cell', 'ag-right-aligned-cell'] : 'dq-value-cell',
    valueGetter: (params) => (params.data ? sortValue(params.data).text : ''),
    comparator: (_left, _right, nodeA, nodeB) => (nodeA?.data && nodeB?.data ? compareAttributeValues(sortValue(nodeA.data), sortValue(nodeB.data)) : 0),
  };
}

/** The earlier and later value of one change, as stored. */
function changedValues(attributeCode: string, change: { previousValue: string | null; currentValue: string | null }): StoredValue[] {
  return [{ attributeCode, value: change.previousValue }, { attributeCode, value: change.currentValue }];
}

/** A grid of values on two dates. It reads the formats for the rows it shows. */
function ChangeGrid<T extends { previousValue: string | null; currentValue: string | null }>({ rows, attributeOf, columns, getRowId }: {
  rows: T[];
  attributeOf: (row: T) => string;
  columns: (values: AttributeText) => ColDef[];
  getRowId: (row: T) => string;
}) {
  const values = useAttributeText(rows.flatMap((row) => changedValues(attributeOf(row), row)));
  return (
    <AppGrid
      rows={rows}
      columns={columns(values)}
      getRowId={getRowId}
      {...gridHeight(rows.length)}
      suppressContextMenu
      autoRowHeight
      layoutKey={values.version}
      emptyMessage="No changes."
    />
  );
}

/** What a person decided about a failure, and the reason they gave. */
function Disposition({ record, rule, status, notes }: { record: string; rule: string; status: string; notes: string | null }) {
  const word = status === 'FALSE_POSITIVE' ? 'Not an issue' : 'Waived';
  return (
    <div className="dq-sub">
      <Derived name="Decision" how={() => ({ title: `${record}: ${rule}`, value: word, formula: notes ? `A person marked this failure ${word.toLowerCase()}: ${notes}` : `A person marked this failure ${word.toLowerCase()}. No reason was recorded.` })}>{word}</Derived>
    </div>
  );
}

function DispositionNote({ record, rule, notes }: { record: string; rule: string; notes: string | null }) {
  return (
    <div className="dq-sub">
      <Derived name="Reason" how={() => ({ title: `${record}: ${rule}`, value: notes || '—', formula: 'The reason recorded when the failure was waived or marked as not an issue.' })}>{notes || '—'}</Derived>
    </div>
  );
}

function oldestAge(rows: Array<{ ageDays: number }>) {
  return rows.reduce((oldest, row) => Math.max(oldest, row.ageDays), 0);
}

function groupMatchesByAttribute(matches: OverrideMatch[]) {
  const groups = new Map<string, { attributeCode: string; attributeName: string; matches: OverrideMatch[] }>();
  for (const match of matches) {
    const existing = groups.get(match.attributeCode);
    if (existing) existing.matches.push(match);
    else groups.set(match.attributeCode, { attributeCode: match.attributeCode, attributeName: match.attributeName, matches: [match] });
  }
  return [...groups.values()].sort((a, b) => b.matches.length - a.matches.length || a.attributeName.localeCompare(b.attributeName));
}

function groupConflictsByAttribute(rows: ConsensusConflict[]) {
  const groups = new Map<string, { attributeCode: string; attributeName: string; rows: ConsensusConflict[] }>();
  for (const row of rows) {
    const existing = groups.get(row.attributeCode);
    if (existing) existing.rows.push(row);
    else groups.set(row.attributeCode, { attributeCode: row.attributeCode, attributeName: row.attributeName, rows: [row] });
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.attributeName.localeCompare(b.attributeName));
}

function groupConflictsByEntity(rows: ConsensusConflict[]) {
  const groups = new Map<string, { entityId: string; entityCode: string; entityName: string; domainCode: string; rows: ConsensusConflict[] }>();
  for (const row of rows) {
    const existing = groups.get(row.id);
    if (existing) existing.rows.push(row);
    else groups.set(row.id, { entityId: row.id, entityCode: row.entityCode, entityName: row.entityName, domainCode: row.domainCode, rows: [row] });
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.entityName.localeCompare(b.entityName));
}

/** One entry per record and attribute, with every source that disagrees on it. */
function groupConflictsByField(rows: ConsensusConflict[]) {
  const groups = new Map<string, ConsensusConflict[]>();
  for (const row of rows) {
    const key = `${row.id}:${row.attributeCode}`;
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()].map(([key, conflicts]) => ({ key, conflicts }));
}

function ConflictList({ rows, limit, first, parentKey, openKey, onOpen, asOf, knownAt, onMore, onDone }: {
  rows: ConsensusConflict[];
  limit: number;
  /** The column that tells the rows apart: records under an attribute, attributes under a record. */
  first: 'entity' | 'attribute';
  parentKey: string;
  openKey: string | null;
  onOpen: (key: string) => void;
  asOf: string;
  knownAt: string | null;
  onMore: () => void;
  onDone: () => void;
}) {
  const suggestions = useSuggestions();
  const fields = groupConflictsByField(rows);
  const { contexts } = useContext(RecordContextsCtx);
  // Records under one attribute whose name and chain both repeat also show their code.
  const repeated = first === 'entity' ? sharedLabels(fields.map(({ conflicts }) => conflicts[0]), (row) => row.id, (row) => row.entityName, contexts) : new Set<string>();
  return (
    <div className="dq-detail">
      <div className="dq-grid dq-hand dq-cons">
        <div />
        <div>{first === 'entity' ? 'Entity' : 'Attribute'}</div>
        <div>Golden source</div>
        <div>Golden value</div>
        <div>Other source</div>
        <div>Other value</div>
        <div />
      </div>
      {fields.slice(0, limit).map(({ key, conflicts }) => {
        const row = conflicts[0];
        const rowKey = `${parentKey}::${key}`;
        const open = openKey === rowKey;
        // Closing a row returns to the list it sits in, so the section stays open.
        const toggleRow = () => onOpen(open ? parentKey : rowKey);
        const bind = valueBind(row, row.attributeCode, row.attributeName, asOf);
        const others = conflicts.map((conflict) => conflict.sourceName).join(', ');
        const otherValues = conflicts.map((conflict) => displayValue(conflict.value)).join(', ');
        const otherText = conflicts.map((conflict, index) => (
          <Fragment key={conflict.sourceCode}>{index > 0 ? ', ' : ''}<StoredValueText attributeCode={conflict.attributeCode} value={conflict.value} /></Fragment>
        ));
        return (
          <div className="dq-line" key={key}>
            <div
              className="dq-open dq-hand dq-hand-row dq-cons"
              role="button"
              tabIndex={0}
              aria-expanded={open}
              onClick={toggleRow}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  toggleRow();
                }
              }}
            >
              <span>{open ? '▾' : '▸'}</span>
              <span className="dq-name">
                {first === 'entity'
                  ? <span className="dq-name-stack"><Link href={entityHref(row.domainCode, row.id)} onClick={(event) => event.stopPropagation()}>{row.entityName}</Link><RecordWithin id={row.id} name={row.entityName} code={repeated.has(row.id) ? row.entityCode : null} /></span>
                  : row.attributeName}
                <SuggestionMark items={fixesFor(suggestions.index, row.id, row.attributeCode)} title={`${row.entityName}, ${row.attributeName}: reviewer suggestions`} />
              </span>
              <span><Value bind={bind}>{row.goldenSourceName}</Value></span>
              <span className="dq-value"><Value bind={bind} value={row.goldenValue}><StoredValueText attributeCode={row.attributeCode} value={row.goldenValue} /></Value></span>
              <span><Value bind={bind}>{others}</Value></span>
              <span className="dq-value"><Value bind={bind} value={otherValues}>{otherText}</Value></span>
              <span className="dq-row-action" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                <button type="button" className={`btn btn-sm dq-cta ${open ? '' : 'btn-primary'}`} onClick={toggleRow}>{open ? 'Cancel' : 'Resolve'}</button>
              </span>
            </div>
            {open && (
              <div className="dq-detail">
                <ConflictSources
                  conflicts={conflicts}
                  asOf={asOf}
                  knownAt={knownAt}
                  onDone={() => {
                    onOpen(parentKey);
                    onDone();
                  }}
                />
              </div>
            )}
          </div>
        );
      })}
      {fields.length > limit && (
        <button type="button" className="dq-more" onClick={onMore}>
          Show more ({fields.length - limit} remaining)
        </button>
      )}
    </div>
  );
}

/** Every source's value for one conflicted field, and the choice of which to keep. */
function ConflictSources({ conflicts, asOf, knownAt, onDone }: {
  conflicts: ConsensusConflict[];
  asOf: string;
  knownAt: string | null;
  onDone: () => void;
}) {
  const { id: entityId, attributeCode, attributeName } = conflicts[0];
  const [field, setField] = useState<ResolutionField | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [picked, setPicked] = useState<number | 'custom' | null>(null);
  const [custom, setCustom] = useState('');
  const [reason, setReason] = useState(RESOLUTION_REASONS[0]);
  const [note, setNote] = useState(DEFAULT_RESOLUTION_NOTE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The rows are rebuilt on each render; the load depends only on which field they name.
  const conflictsRef = useRef(conflicts);
  conflictsRef.current = conflicts;

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    graphqlQuery<{ fieldLineage: LineageField[] }>(FIELD_LINEAGE_QUERY, { entityId, asOfDate: asOf, knowledgeDate: knownAt }, 'network-only')
      .then(({ data, error: queryError }) => {
        if (cancelled) return;
        if (queryError || !data?.fieldLineage) {
          setError(queryError?.message || 'Could not load source values.');
          setField(null);
        } else {
          setField(fieldsForEntity(data.fieldLineage, conflictsRef.current).find((item) => item.attributeCode === attributeCode) ?? null);
        }
        setLoaded(true);
      });
    return () => { cancelled = true; };
  }, [entityId, attributeCode, asOf, knownAt]);

  if (!loaded) return <div className="dq-empty">Loading source values…</div>;
  if (!field) return <div className="dq-empty">{error || `No source conflict is left on this field as of ${formatDay(asOf)}.`}</div>;

  const goldenIndex = field.candidates.findIndex((candidate) => candidate.golden);
  const golden = field.candidates[goldenIndex];
  const choice = picked ?? goldenIndex;
  const value = choice === 'custom' ? custom.trim() : field.candidates[choice]?.value ?? '';

  const keep = async () => {
    if (!value) {
      setError(`${attributeName} needs a value before it can be kept.`);
      return;
    }
    if (!note.trim()) {
      setError('A resolution note is required.');
      return;
    }
    setBusy(true);
    setError(null);
    const sourceName = choice === 'custom' ? null : field.candidates[choice]?.sourceName ?? null;
    const outcome = await keepConsensusValue({ entityId, field, value, sourceName, reason, note, asOf });
    setBusy(false);
    if (outcome.error) {
      setError(outcome.error);
      return;
    }
    onDone();
  };

  const radio = `keep-${entityId}-${attributeCode}`;
  const bind = valueBind(conflicts[0], attributeCode, attributeName, asOf);
  const bound = (content: ReactNode, raw?: string | null) => <Value bind={bind} value={raw}>{content}</Value>;

  return (
    <div className="sa-drilldown">
      {field.rule && <p className="dq-sub">{bound(field.rule)}</p>}
      {field.reopened && (
        <div className="conflict-reopened">
          <strong>Reopened.</strong> The variance was accepted on {formatReceipt(field.reopened.resolvedAt)}, keeping {bound(<StoredValueText attributeCode={attributeCode} value={field.reopened.resolvedValue} />, field.reopened.resolvedValue)}.{' '}
          {field.reopened.changedSources.length > 0
            ? `Since then ${field.reopened.changedSources.join(', ')} sent a different value.`
            : 'Since then the golden value changed.'}
          {field.reopened.note ? ` Note: ${field.reopened.note}` : ''}
        </div>
      )}
      <div className="sa-drill-table dq-source-table dq-pick-table" role="radiogroup" aria-label={`Value to keep for ${attributeName}`}>
        <div className="sa-drill-thead">
          <div className="sa-drill-th">Keep</div>
          <div className="sa-drill-th">Source</div>
          <div className="sa-drill-th">Value</div>
          <div className="sa-drill-th">Precedence</div>
          <div className="sa-drill-th">Received</div>
          <div className="sa-drill-th">Status</div>
        </div>
        {field.candidates.map((candidate, index) => (
          <label key={`${candidate.source}-${index}`} className={`sa-drill-trow ${choice === index ? 'winner' : 'eligible'}`}>
            <span className="sa-drill-td">
              <input type="radio" name={radio} checked={choice === index} onChange={() => setPicked(index)} aria-label={`Keep ${candidate.sourceName || candidate.source}`} />
            </span>
            <span className="sa-drill-td">{bound(candidate.sourceName || candidate.source)}</span>
            <span className="sa-drill-td sa-drill-value">{bound(<StoredValueText attributeCode={attributeCode} value={candidate.value} />, candidate.value)}</span>
            <span className="sa-drill-td">{bound(candidate.precedenceRank || '—')}</span>
            <span className="sa-drill-td">{bound(candidate.receivedAt ? formatReceipt(candidate.receivedAt) : '—')}</span>
            <span className="sa-drill-td sa-drill-status">
              {bound(candidate.golden
                ? <span className="sa-status-badge winner">Golden source</span>
                : <span className="sa-status-badge no-data">{valuesAgree(candidate.value, golden?.value) ? 'Agrees' : 'Differs'}</span>)}
            </span>
          </label>
        ))}
        <div className={`sa-drill-trow ${choice === 'custom' ? 'winner' : 'eligible'}`}>
          <span className="sa-drill-td">
            <input type="radio" name={radio} checked={choice === 'custom'} onChange={() => setPicked('custom')} aria-label="Keep a custom value" />
          </span>
          <span className="sa-drill-td">Custom value</span>
          <span className="sa-drill-td dq-pick-custom">
            <BoundInput bind={bind}>
              <AttributeValueInput
                attributeCode={attributeCode}
                className="text-input"
                value={custom}
                placeholder="Enter a value"
                onChange={(next) => { setCustom(next); setPicked('custom'); }}
                ariaLabel={`Custom value for ${attributeName}`}
              />
            </BoundInput>
          </span>
        </div>
      </div>
      <div className="dq-keep">
        <label>
          Reason
          <select className="select" value={reason} onChange={(event) => setReason(event.target.value)}>
            {RESOLUTION_REASONS.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="dq-keep-note">
          Resolution note
          <input className="text-input" value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy || !value} onClick={keep}>{busy ? 'Saving…' : 'Keep this value'}</button>
      </div>
      <p className="dq-keep-help">Keeping the golden value accepts the variance as of {formatDay(asOf)} and writes nothing. Keeping any other value saves it as a manual override.</p>
      {error && <div className="dq-error">{error}</div>}
    </div>
  );
}

function groupStaleByAttribute(rows: StaleAttribute[]) {
  const groups = new Map<string, { attributeCode: string; attributeName: string; rows: StaleAttribute[] }>();
  for (const row of rows) {
    const existing = groups.get(row.attributeCode);
    if (existing) existing.rows.push(row);
    else groups.set(row.attributeCode, { attributeCode: row.attributeCode, attributeName: row.attributeName, rows: [row] });
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || oldestAge(b.rows) - oldestAge(a.rows) || a.attributeName.localeCompare(b.attributeName));
}

function groupStaleByEntity(rows: StaleAttribute[]) {
  const groups = new Map<string, { entityId: string; entityCode: string; entityName: string; domainCode: string; rows: StaleAttribute[] }>();
  for (const row of rows) {
    const existing = groups.get(row.entityId);
    if (existing) existing.rows.push(row);
    else groups.set(row.entityId, { entityId: row.entityId, entityCode: row.entityCode, entityName: row.entityName, domainCode: row.domainCode, rows: [row] });
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || oldestAge(b.rows) - oldestAge(a.rows) || a.entityName.localeCompare(b.entityName));
}

function StaleTable({
  rows,
  asOf,
  figures,
  limit,
  showEntity,
  showAttribute,
  entityHref: recordHref,
  onMore,
  onConfirmed,
}: {
  rows: StaleAttribute[];
  asOf: string;
  figures: DqFigures;
  limit: number;
  showEntity?: boolean;
  showAttribute?: boolean;
  entityHref?: string;
  onMore: () => void;
  onConfirmed: () => void;
}) {
  const values = useAttributeText(rows);
  const oneAttribute = showAttribute ? undefined : rows[0]?.attributeCode;
  const columns = useMemo<ColDef[]>(() => {
    const defs: ColDef[] = [];
    if (showEntity) {
      defs.push({
        colId: 'entity',
        headerName: 'Entity',
        flex: 1.3,
        minWidth: 180,
        valueGetter: (params) => params.data?.entityName || '',
        cellRenderer: (params: any) => (
          <div>
            <><Link href={entityHref(params.data.domainCode, params.data.entityId)}>{params.data.entityName}</Link><RecordWithin id={params.data.entityId} name={params.data.entityName} inline /></>
          </div>
        ),
      });
    }
    if (showAttribute) {
      defs.push({
        colId: 'attribute',
        headerName: 'Attribute',
        flex: 1.2,
        minWidth: 160,
        valueGetter: (params) => params.data?.attributeName || '',
        cellRenderer: (params: any) => <div>{params.data.attributeName}</div>,
      });
    }
    const bound = (params: any) => cell(staleBind(params.data, asOf), params.value);
    defs.push(
      { field: 'sourceName', headerName: 'Source', minWidth: 140, flex: 1, cellRenderer: bound },
      {
        ...storedValueColumn(values, (data: StaleAttribute) => data, oneAttribute),
        colId: 'value',
        headerName: 'Value',
        minWidth: 200,
        flex: 1.6,
        cellRenderer: (params: any) => <Value bind={staleBind(params.data, asOf)} value={params.data.value}>{params.value}</Value>,
      },
      {
        colId: 'received',
        headerName: 'Last received',
        minWidth: 170,
        valueGetter: (params) => formatReceipt(params.data?.receivedAt),
        cellRenderer: bound,
      },
      {
        colId: 'age',
        headerName: 'Age',
        width: 110,
        minWidth: 96,
        cellStyle: { color: 'var(--ink-3)' },
        valueGetter: (params) => (params.data ? `${params.data.ageDays}d ago` : ''),
        cellRenderer: (params: any) => <Derived name="Age" how={figures.staleAge(params.data)}>{params.value}</Derived>,
        comparator: (_left, _right, nodeA, nodeB) => (nodeA?.data?.ageDays ?? 0) - (nodeB?.data?.ageDays ?? 0),
      },
      {
        colId: 'confirm',
        headerName: '',
        width: 150,
        sortable: false,
        filter: false,
        cellRenderer: (params: any) => <MarkReceivedButton entityId={params.data.entityId} attributeCode={params.data.attributeCode} onDone={onConfirmed} />,
      },
    );
    return defs;
    // figures is rebuilt on every draw; the columns only change with what it was read from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asOf, onConfirmed, showAttribute, showEntity, oneAttribute, values.version]);
  return (
    <div className="dq-detail dq-stale">
      {recordHref && <div><Link href={recordHref}>Open entity</Link></div>}
      <AppGrid
        rows={rows.slice(0, limit)}
        columns={columns}
        getRowId={(row) => `${row.entityId}-${row.attributeCode}`}
        {...gridHeight(Math.min(rows.length, limit))}
        suppressContextMenu
        layoutKey={values.version}
        emptyMessage="No stale values."
      />
      {rows.length > limit && (
        <button type="button" className="dq-more" onClick={onMore}>
          Show more ({rows.length - limit} remaining)
        </button>
      )}
    </div>
  );
}

function MarkReceivedButton({ entityId, attributeCode, onDone }: { entityId: string; attributeCode: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mark = async () => {
    setBusy(true);
    setError(null);
    const result = await graphqlMutation<{ confirmAttributeReceipt: { success: boolean; errors: Array<{ message: string }> } }>(
      `mutation ConfirmAttributeReceipt($entityId: ID!, $attributeCode: String!) {
        confirmAttributeReceipt(entityId: $entityId, attributeCode: $attributeCode) {
          success
          errors { message }
        }
      }`,
      { entityId, attributeCode },
    );
    const message = result.error?.message || result.data?.confirmAttributeReceipt?.errors?.[0]?.message;
    setBusy(false);
    if (message || !result.data?.confirmAttributeReceipt?.success) {
      setError(message || 'The receipt was not updated.');
      return;
    }
    onDone();
  };
  return (
    <div>
      <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy} onClick={mark}>
        {busy ? 'Saving…' : 'Mark received'}
      </button>
      {error && <div className="dq-sub">{error}</div>}
    </div>
  );
}

function DirectionArrow({ direction, label }: { direction: 'up' | 'down' | 'flat' | 'wait'; label: string }) {
  const turn = direction === 'down' ? 180 : direction === 'flat' ? 90 : 0;
  return (
    <span className={`dq-arrow ${direction}`} title={label} aria-label={label}>
      {direction === 'wait' ? (
        <span className="dq-arrow-wait">…</span>
      ) : (
        <svg viewBox="0 0 24 24" style={{ transform: `rotate(${turn}deg)` }} aria-hidden="true">
          <path d="M12 19V5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M6 11l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

function DirectionMark({
  up,
  down,
  pending,
  upLabel,
  downLabel,
}: {
  up: number;
  down: number;
  pending: boolean;
  upLabel: string;
  downLabel: string;
}) {
  if (pending) return <DirectionArrow direction="wait" label="Comparing the prior date" />;
  if (up > down) return <DirectionArrow direction="up" label={`${up.toLocaleString()} ${upLabel}, ${down.toLocaleString()} ${downLabel}`} />;
  if (down > up) return <DirectionArrow direction="down" label={`${down.toLocaleString()} ${downLabel}, ${up.toLocaleString()} ${upLabel}`} />;
  return <DirectionArrow direction="flat" label={up || down ? `${up.toLocaleString()} ${upLabel}, ${down.toLocaleString()} ${downLabel}` : 'No change since the prior date'} />;
}

function ValueDirection({ changes }: { changes: Array<{ previousValue: string | null; currentValue: string | null }> }) {
  const moved = valueMovement(changes);
  return <DirectionArrow direction={moved.direction} label={moved.label} />;
}

function ShiftTables({
  attribute,
  ruleName,
  figures,
  resolved,
  introduced,
  fromDate,
  toDate,
  limit,
  onMore,
}: {
  /** The attribute the values belong to. Null for a rule that reads more than one. */
  attribute: { code: string; name: string } | null;
  ruleName?: string;
  figures: DqFigures;
  resolved: MeasureShift[];
  introduced: MeasureShift[];
  fromDate: string;
  toDate: string;
  limit: number;
  onMore: () => void;
}) {
  const rows = [
    ...resolved.map((row) => ({ ...row, kind: 'Resolved' as const })),
    ...introduced.map((row) => ({ ...row, kind: 'Introduced' as const })),
  ];
  const code = attribute?.code ?? '';
  const values = useAttributeText(rows.slice(0, limit).flatMap((row) => changedValues(code, row)));
  if (rows.length === 0) return null;
  const shiftColumn = (colId: string, date: string, read: (data: MeasureShift) => string | null): ColDef => ({
    ...storedValueColumn(values, (data: MeasureShift) => ({ attributeCode: code, value: read(data) }), code),
    colId,
    headerName: formatDay(date),
    cellRenderer: (params: any) => (attribute
      ? <Value bind={valueBind(params.data, attribute.code, attribute.name, date)} value={read(params.data)}>{params.value}</Value>
      : <Derived name="Value" how={figures.actualValue(ruleName || 'Rule', params.value, null)}>{params.value}</Derived>),
  });
  return (
    <div>
      <div className="dq-section-title">Since {formatDay(fromDate)}</div>
      <AppGrid
        rows={rows.slice(0, limit)}
        columns={[
          {
            field: 'kind',
            headerName: 'Movement',
            width: 140,
            cellStyle: (params) => ({ color: params.value === 'Resolved' ? 'var(--green)' : 'var(--amber)' }),
            cellRenderer: (params: any) => (
              <Derived name="Movement" how={figures.stated(`${params.data.entityName}: ${params.value}`, params.value, params.value === 'Resolved' ? `A gap or failure on ${formatDay(fromDate)} that is gone on ${formatDay(toDate)}.` : `Present or passing on ${formatDay(fromDate)} and not on ${formatDay(toDate)}.`)}>{params.value}</Derived>
            ),
          },
          {
            colId: 'entity',
            headerName: 'Entity',
            flex: 1.3,
            minWidth: 180,
            valueGetter: (params) => params.data?.entityName || '',
            cellRenderer: (params: any) => (
              <div>
                <Link href={entityHref(params.data.domainCode, params.data.id)}>{params.data.entityName}</Link>
                <RecordWithin id={params.data.id} name={params.data.entityName} inline />
              </div>
            ),
          },
          shiftColumn('from', fromDate, (data) => data.previousValue),
          shiftColumn('to', toDate, (data) => data.currentValue),
        ]}
        getRowId={(row) => `${row.kind}-${row.id}`}
        layoutKey={values.version}
        {...gridHeight(Math.min(rows.length, limit))}
        suppressContextMenu
        autoRowHeight
        emptyMessage="No movement."
      />
      {rows.length > limit && (
        <button type="button" className="dq-more" onClick={onMore}>
          Show more ({rows.length - limit} remaining)
        </button>
      )}
    </div>
  );
}

function handoffStatusLabel(match: OverrideMatch) {
  if (match.ready) return 'Ready';
  if (!match.prioritySourceCode) return 'No source';
  return 'Differs';
}

function handoffStatusClass(match: OverrideMatch) {
  if (match.ready) return 'dq-status-ready';
  if (!match.prioritySourceCode) return 'dq-status-quiet';
  return 'dq-status-differs';
}

function ExceptionScopeRadios({
  name,
  value,
  onChange,
  gated,
}: {
  name: string;
  value: RowScope;
  onChange: (next: RowScope) => void;
  /** Offer Gated: the gating rules and the source values they hold. Quality only. */
  gated?: boolean;
}) {
  return (
    <div className="dq-seg" role="radiogroup" aria-label="Rows shown" data-name={name}>
      <button type="button" role="radio" aria-checked={value === 'exceptions'} className={value === 'exceptions' ? 'active' : ''} onClick={() => onChange('exceptions')}>Exceptions</button>
      <button type="button" role="radio" aria-checked={value === 'suggested'} className={value === 'suggested' ? 'active' : ''} onClick={() => onChange('suggested')} title="Only rows with a reviewer suggestion waiting for a person">Suggested</button>
      <button type="button" role="radio" aria-checked={value === 'all'} className={value === 'all' ? 'active' : ''} onClick={() => onChange('all')}>All</button>
      {gated && <button type="button" role="radio" aria-checked={value === 'gated'} className={value === 'gated' ? 'active' : ''} onClick={() => onChange('gated')} title="Gating rules and the source values they held out of the golden record">Gated</button>}
    </div>
  );
}

function HandoffScopeToggle({
  value,
  onChange,
}: {
  value: 'ready' | 'all';
  onChange: (next: 'ready' | 'all') => void;
}) {
  return (
    <div className="dq-seg" role="group" aria-label="Overrides shown">
      <button type="button" className={value === 'ready' ? 'active' : ''} onClick={() => onChange('ready')}>Ready for handoff</button>
      <button type="button" className={value === 'all' ? 'active' : ''} onClick={() => onChange('all')}>All overrides</button>
    </div>
  );
}

function HandoffMatch({
  match,
  statusHow,
  open,
  asOf,
  showStatus,
  onToggle,
  onDone,
}: {
  match: OverrideMatch;
  statusHow: () => Derivation;
  open: boolean;
  asOf: string;
  showStatus: boolean;
  onToggle: () => void;
  onDone: () => void;
}) {
  const bind = valueBind(match, match.attributeCode, match.attributeName, asOf);
  return (
    <div className="dq-line">
      <div
        className={`dq-open dq-hand dq-hand-row ${showStatus ? 'dq-hand-all' : ''}`}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onToggle();
          }
        }}
      >
        <span>{open ? '▾' : '▸'}</span>
        {showStatus && <Derived name="Status" className={handoffStatusClass(match)} how={statusHow}>{handoffStatusLabel(match)}</Derived>}
        <span className="dq-name">
          <Link href={entityHref(match.domainCode, match.id)} onClick={(event) => event.stopPropagation()}>{match.entityName}</Link>
          <RecordWithin id={match.id} name={match.entityName} />
        </span>
        <span className="dq-name">
          {match.attributeName}
          {match.overrideReason && <span className="dq-sub"><Value bind={bind} value={match.overrideValue}>{match.overrideReason}</Value></span>}
        </span>
        <span>
          <Value bind={bind}>{match.prioritySourceName || 'No other source'}</Value>
        </span>
        <span className="dq-value"><Value bind={bind} value={showStatus ? match.overrideValue : match.priorityValue}><StoredValueText attributeCode={match.attributeCode} value={showStatus ? match.overrideValue : match.priorityValue} /></Value></span>
        {showStatus && <span className="dq-value"><Value bind={bind} value={match.priorityValue}><StoredValueText attributeCode={match.attributeCode} value={match.priorityValue} /></Value></span>}
        <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          {match.ready && (
            <ClearOverrideButton
              entityId={match.id}
              attributeCode={match.attributeCode}
              asOf={asOf}
              onDone={onDone}
            />
          )}
        </span>
      </div>
      {open && (
        <div className="dq-detail">
          <HandoffSources
            record={match}
            attributeName={match.attributeName}
            attributeCode={match.attributeCode}
            asOf={asOf}
            prioritySourceCode={match.prioritySourceCode}
          />
        </div>
      )}
    </div>
  );
}

interface LineageSource {
  source: string;
  sourceName: string;
  value: string | null;
  precedenceRank: number;
  validFrom: string;
  validTo: string;
  confidenceScore: number | null;
}

function HandoffSources({
  record,
  attributeName,
  attributeCode,
  asOf,
  prioritySourceCode,
}: {
  record: EntityRef;
  attributeName: string;
  attributeCode: string;
  asOf: string;
  prioritySourceCode: string | null;
}) {
  const entityId = record.id;
  const [rows, setRows] = useState<LineageSource[] | null>(null);
  const [rule, setRule] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError(null);
    graphqlQuery<{
      fieldLineage: Array<{
        attributeCode: string;
        resolutionRule: string | null;
        competingValues: LineageSource[];
      }>;
    }>(FIELD_LINEAGE_QUERY, { entityId, asOfDate: asOf, knowledgeDate: null }, 'network-only')
      .then(({ data, error: queryError }) => {
        if (cancelled) return;
        if (queryError || !data?.fieldLineage) {
          setError(queryError?.message || 'Could not load source values.');
          setRows([]);
          return;
        }
        const field = data.fieldLineage.find((item) => item.attributeCode === attributeCode);
        const sources = [...(field?.competingValues || [])].sort((a, b) => a.precedenceRank - b.precedenceRank);
        setRule(field?.resolutionRule || null);
        setRows(sources);
      });
    return () => { cancelled = true; };
  }, [entityId, attributeCode, asOf]);

  if (error) return <div className="dq-empty">{error}</div>;
  if (!rows) return <div className="dq-empty">Loading source values…</div>;
  if (rows.length === 0) return <div className="dq-empty">No source values are stored for this attribute.</div>;

  const bind = valueBind(record, attributeCode, attributeName, asOf);
  const bound = (content: ReactNode, value?: string | null) => <Value bind={bind} value={value}>{content}</Value>;

  return (
    <div className="sa-drilldown">
      {rule && <p className="dq-sub">{bound(rule)}</p>}
      <div className="sa-drill-table dq-source-table">
        <div className="sa-drill-thead">
          <div className="sa-drill-th" />
          <div className="sa-drill-th">Source</div>
          <div className="sa-drill-th">Value</div>
          <div className="sa-drill-th">Precedence</div>
          <div className="sa-drill-th">Valid from</div>
          <div className="sa-drill-th">Status</div>
        </div>
        {rows.map((row, index) => {
          const manual = row.source.toUpperCase() === 'MANUAL';
          const priority = prioritySourceCode != null && row.source.toUpperCase() === prioritySourceCode.toUpperCase();
          const hasValue = row.value != null && row.value !== '';
          return (
            <div key={`${row.source}-${index}`} className={`sa-drill-trow ${manual ? 'winner' : 'eligible'}`}>
              <div className="sa-drill-td sa-drill-row-num">{bound(index + 1)}</div>
              <div className="sa-drill-td">{bound(row.sourceName || row.source)}</div>
              <div className="sa-drill-td sa-drill-value">{bound(<StoredValueText attributeCode={attributeCode} value={row.value} />, row.value)}</div>
              <div className="sa-drill-td">{bound(row.precedenceRank)}</div>
              <div className="sa-drill-td">{bound(row.validFrom || '—')}</div>
              <div className="sa-drill-td sa-drill-status">
                {manual && bound(<span className="sa-status-badge winner">Override</span>)}
                {priority && bound(<span className="sa-status-badge eligible">Priority source</span>)}
                {!manual && !priority && hasValue && bound(<span className="sa-status-badge no-data">Other source</span>)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ClearOverrideButton({
  entityId,
  attributeCode,
  asOf,
  onDone,
}: {
  entityId: string;
  attributeCode: string;
  asOf: string;
  onDone: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function clear() {
    setBusy(true);
    setError(null);
    const { data, error: mutationError } = await graphqlMutation<{ clearManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(
      CLEAR_MANUAL_OVERRIDE_MUTATION,
      { input: { entityId, attributeCode, asOf } }
    );
    const result = data?.clearManualOverride;
    if (mutationError || !result?.success) {
      setError(mutationError?.message || result?.errors?.[0]?.message || 'Could not clear the override.');
      setBusy(false);
      return;
    }
    setBusy(false);
    setConfirming(false);
    onDone();
  }

  return (
    <span className="dq-resolve dq-clear">
      {confirming ? (
        <>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={clear}>{busy ? 'Clearing…' : 'Confirm clear'}</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setConfirming(true)}>Clear override</button>
      )}
      {error && <span className="dq-sub" style={{ color: 'var(--red)' }}>{error}</span>}
    </span>
  );
}

function severityRank(severity: string) {
  const order = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  const index = order.indexOf(severity.toUpperCase());
  return index === -1 ? order.length : index;
}

function isCritical(severity: string) {
  const key = severity.toUpperCase();
  return key === 'CRITICAL' || key === 'HIGH';
}

function ExceptionBoard({ entity, figures, asOf, onDone }: { entity: QualityEntity; figures: DqFigures; asOf: string; onDone: () => void }) {
  const [tab, setTab] = useState<'open' | 'resolved' | 'all'>('open');
  const openRules = [...entity.failingRules].sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.ruleName.localeCompare(b.ruleName));
  const resolvedRules = entity.acceptedRules ?? [];
  const criticalRules = openRules.filter((rule) => isCritical(rule.severity));
  const warningRules = openRules.filter((rule) => !isCritical(rule.severity));
  const critical = criticalRules.length;
  const warning = warningRules.length;
  const count = (title: string, formula: string, rules: Array<{ ruleName: string; severity: string }>) => () => figures.listed(
    `${entity.entityName}: ${title}`, rules.length.toLocaleString(), formula, rules,
    (rule) => ({ label: rule.ruleName, value: rule.severity, how: figures.ruleSeverity(rule) }),
  );
  const rows = tab === 'resolved' ? [] : openRules;
  const resolved = tab === 'open' ? [] : resolvedRules;

  return (
    <div className="ex-card">
      <div className="ex-head">
        <div>
          <div className="ex-title">{entity.entityName}</div>
        </div>
        <div className="ex-pills">
          <Derived name="Critical" className="ex-pill critical" how={count('critical', 'Rules this record fails with a severity of critical or high.', criticalRules)}>{critical} critical</Derived>
          <Derived name="Warning" className="ex-pill warning" how={count('warning', 'Rules this record fails with any other severity.', warningRules)}>{warning} warning</Derived>
          <Derived name="Resolved" className="ex-pill resolved" how={count('resolved', 'Failures a person waived or marked as not an issue.', resolvedRules)}>{resolvedRules.length} resolved</Derived>
        </div>
      </div>
      <div className="ex-tabs">
        <div className="dq-seg" role="group" aria-label="Exception status">
          <button type="button" className={tab === 'open' ? 'active' : ''} onClick={() => setTab('open')}>Needs action</button>
          <button type="button" className={tab === 'resolved' ? 'active' : ''} onClick={() => setTab('resolved')}>Resolved</button>
          <button type="button" className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>All</button>
        </div>
        <span className="dq-sub">Sorted by severity</span>
      </div>
      <div className="ex-grid ex-grid-head">
        <div>Rule</div>
        <div>Actual</div>
        <div>Corrected value</div>
      </div>
      {rows.length === 0 && resolved.length === 0 && (
        <div className="dq-empty">{tab === 'resolved' ? 'Nothing has been waived or marked as not an issue.' : 'Nothing needs action.'}</div>
      )}
      {rows.map((rule) => (
        <ExceptionRow
          key={rule.ruleId}
          record={entity}
          ruleId={rule.ruleId}
          ruleName={rule.ruleName}
          severity={rule.severity}
          severityHow={figures.ruleSeverity(rule)}
          attributeCode={rule.attributeCode}
          attributeName={rule.attributeName}
          actualHow={figures.actualValue(rule.ruleName, displayValue(rule.actualValue), rule.message)}
          actualValue={rule.actualValue}
          asOf={asOf}
          onDone={onDone}
        />
      ))}
      {resolved.map((rule) => (
        <div className="ex-grid ex-row" key={rule.ruleId}>
          <div>
            <Derived name="Severity" how={figures.ruleSeverity(rule)}><span className={`sev-dot ${isCritical(rule.severity) ? 'sev-high' : 'sev-med'}`} /></Derived>
            <span className="ex-rule">{rule.ruleName}</span>
          </div>
          <div>
            <Disposition record={entity.entityName} rule={rule.ruleName} status={rule.status} notes={rule.notes} />
            <DispositionNote record={entity.entityName} rule={rule.ruleName} notes={rule.notes} />
          </div>
          <div>
            <button type="button" className="btn btn-sm dq-cta" onClick={() => reopenRule(entity.id, rule.ruleId, asOf, onDone)}>Reopen</button>
          </div>
        </div>
      ))}
      <div className="ex-foot">Edits stay in the row until you save. Waive and Not an issue ask for a short reason and are kept with the exception.</div>
    </div>
  );
}

/** A rule that reads more than one attribute has no single source for its box. */
function MaybeBoundInput({ bind, children }: { bind: AttrBind | null; children: ReactNode }) {
  return bind ? <BoundInput bind={bind}>{children}</BoundInput> : <span className="dq-input">{children}</span>;
}

async function reopenRule(entityId: string, ruleId: string, asOf: string, onDone: () => void) {
  await graphqlMutation(
    `mutation RecordDQDisposition($input: RecordDQDispositionInput!) {
      recordDQDisposition(input: $input) { success errors { message } }
    }`,
    { input: { ruleId, entityId, status: 'OPEN', resolutionNotes: 'Reopened from the exception grid.', asOf } }
  );
  onDone();
}

function ExceptionRow({ record, ruleId, ruleName, severity, severityHow, attributeCode, attributeName, actualValue, actualHow, asOf, href, onDone }: {
  record: { id: string; entityName: string; domainCode: string };
  ruleId: string;
  ruleName: string;
  severity: string;
  severityHow: () => Derivation;
  attributeCode: string | null;
  attributeName: string | null;
  actualValue: string | null;
  /** Explains the actual value when no single attribute holds it. */
  actualHow: () => Derivation;
  asOf: string;
  href?: string;
  onDone: () => void;
}) {
  const { index: suggestions } = useSuggestions();
  const [value, setValue] = useState('');
  const [prompt, setPrompt] = useState<'WAIVED' | 'FALSE_POSITIVE' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const entityId = record.id;
  const bind = attributeCode ? valueBind(record, attributeCode, attributeName || attributeCode, asOf) : null;

  const save = async () => {
    if (!attributeCode || !value.trim()) {
      setMessage('Enter a corrected value.');
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await graphqlMutation<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(
      `mutation CorrectQualityValue($input: ManualOverrideInput!) {
        submitManualOverride(input: $input) { success errors { message } }
      }`,
      {
        input: {
          entityId,
          attributeCode,
          value: value.trim(),
          validFrom: asOf,
          overrideReason: 'Corrected from the data quality review',
        },
      }
    );
    const error = result.error?.message || result.data?.submitManualOverride?.errors?.[0]?.message;
    setBusy(false);
    if (error || !result.data?.submitManualOverride?.success) {
      setMessage(error || 'The correction was not saved.');
      return;
    }
    onDone();
  };

  const confirm = async () => {
    if (!prompt) return;
    if (!note.trim()) {
      setMessage('Add a short reason.');
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await graphqlMutation<{ recordDQDisposition: { success: boolean; errors: Array<{ message: string }> } }>(
      `mutation RecordDQDisposition($input: RecordDQDispositionInput!) {
        recordDQDisposition(input: $input) { success errors { message } }
      }`,
      { input: { ruleId, entityId, status: prompt, resolutionNotes: note.trim(), asOf } }
    );
    const error = result.error?.message || result.data?.recordDQDisposition?.errors?.[0]?.message;
    setBusy(false);
    if (error || !result.data?.recordDQDisposition?.success) {
      setMessage(error || 'That decision was not saved.');
      return;
    }
    onDone();
  };

  return (
    <div className="ex-grid ex-row">
      <div>
        <Derived name="Severity" how={severityHow}><span className={`sev-dot ${isCritical(severity) ? 'sev-high' : 'sev-med'}`} /></Derived>
        {href ? <Link href={href} className="ex-rule">{ruleName}</Link> : <span className="ex-rule">{ruleName}</span>}
      </div>
      <div className="ex-actual">
        {bind
          ? <Value bind={bind} value={actualValue}><StoredValueText attributeCode={attributeCode} value={actualValue} /></Value>
          : <Derived name="Actual value" how={actualHow}>{displayValue(actualValue)}</Derived>}
      </div>
      <div className="ex-edit">
        {prompt ? (
          <>
            <input
              className="text-input"
              value={note}
              placeholder={prompt === 'WAIVED' ? 'Why waive this?' : 'Why is this not an issue?'}
              onChange={(event) => setNote(event.target.value)}
              aria-label="Reason"
            />
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy} onClick={confirm}>Confirm</button>
            <button type="button" className="btn btn-sm dq-cta" disabled={busy} onClick={() => { setPrompt(null); setMessage(null); }}>Cancel</button>
          </>
        ) : (
          <>
            <MaybeBoundInput bind={bind}>
              <AttributeValueInput
                attributeCode={attributeCode}
                className="text-input"
                value={value}
                placeholder="Enter a corrected value"
                onChange={setValue}
                ariaLabel={`Corrected value for ${ruleName}`}
              />
            </MaybeBoundInput>
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn btn-sm dq-cta" disabled={busy} onClick={() => { setPrompt('WAIVED'); setMessage(null); }}>Waive</button>
            <button type="button" className="btn btn-sm dq-cta" disabled={busy} onClick={() => { setPrompt('FALSE_POSITIVE'); setMessage(null); }}>Not an issue</button>
          </>
        )}
        {message && <div className="dq-sub">{message}</div>}
      </div>
      <SuggestionLines items={attributeCode ? fixesFor(suggestions, record.id, attributeCode) : []} />
    </div>
  );
}

function AvailabilityDetail({ figures, attributeCode, attributeName, domainCode, entityId, mine, fromDate, toDate, knownAt, refreshToken, limit, onMore, onDone }: {
  figures: DqFigures;
  attributeCode: string;
  attributeName: string;
  domainCode: string | null;
  entityId?: string;
  mine: boolean;
  fromDate: string;
  toDate: string;
  knownAt: string | null;
  refreshToken: number;
  limit: number;
  onMore: () => void;
  onDone: () => void;
}) {
  const { index: suggestions } = useSuggestions();
  const [detail, setDetail] = useState<AvailabilityDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    graphqlQuery<{ dqAvailabilityDetail: AvailabilityDetailData }>(
      DQ_AVAILABILITY_DETAIL_QUERY,
      { attributeCode, domainCode: domainCode || null, fromDate, toDate, knowledgeDate: knownAt, entityId: entityId || null, mine },
      'network-only',
      controller.signal,
    ).then((result) => {
      if (result.aborted || controller.signal.aborted) return;
      if (result.error || !result.data?.dqAvailabilityDetail) {
        setError(qualityError(result.error?.message, 'Could not load the entities for this attribute.'));
        return;
      }
      setDetail(result.data.dqAvailabilityDetail);
    });
    return () => controller.abort();
  }, [attributeCode, domainCode, entityId, mine, fromDate, toDate, knownAt, refreshToken]);

  if (error) return <div className="dq-detail"><div className="dq-error">{error}</div></div>;
  if (!detail) return <div className="dq-detail"><div className="dq-empty">Loading entities…</div></div>;
  return (
    <div className="dq-detail">
      {detail.missingEntities.length === 0 ? (
        <div className="dq-empty">Every entity that requires this attribute has a value.</div>
      ) : (
        <EntityTable
          figures={figures}
          rows={detail.missingEntities}
          limit={limit}
          attributeCode={attributeCode}
          attributeName={attributeName}
          asOf={toDate}
          onDone={onDone}
          onMore={onMore}
        />
      )}
      <ShiftTables
        attribute={{ code: attributeCode, name: attributeName }}
        figures={figures}
        resolved={detail.resolvedEntities}
        introduced={detail.introducedEntities}
        fromDate={fromDate}
        toDate={toDate}
        limit={limit}
        onMore={onMore}
      />
    </div>
  );
}

function EntityTable({ figures, rows, limit, attributeCode, attributeName, asOf, onDone, onMore }: {
  figures: DqFigures;
  rows: EntityRef[];
  limit: number;
  attributeCode: string;
  attributeName: string;
  asOf: string;
  onDone: () => void;
  onMore: () => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkValue, setBulkValue] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const matching = needle ? rows.filter((entity) => entity.entityName.toLowerCase().includes(needle)) : rows;
  const { index: suggestions } = useSuggestions();
  // Records with a reviewer suggestion come first, under the kind of change it
  // proposes, so a kind can be selected and approved at once.
  const byId = new Map(matching.map((entity) => [entity.id, entity]));
  const types = suggestionTypes(matching.flatMap((entity) => fixesFor(suggestions, entity.id, attributeCode)));
  const plain = matching.filter((entity) => fixesFor(suggestions, entity.id, attributeCode).length === 0);
  let budget = limit;
  const sections = types.map((type) => {
    const records = [...new Set(type.items.map((item) => item.entityId))].map((id) => (id ? byId.get(id) : undefined)).filter((entity): entity is EntityRef => Boolean(entity));
    const rowsShown = records.slice(0, Math.max(0, budget));
    budget -= rowsShown.length;
    return { type, records, rowsShown };
  });
  const plainShown = plain.slice(0, Math.max(0, budget));
  const listed = sections.reduce((sum, section) => sum + section.records.length, 0) + plain.length;
  const shownCount = sections.reduce((sum, section) => sum + section.rowsShown.length, 0) + plainShown.length;
  const selectMany = (ids: string[], on: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const selectedMatching = matching.filter((entity) => selected.has(entity.id));
  const allSelected = matching.length > 0 && selectedMatching.length === matching.length;
  const blankList = (title: string, records: EntityRef[], formula: string) => () => figures.listed(
    title, records.length.toLocaleString(), formula, records,
    (record) => ({ label: record.entityName, sub: 'Required and blank', value: 'Blank', bind: valueBind(record, attributeCode, attributeName, asOf) }),
  );

  const toggleOne = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((current) => {
      const next = new Set(current);
      for (const entity of matching) {
        if (allSelected) next.delete(entity.id);
        else next.add(entity.id);
      }
      return next;
    });
  };

  const saveSelected = async () => {
    const value = bulkValue.trim();
    if (!value) {
      setBulkMessage('Choose a value to apply.');
      return;
    }
    const targets = selectedMatching;
    if (targets.length === 0) return;
    setBulkBusy(true);
    setBulkMessage(null);
    const outcomes = await Promise.all(targets.map(async (entity) => {
      const result = await graphqlMutation<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(
        `mutation CorrectQualityValue($input: ManualOverrideInput!) {
          submitManualOverride(input: $input) { success errors { message } }
        }`,
        {
          input: {
            entityId: entity.id,
            attributeCode,
            value,
            validFrom: asOf,
            overrideReason: 'Corrected from the data quality review',
          },
        }
      );
      const error = result.error?.message || result.data?.submitManualOverride?.errors?.[0]?.message;
      return { id: entity.id, ok: !error && Boolean(result.data?.submitManualOverride?.success), error };
    }));
    setBulkBusy(false);
    const failed = outcomes.filter((outcome) => !outcome.ok);
    setSelected(new Set(failed.map((outcome) => outcome.id)));
    if (failed.length > 0) {
      setBulkMessage(`${outcomes.length - failed.length} saved, ${failed.length} failed: ${failed[0].error || 'not saved'}`);
    } else {
      setBulkValue('');
    }
    onDone();
  };

  const renderRow = (entity: EntityRef, items: readonly Suggestion[], why?: string | null, underHeading = false) => (
    <div className={`dq-fix-row ${underHeading && onlyChoices(items, why) ? 'has-choice' : ''}`} key={entity.id}>
      <input type="checkbox" checked={selected.has(entity.id)} onChange={() => toggleOne(entity.id)} aria-label={`Select ${entity.entityName}`} />
      <span className="dq-fix-name">
        <Link href={entityHref(entity.domainCode, entity.id)}>{entity.entityName}</Link>
        <span className="dq-sub"><Value bind={valueBind(entity, attributeCode, attributeName, asOf)}>Required and blank</Value></span>
      </span>
      <ResolveForm
        record={entity}
        attributeCode={attributeCode}
        attributeName={attributeName}
        actualValue=""
        asOf={asOf}
        onDone={onDone}
      />
      <SuggestionLines items={items} why={why} underHeading={underHeading} />
    </div>
  );

  return (
    <>
      <div className="dq-bulk">
        <input
          className="text-input"
          placeholder={`Search ${rows.length.toLocaleString()} entities`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search entities"
        />
        <label className="dq-bulk-all">
          <input type="checkbox" checked={allSelected} onChange={toggleAll} disabled={matching.length === 0} />
          <span>Select all{needle ? ' matching' : ''} (<Derived name="Records without a value" how={blankList(`${attributeName}: records without a value`, matching, 'Records that require this attribute and have no value.')}>{matching.length.toLocaleString()}</Derived>)</span>
        </label>
        {selectedMatching.length > 0 && (
          <div className="dq-bulk-apply">
            <Derived name="Value for the selected records" className="dq-input" how={blankList(`${attributeName}: selected records`, selectedMatching, 'The value entered here is saved as a correction on each selected record.')}>
              <AttributeValueInput
                attributeCode={attributeCode}
                className="select"
                value={bulkValue}
                onChange={setBulkValue}
                ariaLabel={`Set ${attributeName} for selected`}
              />
            </Derived>
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={bulkBusy || !bulkValue.trim()} onClick={saveSelected}>
              {bulkBusy ? 'Saving…' : `Save ${selectedMatching.length.toLocaleString()} correction${selectedMatching.length === 1 ? '' : 's'}`}
            </button>
          </div>
        )}
        {bulkMessage && <span className="dq-sub">{bulkMessage}</span>}
      </div>
      {matching.length === 0 && <div className="dq-empty">No entities match that search.</div>}
      {shownCount > 0 && (
        <div className="dq-fix-row dq-fix-head" aria-hidden="true">
          <span />
          <span>Entity</span>
          <span>{attributeName}</span>
        </div>
      )}
      {sections.map(({ type, records, rowsShown }) => rowsShown.length > 0 && (
        <div className="dqs-type" key={type.key}>
          <SuggestionTypeHead type={type} selected={selected} onSelect={selectMany} />
          {rowsShown.map((entity) => renderRow(entity, type.items.filter((item) => item.entityId === entity.id), type.why, true))}
          {records.length > rowsShown.length && <div className="dq-sub dqs-type-more">{(records.length - rowsShown.length).toLocaleString()} more under this suggestion; Select all covers them too.</div>}
        </div>
      ))}
      {plainShown.length > 0 && (
        <div className="dqs-type">
          {sections.length > 0 && (
            <div className="dqs-type-head is-plain">
              <div className="dqs-text">
                <strong>No suggestion</strong>{' · '}
                <Derived name="Records without a suggestion" how={blankList(`${attributeName}: records without a suggestion`, plain, 'Records that require this attribute, have no value, and have no open reviewer suggestion.')}>
                  {plain.length.toLocaleString()} record{plain.length === 1 ? '' : 's'}
                </Derived>
              </div>
            </div>
          )}
          {plainShown.map((entity) => renderRow(entity, []))}
        </div>
      )}
      {listed > shownCount && (
        <button type="button" className="dq-more" onClick={onMore}>Show more ({listed - shownCount} remaining)</button>
      )}
    </>
  );
}

function ResolveForm({ record, ruleId, attributeCode, attributeName, actualValue, asOf, reopenOnly, onDone }: {
  record: { id: string; entityName: string; domainCode: string };
  ruleId?: string;
  attributeCode: string | null;
  attributeName: string | null;
  actualValue: string | null;
  asOf: string;
  reopenOnly?: boolean;
  onDone: () => void;
}) {
  const [value, setValue] = useState(actualValue || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const entityId = record.id;

  const correct = async () => {
    if (!attributeCode) return;
    setBusy('save');
    setMessage(null);
    const result = await graphqlMutation<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(
      `mutation CorrectQualityValue($input: ManualOverrideInput!) {
        submitManualOverride(input: $input) { success errors { message } }
      }`,
      {
        input: {
          entityId,
          attributeCode,
          value,
          validFrom: asOf,
          overrideReason: 'Corrected from the data quality review',
        },
      }
    );
    const error = result.error?.message || result.data?.submitManualOverride?.errors?.[0]?.message;
    setBusy(null);
    if (error || !result.data?.submitManualOverride?.success) {
      setMessage(error || 'The correction was not saved.');
      return;
    }
    onDone();
  };

  const dispose = async (status: 'WAIVED' | 'FALSE_POSITIVE' | 'OPEN') => {
    if (!ruleId) return;
    if (status !== 'OPEN' && !note.trim()) {
      setMessage('Add a short note so the next person knows why this was accepted.');
      return;
    }
    setBusy(status);
    setMessage(null);
    const result = await graphqlMutation<{ recordDQDisposition: { success: boolean; errors: Array<{ message: string }> } }>(
      `mutation RecordDQDisposition($input: RecordDQDispositionInput!) {
        recordDQDisposition(input: $input) { success errors { message } }
      }`,
      { input: { ruleId, entityId, status, resolutionNotes: note.trim() || null, asOf } }
    );
    const error = result.error?.message || result.data?.recordDQDisposition?.errors?.[0]?.message;
    setBusy(null);
    if (error || !result.data?.recordDQDisposition?.success) {
      setMessage(error || 'That decision was not saved.');
      return;
    }
    onDone();
  };

  if (reopenOnly) {
    return (
      <div className="dq-resolve">
        <button type="button" className="btn btn-sm dq-cta" disabled={busy !== null} onClick={() => dispose('OPEN')}>Reopen</button>
        {message && <span className="dq-sub">{message}</span>}
      </div>
    );
  }

  return (
    <div className="dq-resolve">
      {attributeCode && (
        <label>
          <BoundInput bind={valueBind(record, attributeCode, attributeName || attributeCode, asOf)}>
            <AttributeValueInput
              attributeCode={attributeCode}
              className="select"
              value={value}
              onChange={setValue}
              ariaLabel={`Corrected ${attributeName || attributeCode}`}
            />
          </BoundInput>
        </label>
      )}
      <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy !== null || !attributeCode} onClick={correct}>
        {busy === 'save' ? 'Saving…' : 'Save correction'}
      </button>
      {ruleId && (
        <>
          <label>
            Note
            <input className="text-input" value={note} placeholder="Why this is acceptable" onChange={(event) => setNote(event.target.value)} />
          </label>
          <button type="button" className="btn btn-sm dq-cta" disabled={busy !== null} onClick={() => dispose('WAIVED')}>Waive</button>
          <button type="button" className="btn btn-sm dq-cta" disabled={busy !== null} onClick={() => dispose('FALSE_POSITIVE')}>Not an issue</button>
        </>
      )}
      {message && <span className="dq-sub">{message}</span>}
    </div>
  );
}

function directionColumn(figures: DqFigures, attributeOf: (data: any) => { attributeCode: string; attributeName: string; record: EntityRef | QualityEntity }): ColDef {
  return {
    colId: 'direction',
    headerName: '',
    width: 90,
    sortable: false,
    filter: false,
    cellRenderer: (params: any) => (
      <Derived name="Direction" how={figures.movement(`${attributeOf(params.data).record.entityName}: ${attributeOf(params.data).attributeName}`, [{ ...attributeOf(params.data), change: params.data }])}>
        <ValueDirection changes={[params.data]} />
      </Derived>
    ),
  };
}

/** The earlier and later value of one attribute, each opening its sources on its own date. */
function changeColumns(fromDate: string, toDate: string, attributeOf: (data: any) => { attributeCode: string; attributeName: string; record: EntityRef | QualityEntity }, values: AttributeText, oneAttribute?: string): ColDef[] {
  const column = (colId: string, date: string, read: (data: any) => string | null): ColDef => ({
    ...storedValueColumn(values, (data: any) => ({ attributeCode: attributeOf(data).attributeCode, value: read(data) }), oneAttribute),
    colId,
    headerName: formatDay(date),
    cellRenderer: (params: any) => {
      const attribute = attributeOf(params.data);
      return <Value bind={valueBind(attribute.record, attribute.attributeCode, attribute.attributeName, date)} value={read(params.data)}>{params.value}</Value>;
    },
  });
  return [
    column('from', fromDate, (data) => data.previousValue),
    column('to', toDate, (data) => data.currentValue),
  ];
}

function trajectoryChangeColumns(fromDate: string, toDate: string, attribute: { attributeCode: string; attributeName: string }, figures: DqFigures, values: AttributeText): ColDef[] {
  const attributeOf = (data: any) => ({ attributeCode: attribute.attributeCode, attributeName: attribute.attributeName, record: data as EntityRef });
  return [
    {
      colId: 'entity',
      headerName: 'Entity',
      flex: 1.3,
      minWidth: 180,
      cellRenderer: (params: any) => (
        <div>
          <Link href={entityHref(params.data.domainCode, params.data.id)}>{params.data.entityName}</Link>
          <RecordWithin id={params.data.id} name={params.data.entityName} inline />
        </div>
      ),
    },
    ...changeColumns(fromDate, toDate, attributeOf, values, attribute.attributeCode),
    directionColumn(figures, attributeOf),
  ];
}

function entityChangeColumns(fromDate: string, toDate: string, entity: QualityEntity, figures: DqFigures, values: AttributeText): ColDef[] {
  const attributeOf = (data: any) => ({ attributeCode: data.attributeCode as string, attributeName: data.attributeName as string, record: entity });
  return [
    { field: 'attributeName', headerName: 'Attribute', flex: 1, minWidth: 160 },
    ...changeColumns(fromDate, toDate, attributeOf, values),
    directionColumn(figures, attributeOf),
  ];
}

/** How many reviewer suggestions wait under a pillar, below its counts so the counts line up across the cards. Nothing when none do. */
function PillarSuggestions({ items, what, noun }: { items: readonly Suggestion[]; what: string; noun?: MarkNoun }) {
  const open = undecided(items);
  if (open.length === 0) return null;
  return (
    <div className="pillar-sug">
      <SuggestionMark items={items} title={`Reviewer suggestions for ${what}`} noun={noun} />
    </div>
  );
}
