/**
 * What the document page's analysis tabs (Scorecard, Terms, Versions) and the Documents page's
 * Compare tab tell the assistant (docs/SURFACE_TABS.md). One builder for both readers: the pages
 * draw from the same views (lib/document-analysis-store.ts) and publish these; read_surface builds
 * them on the server for a record with an analyzed agreement linked to it. No React here.
 */
import { VARIANCE_WORDS, fieldWords, usdWords, type ComparisonMatrix } from './document-analysis';
import {
  documentAnalysis, documentComparison, knowledgeMoment, type AnalysisDates, type DocumentAnalysisView, type VersionDiffView,
} from './document-analysis-store';
import { documentImprovements, type ImprovementsView } from './document-improvement-store';
import type { SurfaceTab } from './fund-surface-tabs';
import type { RunQuery } from './run-as-caller';
import type { SupabaseClient } from '@supabase/supabase-js';

export type AnalysisTabKey = 'scorecard' | 'terms' | 'versions' | 'negotiation';

export const ANALYSIS_TAB_INFO: Record<AnalysisTabKey, Omit<SurfaceTab, 'data'>> = {
  scorecard: {
    label: 'Scorecard',
    purpose: 'How strong the agreement is for the lender: the 0 to 100 score from the framework\'s rubric, each pillar and criterion against the house playbook, the hard caps that apply, and day-one leakage in turns of EBITDA.',
    howToRead: 'score is after hard caps; rawScore before them. Each criterion earns its tier\'s share of its points (tierShares); ABSENT means nothing in the document settled it and it earns nothing. housePoints are what the playbook expects. netVariance is deal less house over every criterion (above zero beats the house); riskVariance adds only the shortfalls and is read against riskBand. materialDrift marks a criterion short of the house by at least the playbook\'s material shortfall share of its points. leakage.multiple is the free-and-clear debt, unrestricted subsidiary and day-one restricted payment capacity over EBITDA; ebitda.source says where EBITDA came from (FINANCIALS: the borrower\'s LTM; AGREEMENT: stated at closing; IMPLIED: from grower baskets). basis says whether the score is of this document alone or of the agreement in force once it took effect.',
  },
  terms: {
    label: 'Terms',
    purpose: 'What the agreement says, field by field in the framework\'s five domains, each with the document\'s own words, page and section it was read from.',
    howToRead: 'status FOUND: the document settles it; ABSENT: it has no such provision; NOT_ADDRESSED: an amendment that does not touch it; UNCLEAR: the words do not settle it. quote is the document\'s own words; verified means the quote was found word for word in the passage cited. from names the document a value comes from when an amendment set it. by PERSON means a reviewer corrected the reading. definitions are the defined terms the clause leans on, followed through their own definitions.',
  },
  versions: {
    label: 'Versions',
    purpose: 'The document\'s family (the agreement with its amendments, side letters and drafts), how the score moved across them and across each reading of this document, and what changed between two versions.',
    howToRead: 'Each drift point is either the agreement in force once a member took effect (STATE) or a draft or term sheet scored on its own. moved lists the criteria that changed points against the point before. inForce is the agreement at the As Of date: its base text and the amendments laid over it; pending are amendments effective after the As Of date; unread are members in force whose reading is not on file. A diff classes each field Exact match, Favorable variance, Minor deviation or Material drift: the rubric decides first; a figure the rubric does not score is material when it moved against the lender by at least its material change.',
  },
  negotiation: {
    label: 'Negotiation',
    purpose: 'What would strengthen the agreement for the lender: each change the rubric needs to lift a criterion, what it is worth on the whole score, the clauses that earned the better tier in other agreements, and language drafted for it.',
    howToRead: 'Recommendations are worked out from the rubric, not by a model: each lists the field changes that lift one criterion to a tier, with the score after them (after hard caps), capsLifted, and the downside variance after. They are ordered by points gained. toHouse is every change that brings a criterion up to the house made together. Precedents are reference points: DEAL is one of the client\'s own analyzed agreements, LIBRARY a model clause or a public filing (source and link given); tierHere is the tier the criterion would reach here with that clause\'s terms. Drafts are a model\'s language; reaches says whether the draft, read back and scored, reaches the tier asked for. Quote precedents and drafts as what they are, never as this agreement.',
  },
};


const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const round = (value: number | null | undefined, places = 2) => (value === null || value === undefined ? null : Math.round(value * 10 ** places) / 10 ** places);

/** The tabs before anything has loaded: label, purpose and how to read, no data. */
export function unloadedAnalysisTabs(): Record<AnalysisTabKey, SurfaceTab> {
  return {
    scorecard: { ...ANALYSIS_TAB_INFO.scorecard, data: null },
    terms: { ...ANALYSIS_TAB_INFO.terms, data: null },
    versions: { ...ANALYSIS_TAB_INFO.versions, data: null },
    negotiation: { ...ANALYSIS_TAB_INFO.negotiation, data: null },
  };
}

function readingWords(view: DocumentAnalysisView) {
  return {
    current: view.reading ? { readAt: view.reading.recordedAt, model: view.reading.model, frameworkVersion: view.reading.frameworkVersion, note: view.reading.message } : null,
    latest: view.latest ? { status: view.latest.status, requestedAt: view.latest.requestedAt, message: view.latest.message } : null,
  };
}

export function scorecardStory(view: DocumentAnalysisView) {
  const card = view.scorecard;
  if (!card) {
    return {
      document: view.document.title,
      reading: readingWords(view),
      problems: view.problems,
      note: view.problems.length ? 'The document cannot be scored until these are settled.' : 'The document has not been analyzed yet. Analyze on the Scorecard tab reads it.',
    };
  }
  return {
    document: view.document.title,
    basis: { kind: view.basis.kind, label: view.basis.label, builtFrom: view.basis.builtFrom.map((item) => item.title) },
    reading: readingWords(view),
    framework: view.framework ? `${view.framework.name} v${view.framework.version}` : null,
    playbook: view.playbook ? `${view.playbook.name} v${view.playbook.version}` : null,
    score: card.score,
    rawScore: card.rawScore,
    maxScore: card.maxScore,
    capsApplied: card.caps.map((cap) => ({ cap: cap.label, ceiling: cap.cap, binding: cap.binding })),
    houseScore: card.houseScore,
    netVariance: card.netVariance,
    riskVariance: card.riskVariance,
    riskBand: card.riskBand?.label ?? null,
    materialDrifts: card.criteria.filter((criterion) => criterion.materialDrift).map((criterion) => `${criterion.label}: ${criterion.tierLabel} (${criterion.points} of ${criterion.maxPoints}; house ${criterion.housePoints})`),
    leakage: {
      multiple: round(card.leakage.multiple),
      band: card.leakage.band?.label ?? null,
      totalUsd: card.leakage.totalUsd,
      unlimited: card.leakage.unlimited,
      incomplete: card.leakage.incomplete,
      lines: card.leakage.lines.map((line) => ({ line: line.label, capacity: line.unlimited ? 'unlimited' : line.unknown ? 'not sized' : usdWords(line.capacityUsd), how: line.how })),
      ebitda: { value: card.leakage.ebitda.value, source: card.leakage.ebitda.source, detail: card.leakage.ebitda.detail },
    },
    pillars: card.pillars.map((pillar) => ({ pillar: pillar.label, points: pillar.points, of: pillar.maxPoints, house: pillar.housePoints })),
    criteria: card.criteria.map((criterion) => ({
      criterion: criterion.label,
      pillar: criterion.pillar,
      tier: criterion.tier,
      tierLabel: criterion.tierLabel,
      points: criterion.points,
      of: criterion.maxPoints,
      houseTier: criterion.houseTier,
      housePoints: criterion.housePoints,
      variance: criterion.variance,
      materialDrift: criterion.materialDrift,
      why: criterion.reasons.slice(0, 4),
    })),
    fieldsFound: `${card.fieldsFound} of ${card.fieldsTotal}`,
  };
}

export function termsStory(view: DocumentAnalysisView) {
  const framework = view.framework;
  if (!framework || Object.keys(view.fields).length === 0) {
    return { document: view.document.title, domains: [], note: 'Nothing has been read from this document yet.' };
  }
  return {
    document: view.document.title,
    basis: view.basis.label,
    domains: framework.definition.domains.map((domain) => ({
      domain: domain.label,
      fields: framework.definition.fields.filter((field) => field.domain === domain.code).map((field) => {
        const read = view.fields[field.code];
        const citation = read?.citations?.[0];
        return {
          field: field.label,
          value: fieldWords(read, field),
          status: read?.status ?? 'NOT_READ',
          ...(read && 'documentId' in read && read.documentId !== view.document.id ? { from: read.documentTitle } : {}),
          ...(read?.source === 'PERSON' ? { by: 'PERSON' } : {}),
          ...(read?.note ? { note: clip(read.note, 300) } : {}),
          ...(citation ? { quote: clip(citation.quote, 400), page: citation.page, section: citation.section, verified: citation.verified } : {}),
          ...(read?.definitions?.length ? { definitions: read.definitions.slice(0, 4) } : {}),
        };
      }),
    })),
  };
}

export function versionsStory(view: DocumentAnalysisView, diff: VersionDiffView | null = null) {
  return {
    document: view.document.title,
    family: view.family ? {
      title: view.family.title,
      members: view.family.members.map((member) => ({
        title: member.title, role: member.roleLabel, label: member.label, effectiveDate: member.effectiveDate, read: member.read, readingStatus: member.readingStatus,
      })),
      inForce: view.family.inForce,
      drift: view.family.drift.map((point) => ({
        version: point.label, kind: point.kind, date: point.date, score: point.score, rawScore: point.rawScore, scoreDelta: point.scoreDelta,
        riskVariance: point.riskVariance, leakageMultiple: round(point.leakageMultiple), capsBinding: point.capsBinding,
        moved: point.moved.map((move) => `${move.label}: ${move.from} to ${move.to} (${move.delta > 0 ? '+' : ''}${move.delta})`),
      })),
    } : { note: 'This document is not in a family. Add it to one to track its amendments and drafts.' },
    readings: view.runs.map((point) => ({ reading: point.label, score: point.score, scoreDelta: point.scoreDelta, moved: point.moved.map((move) => `${move.label}: ${move.from} to ${move.to}`) })),
    diff: diff ? {
      before: `${diff.before.title} (${diff.before.basis})`,
      after: `${diff.after.title} (${diff.after.basis})`,
      score: { before: diff.comparison.scoreBefore, after: diff.comparison.scoreAfter, delta: diff.comparison.scoreDelta },
      riskVariance: { before: diff.comparison.riskBefore, after: diff.comparison.riskAfter },
      counts: Object.fromEntries(Object.entries(diff.comparison.counts).map(([key, count]) => [VARIANCE_WORDS[key as keyof typeof VARIANCE_WORDS], count])),
      changes: diff.comparison.fields.filter((field) => field.class !== 'EXACT_MATCH').slice(0, 60).map((field) => ({
        field: field.label, class: VARIANCE_WORDS[field.class], before: field.before, after: field.after, why: field.why,
      })),
    } : null,
  };
}

export function negotiationStory(improvements: ImprovementsView | null) {
  if (!improvements) return { note: 'The document has not been analyzed yet.' };
  const plan = improvements.plan;
  if (!plan) return { document: improvements.title, problems: improvements.problems, note: 'Nothing to recommend until the document is analyzed and scored.' };
  return {
    document: improvements.title,
    basis: improvements.basis,
    scoreNow: plan.scoreBefore,
    toHouse: plan.toHouse,
    recommendations: plan.recommendations.slice(0, 30).map((item) => ({
      criterion: item.criterionLabel,
      from: item.fromTier,
      to: item.toTier,
      toLabel: item.toTierLabel,
      reachesHouse: item.reachesHouse,
      changes: item.changes.map((change) => `${change.label}: ${change.fromText} to ${change.toText}`),
      scoreAfter: item.scoreAfter,
      scoreGain: item.scoreGain,
      riskAfter: item.riskAfter,
      capsLifted: item.capsLifted,
      driftCleared: item.driftCleared,
    })),
    unreachable: plan.unreachable.map((item) => `${item.label} to ${item.toTier.toLowerCase()}`),
    precedents: Object.fromEntries(Object.entries(improvements.precedents).filter(([, list]) => list.length).map(([code, list]) => [
      code,
      list.slice(0, 3).map((item) => ({ kind: item.kind, title: item.title, source: item.source, url: item.sourceUrl, tier: item.tier, tierHere: item.tierHere, why: item.why, text: clip(item.text, 500) })),
    ])),
    drafts: improvements.drafts.slice(0, 10).map((draft) => ({
      criterion: draft.criterion, target: draft.targetTier, status: draft.status,
      reaches: draft.verification?.reaches ?? null, tierReached: draft.verification?.tierReached ?? null, scoreAfter: draft.verification?.scoreAfter ?? null,
      text: draft.proposedText ? clip(draft.proposedText, 800) : null, explanation: draft.explanation, message: draft.message,
    })),
    searched: improvements.searched,
  };
}

/**
 * Every analysis tab. Negotiation has its own load (documentImprovements): undefined until it is
 * opened and has loaded, so it publishes no data before then.
 */
export function analysisTabs(view: DocumentAnalysisView | null, diff: VersionDiffView | null = null, improvements?: ImprovementsView | null): Record<AnalysisTabKey, SurfaceTab> {
  const negotiation = { ...ANALYSIS_TAB_INFO.negotiation, data: improvements === undefined ? null : negotiationStory(improvements) };
  if (!view) return { ...unloadedAnalysisTabs(), negotiation };
  return {
    scorecard: { ...ANALYSIS_TAB_INFO.scorecard, data: scorecardStory(view) },
    terms: { ...ANALYSIS_TAB_INFO.terms, data: termsStory(view) },
    versions: { ...ANALYSIS_TAB_INFO.versions, data: versionsStory(view, diff) },
    negotiation,
  };
}

// ---------------------------------------------------------------------------
// The Documents page's Compare tab
// ---------------------------------------------------------------------------

export const COMPARE_TAB_INFO: Omit<SurfaceTab, 'data'> = {
  label: 'Compare',
  purpose: 'Analyzed agreements side by side: each deal\'s score, variance and leakage, then every criterion and field across the deals, with where each deal departs from the house.',
  howToRead: 'A deal in a family is shown as its agreement in force at the As Of date. Criterion rows give each deal\'s tier and points; materialDrifts counts deals short of the house by a material share. Field rows give each deal\'s value in words; spread is the lowest, middle and highest stated figure; distinct is how many different values the row holds. Rows that differ across deals come first.',
};

export function compareStory(result: { matrix: ComparisonMatrix | null; problems: string[]; leftOut: string[] } | null) {
  if (!result) return { note: 'No documents chosen yet.' };
  const { matrix } = result;
  if (!matrix) return { problems: result.problems, leftOut: result.leftOut };
  const differing = matrix.rows.filter((row) => row.distinct > 1);
  return {
    deals: matrix.columns.map((column) => ({
      deal: column.title, basis: column.basis, score: column.score, rawScore: column.rawScore, house: column.houseScore,
      riskVariance: column.riskVariance, riskBand: column.riskBand, netVariance: column.netVariance,
      leakageMultiple: round(column.leakageMultiple), leakageBand: column.leakageBand, materialDrifts: column.materialDrifts, capsBinding: column.capsBinding,
    })),
    rowsThatDiffer: differing.length,
    rows: [...differing, ...matrix.rows.filter((row) => row.distinct <= 1)].slice(0, 90).map((row) => ({
      kind: row.kind,
      row: row.label,
      group: row.groupLabel,
      ...(row.houseText ? { house: row.houseText } : {}),
      values: Object.fromEntries(row.cells.map((cell, index) => [matrix.columns[index].title, cell.text])),
      ...(row.spread ? { spread: row.spread } : {}),
      ...(row.materialDrifts ? { materialDrifts: row.materialDrifts } : {}),
      distinct: row.distinct,
    })),
    leftOut: result.leftOut,
  };
}

// ---------------------------------------------------------------------------
// read_surface: a record's analyzed agreement
// ---------------------------------------------------------------------------

const LINKED = `query($entityId: ID) { documents(entityId: $entityId, first: 100) { id title documentDate createdAt } }`;

/** The newest analyzed document linked to the record, read as its page shows it. */
async function linkedAnalyses(supabase: SupabaseClient, run: RunQuery, entityId: string, dates: AnalysisDates): Promise<string[]> {
  const result = await run<{ documents: Array<{ id: string; documentDate: string | null; createdAt: string }> }>(LINKED, { entityId });
  const documents = result.data?.documents ?? [];
  if (documents.length === 0) return [];
  const { data } = await supabase.rpc('document_analysis_read', { p_document_ids: documents.map((document) => document.id), p_knowledge: knowledgeMoment(dates.knowledgeDate) });
  return ((data as Array<Record<string, any>> | null) ?? [])
    .filter((row) => row.extraction)
    .sort((a, b) => String(b.extraction.recorded_at).localeCompare(String(a.extraction.recorded_at)))
    .map((row) => row.document_id);
}

/** Negotiation is read only when it is asked for by name: it scores the client's other deals too. */
export async function readAnalysisTabs(
  supabase: SupabaseClient, run: RunQuery, entityId: string, dates: AnalysisDates, requested: ReadonlySet<string> | null = null,
): Promise<Record<string, SurfaceTab>> {
  const [documentId] = await linkedAnalyses(supabase, run, entityId, dates);
  if (!documentId) return unloadedAnalysisTabs();
  const improvements = requested?.has('negotiation') ? await documentImprovements(supabase, run, documentId, dates) : undefined;
  return analysisTabs(await documentAnalysis(supabase, run, documentId, dates), null, improvements);
}

export async function coversAnalysis(supabase: SupabaseClient, run: RunQuery, entityId: string): Promise<boolean> {
  return (await linkedAnalyses(supabase, run, entityId, {})).length > 0;
}

/** Every analyzed agreement linked to a record, side by side, for the Compare tab off its page. */
export async function readCompareTab(supabase: SupabaseClient, run: RunQuery, entityId: string, dates: AnalysisDates): Promise<SurfaceTab> {
  const ids = await linkedAnalyses(supabase, run, entityId, dates);
  return { ...COMPARE_TAB_INFO, data: ids.length ? compareStory(await documentComparison(supabase, run, ids, dates)) : { note: 'No analyzed document is linked to this record.' } };
}
