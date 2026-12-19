/**
 * Strengthening an agreement, as the Negotiation tab and the assistant read it: what to change
 * (improvementPlan, from the rubric), the clauses that earned the better tier elsewhere (the
 * client's own analyzed deals and the clause library), and the language drafted so far.
 * See docs/DOCUMENT_ANALYSIS.md, "Strengthening an agreement".
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  improvementPlan, rankPrecedents, referenceEbitda, roleLabel, scoreDocument, tierRank, tierWith,
  type DraftRequest, type FieldMap, type FieldValue, type ImprovementPlan, type PrecedentCandidate, type RankedPrecedent, type Tier,
} from './document-analysis';
import { documentAnalysis, knowledgeMoment, readAnalysisRows, type AnalysisDates, type DocumentAnalysisView } from './document-analysis-store';
import type { RunQuery } from './run-as-caller';

type Row = Record<string, any>;

export interface ClauseDraft {
  id: string;
  criterion: string;
  targetTier: Tier;
  status: string;
  proposedText: string | null;
  explanation: string | null;
  verification: { tierReached: Tier; reaches: boolean; scoreBefore: number; scoreAfter: number; riskAfter: number; fields: Array<{ field: string; status: string; value: unknown; note: string | null }> } | null;
  model: string | null;
  message: string | null;
  requestedAt: string;
  recordedAt: string | null;
  precedents: Array<{ id: string; kind: string; title: string; source: string; sourceUrl: string | null; tier: Tier; documentId: string | null; charStart: number | null }>;
}

export interface ImprovementsView {
  documentId: string;
  title: string;
  basis: string;
  problems: string[];
  plan: ImprovementPlan | null;
  /** By criterion code: the best reference points for the tier its recommendations reach. */
  precedents: Record<string, RankedPrecedent[]>;
  /** By criterion code: the agreement's own words for it now. */
  ownClauses: Record<string, Array<{ quote: string; page: number | null; section: string | null; documentId: string; charStart: number | null }>>;
  drafts: ClauseDraft[];
  /** How many of the client's deals and library clauses were looked through. */
  searched: { deals: number; library: number };
}

async function rpc<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

function mapDraft(row: Row): ClauseDraft {
  return {
    id: row.id, criterion: row.criterion_code, targetTier: row.target_tier, status: row.status,
    proposedText: row.proposed_text ?? null, explanation: row.explanation ?? null, verification: row.verification ?? null,
    model: row.model ?? null, message: row.message ?? null, requestedAt: row.requested_at, recordedAt: row.recorded_at ?? null,
    precedents: (Array.isArray(row.precedents) ? row.precedents : []).map((item: Row) => ({
      id: item.id, kind: item.kind, title: item.title, source: item.source, sourceUrl: item.sourceUrl ?? null, tier: item.tier,
      documentId: item.documentId ?? null, charStart: item.charStart ?? null,
    })),
  };
}

function ownClausesOf(view: DocumentAnalysisView, fieldCodes: string[]) {
  const out: ImprovementsView['ownClauses'][string] = [];
  for (const code of fieldCodes) {
    const read = view.fields[code];
    for (const citation of read?.citations ?? []) {
      if (!citation.quote || out.some((item) => item.quote === citation.quote)) continue;
      out.push({
        quote: citation.quote, page: citation.page, section: citation.section,
        documentId: read && 'documentId' in read ? read.documentId : view.document.id,
        charStart: citation.charStart,
      });
    }
  }
  return out.slice(0, 4);
}

const pick = (fields: FieldMap, codes: string[]): Record<string, FieldValue> =>
  Object.fromEntries(codes.filter((code) => fields[code]?.status === 'FOUND').map((code) => [code, fields[code].value]));

export async function documentImprovements(supabase: SupabaseClient, run: RunQuery | null, documentId: string, dates: AnalysisDates): Promise<ImprovementsView | null> {
  const view = await documentAnalysis(supabase, run, documentId, dates);
  if (!view) return null;
  const drafts = ((await rpc<Row[] | null>(supabase, 'document_clause_drafts', { p_document_id: documentId, p_knowledge: knowledgeMoment(dates.knowledgeDate) })) || []).map(mapDraft);
  const base: ImprovementsView = {
    documentId, title: view.document.title, basis: view.basis.label, problems: view.problems,
    plan: null, precedents: {}, ownClauses: {}, drafts, searched: { deals: 0, library: 0 },
  };
  const { framework, playbook, scorecard, ebitda } = view;
  if (!framework || !playbook || !scorecard || !ebitda) return base;

  const plan = improvementPlan({ framework, playbook, fields: view.fields, ebitda, scorecard });
  base.plan = plan;
  const wanted = new Map<string, Tier>();
  for (const recommendation of plan.recommendations) {
    const was = wanted.get(recommendation.criterion);
    if (!was || tierRank(recommendation.toTier) < tierRank(was)) wanted.set(recommendation.criterion, recommendation.toTier);
  }
  // Every criterion short of Strong gets its reference points, even where no field change reaches it.
  for (const criterion of scorecard.criteria) if (criterion.tier !== 'STRONG' && !wanted.has(criterion.code)) wanted.set(criterion.code, 'STRONG');
  if (wanted.size === 0) return base;

  // The client's other analyzed deals, each on its own reading, outside this document's family.
  const index = (await rpc<Row[] | null>(supabase, 'document_analysis_index', { p_type_id: null, p_knowledge: knowledgeMoment(dates.knowledgeDate) })) || [];
  const familyId = view.member?.familyId ?? null;
  const others = index
    .filter((row) => row.document_id !== documentId && (!familyId || row.member?.family_id !== familyId))
    .filter((row) => (row.member?.family_type_id ?? row.type_id) === (view.member?.familyTypeId ?? view.document.typeId))
    .slice(0, 200);
  const deals = await readAnalysisRows(supabase, others.map((row) => row.document_id), dates.knowledgeDate);
  const dealCards = deals.filter((row) => row.fields?.length).map((row) => {
    const fields: FieldMap = Object.fromEntries((row.fields ?? []).map((field) => [field.fieldCode, field]));
    return { row, fields, card: scoreDocument({ framework, playbook, fields, ebitda: referenceEbitda(framework, fields, null) }) };
  });
  const library = ((await rpc<Row[] | null>(supabase, 'document_clause_library', { p_type_id: framework.typeId, p_criterion: null, p_knowledge: knowledgeMoment(dates.knowledgeDate) })) || []);
  base.searched = { deals: dealCards.length, library: library.length };

  for (const [code, target] of wanted) {
    const criterion = framework.definition.criteria.find((item) => item.code === code)!;
    const own = ownClausesOf(view, criterion.fields);
    base.ownClauses[code] = own;
    const candidates: PrecedentCandidate[] = [];
    for (const deal of dealCards) {
      const scored = deal.card.criteria.find((item) => item.code === code);
      if (!scored || tierRank(scored.tier) < tierRank(target)) continue;
      const cited = criterion.fields.map((field) => deal.fields[field]).find((read) => read?.citations?.length);
      const citation = cited?.citations[0];
      if (!citation) continue;
      const overlay = pick(deal.fields, criterion.fields);
      candidates.push({
        kind: 'DEAL', id: deal.row.documentId, title: deal.row.title,
        source: [deal.row.member ? `${roleLabel(deal.row.member.role)} in ${deal.row.member.familyTitle}` : null, citation.section, citation.page ? `page ${citation.page}` : null].filter(Boolean).join(', ') || deal.row.title,
        sourceUrl: null, documentId: deal.row.documentId, charStart: citation.charStart, date: deal.row.documentDate,
        tier: scored.tier, tierLabel: scored.tierLabel, text: citation.quote, section: citation.section, page: citation.page, shared: false,
        sets: Object.keys(overlay).map((field) => `${framework.definition.fields.find((item) => item.code === field)?.label ?? field}`),
        tierHere: tierWith(framework, playbook, view.fields, ebitda, code, overlay), score: deal.card.score,
      });
    }
    for (const entry of library.filter((item) => item.criterion_code === code)) {
      const overlay = Object.fromEntries(Object.entries((entry.fields ?? {}) as Record<string, FieldValue>).filter(([field]) => criterion.fields.includes(field)));
      const tierLabel = criterion.tiers.find((tier) => tier.tier === entry.tier)?.label ?? entry.tier;
      candidates.push({
        kind: 'LIBRARY', id: entry.id, title: entry.title,
        source: [entry.source_name, entry.section].filter(Boolean).join(', ') || (entry.client_id ? 'Your model clause' : 'Public filing'),
        sourceUrl: entry.source_url ?? null, documentId: null, charStart: null, date: entry.source_date ?? null,
        tier: entry.tier, tierLabel, text: entry.text, section: entry.section ?? null, page: null, shared: !entry.client_id,
        sets: Object.keys(overlay).map((field) => framework.definition.fields.find((item) => item.code === field)?.label ?? field),
        tierHere: tierWith(framework, playbook, view.fields, ebitda, code, overlay), score: null,
      });
    }
    // Ranked for the lowest tier a recommendation reaches, and enough kept that every higher tier has its own.
    base.precedents[code] = rankPrecedents(candidates, target, own.map((item) => item.quote).join(' ') || null, { limit: 20 });
  }
  return base;
}

/**
 * Queues language for one criterion at one tier. Everything the model is given is worked out here
 * and kept with the draft: the changes, the agreement's clauses with the text around them, the
 * defined terms, the three best precedents, and the fields the draft is scored against.
 */
export async function queueClauseDraft(
  supabase: SupabaseClient, run: RunQuery | null, documentId: string, criterionCode: string, targetTier: Tier, dates: AnalysisDates,
): Promise<ClauseDraft> {
  const view = await documentAnalysis(supabase, run, documentId, dates);
  if (!view?.framework || !view.playbook || !view.scorecard || !view.ebitda) throw new Error('Analyze the document before drafting language for it.');
  const improvements = await documentImprovements(supabase, run, documentId, dates);
  const recommendation = improvements?.plan?.recommendations.find((item) => item.criterion === criterionCode && item.toTier === targetTier);
  const criterion = view.framework.definition.criteria.find((item) => item.code === criterionCode);
  if (!criterion) throw new Error('That criterion is not in the framework.');
  if (!recommendation) throw new Error(`No change to the fields brings ${criterion.label} to ${targetTier.toLowerCase()}, so there is nothing to draft toward.`);
  const target = criterion.tiers.find((tier) => tier.tier === targetTier);

  const own = improvements?.ownClauses[criterionCode] ?? [];
  const currentClauses = [];
  for (const clause of own.slice(0, 3)) {
    let context = clause.quote;
    if (clause.charStart !== null) {
      const text = await rpc<Row | null>(supabase, 'document_text', { p_id: clause.documentId, p_start: Math.max(0, clause.charStart - 700), p_end: clause.charStart + clause.quote.length + 700 });
      if (text?.text) context = String(text.text);
    }
    currentClauses.push({ quote: clause.quote, context, page: clause.page, section: clause.section });
  }
  const definitions = [...new Set(criterion.fields.flatMap((code) => view.fields[code]?.definitions ?? []))].slice(0, 12);
  const precedents = (improvements?.precedents[criterionCode] ?? [])
    .filter((item) => tierRank(item.tier) >= tierRank(targetTier))
    .slice(0, 3)
    .map((item) => ({ id: item.id, kind: item.kind, title: item.title, source: item.source, sourceUrl: item.sourceUrl, tier: item.tier, text: item.text, documentId: item.documentId, charStart: item.charStart }));

  const request: DraftRequest = {
    criterion: { code: criterion.code, label: criterion.label, pillar: criterion.pillar },
    targetTier,
    targetLabel: target?.label ?? targetTier,
    tiers: criterion.tiers.map((tier) => ({ tier: tier.tier, label: tier.label })),
    changes: recommendation.changes,
    currentClauses,
    definitions,
    precedents,
    fields: view.fields,
    ebitda: view.ebitda,
    scoreBefore: view.scorecard.score,
  };
  const row = await rpc<Row>(supabase, 'document_clause_draft_queue', { p_document_id: documentId, p_criterion: criterionCode, p_target_tier: targetTier, p_request: request });
  return mapDraft({ ...row, precedents });
}
