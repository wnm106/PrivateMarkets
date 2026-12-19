import type { Context } from '../context';
import {
  cleanFramework, cleanPlaybook, frameworkProblems, playbookProblems, roleEffect, roleLabel,
} from '../lib/document-analysis';
import {
  documentAnalysis, documentComparison, documentVersionDiff, knowledgeMoment, loadAnalysisConfig,
} from '../lib/document-analysis-store';
import { graphql, type GraphQLResolveInfo } from 'graphql';
import type { RunQuery } from '../lib/run-as-caller';
import { documentImprovements, queueClauseDraft } from '../lib/document-improvement-store';
import type { Tier } from '../lib/document-analysis';
import { callerClientId } from './jobs';

/**
 * Document analysis (docs/DOCUMENT_ANALYSIS.md): frameworks and playbooks, document families,
 * readings and corrections, and what is worked out from them. Rows go through the
 * document_analysis_* database functions, which check the caller's client and document.manage;
 * every score is worked out by lib/document-analysis.
 */

type Row = Record<string, any>;
type FieldError = { field: string | null; message: string; code: string };

const fail = (message: string, field: string | null = null, code = 'VALIDATION'): FieldError => ({ field, message, code });
const failure = (error: unknown, code: string): FieldError =>
  fail(error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The request failed.', null, code);

async function rows(context: Context, fn: string, args: Record<string, unknown> = {}): Promise<Row[]> {
  const { data, error } = await context.supabase.rpc(fn, args);
  if (error) throw error;
  return (data as Row[] | null) || [];
}

async function one(context: Context, fn: string, args: Record<string, unknown>): Promise<Row | null> {
  const { data, error } = await context.supabase.rpc(fn, args);
  if (error) throw error;
  return (data as Row | null) || null;
}

function mapFrameworkRow(row: Row) {
  const definition = cleanFramework(row.definition);
  return {
    id: row.id, clientId: row.client_id ?? null, typeId: row.type_id, typeCode: row.type_code ?? null, typeName: row.type_name ?? null,
    code: row.code, name: row.name, version: Number(row.version), status: row.status, definition: row.definition ?? {}, notes: row.notes ?? null,
    problems: frameworkProblems(definition), createdAt: row.created_at, publishedAt: row.published_at ?? null, retiredAt: row.retired_at ?? null,
  };
}

/** A client's playbook sets only what it changes, so it is checked as laid over the shared one. */
function mapPlaybookRow(row: Row, shared: Row | null = null, frameworkDefinition: unknown = null) {
  const merged = row.client_id && shared
    ? {
      targets: { ...(shared.definition?.targets ?? {}), ...(row.definition?.targets ?? {}) },
      // The same overlay as docs.playbook_at: a setting replaces the shared one, tier shares one by one.
      settings: {
        ...(shared.definition?.settings ?? {}),
        ...(row.definition?.settings ?? {}),
        tierShares: { ...(shared.definition?.settings?.tierShares ?? {}), ...(row.definition?.settings?.tierShares ?? {}) },
      },
    }
    : row.definition;
  return {
    id: row.id, clientId: row.client_id ?? null, typeId: row.type_id, typeCode: row.type_code ?? null, typeName: row.type_name ?? null,
    name: row.name, version: Number(row.version), status: row.status, definition: row.definition ?? {}, notes: row.notes ?? null,
    problems: playbookProblems(cleanPlaybook(merged), frameworkDefinition ? cleanFramework(frameworkDefinition) : null),
    createdAt: row.created_at, publishedAt: row.published_at ?? null, retiredAt: row.retired_at ?? null,
  };
}

export function mapClause(row: Row) {
  return {
    id: row.id, clientId: row.client_id ?? null, shared: !row.client_id, typeId: row.type_id, criterion: row.criterion_code, tier: row.tier,
    title: row.title, text: row.text, fields: row.fields ?? {}, sourceKind: row.source_kind, sourceName: row.source_name ?? null,
    sourceUrl: row.source_url ?? null, sourceDate: row.source_date ?? null, section: row.section ?? null, notes: row.notes ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at, retiredAt: row.retired_at ?? null,
  };
}

export function mapFamily(row: Row) {
  return {
    id: row.id, clientId: row.client_id, typeId: row.type_id, typeCode: row.type_code ?? null, title: row.title, notes: row.notes ?? null, createdAt: row.created_at,
    members: (Array.isArray(row.members) ? row.members : []).map((member: Row) => ({
      documentId: member.document_id, title: member.title, documentDate: member.document_date ?? null,
      role: member.role, roleLabel: roleLabel(member.role), effect: roleEffect(member.role), label: member.label ?? null,
      seq: Number(member.seq), effectiveDate: member.effective_date ?? null, addedAt: member.added_at,
      readAt: member.extraction?.recorded_at ?? null, readingStatus: member.latest?.status ?? null, readingMessage: member.latest?.message ?? null,
    })),
  };
}

/** The borrower's statements are read through the same schema and context, as the caller. */
function runner(context: Context, info: GraphQLResolveInfo): RunQuery {
  return async <T,>(query: string, variables?: Record<string, unknown>) => {
    const result = await graphql({ schema: info.schema, source: query, variableValues: variables, contextValue: context });
    const message = result.errors?.map((error) => error.message).join('; ');
    return { data: (result.data ?? undefined) as T | undefined, ...(message ? { error: { message } } : {}) };
  };
}

async function sharedPlaybook(context: Context, typeId: string): Promise<Row | null> {
  return (await rows(context, 'document_playbooks_list', { p_type_id: typeId })).find((row) => !row.client_id && row.status === 'PUBLISHED') ?? null;
}

async function publishedFramework(context: Context, typeId: string): Promise<Row | null> {
  const all = await rows(context, 'document_frameworks_list', { p_type_id: typeId });
  return all.find((row) => row.client_id && row.status === 'PUBLISHED') ?? all.find((row) => !row.client_id && row.status === 'PUBLISHED') ?? null;
}

export const documentAnalysisResolvers = {
  Query: {
    documentFrameworks: async (_: unknown, args: { typeId?: string | null }, context: Context) =>
      (await rows(context, 'document_frameworks_list', { p_type_id: args.typeId || null })).map(mapFrameworkRow),

    documentPlaybooks: async (_: unknown, args: { typeId?: string | null }, context: Context) => {
      const all = await rows(context, 'document_playbooks_list', { p_type_id: args.typeId || null });
      const frameworks = new Map<string, Row | null>();
      const out = [];
      for (const row of all) {
        if (!frameworks.has(row.type_id)) frameworks.set(row.type_id, await publishedFramework(context, row.type_id));
        const shared = all.find((other) => !other.client_id && other.type_id === row.type_id && other.status === 'PUBLISHED') ?? null;
        out.push(mapPlaybookRow(row, shared, frameworks.get(row.type_id)?.definition ?? null));
      }
      return out;
    },

    documentAnalysisConfig: async (_: unknown, args: { typeId: string; knowledgeDate?: string | null }, context: Context) =>
      loadAnalysisConfig(context.supabase, args.typeId, null, args.knowledgeDate),

    documentFamilies: async (_: unknown, args: { typeId?: string | null; knowledgeDate?: string | null }, context: Context) =>
      (await rows(context, 'document_families_list', { p_type_id: args.typeId || null, p_knowledge: knowledgeMoment(args.knowledgeDate) })).map(mapFamily),

    documentAnalysis: async (_: unknown, args: { documentId: string; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context, info: GraphQLResolveInfo) =>
      documentAnalysis(context.supabase, runner(context, info), args.documentId, { asOfDate: args.asOfDate, knowledgeDate: args.knowledgeDate }),

    documentVersionDiff: async (_: unknown, args: { beforeId: string; afterId: string; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context, info: GraphQLResolveInfo) =>
      documentVersionDiff(context.supabase, runner(context, info), args.beforeId, args.afterId, { asOfDate: args.asOfDate, knowledgeDate: args.knowledgeDate }),

    documentComparison: async (_: unknown, args: { documentIds: string[]; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context, info: GraphQLResolveInfo) =>
      documentComparison(context.supabase, runner(context, info), args.documentIds || [], { asOfDate: args.asOfDate, knowledgeDate: args.knowledgeDate }),

    documentImprovements: async (_: unknown, args: { documentId: string; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context, info: GraphQLResolveInfo) =>
      documentImprovements(context.supabase, runner(context, info), args.documentId, { asOfDate: args.asOfDate, knowledgeDate: args.knowledgeDate }),

    clauseLibrary: async (_: unknown, args: { typeId: string; criterion?: string | null; knowledgeDate?: string | null }, context: Context) =>
      (await rows(context, 'document_clause_library', { p_type_id: args.typeId, p_criterion: args.criterion || null, p_knowledge: knowledgeMoment(args.knowledgeDate) })).map(mapClause),

    documentAnalysisIndex: async (_: unknown, args: { typeId?: string | null; knowledgeDate?: string | null }, context: Context) =>
      (await rows(context, 'document_analysis_index', { p_type_id: args.typeId || null, p_knowledge: knowledgeMoment(args.knowledgeDate) })).map((row) => ({
        documentId: row.document_id, title: row.title, typeId: row.type_id, typeName: row.type_name ?? null, documentDate: row.document_date ?? null, readAt: row.recorded_at,
        familyId: row.member?.family_id ?? null, familyTitle: row.member?.family_title ?? null, role: row.member?.role ?? null,
        roleLabel: row.member ? roleLabel(row.member.role) : null, effectiveDate: row.member?.effective_date ?? null,
      })),
  },

  Mutation: {
    saveDocumentFramework: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        if (!input.definition || typeof input.definition !== 'object' || Array.isArray(input.definition)) {
          return { framework: null, errors: [fail('The definition must be an object.', 'definition')] };
        }
        const clientId = input.id || input.shared ? null : await callerClientId(context);
        if (!input.id && !input.shared && !clientId) return { framework: null, errors: [fail('Choose a client before changing a framework.', null, 'NO_CLIENT')] };
        if (!input.id && !input.typeId) return { framework: null, errors: [fail('Choose a document type.', 'typeId')] };
        const row = await one(context, 'document_framework_save', {
          p_id: input.id || null, p_type_id: input.typeId || null, p_client_id: clientId, p_name: input.name ?? null,
          p_definition: input.definition, p_notes: input.notes ?? null,
        });
        return { framework: row ? mapFrameworkRow(row) : null, errors: [] };
      } catch (error) {
        return { framework: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    publishDocumentFramework: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const draft = (await rows(context, 'document_frameworks_list')).find((row) => row.id === args.id);
        if (!draft) return { framework: null, errors: [fail('Framework was not found.', 'id', 'NOT_FOUND')] };
        const problems = frameworkProblems(cleanFramework(draft.definition));
        if (problems.length) return { framework: mapFrameworkRow(draft), errors: problems.map((problem) => fail(problem, 'definition')) };
        const row = await one(context, 'document_framework_publish', { p_id: args.id });
        return { framework: row ? mapFrameworkRow(row) : null, errors: [] };
      } catch (error) {
        return { framework: null, errors: [failure(error, 'PUBLISH_FAILED')] };
      }
    },

    deleteDocumentFramework: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('document_framework_delete', { p_id: args.id });
        if (error) throw error;
        return data === true ? { success: true, errors: [] } : { success: false, errors: [fail('Framework was not found.', 'id', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'DELETE_FAILED')] };
      }
    },

    saveDocumentPlaybook: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        if (!input.definition || typeof input.definition !== 'object' || Array.isArray(input.definition)) {
          return { playbook: null, errors: [fail('The playbook must be an object.', 'definition')] };
        }
        const clientId = input.id || input.shared ? null : await callerClientId(context);
        if (!input.id && !input.shared && !clientId) return { playbook: null, errors: [fail('Choose a client before changing the playbook.', null, 'NO_CLIENT')] };
        if (!input.id && !input.typeId) return { playbook: null, errors: [fail('Choose a document type.', 'typeId')] };
        const row = await one(context, 'document_playbook_save', {
          p_id: input.id || null, p_type_id: input.typeId || null, p_client_id: clientId, p_name: input.name ?? null,
          p_definition: input.definition, p_notes: input.notes ?? null,
        });
        if (!row) return { playbook: null, errors: [] };
        const shared = await sharedPlaybook(context, row.type_id);
        return { playbook: mapPlaybookRow(row, shared, (await publishedFramework(context, row.type_id))?.definition ?? null), errors: [] };
      } catch (error) {
        return { playbook: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    publishDocumentPlaybook: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const draft = (await rows(context, 'document_playbooks_list')).find((row) => row.id === args.id);
        if (!draft) return { playbook: null, errors: [fail('Playbook was not found.', 'id', 'NOT_FOUND')] };
        const shared = await sharedPlaybook(context, draft.type_id);
        const framework = await publishedFramework(context, draft.type_id);
        const mapped = mapPlaybookRow(draft, shared, framework?.definition ?? null);
        if (mapped.problems.length) return { playbook: mapped, errors: mapped.problems.map((problem) => fail(problem, 'definition')) };
        const row = await one(context, 'document_playbook_publish', { p_id: args.id });
        return { playbook: row ? mapPlaybookRow(row, shared, framework?.definition ?? null) : null, errors: [] };
      } catch (error) {
        return { playbook: null, errors: [failure(error, 'PUBLISH_FAILED')] };
      }
    },

    deleteDocumentPlaybook: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('document_playbook_delete', { p_id: args.id });
        if (error) throw error;
        return data === true ? { success: true, errors: [] } : { success: false, errors: [fail('Playbook was not found.', 'id', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'DELETE_FAILED')] };
      }
    },

    saveDocumentFamily: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        const title = String(input.title || '').trim();
        if (!title) return { family: null, errors: [fail('Give the family a name.', 'title')] };
        const clientId = input.id ? null : await callerClientId(context);
        if (!input.id && !clientId) return { family: null, errors: [fail('Choose a client before adding a family.', null, 'NO_CLIENT')] };
        if (!input.id && !input.typeId) return { family: null, errors: [fail('Choose the type the family is analyzed as.', 'typeId')] };
        const row = await one(context, 'document_family_save', {
          p_id: input.id || null, p_client_id: clientId, p_type_id: input.typeId || null, p_title: title, p_notes: input.notes ?? null,
        });
        return { family: row ? mapFamily(row) : null, errors: [] };
      } catch (error) {
        return { family: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    deleteDocumentFamily: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('document_family_delete', { p_id: args.id });
        if (error) throw error;
        return data === true ? { success: true, errors: [] } : { success: false, errors: [fail('Family was not found.', 'id', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'DELETE_FAILED')] };
      }
    },

    setDocumentFamilyMember: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        if (roleLabel(input.role) === input.role) return { family: null, errors: [fail('Choose the document\'s role in the family.', 'role')] };
        const row = await one(context, 'document_family_member_set', {
          p_family_id: input.familyId, p_document_id: input.documentId, p_role: input.role, p_label: input.label ?? null,
          p_seq: input.seq ?? null, p_effective_date: input.effectiveDate || null,
        });
        const fresh = row ? await one(context, 'document_family_get', { p_id: row.id, p_knowledge: null }) : null;
        return { family: fresh ? mapFamily(fresh) : null, errors: [] };
      } catch (error) {
        return { family: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    removeDocumentFamilyMember: async (_: unknown, args: { documentId: string }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('document_family_member_remove', { p_document_id: args.documentId });
        if (error) throw error;
        return { success: data === true, errors: data === true ? [] : [fail('The document is not in a family.', 'documentId', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    analyzeDocument: async (_: unknown, args: { documentId: string }, context: Context) => {
      try {
        return { extraction: await one(context, 'document_analysis_queue', { p_document_id: args.documentId }), errors: [] };
      } catch (error) {
        return { extraction: null, errors: [failure(error, 'QUEUE_FAILED')] };
      }
    },

    draftClauseLanguage: async (
      _: unknown, args: { documentId: string; criterion: string; targetTier: string; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context, info: GraphQLResolveInfo,
    ) => {
      try {
        if (!['STRONG', 'MARKET', 'WEAK'].includes(args.targetTier)) return { draft: null, errors: [fail('Choose Strong, Market or Weak.', 'targetTier')] };
        const draft = await queueClauseDraft(context.supabase, runner(context, info), args.documentId, args.criterion, args.targetTier as Tier, { asOfDate: args.asOfDate, knowledgeDate: args.knowledgeDate });
        return { draft, errors: [] };
      } catch (error) {
        return { draft: null, errors: [failure(error, 'QUEUE_FAILED')] };
      }
    },

    saveClauseLibraryEntry: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      try {
        const clientId = input.id || input.shared ? null : await callerClientId(context);
        if (!input.id && !input.shared && !clientId) return { clause: null, errors: [fail('Choose a client before adding to the clause library.', null, 'NO_CLIENT')] };
        if (input.fields !== undefined && input.fields !== null && (typeof input.fields !== 'object' || Array.isArray(input.fields))) {
          return { clause: null, errors: [fail('Fields must be an object of field codes and values.', 'fields')] };
        }
        const row = await one(context, 'document_clause_save', {
          p_id: input.id || null, p_client_id: clientId, p_type_id: input.typeId, p_criterion: input.criterion, p_tier: input.tier,
          p_title: input.title, p_text: input.text, p_fields: input.fields ?? {}, p_source_kind: input.sourceKind ?? null,
          p_source_name: input.sourceName ?? null, p_source_url: input.sourceUrl ?? null, p_source_date: input.sourceDate || null,
          p_section: input.section ?? null, p_notes: input.notes ?? null,
        });
        return { clause: row ? mapClause(row) : null, errors: [] };
      } catch (error) {
        return { clause: null, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    retireClauseLibraryEntry: async (_: unknown, args: { id: string }, context: Context) => {
      try {
        const { data, error } = await context.supabase.rpc('document_clause_retire', { p_id: args.id });
        if (error) throw error;
        return data === true ? { success: true, errors: [] } : { success: false, errors: [fail('Clause was not found, or is already retired.', 'id', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },

    correctDocumentField: async (_: unknown, args: { fieldId: string; status: string; value?: unknown; note?: string | null }, context: Context) => {
      try {
        const row = await one(context, 'document_field_correct', {
          p_field_id: args.fieldId, p_status: args.status, p_value: args.value === undefined ? null : args.value, p_note: args.note ?? null,
        });
        return row ? { success: true, errors: [] } : { success: false, errors: [fail('Field was not found.', 'fieldId', 'NOT_FOUND')] };
      } catch (error) {
        return { success: false, errors: [failure(error, 'SAVE_FAILED')] };
      }
    },
  },
};
