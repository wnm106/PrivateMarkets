/**
 * Document analysis as the screens and the assistant read it: a document's scorecard, its family's
 * versions and score drift, a diff between two versions, and many deals side by side. Rows come
 * from the document_analysis_* database functions at the user's Known date; the state of an
 * agreement is taken at their As Of date; every figure is worked out by lib/document-analysis.
 * See docs/DOCUMENT_ANALYSIS.md.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  COMPARE_LIMIT, cleanFramework, cleanPlaybook, compareVersions, comparisonMatrix, effectiveState, familySteps, frameworkProblems, playbookProblems,
  referenceEbitda, roleEffect, roleLabel, scoreDocument, scoreDrift,
  type ComparisonMatrix, type DriftPoint, type EbitdaReference, type ExtractedField, type FamilyMember, type FieldMap, type FinancialsEbitda,
  type Framework, type Playbook, type Scorecard, type VersionComparison,
} from './document-analysis';
import {
  periodEndValue, periodTypeOf, projectStatementBook, readStatementAmounts, statementAttributesFromRegister,
  type RegisterAttribute, type StatementPeriod,
} from './statement-book';
import { attributeText } from './attribute-text';
import type { RunQuery } from './run-as-caller';

type Row = Record<string, any>;

export interface AnalysisDates {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

/** The Known date as the moment the database reads at: a day means the end of that day. */
export function knowledgeMoment(knowledgeDate: string | null | undefined): string | null {
  if (!knowledgeDate) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(knowledgeDate) ? `${knowledgeDate}T23:59:59.999Z` : knowledgeDate;
}

async function rpc<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export function mapFramework(row: Row | null | undefined): Framework | null {
  if (!row) return null;
  return {
    id: row.id, clientId: row.client_id ?? null, typeId: row.type_id, typeCode: row.type_code ?? null, code: row.code, name: row.name,
    version: Number(row.version), status: row.status, definition: cleanFramework(row.definition), publishedAt: row.published_at ?? null,
  };
}

export function mapPlaybook(row: Row | null | undefined): Playbook | null {
  if (!row) return null;
  return {
    id: row.id, clientId: row.client_id ?? null, typeId: row.type_id, name: row.name, version: Number(row.version), status: row.status,
    definition: cleanPlaybook(row.definition), publishedAt: row.published_at ?? null,
  };
}

export function mapField(row: Row): ExtractedField {
  return {
    id: row.id,
    fieldCode: row.field_code,
    status: row.status,
    value: row.value ?? null,
    note: row.note ?? null,
    confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
    citations: Array.isArray(row.citations) ? row.citations : [],
    definitions: Array.isArray(row.definitions) ? row.definitions : [],
    source: row.source === 'PERSON' ? 'PERSON' : 'MODEL',
    recordedAt: row.recorded_at ?? null,
    recordedBy: row.recorded_by ?? null,
  };
}

export interface AnalysisConfig {
  clientId: string | null;
  framework: Framework | null;
  playbook: Playbook | null;
  /** What stops scoring, in words. Empty when the documents can be scored. */
  problems: string[];
}

export async function loadAnalysisConfig(supabase: SupabaseClient, typeId: string, clientId: string | null, knowledgeDate?: string | null): Promise<AnalysisConfig> {
  const row = await rpc<Row | null>(supabase, 'document_analysis_config', { p_type_id: typeId, p_client_id: clientId, p_knowledge: knowledgeMoment(knowledgeDate) });
  const framework = mapFramework(row?.framework);
  const playbook = mapPlaybook(row?.playbook);
  const problems: string[] = [];
  if (!framework) problems.push('No framework is published for this type of document.');
  else problems.push(...frameworkProblems(framework.definition));
  if (!playbook) problems.push('No playbook is published for this type of document.');
  else problems.push(...playbookProblems(playbook.definition, framework?.definition ?? null));
  return { clientId: row?.client_id ?? clientId, framework, playbook, problems };
}

export interface AnalysisRow {
  documentId: string;
  title: string;
  clientId: string;
  typeId: string;
  typeCode: string;
  typeName: string;
  documentDate: string | null;
  status: string;
  borrowerIds: string[];
  member: { familyId: string; familyTitle: string; familyTypeId: string; role: string; label: string | null; seq: number; effectiveDate: string | null } | null;
  /** The type the document is analyzed as: its family's, else its own. */
  analysisTypeId: string;
  extraction: { id: string; status: string; model: string | null; recordedAt: string | null; frameworkId: string; frameworkVersion: number | null; mode: string; message: string | null } | null;
  latest: { id: string; status: string; message: string | null; requestedAt: string } | null;
  fields: ExtractedField[] | null;
}

function mapAnalysisRow(row: Row): AnalysisRow {
  const member = row.member;
  const extraction = row.extraction;
  return {
    documentId: row.document_id,
    title: row.title,
    clientId: row.client_id,
    typeId: row.type_id,
    typeCode: row.type_code,
    typeName: row.type_name,
    documentDate: row.document_date ?? null,
    status: row.status,
    borrowerIds: (Array.isArray(row.entities) ? row.entities : []).filter((link: Row) => link.role === 'BORROWER').map((link: Row) => link.entity_id),
    member: member ? {
      familyId: member.family_id, familyTitle: member.family_title, familyTypeId: member.family_type_id, role: member.role, label: member.label ?? null,
      seq: Number(member.seq), effectiveDate: member.effective_date ?? null,
    } : null,
    analysisTypeId: member?.family_type_id ?? row.type_id,
    extraction: extraction ? {
      id: extraction.id, status: extraction.status, model: extraction.model ?? null, recordedAt: extraction.recorded_at ?? null,
      frameworkId: extraction.framework_id, frameworkVersion: extraction.framework_version ?? null, mode: extraction.mode, message: extraction.message ?? null,
    } : null,
    latest: row.latest ? { id: row.latest.id, status: row.latest.status, message: row.latest.message ?? null, requestedAt: row.latest.requested_at } : null,
    fields: Array.isArray(row.fields) ? row.fields.map(mapField) : null,
  };
}

export async function readAnalysisRows(supabase: SupabaseClient, documentIds: string[], knowledgeDate?: string | null): Promise<AnalysisRow[]> {
  if (documentIds.length === 0) return [];
  const rows = await rpc<Row[] | null>(supabase, 'document_analysis_read', { p_document_ids: documentIds, p_knowledge: knowledgeMoment(knowledgeDate) });
  return (rows || []).map(mapAnalysisRow);
}

// ---------------------------------------------------------------------------
// The borrower's LTM EBITDA, read the way the deal's Financials tab reads it
// ---------------------------------------------------------------------------

const STATEMENTS = `
  query AnalysisStatements($borrowerId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    periods: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_ISSUER" } }, pagination: { first: 800 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    attributeRegister(domainCode: "STATEMENT_PERIOD") {
      attributeCode attributeName dataType displaySection displayGroup isVisible derivationFormula derivationDependencies displayFormat validationRules
    }
  }
`;

const amountOf = (raw: unknown): number | null => {
  const body = attributeText(raw).trim().replace(/[$,]/g, '');
  if (!body) return null;
  const value = Number(body);
  return Number.isFinite(value) ? value : null;
};

/** LTM EBITDA on the borrower's statements at the As Of date, or null when it has none (fewer than four quarters, no statements). */
export async function borrowerLtmEbitda(run: RunQuery, borrowerId: string, statementLine: string, dates: AnalysisDates): Promise<FinancialsEbitda | null> {
  const result = await run<{ periods: { edges: Array<{ node: Row }> }; attributeRegister: RegisterAttribute[] }>(STATEMENTS, {
    borrowerId, asOfDate: dates.asOfDate || undefined, knowledgeDate: dates.knowledgeDate || undefined,
  });
  if (result.error || !result.data) return null;
  const catalog = statementAttributesFromRegister(result.data.attributeRegister || []);
  const text = (raw: unknown) => attributeText(raw).trim();
  const statements: StatementPeriod[] = (result.data.periods?.edges || [])
    .map((edge) => edge.node)
    .filter((node) => (node.childRelationships || []).some((rel: Row) => rel.childEntityId === borrowerId))
    .map((node): StatementPeriod | null => {
      const end = periodEndValue(catalog, node.attributes || {}, text);
      return end ? { end, values: readStatementAmounts(catalog, node.attributes || {}, (raw) => amountOf(raw) ?? 0), entityId: node.id, entityName: node.entityName, periodType: periodTypeOf(node.attributes || {}, text) } : null;
    })
    .filter((period): period is StatementPeriod => period !== null);
  if (statements.length === 0) return null;
  const projection = projectStatementBook(statements, catalog, dates.asOfDate || '', 'quarter');
  const pinned = projection.pinned;
  const value = pinned?.values[statementLine];
  if (!pinned || typeof value !== 'number' || !(value > 0)) return null;
  const way = pinned.twelve?.[statementLine];
  if (way?.kind === 'partial') return null;
  return { value, detail: `LTM EBITDA at ${pinned.end} from the borrower's statements${way?.kind === 'rolled' ? ' (rolled forward from a twelve-month statement)' : ''}.` };
}

/** Each borrower's LTM EBITDA, read once. */
function ebitdaReader(run: RunQuery | null, framework: Framework, dates: AnalysisDates) {
  const cache = new Map<string, Promise<FinancialsEbitda | null>>();
  const line = framework.definition.leakage.statementLine;
  return (borrowerIds: string[]): Promise<FinancialsEbitda | null> => {
    const borrowerId = borrowerIds[0];
    if (!run || !line || !borrowerId) return Promise.resolve(null);
    if (!cache.has(borrowerId)) cache.set(borrowerId, borrowerLtmEbitda(run, borrowerId, line, dates).catch(() => null));
    return cache.get(borrowerId)!;
  };
}

// ---------------------------------------------------------------------------
// One document
// ---------------------------------------------------------------------------

function toMember(row: AnalysisRow | Row, fields: ExtractedField[] | null): FamilyMember {
  if ('documentId' in row) {
    return {
      documentId: row.documentId, title: row.title, role: row.member?.role ?? 'ORIGINAL', label: row.member?.label ?? null,
      seq: row.member?.seq ?? 0, effectiveDate: row.member?.effectiveDate ?? row.documentDate, fields,
    };
  }
  return {
    documentId: row.document_id, title: row.title, role: row.role, label: row.label ?? null, seq: Number(row.seq),
    effectiveDate: row.effective_date ?? row.document_date ?? null, fields,
  };
}

export interface ScoredBasis {
  /** What the score is of: this document alone, or the agreement in force once it took effect. */
  kind: 'DOCUMENT' | 'STATE' | 'VERSION';
  label: string;
  /** For a state, the documents it is built from, in order. */
  builtFrom: Array<{ documentId: string; title: string; role: string }>;
}

export interface FamilyView {
  id: string;
  title: string;
  members: Array<{
    documentId: string; title: string; role: string; roleLabel: string; effect: string; label: string | null; seq: number;
    effectiveDate: string | null; read: boolean; readingStatus: string | null; readingMessage: string | null;
  }>;
  /** The agreement in force at the As Of date. */
  inForce: {
    asOfDate: string | null;
    base: string | null;
    applied: string[];
    pending: string[];
    unread: string[];
    score: number | null;
    riskVariance: number | null;
  };
  drift: DriftPoint[];
}

export interface DocumentAnalysisView {
  document: { id: string; title: string; typeId: string; typeName: string; status: string; clientId: string };
  framework: Framework | null;
  playbook: Playbook | null;
  problems: string[];
  reading: AnalysisRow['extraction'];
  latest: AnalysisRow['latest'];
  member: AnalysisRow['member'];
  /** This document's own fields, as read (with ids, for corrections). */
  own: ExtractedField[];
  basis: ScoredBasis;
  /** The fields the scorecard is worked out from: its own, or the agreement's state with each field's source document. */
  fields: FieldMap;
  ebitda: EbitdaReference | null;
  scorecard: Scorecard | null;
  family: FamilyView | null;
  /** The score at each reading of this document, oldest first. */
  runs: DriftPoint[];
}

async function familyMembers(supabase: SupabaseClient, familyId: string, knowledgeDate: string | null | undefined): Promise<{ title: string; typeId: string | null; members: Row[]; readings: Map<string, AnalysisRow> }> {
  const family = await rpc<Row | null>(supabase, 'document_family_get', { p_id: familyId, p_knowledge: knowledgeMoment(knowledgeDate) });
  const members: Row[] = Array.isArray(family?.members) ? family!.members : [];
  const readings = new Map((await readAnalysisRows(supabase, members.map((member) => member.document_id), knowledgeDate)).map((row) => [row.documentId, row]));
  return { title: family?.title ?? '', typeId: family?.type_id ?? null, members, readings };
}

export async function documentAnalysis(supabase: SupabaseClient, run: RunQuery | null, documentId: string, dates: AnalysisDates): Promise<DocumentAnalysisView | null> {
  const [row] = await readAnalysisRows(supabase, [documentId], dates.knowledgeDate);
  if (!row) return null;
  // A family is scored with its own type's framework, so every member is read the same way.
  const family = row.member ? await familyMembers(supabase, row.member.familyId, dates.knowledgeDate) : null;
  const config = await loadAnalysisConfig(supabase, row.analysisTypeId, row.clientId, dates.knowledgeDate);
  const own = row.fields ?? [];
  const view: DocumentAnalysisView = {
    document: { id: row.documentId, title: row.title, typeId: row.typeId, typeName: row.typeName, status: row.status, clientId: row.clientId },
    framework: config.framework,
    playbook: config.playbook,
    problems: config.problems,
    reading: row.extraction,
    latest: row.latest,
    member: row.member,
    own,
    basis: { kind: 'DOCUMENT', label: 'This document as read', builtFrom: [{ documentId: row.documentId, title: row.title, role: row.member?.role ?? '' }] },
    fields: Object.fromEntries(own.map((field) => [field.fieldCode, field])),
    ebitda: null,
    scorecard: null,
    family: null,
    runs: [],
  };
  const { framework, playbook } = config;
  if (!framework || !playbook || config.problems.length) return view;
  const ebitdaFor = ebitdaReader(run, framework, dates);
  const financials = await ebitdaFor(row.borrowerIds);
  const score = (fields: FieldMap) => {
    const ebitda = referenceEbitda(framework, fields, financials);
    return { ebitda, scorecard: scoreDocument({ framework, playbook, fields, ebitda }) };
  };

  if (family && row.member) {
    const members = family.members.map((member) => toMember(member, family!.readings.get(member.document_id)?.fields ?? null));
    const steps = familySteps(members);
    const mine = steps.find((step) => step.member.documentId === documentId);
    if (mine && mine.kind === 'STATE') {
      view.basis = {
        kind: 'STATE',
        label: `The agreement in force once ${row.title} took effect`,
        builtFrom: mine.builtFrom.map((member) => ({ documentId: member.documentId, title: member.title, role: String(member.role) })),
      };
      view.fields = mine.fields;
    } else if (mine) {
      view.basis = { kind: 'VERSION', label: `${roleLabel(row.member.role)}: this version as read`, builtFrom: [{ documentId: row.documentId, title: row.title, role: row.member.role }] };
    }
    const state = effectiveState(members, dates.asOfDate ?? null);
    const scoredSteps = steps.filter((step) => step.member.fields || step.kind === 'STATE');
    const inForceScore = state.base ? score(state.fields).scorecard : null;
    view.family = {
      id: row.member.familyId,
      title: family.title,
      members: family.members.map((member) => ({
        documentId: member.document_id, title: member.title, role: member.role, roleLabel: roleLabel(member.role), effect: roleEffect(member.role),
        label: member.label ?? null, seq: Number(member.seq), effectiveDate: member.effective_date ?? null,
        read: !!family!.readings.get(member.document_id)?.extraction,
        readingStatus: member.latest?.status ?? null, readingMessage: member.latest?.message ?? null,
      })),
      inForce: {
        asOfDate: dates.asOfDate ?? null,
        base: state.base?.title ?? null,
        applied: state.applied.map((member) => member.title),
        pending: state.pending.map((member) => member.title),
        unread: state.unread.map((member) => member.title),
        score: inForceScore?.score ?? null,
        riskVariance: inForceScore?.riskVariance ?? null,
      },
      drift: scoreDrift(scoredSteps.map((step) => ({
        key: step.member.documentId,
        label: step.member.label || step.member.title,
        date: step.member.effectiveDate,
        kind: step.kind === 'STATE' ? `In force after: ${roleLabel(step.member.role)}` : roleLabel(step.member.role),
        scorecard: score(step.fields).scorecard,
      }))),
    };
  }

  if (Object.keys(view.fields).length > 0 || view.reading) {
    const scored = score(view.fields);
    view.ebitda = scored.ebitda;
    view.scorecard = scored.scorecard;
  }

  // The same document read again: how each reading scored, on its own fields.
  const runs = await rpc<Row[] | null>(supabase, 'document_analysis_runs', { p_document_id: documentId, p_knowledge: knowledgeMoment(dates.knowledgeDate) });
  view.runs = scoreDrift((runs || []).map((runRow) => {
    const fields: FieldMap = Object.fromEntries((Array.isArray(runRow.fields) ? runRow.fields : []).map((field: Row) => [field.field_code, mapField(field)]));
    return {
      key: runRow.id,
      label: `Reading of ${String(runRow.recorded_at).slice(0, 10)}${runRow.model ? ` (${runRow.model})` : ''}`,
      date: runRow.recorded_at ?? null,
      kind: `Framework v${runRow.framework_version ?? '?'}`,
      scorecard: score(fields).scorecard,
    };
  }));
  return view;
}

// ---------------------------------------------------------------------------
// Two versions of one deal
// ---------------------------------------------------------------------------

export interface VersionDiffView {
  before: { documentId: string; title: string; basis: string };
  after: { documentId: string; title: string; basis: string };
  comparison: VersionComparison;
}

/**
 * Two members of a family set side by side, each as the scorecard reads it: an executed member as the
 * agreement in force once it took effect, a draft or term sheet as itself. Two documents outside a
 * family are compared as read.
 */
export async function documentVersionDiff(
  supabase: SupabaseClient, run: RunQuery | null, beforeId: string, afterId: string, dates: AnalysisDates,
): Promise<VersionDiffView> {
  const rows = await readAnalysisRows(supabase, [beforeId, afterId], dates.knowledgeDate);
  const before = rows.find((row) => row.documentId === beforeId);
  const after = rows.find((row) => row.documentId === afterId);
  if (!before || !after) throw new Error('One of the documents was not found, or was added after the Known date.');
  const familyId = before.member && after.member && before.member.familyId === after.member.familyId ? before.member.familyId : null;
  const config = await loadAnalysisConfig(supabase, before.analysisTypeId, before.clientId, dates.knowledgeDate);
  if (!config.framework || !config.playbook || config.problems.length) throw new Error(config.problems.join(' ') || 'Nothing to score with.');
  const { framework, playbook } = config;

  let fieldsOf = (row: AnalysisRow): { fields: FieldMap; basis: string } => ({
    fields: Object.fromEntries((row.fields ?? []).map((field) => [field.fieldCode, field])),
    basis: 'As read',
  });
  if (familyId) {
    const family = await familyMembers(supabase, familyId, dates.knowledgeDate);
    const steps = familySteps(family.members.map((member) => toMember(member, family.readings.get(member.document_id)?.fields ?? null)));
    fieldsOf = (row) => {
      const step = steps.find((item) => item.member.documentId === row.documentId);
      return step?.kind === 'STATE'
        ? { fields: step.fields, basis: `In force once ${row.title} took effect` }
        : { fields: step?.fields ?? {}, basis: `${roleLabel(row.member?.role)} as read` };
    };
  }
  const ebitdaFor = ebitdaReader(run, framework, dates);
  const side = async (row: AnalysisRow) => {
    const { fields, basis } = fieldsOf(row);
    const ebitda = referenceEbitda(framework, fields, await ebitdaFor(row.borrowerIds));
    return { fields, basis, scorecard: scoreDocument({ framework, playbook, fields, ebitda }) };
  };
  const [left, right] = await Promise.all([side(before), side(after)]);
  return {
    before: { documentId: before.documentId, title: before.title, basis: left.basis },
    after: { documentId: after.documentId, title: after.title, basis: right.basis },
    comparison: compareVersions({ framework, playbook, before: left, after: right }),
  };
}

// ---------------------------------------------------------------------------
// Many deals
// ---------------------------------------------------------------------------

/**
 * Deals side by side. A document in a family is shown as its agreement in force at the As Of date (one
 * column per family, however many of its members are chosen); a document on its own, as read.
 */
export async function documentComparison(
  supabase: SupabaseClient, run: RunQuery | null, documentIds: string[], dates: AnalysisDates,
): Promise<{ matrix: ComparisonMatrix | null; problems: string[]; leftOut: string[] }> {
  const ids = [...new Set(documentIds)].slice(0, COMPARE_LIMIT);
  const rows = await readAnalysisRows(supabase, ids, dates.knowledgeDate);
  if (rows.length === 0) return { matrix: null, problems: ['Choose documents that have been analyzed.'], leftOut: [] };
  const types = new Set(rows.map((row) => row.analysisTypeId));
  if (types.size > 1) return { matrix: null, problems: ['Compare documents of one type at a time.'], leftOut: [] };
  const config = await loadAnalysisConfig(supabase, rows[0].analysisTypeId, rows[0].clientId, dates.knowledgeDate);
  if (!config.framework || !config.playbook || config.problems.length) return { matrix: null, problems: config.problems, leftOut: [] };
  const { framework, playbook } = config;
  const ebitdaFor = ebitdaReader(run, framework, dates);
  const leftOut: string[] = rows.filter((row) => !row.extraction && !row.member).map((row) => `${row.title}: not analyzed yet`);
  const missing = ids.filter((id) => !rows.some((row) => row.documentId === id)).length;
  if (missing) leftOut.push(`${missing} document${missing === 1 ? ' was' : 's were'} not found, or added after the Known date`);

  const columns = [];
  const seenFamilies = new Set<string>();
  for (const row of rows) {
    if (row.member) {
      if (seenFamilies.has(row.member.familyId)) continue;
      seenFamilies.add(row.member.familyId);
      const family = await familyMembers(supabase, row.member.familyId, dates.knowledgeDate);
      const state = effectiveState(family.members.map((member) => toMember(member, family.readings.get(member.document_id)?.fields ?? null)), dates.asOfDate ?? null);
      if (!state.base) {
        leftOut.push(`${family.title}: no original agreement in force at the As Of date`);
        continue;
      }
      const ebitda = referenceEbitda(framework, state.fields, await ebitdaFor(row.borrowerIds));
      columns.push({
        documentId: state.base.documentId,
        title: family.title,
        basis: state.applied.length ? `In force at ${dates.asOfDate || 'today'}: ${state.base.title} as amended by ${state.applied.map((member) => member.label || member.title).join(', ')}` : `In force at ${dates.asOfDate || 'today'}: ${state.base.title}`,
        scorecard: scoreDocument({ framework, playbook, fields: state.fields, ebitda }),
        fields: state.fields,
      });
      continue;
    }
    if (!row.extraction) continue;
    const fields: FieldMap = Object.fromEntries((row.fields ?? []).map((field) => [field.fieldCode, field]));
    const ebitda = referenceEbitda(framework, fields, await ebitdaFor(row.borrowerIds));
    columns.push({ documentId: row.documentId, title: row.title, basis: 'As read', scorecard: scoreDocument({ framework, playbook, fields, ebitda }), fields });
  }
  if (documentIds.length > COMPARE_LIMIT) leftOut.push(`Only the first ${COMPARE_LIMIT} documents are compared.`);
  return { matrix: columns.length ? comparisonMatrix(framework, playbook, columns) : null, problems: [], leftOut };
}
