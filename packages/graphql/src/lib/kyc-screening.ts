/**
 * Screening of investors and their parties (docs/INVESTOR_KYC_AML.md 4.2, 5.3, 5.7, 5.8).
 *
 *   feed maps       each provider's own result put into one shape, which
 *                   public.kyc_record_screening records as a SCREENING_RESULT and its hits
 *   review plan     the open hits of the results a Screening alert review covers, each
 *                   compared field by field with our record (kyc.hit_comparison), with the
 *                   approvals the client's policy asks for
 *   decide          the one writer of a disposition, called by the review's Apply step
 *   hit review      what the drawer shows for one hit: the comparison and the open review
 *   queue           everything across the investors waiting on a compliance decision
 *
 * The provider maps are written from the providers' published descriptions and have not
 * been run against a live account: each says so (confirmed: false) until a sandbox result
 * has been read through it. Without a provider account, results come in through the
 * SANDBOX map, which takes the shape below as it is.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, loadEntitiesOfDomain } from './fund-surface';
import { labelled, readLabels } from './kyc';

/* ---------------------------------------------------------------- shapes */

export type ListType = 'SANCTIONS' | 'PEP' | 'ADVERSE_MEDIA' | 'ENFORCEMENT' | 'STATE_OWNED';

export interface ScreeningHitIn {
  matchedName: string;
  listType: ListType;
  listSource: string | null;
  /** 0 to 100. */
  score: number | null;
  matchedOn: string[];
  details: string | null;
  /** YYYY-MM-DD, or the year alone. */
  born: string | null;
  nationalities: string[];
  residence: string | null;
  otherNames: string[];
  programme: string | null;
}

export interface ScreeningIn {
  provider: string;
  providerRef: string | null;
  kind: 'INITIAL' | 'RESCREEN' | 'MONITORING';
  runAt: string | null;
  nameUsed: string | null;
  lists: ListType[];
  hits: ScreeningHitIn[];
}

type Json = Record<string, unknown>;

const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
};
const num = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace('%', ''));
  return Number.isFinite(n) ? n : null;
};
/** A date as YYYY-MM-DD, or a year alone; anything else is left out. */
export function bornOf(value: unknown): string | null {
  const text = str(value);
  if (!text) return null;
  const full = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (full) return `${full[1]}-${full[2]}-${full[3]}`;
  const year = text.match(/^(\d{4})$/) || text.match(/\b(1[89]\d{2}|20\d{2})\b/);
  return year ? year[1] : null;
}
const country = (value: unknown): string | null => {
  const text = str(value);
  return text && /^[A-Za-z]{2}$/.test(text) ? text.toUpperCase() : null;
};
const uniq = <T>(list: T[]): T[] => [...new Set(list)];

/** A provider's category, in its own words, as one of our list types. Unknown words are adverse media (the least severe list that still needs a decision). */
export function listTypeOf(words: unknown[]): ListType {
  const text = words.map((word) => String(word ?? '').toLowerCase()).join(' ');
  if (/sanction|\bsan\b|ofac|sdn|warning-list|embargo/.test(text)) return 'SANCTIONS';
  if (/\bpep\b|politically|\bprp\b|\brca\b/.test(text)) return 'PEP';
  if (/enforcement|regulatory|law enforcement|\bel\b|\brre\b/.test(text)) return 'ENFORCEMENT';
  if (/state.?owned|\bsoe\b|\bsoc\b/.test(text)) return 'STATE_OWNED';
  return 'ADVERSE_MEDIA';
}

const LIST_ORDER: ListType[] = ['SANCTIONS', 'PEP', 'ADVERSE_MEDIA', 'ENFORCEMENT', 'STATE_OWNED'];

/* ------------------------------------------------------------- feed maps */

export interface ScreeningFeedMap {
  provider: string;
  label: string;
  /** False until a real result from the provider has been read through the map. */
  confirmed: boolean;
  /** What the map reads, for the person setting up the connection. */
  reads: string;
  map: (payload: unknown, kind: ScreeningIn['kind']) => ScreeningIn;
}

const WORLD_CHECK_STRENGTH: Record<string, number> = { EXACT: 100, STRONG: 90, MEDIUM: 70, WEAK: 50 };

export const SCREENING_FEED_MAPS: Record<string, ScreeningFeedMap> = {
  SANDBOX: {
    provider: 'SANDBOX',
    label: 'Sandbox (our own shape)',
    confirmed: true,
    reads: 'The platform\'s own shape: { providerRef, runAt, nameUsed, lists[], hits[{ matchedName, listType, listSource, score, matchedOn[], details, born, nationalities[], residence, otherNames[], programme }] }.',
    map: (payload, kind) => {
      const p = obj(payload);
      return {
        provider: str(p.provider)?.toUpperCase() || 'SANDBOX',
        providerRef: str(p.providerRef),
        kind,
        runAt: str(p.runAt),
        nameUsed: str(p.nameUsed),
        lists: uniq(arr(p.lists).map((word) => listTypeOf([word]))),
        hits: arr(p.hits).map((raw) => {
          const h = obj(raw);
          return {
            matchedName: str(h.matchedName) || 'Unnamed match',
            listType: LIST_ORDER.includes(String(h.listType || '').toUpperCase() as ListType) ? (String(h.listType).toUpperCase() as ListType) : listTypeOf([h.listType]),
            listSource: str(h.listSource),
            score: num(h.score),
            matchedOn: arr(h.matchedOn).map(String),
            details: str(h.details),
            born: bornOf(h.born),
            nationalities: uniq(arr(h.nationalities).map(country).filter((c): c is string => !!c)),
            residence: country(h.residence),
            otherNames: arr(h.otherNames).map(String).filter(Boolean),
            programme: str(h.programme),
          };
        }),
      };
    },
  },
  WORLD_CHECK: {
    provider: 'WORLD_CHECK',
    label: 'LSEG World-Check One',
    confirmed: false,
    reads: 'A case\'s screening results: each result\'s matchedTerm, matchStrength (EXACT, STRONG, MEDIUM, WEAK), categories, events of type BIRTH, countryLinks (NATIONALITY, LOCATION), and the case\'s caseSystemId as the reference.',
    map: (payload, kind) => {
      const p = obj(payload);
      const results = Array.isArray(payload) ? payload : arr(p.results);
      return {
        provider: 'WORLD_CHECK',
        providerRef: str(p.caseSystemId) || str(p.caseId),
        kind,
        runAt: str(p.screenedAt) || str(p.modificationDate),
        nameUsed: str(p.name),
        lists: [],
        hits: results.map((raw) => {
          const r = obj(raw);
          const categories = arr(r.categories);
          const links = arr(r.countryLinks).map(obj);
          const birth = arr(r.events).map(obj).find((event) => String(event.type || '').toUpperCase() === 'BIRTH');
          return {
            matchedName: str(r.matchedTerm) || str(r.primaryName) || 'Unnamed match',
            listType: listTypeOf(categories),
            listSource: categories.map(String).join(', ') || null,
            score: WORLD_CHECK_STRENGTH[String(r.matchStrength || '').toUpperCase()] ?? null,
            matchedOn: uniq(['Name', ...arr(r.secondaryFieldResults).map((field) => str(obj(field).field)).filter((f): f is string => !!f)]),
            details: str(r.providerType) || str(r.referenceId),
            born: bornOf(birth?.fullDate ?? birth?.date),
            nationalities: uniq(links.filter((link) => String(link.type || '').toUpperCase() === 'NATIONALITY').map((link) => country(link.countryCode ?? obj(link.country).code)).filter((c): c is string => !!c)),
            residence: links.filter((link) => String(link.type || '').toUpperCase() === 'LOCATION').map((link) => country(link.countryCode ?? obj(link.country).code)).find(Boolean) || null,
            otherNames: arr(r.aliases).map((alias) => str(obj(alias).fullName) || str(alias)).filter((name): name is string => !!name),
            programme: str(r.referenceId),
          };
        }),
      };
    },
  },
  COMPLY_ADVANTAGE: {
    provider: 'COMPLY_ADVANTAGE',
    label: 'ComplyAdvantage',
    confirmed: false,
    reads: 'A search\'s content.data: its ref, created_at, search_term and hits, each hit\'s doc (name, aka, types, fields such as Date of Birth and Nationality, sources), match_types and score.',
    map: (payload, kind) => {
      const data = obj(obj(obj(payload).content).data);
      const source = Object.keys(data).length ? data : obj(payload);
      return {
        provider: 'COMPLY_ADVANTAGE',
        providerRef: str(source.ref) || str(source.id),
        kind,
        runAt: str(source.updated_at) || str(source.created_at),
        nameUsed: str(source.search_term),
        lists: uniq(arr(obj(source.filters).types).map((word) => listTypeOf([word]))),
        hits: arr(source.hits).map((raw) => {
          const hit = obj(raw);
          const doc = obj(hit.doc);
          const fields = arr(doc.fields).map(obj);
          const field = (name: RegExp) => fields.filter((f) => name.test(String(f.name || ''))).map((f) => f.value);
          return {
            matchedName: str(doc.name) || 'Unnamed match',
            listType: listTypeOf(arr(doc.types)),
            listSource: uniq(arr(doc.sources).map(String)).slice(0, 4).join(', ') || null,
            score: num(hit.score),
            matchedOn: arr(hit.match_types).map(String),
            details: arr(doc.types).map(String).join(', ') || null,
            born: bornOf(field(/date of birth/i)[0]),
            nationalities: uniq(field(/nationality|citizenship/i).map(country).filter((c): c is string => !!c)),
            residence: field(/country|residen/i).map(country).find(Boolean) || null,
            otherNames: arr(doc.aka).map((aka) => str(obj(aka).name)).filter((name): name is string => !!name),
            programme: str(field(/program|position|political position/i)[0]),
          };
        }),
      };
    },
  },
  DOW_JONES: {
    provider: 'DOW_JONES',
    label: 'Dow Jones Risk & Compliance',
    confirmed: false,
    reads: 'A name search\'s matches: each match\'s primary name, score, risk icons (SAN, PEP, AM, SOE and the rest), date of birth and countries by type.',
    map: (payload, kind) => {
      const p = obj(payload);
      const body = Object.keys(obj(p.body)).length ? obj(p.body) : p;
      return {
        provider: 'DOW_JONES',
        providerRef: str(body.search_id) || str(body.id),
        kind,
        runAt: str(body.searched_at),
        nameUsed: str(body.name),
        lists: [],
        hits: arr(body.matches).map((raw) => {
          const m = obj(raw);
          const countries = arr(m.countries).map(obj);
          return {
            matchedName: str(m.primary_name) || str(m.name) || 'Unnamed match',
            listType: listTypeOf(arr(m.risk_icons)),
            listSource: arr(m.risk_icons).map(String).join(', ') || null,
            score: num(m.score),
            matchedOn: arr(m.matched_on).map(String),
            details: str(m.description),
            born: bornOf(m.date_of_birth),
            nationalities: uniq(countries.filter((c) => /citizen|national/i.test(String(c.type || ''))).map((c) => country(c.code)).filter((c): c is string => !!c)),
            residence: countries.filter((c) => /resid/i.test(String(c.type || ''))).map((c) => country(c.code)).find(Boolean) || null,
            otherNames: arr(m.other_names).map(String).filter(Boolean),
            programme: str(m.sanctions_list) || str(m.title),
          };
        }),
      };
    },
  },
};

/** One provider result in our shape. The lists screened include each hit's list. */
export function normaliseScreening(provider: string, payload: unknown, kind: ScreeningIn['kind'] = 'INITIAL'): ScreeningIn {
  const feed = SCREENING_FEED_MAPS[String(provider || '').toUpperCase()];
  if (!feed) throw new Error(`No feed map for ${provider}. Maps: ${Object.keys(SCREENING_FEED_MAPS).join(', ')}.`);
  const out = feed.map(payload, kind);
  out.lists = LIST_ORDER.filter((list) => out.lists.includes(list) || out.hits.some((hit) => hit.listType === list));
  return out;
}

/* ------------------------------------------------------------- recording */

export { SCREENING_REVIEW_CODE as SCREENING_REVIEW_WORKFLOW_CODE } from './workflow-templates';
import { SCREENING_REVIEW_CODE as SCREENING_REVIEW_WORKFLOW_CODE } from './workflow-templates';

export interface RecordedScreening {
  resultId: string;
  already: boolean;
  hitIds: string[];
  /** The Screening alert review started for the hits, when the client has one published. */
  runId: string | null;
  note: string | null;
}

type Row = Record<string, unknown>;

/** The client's published Screening alert review, if it has one. */
export async function screeningReviewWorkflow(supabase: SupabaseClient, clientId: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await supabase.rpc('workflow_list', {});
  if (error) throw new Error(error.message);
  const row = ((data as Row[] | null) || []).find((one) => one.workflow_code === SCREENING_REVIEW_WORKFLOW_CODE && one.client_id === clientId);
  // Only a published workflow can be run.
  if (!row || !row.published_version) return null;
  return { id: String(row.id), name: String(row.workflow_name || row.name || '') };
}

/**
 * Records a provider's result for an investor or a party and, when it has hits and the client
 * has a Screening alert review, starts one for it (the feed trigger of 4.2).
 */
export async function recordScreening(
  supabase: SupabaseClient,
  args: { subjectId: string; caseId?: string | null; provider: string; payload: unknown; kind?: ScreeningIn['kind']; startReview?: boolean },
): Promise<RecordedScreening> {
  const [subject] = await loadEntities(supabase, [args.subjectId]);
  if (!subject) throw new Error('The record screened was not found.');
  const kindOf = subject.domain_code === 'KYC_PARTY' ? 'PARTY' : subject.domain_code === 'INVESTOR' ? 'INVESTOR' : null;
  if (!kindOf) throw new Error(`A screening is of an investor or a party, not a ${subject.domain_code || 'record of another type'}.`);
  const result = normaliseScreening(args.provider, args.payload, args.kind || 'INITIAL');
  const { data, error } = await supabase.rpc('kyc_record_screening', {
    p_result: { ...result, subjectId: subject.id, subjectKind: kindOf, subjectName: subject.entity_name, caseId: args.caseId || null },
  });
  if (error) throw new Error(error.message);
  const out = data as { resultId: string; already: boolean; hitIds: string[]; clientId?: string };
  let runId: string | null = null;
  let note: string | null = null;
  if (!out.already && out.hitIds.length && args.startReview !== false) {
    const clientId = out.clientId || subject.client_id || null;
    const workflow = clientId ? await screeningReviewWorkflow(supabase, clientId) : null;
    if (!workflow) {
      note = 'The client has no Screening alert review yet, so the hits wait on the Review queue until one is set up.';
    } else {
      const started = await supabase.rpc('workflow_run_start', { p_workflow_id: workflow.id, p_client_id: clientId, p_input: { resultIds: [out.resultId] }, p_version: null });
      if (started.error) note = `The hits are recorded; the review did not start: ${started.error.message}`;
      else runId = String(started.data);
    }
  }
  return { resultId: out.resultId, already: out.already, hitIds: out.hitIds, runId, note };
}

/* ----------------------------------------------------------- review plan */

export interface HitComparisonField { field: 'NAME' | 'BORN' | 'NATIONALITY' | 'RESIDENCE'; label: string; verdict: 'AGREES' | 'PARTLY' | 'DIFFERS' | 'UNKNOWN'; list: unknown }

export interface HitPlanRow {
  hitId: string;
  hit: string;
  resultId: string;
  subjectId: string;
  subject: string;
  subjectIsParty: boolean;
  investors: Array<{ id: string; name: string }>;
  matchedName: string | null;
  listType: string | null;
  listSource: string | null;
  score: number | null;
  matchedOn: string[];
  details: string | null;
  programme: string | null;
  disposition: string;
  fields: HitComparisonField[];
  agrees: number;
  differs: number;
  approvals: number;
}

export interface ScreeningPlan {
  asOf: string;
  hits: HitPlanRow[];
  /** The most any hit in the plan needs: the review step asks for this many approvals. */
  approvalsNeeded: number;
  decided: number;
}

const HIT_CODES = ['SCRHIT_MATCHED_NAME', 'SCRHIT_LIST_TYPE', 'SCRHIT_LIST_SOURCE', 'SCRHIT_SCORE', 'SCRHIT_MATCHED_ON', 'SCRHIT_DETAILS', 'SCRHIT_PROGRAMME', 'SCRHIT_DISPOSITION'];

async function hitValues(supabase: SupabaseClient, ids: string[], asOf: string, knowledge: string): Promise<Map<string, Map<string, string[]>>> {
  const out = new Map<string, Map<string, string[]>>();
  if (!ids.length) return out;
  const { data: defs, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', HIT_CODES);
  if (error) throw new Error(error.message);
  const codeOf = new Map((defs || []).map((row) => [String(row.id), String(row.attribute_code)]));
  const read = await supabase.schema('golden_master').rpc('winning_attribute_values_json', {
    p_entity_ids: ids, p_attribute_ids: [...codeOf.keys()], p_as_of: asOf, p_knowledge: knowledge, p_require_text: false,
  });
  if (read.error) throw new Error(read.error.message);
  for (const row of (Array.isArray(read.data) ? read.data : []) as Array<{ entity_id: string; attribute_id: string; golden_value: string | null; golden_value_numeric: number | null }>) {
    const code = codeOf.get(row.attribute_id);
    const value = row.golden_value ?? (row.golden_value_numeric == null ? null : String(row.golden_value_numeric));
    if (!code || value == null) continue;
    const record = out.get(row.entity_id) || new Map<string, string[]>();
    record.set(code, [...(record.get(code) || []), value]);
    out.set(row.entity_id, record);
  }
  return out;
}

/** The hits of the results given (or the hits given), compared, with what each needs. Open hits only unless asked. */
export async function screeningReviewPlan(
  supabase: SupabaseClient,
  args: { resultIds?: string[] | null; hitIds?: string[] | null; includeDecided?: boolean; asOf?: unknown; knowledge?: unknown },
): Promise<ScreeningPlan> {
  const asOf = asOfDate(args.asOf);
  const knowledge = knowledgeInstant(args.knowledge);
  let hitIds = [...new Set((args.hitIds || []).filter(Boolean))];
  const resultIds = [...new Set((args.resultIds || []).filter(Boolean))];
  if (resultIds.length) {
    const rels = await links(supabase, 'SCRHIT_RESULT', 'child_entity_id', resultIds, asOf, knowledge);
    hitIds = [...new Set([...hitIds, ...rels.map((rel) => rel.parent_entity_id)])];
  }
  if (!hitIds.length) return { asOf, hits: [], approvalsNeeded: 1, decided: 0 };
  const [cmp, values] = await Promise.all([
    supabase.rpc('kyc_hit_comparisons', { p_hit_ids: hitIds, p_as_of: asOf, p_knowledge: knowledge }),
    hitValues(supabase, hitIds, asOf, knowledge),
  ]);
  if (cmp.error) throw new Error(cmp.error.message);
  const rows = (Array.isArray(cmp.data) ? cmp.data : []) as Array<Row & { hitId: string; resultId: string; subjectId: string; subjectIsParty: boolean; investorIds: string[]; fields: HitComparisonField[]; agrees: number; differs: number; approvals: number }>;
  const names = new Map((await loadEntities(supabase, [...new Set([...hitIds, ...rows.flatMap((row) => [row.subjectId, ...(row.investorIds || [])])])].filter(Boolean)))
    .map((row) => [row.id, row.entity_name]));
  const all = rows.map((row): HitPlanRow => {
    const v = values.get(row.hitId) || new Map<string, string[]>();
    const first = (code: string) => v.get(code)?.[0] ?? null;
    return {
      hitId: row.hitId,
      hit: names.get(row.hitId) || 'Hit',
      resultId: row.resultId,
      subjectId: row.subjectId,
      subject: names.get(row.subjectId) || 'Unnamed',
      subjectIsParty: row.subjectIsParty,
      investors: (row.investorIds || []).map((id) => ({ id, name: names.get(id) || 'Investor' })),
      matchedName: first('SCRHIT_MATCHED_NAME'),
      listType: first('SCRHIT_LIST_TYPE'),
      listSource: first('SCRHIT_LIST_SOURCE'),
      score: first('SCRHIT_SCORE') == null ? null : Number(first('SCRHIT_SCORE')),
      matchedOn: v.get('SCRHIT_MATCHED_ON') || [],
      details: first('SCRHIT_DETAILS'),
      programme: first('SCRHIT_PROGRAMME'),
      disposition: first('SCRHIT_DISPOSITION') || 'OPEN',
      fields: row.fields,
      agrees: row.agrees,
      differs: row.differs,
      approvals: row.approvals,
    };
  });
  const open = (row: HitPlanRow) => row.disposition === 'OPEN' || row.disposition === 'ESCALATED';
  const hits = (args.includeDecided ? all : all.filter(open))
    .sort((a, b) => LIST_ORDER.indexOf(a.listType as ListType) - LIST_ORDER.indexOf(b.listType as ListType) || (b.score ?? 0) - (a.score ?? 0));
  return { asOf, hits, approvalsNeeded: Math.max(1, ...hits.map((row) => row.approvals)), decided: all.length - all.filter(open).length };
}

/* --------------------------------------------------------------- decide */

export const DISPOSITIONS = ['FALSE_POSITIVE', 'TRUE_MATCH', 'ESCALATED'] as const;

export async function decideHit(
  supabase: SupabaseClient,
  args: { hitId: string; disposition: string; reason: string; decidedBy?: string | null; decidedOn?: string | null },
): Promise<Row> {
  const disposition = String(args.disposition || '').toUpperCase();
  if (!(DISPOSITIONS as readonly string[]).includes(disposition)) throw new Error(`disposition is one of ${DISPOSITIONS.join(', ')}.`);
  if (!String(args.reason || '').trim()) throw new Error('Say why the hit is decided as it is.');
  const { data, error } = await supabase.rpc('kyc_decide_hit', {
    p_hit: args.hitId, p_disposition: disposition, p_reason: String(args.reason).trim(),
    p_decided_by: args.decidedBy || null, p_decided_on: (args.decidedOn || '').slice(0, 10) || asOfDate(null),
  });
  if (error) throw new Error(error.message);
  return data as Row;
}

/* ------------------------------------------------------------ hit review */

export interface HitReviewState {
  reviewId: string | null;
  runId: string | null;
  status: string | null;
  /** The change in the review that decides this hit, by its id in the proposal. */
  itemId: string | null;
  proposed: { disposition: string | null; reason: string | null; confidence: string | null } | null;
  approvalsRequired: number;
  approvals: Array<{ name: string | null; at: string | null }>;
  canReview: boolean;
  blocker: string | null;
}

export interface HitReview {
  plan: HitPlanRow | null;
  review: HitReviewState | null;
  /** The client has a Screening alert review set up. */
  workflowReady: boolean;
}

type ProposalItem = { id?: string; tool?: string; args?: Row; confidence?: string; rationale?: string; reason?: string };

/** What the drawer shows for one hit: the comparison, and the open review that decides it, if one is open. */
export async function hitReview(supabase: SupabaseClient, hitId: string, asOf?: unknown, knowledge?: unknown): Promise<HitReview> {
  const plan = await screeningReviewPlan(supabase, { hitIds: [hitId], includeDecided: true, asOf, knowledge });
  const row = plan.hits[0] || null;
  const [record] = await loadEntities(supabase, [hitId]);
  const workflow = record?.client_id ? await screeningReviewWorkflow(supabase, record.client_id) : null;
  let review: HitReviewState | null = null;
  if (workflow) {
    const list = await supabase.rpc('workflow_reviews_list', { p_status: 'OPEN', p_limit: 100, p_mine: false });
    if (list.error) throw new Error(list.error.message);
    // Open reviews of the client's Screening alert review, newest first; the one whose changes decide this hit.
    for (const candidate of ((list.data as Row[] | null) || []).filter((one) => !workflow.name || one.workflow_name === workflow.name)) {
      const full = await supabase.rpc('workflow_review_get', { p_review_id: candidate.id });
      if (full.error || !full.data) continue;
      const data = full.data as Row;
      const items = arr(obj(data.proposal).items) as ProposalItem[];
      const item = items.find((one) => one.tool === 'decide_screening_hit' && String(obj(one.args).hitId || '') === hitId);
      if (!item) continue;
      const a = obj(item.args);
      review = {
        reviewId: String(data.id),
        runId: str(data.run_id),
        status: str(data.status),
        itemId: str(item.id),
        proposed: { disposition: str(a.disposition), reason: str(a.reason) || str(item.rationale) || str(item.reason), confidence: str(item.confidence) },
        approvalsRequired: num(data.approvals_required) ?? 1,
        approvals: arr(data.approvals).map((one) => ({ name: str(obj(one).name), at: str(obj(one).at) })),
        canReview: !str(data.blocker),
        blocker: str(data.blocker),
      };
      break;
    }
  }
  return { plan: row, review, workflowReady: !!workflow };
}

/* ----------------------------------------------------------------- queue */

export interface QueueItem {
  kind: 'HIT' | 'AML' | 'CASE' | 'REFRESH' | 'EVIDENCE';
  investorId: string;
  investor: string;
  itemId: string;
  aboutId: string | null;
  about: string | null;
  detailCode: string | null;
  /** The detail code's label: list type, alert type, case type, standing or requirement type. */
  detail: string | null;
  raisedOn: string | null;
  dueOn: string | null;
  rating: string | null;
  ratingLabel: string | null;
  extra: Row;
}

/** Which list labels each kind's detail code. */
const DETAIL_FIELD: Record<QueueItem['kind'], string | null> = {
  HIT: 'SCRHIT_LIST_TYPE', AML: null, CASE: 'KYCCASE_TYPE', REFRESH: 'INVESTOR_KYC_STATUS', EVIDENCE: 'KYCREQ_TYPE',
};
const words = (code: string | null) => (code ? code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ') : null);

export interface KycQueue {
  asOf: string;
  items: QueueItem[];
  onHold: number;
  investors: number;
}

/** Everything across the investors the caller can see that waits on a compliance decision (5.3). */
export async function loadKycQueue(supabase: SupabaseClient, asOf?: unknown, knowledge?: unknown): Promise<KycQueue> {
  const day = asOfDate(asOf);
  const known = knowledgeInstant(knowledge);
  const [investors, labels] = await Promise.all([loadEntitiesOfDomain(supabase, 'INVESTOR'), readLabels(supabase)]);
  if (!investors.length) return { asOf: day, items: [], onHold: 0, investors: 0 };
  const { data, error } = await supabase.rpc('kyc_review_queue', { p_investor_ids: investors.map((row) => row.id), p_as_of: day, p_knowledge: known });
  if (error) throw new Error(error.message);
  const raw = obj(data);
  const rows = arr(raw.items).map(obj);
  const names = new Map(investors.map((row) => [row.id, row.entity_name]));
  const others = [...new Set(rows.flatMap((row) => [str(row.aboutId), str(row.itemId)]).filter((id): id is string => !!id && !names.has(id)))];
  for (const row of await loadEntities(supabase, others)) names.set(row.id, row.entity_name);
  const known_ = new Set(['kind', 'investorId', 'itemId', 'aboutId', 'detailCode', 'raisedOn', 'dueOn', 'rating']);
  return {
    asOf: day,
    items: rows.map((row) => {
      const kind = String(row.kind) as QueueItem['kind'];
      const field = DETAIL_FIELD[kind];
      const detailCode = str(row.detailCode);
      return {
      kind,
      investorId: String(row.investorId),
      investor: names.get(String(row.investorId)) || 'Investor',
      itemId: String(row.itemId),
      aboutId: str(row.aboutId),
      about: str(row.aboutId) ? names.get(String(row.aboutId)) || null : null,
      detailCode,
      detail: field ? labelled(labels, field, detailCode).label : words(detailCode),
      raisedOn: str(row.raisedOn),
      dueOn: str(row.dueOn),
      rating: str(row.rating),
      ratingLabel: labelled(labels, 'INVESTOR_RISK_RATING', str(row.rating)).label,
      extra: Object.fromEntries(Object.entries(row).filter(([key]) => !known_.has(key))),
      };
    }),
    onHold: num(raw.onHold) ?? 0,
    investors: num(raw.investors) ?? investors.length,
  };
}
