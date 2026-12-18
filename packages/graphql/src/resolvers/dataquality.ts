import { isMissingFunction } from '../lib/missing-function';
import { GraphQLResolveInfo, Kind, SelectionSetNode } from 'graphql';
import { Context } from '../context';
import { supabaseContextReader, workOutContexts } from '../lib/record-context';
import { gateHolds, gateSummary, type GateScopeArgs } from '../lib/gate-holds';

function dq(context: Context) {
  return context.supabase.schema('data_quality');
}

const AVAILABILITY_LISTS = new Set(['missingEntities', 'resolvedEntities', 'introducedEntities']);

/** "My records": sent only when asked for, so a read of every record is unchanged. */
function mineArg(mine: boolean | null | undefined) {
  return mine ? { p_mine: true } : {};
}

/** Field names selected under a selection set, following fragments. */
function selectedFields(set: SelectionSetNode | undefined, info: GraphQLResolveInfo, out = new Map<string, SelectionSetNode | undefined>()) {
  for (const selection of set?.selections || []) {
    if (selection.kind === Kind.FIELD) out.set(selection.name.value, selection.selectionSet);
    else if (selection.kind === Kind.INLINE_FRAGMENT) selectedFields(selection.selectionSet, info, out);
    else selectedFields(info.fragments[selection.name.value]?.selectionSet, info, out);
  }
  return out;
}

/** The record lists this query reads. The dashboard skips building the ones it does not. */
function dashboardSections(info: GraphQLResolveInfo): string[] {
  const sections: string[] = [];
  for (const node of info.fieldNodes) {
    const fields = selectedFields(node.selectionSet, info);
    if (fields.has('entities') && !sections.includes('entities')) sections.push('entities');
    const availability = selectedFields(fields.get('availability'), info);
    if ([...availability.keys()].some((name) => AVAILABILITY_LISTS.has(name)) && !sections.includes('availabilityEntities')) {
      sections.push('availabilityEntities');
    }
  }
  return sections;
}

export const dataQualityResolvers = {
  Query: {
    dqRuleWriteAccess: async (_: any, __: any, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_write_access');
      if (error) throw error;
      const row = (data || {}) as any;
      return { client: row.client === true, shared: row.shared === true, clientId: row.clientId || null };
    },

    // The rules in force for the caller's client: shared ones (marked when the client switched one off) and the client's own.
    dqRules: async (_: any, args: any, context: Context) => {
      const { filter } = args;
      const { data, error } = await context.supabase.rpc('dq_rules_for_client', { p_domain_code: filter?.domainCode || null, p_client_id: null });
      if (error) throw error;
      let rows = ((data as any[] | null) || []).map((row) => mapDQRuleRow(row, row.attribute_code || null));
      if (filter) {
        if (filter.ruleCode?.equals) rows = rows.filter((rule) => rule.ruleCode === filter.ruleCode.equals);
        if (filter.domainCode) rows = rows.filter((rule) => rule.domainCode === filter.domainCode);
        if (filter.ruleType) rows = rows.filter((rule) => rule.ruleType === filter.ruleType);
        if (filter.severity) rows = rows.filter((rule) => rule.severity === filter.severity);
        if (filter.isActive !== undefined) rows = rows.filter((rule) => rule.isActive === filter.isActive);
      }
      return rows.sort((a, b) => a.ruleCode.localeCompare(b.ruleCode));
    },

    // What gating rules held out of the golden record: the Quality card's line and the Gated list.
    dqGateSummary: async (_: any, args: GateScopeArgs, context: Context) => gateSummary(context, args),
    dqGateHolds: async (_: any, args: GateScopeArgs & { ruleId: string; limit?: number | null; offset?: number | null }, context: Context) => gateHolds(context, args),

    dqRule: async (_: any, args: { id: string }, context: Context) => {
      const { data, error } = await dq(context).from('dq_rules').select('*').eq('id', args.id).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const [rule] = await mapDQRuleRows(context, [data]);
      return rule;
    },
    
    dqRulePreview: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      const { data, error } = await context.supabase.rpc('dq_rule_preview', {
        p_domain_code: input.domainCode || null,
        p_expression: String(input.ruleExpression || ''),
        p_attribute_code: input.attributeCode || null,
        p_columns: input.columns || null,
        p_as_of: input.asOfDate || null,
        p_outcome: input.outcome || 'FAIL',
        p_limit: input.limit ?? 20,
        p_offset: input.offset ?? 0,
      });
      if (error) throw new Error(error.message);
      const preview = (data || {}) as { total?: number; passed?: number; failed?: number; rows?: unknown[] };
      return {
        total: preview.total ?? 0,
        passed: preview.passed ?? 0,
        failed: preview.failed ?? 0,
        rows: preview.rows || [],
      };
    },

    staleAttributes: async (
      _: any,
      args: { domainCode?: string | null; olderThanDays?: number | null; asOfDate?: string | null; knowledgeDate?: string | null; entityId?: string | null; mine?: boolean | null },
      context: Context,
    ) => {
      const olderThanDays = Math.min(Math.max(args.olderThanDays ?? 30, 1), 3650);
      const ask = {
        p_domain_code: args.domainCode || null,
        p_older_than_days: olderThanDays,
        p_as_of_date: args.asOfDate || null,
        p_knowledge_date: args.knowledgeDate || null,
        p_entity_id: args.entityId || null,
        ...mineArg(args.mine),
      };
      // Kept until something it reads changes (20270720100000); the live function until the database has it.
      let { data, error } = await context.supabase.rpc('stale_attributes_kept', ask);
      if (error && isMissingFunction(error)) ({ data, error } = await context.supabase.rpc('stale_attributes', ask));
      if (error) throw error;
      const report = (data || {}) as {
        olderThanDays?: number;
        asOfDate?: string;
        count?: number;
        attributes?: unknown[];
      };
      return {
        olderThanDays: report.olderThanDays ?? olderThanDays,
        asOfDate: report.asOfDate || args.asOfDate || new Date().toISOString().slice(0, 10),
        count: report.count ?? 0,
        attributes: report.attributes || [],
      };
    },

    recordContexts: async (_: any, args: { entityIds: string[]; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) => {
      const asOf = args.asOfDate || new Date().toISOString().slice(0, 10);
      return workOutContexts(supabaseContextReader(context.supabase, asOf, args.knowledgeDate || ''), args.entityIds || []);
    },

    dataQualityDashboard: async (_: any, args: { domainCode?: string | null; fromDate?: string | null; toDate?: string | null; knowledgeDate?: string | null; entityId?: string | null; mine?: boolean | null }, context: Context, info: GraphQLResolveInfo) => {
      const ask = {
        p_domain_code: args.domainCode || null,
        p_from_date: args.fromDate || null,
        p_to_date: args.toDate || null,
        p_knowledge_date: args.knowledgeDate || null,
        p_entity_id: args.entityId || null,
        p_sections: dashboardSections(info),
        ...mineArg(args.mine),
      };
      // The answer kept for up to a minute per caller scope (20270101130000); the live
      // function until the database has it.
      let { data, error } = await context.supabase.rpc('data_quality_dashboard_kept', ask);
      if (error && isMissingFunction(error)) ({ data, error } = await context.supabase.rpc('data_quality_dashboard', ask));
      if (error) throw error;
      return data;
    },

    // Every override in effect, for the Overrides card's All: the dashboard answer worked out with
    // only its overrides part, kept apart from the dashboard's own.
    dqOverrideMatches: async (_: any, args: { domainCode?: string | null; fromDate?: string | null; toDate?: string | null; knowledgeDate?: string | null; entityId?: string | null; mine?: boolean | null }, context: Context) => {
      const ask = {
        p_domain_code: args.domainCode || null,
        p_from_date: args.fromDate || null,
        p_to_date: args.toDate || null,
        p_knowledge_date: args.knowledgeDate || null,
        p_entity_id: args.entityId || null,
        p_sections: ['allOverrides', 'overridesOnly'],
        ...mineArg(args.mine),
      };
      const { data, error } = await context.supabase.rpc('data_quality_dashboard_kept', ask);
      if (error) throw error;
      return ((data || {}) as { overrideMatches?: unknown[] }).overrideMatches || [];
    },

    dqAvailabilityDetail: async (
      _: any,
      args: { attributeCode: string; domainCode?: string | null; fromDate?: string | null; toDate?: string | null; knowledgeDate?: string | null; entityId?: string | null; mine?: boolean | null },
      context: Context,
    ) => {
      const { data, error } = await context.supabase.rpc('dq_availability_detail', {
        p_attribute_code: args.attributeCode,
        p_domain_code: args.domainCode || null,
        p_from_date: args.fromDate || null,
        p_to_date: args.toDate || null,
        p_knowledge_date: args.knowledgeDate || null,
        p_entity_id: args.entityId || null,
        ...mineArg(args.mine),
      });
      if (error) throw error;
      const detail = (data || {}) as { missingEntities?: unknown[]; resolvedEntities?: unknown[]; introducedEntities?: unknown[] };
      return {
        missingEntities: detail.missingEntities || [],
        resolvedEntities: detail.resolvedEntities || [],
        introducedEntities: detail.introducedEntities || [],
      };
    },

    dqExceptions: async (_: any, args: any, context: Context) => {
      const { filter, pagination } = args;
      
      let query = context.supabase.from('dq_exceptions').select(`
        *,
        dq_rules!inner(rule_code, rule_name, rule_type, rule_severity),
        master_entities!inner(entity_code, entity_name, domain_code)
      `, { count: 'exact' });
      
      if (filter) {
        if (filter.ruleId?.equals) query = query.eq('rule_id', filter.ruleId.equals);
        if (filter.entityId?.equals) query = query.eq('entity_id', filter.entityId.equals);
        if (filter.domainCode) query = query.eq('master_entities.domain_code', filter.domainCode);
        if (filter.severity) query = query.eq('severity', filter.severity);
        if (filter.status) query = query.eq('status', filter.status);
      }
      
      const limit = pagination?.first || 20;
      // A cursor is the index of the last row returned, so the next page starts after it.
        const offset = pagination?.after ? parseInt(atob(pagination.after), 10) + 1 : 0;
      
      query = query.range(offset, offset + limit - 1).order('detected_at', { ascending: false });
      
      const { data, error, count } = await query;
      if (error) throw error;
      
      const edges = (data || []).map((row: any, index: number) => ({
        node: mapDQExceptionRow(row),
        cursor: btoa(String(offset + index)),
      }));
      
      return {
        edges,
        pageInfo: { hasNextPage: (offset + limit) < (count || 0), hasPreviousPage: offset > 0, startCursor: edges[0]?.cursor, endCursor: edges[edges.length - 1]?.cursor },
        totalCount: count || 0,
      };
    },
    
  },
  
  Mutation: {
    // Rules are saved through dq_rule_save, which decides who may: a client's own rule needs dq.manage there, a shared rule a tenant admin.
    createDQRule: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      try {
        const { data, error } = await context.supabase.rpc('dq_rule_save', {
          p_id: null,
          p_scope: input.scope || 'CLIENT',
          p_client_id: input.clientId || null,
          p_rule_code: String(input.ruleCode || '').trim(),
          p_rule_name: String(input.ruleName || '').trim(),
          p_domain_code: input.domainCode || null,
          p_attribute_code: input.attributeCode || null,
          p_rule_type: input.ruleType,
          p_severity: input.severity,
          p_rule_expression: String(input.ruleExpression || '').trim(),
          p_rule_description: input.ruleDescription || null,
          p_threshold_value: input.thresholdValue ?? null,
          p_is_active: true,
          p_auto_remediate: input.autoRemediate || false,
        });
        if (error) throw error;
        return { rule: mapDQRuleRow(data, (data as any)?.attribute_code || null), errors: [] };
      } catch (error: any) {
        return { rule: null, errors: [{ field: '', message: error.message, code: error.code === '42501' ? 'FORBIDDEN' : 'CREATE_FAILED' }] };
      }
    },

    updateDQRule: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      try {
        const { data, error } = await context.supabase.rpc('dq_rule_save', {
          p_id: input.id,
          p_scope: null,
          p_client_id: null,
          p_rule_code: null,
          p_rule_name: input.ruleName === undefined ? null : String(input.ruleName || '').trim(),
          // An empty string clears the entity type or attribute; null keeps it.
          p_domain_code: input.domainCode === undefined ? null : input.domainCode || '',
          p_attribute_code: input.attributeCode === undefined ? null : input.attributeCode || '',
          p_rule_type: input.ruleType ?? null,
          p_severity: input.severity ?? null,
          p_rule_expression: input.ruleExpression === undefined ? null : String(input.ruleExpression || '').trim(),
          p_rule_description: input.ruleDescription === undefined ? null : input.ruleDescription || '',
          p_threshold_value: input.thresholdValue ?? null,
          p_is_active: input.isActive ?? null,
          p_auto_remediate: input.autoRemediate ?? null,
        });
        if (error) throw error;
        return { rule: mapDQRuleRow(data, (data as any)?.attribute_code || null), errors: [] };
      } catch (error: any) {
        const code = error.code === 'P0002' ? 'NOT_FOUND' : error.code === '42501' ? 'FORBIDDEN' : 'UPDATE_FAILED';
        return { rule: null, errors: [{ field: code === 'NOT_FOUND' ? 'id' : '', message: error.message, code }] };
      }
    },

    setDQRuleForClient: async (_: any, args: { ruleId: string; active: boolean; reason?: string | null; clientId?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_set_for_client', {
        p_rule_id: args.ruleId, p_active: args.active, p_reason: args.reason || null, p_client_id: args.clientId || null,
      });
      if (error) return { rule: null, errors: [{ field: '', message: error.message, code: error.code === '42501' ? 'FORBIDDEN' : 'SAVE_FAILED' }] };
      return { rule: mapDQRuleRow(data, (data as any)?.attribute_code || null), errors: [] };
    },

    // Gating is switched on its own call, which re-decides every record the rule checks.
    setDQRuleGating: async (_: any, args: { ruleId: string; gates: boolean }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_set_gating', { p_rule_id: args.ruleId, p_gates: args.gates === true });
      if (error) return { rule: null, errors: [{ field: '', message: error.message, code: error.code === '42501' ? 'FORBIDDEN' : 'SAVE_FAILED' }] };
      return { rule: mapDQRuleRow(data, (data as any)?.attribute_code || null), errors: [] };
    },

    // Keep golden (KEEP) or Raise with source (RAISE) on a held value. Accepting it is a manual value.
    decideGateHold: async (_: any, args: { holdId: string; action: string; note?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_gate_hold_decide', { p_hold_id: args.holdId, p_action: args.action, p_note: args.note ?? null });
      if (error) return { success: false, status: null, errors: [{ field: '', message: error.message, code: error.code === '42501' ? 'FORBIDDEN' : 'SAVE_FAILED' }] };
      return { success: true, status: (data as any)?.status ?? null, errors: [] };
    },

    forkDQRule: async (_: any, args: { ruleId: string; reason: string; clientId?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_fork', {
        p_rule_id: args.ruleId, p_reason: args.reason || null, p_client_id: args.clientId || null,
      });
      if (error) return { rule: null, errors: [{ field: '', message: error.message, code: error.code === '42501' ? 'FORBIDDEN' : 'SAVE_FAILED' }] };
      return { rule: mapDQRuleRow(data, (data as any)?.attribute_code || null), errors: [] };
    },

    recordDQDisposition: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      const status = String(input.status || '');
      const allowed = ['WAIVED', 'FALSE_POSITIVE', 'OPEN', 'IN_REVIEW'];
      if (!allowed.includes(status)) {
        return { success: false, exceptionId: null, errors: [{ field: 'status', message: 'Choose waive, not an issue, or reopen.', code: 'INVALID_STATUS' }] };
      }
      if ((status === 'WAIVED' || status === 'FALSE_POSITIVE') && !String(input.resolutionNotes || '').trim()) {
        return { success: false, exceptionId: null, errors: [{ field: 'resolutionNotes', message: 'Add a short note so the next person knows why this was accepted.', code: 'NOTE_REQUIRED' }] };
      }
      try {
        const { data: rule, error: ruleError } = await dq(context)
          .from('dq_rules')
          .select('id, rule_name, rule_severity, attribute_id')
          .eq('id', input.ruleId)
          .single();
        if (ruleError || !rule) throw ruleError || new Error('Rule not found');

        const asOf = input.asOf || new Date().toISOString().slice(0, 10);
        const notes = String(input.resolutionNotes || '').trim() || null;
        const { data: existing, error: existingError } = await dq(context)
          .from('dq_exceptions')
          .select('id')
          .eq('rule_id', input.ruleId)
          .eq('entity_id', input.entityId)
          .order('detected_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (existingError) throw existingError;

        const patch = {
          status,
          resolution_notes: notes,
          resolved_at: status === 'OPEN' ? null : new Date().toISOString(),
          resolved_by: status === 'OPEN' ? null : context.user?.id || null,
          valid_from: asOf,
          valid_to: '9999-12-31',
          updated_at: new Date().toISOString(),
        };

        if (existing?.id) {
          const { error } = await dq(context).from('dq_exceptions').update(patch).eq('id', existing.id);
          if (error) throw error;
          return { success: true, exceptionId: existing.id, errors: [] };
        }

        const { data, error } = await dq(context)
          .from('dq_exceptions')
          .insert({
            rule_id: rule.id,
            entity_id: input.entityId,
            attribute_id: rule.attribute_id,
            exception_type: status,
            exception_message: notes || rule.rule_name,
            severity: rule.rule_severity,
            ...patch,
          })
          .select('id')
          .single();
        if (error) throw error;
        return { success: true, exceptionId: data.id, errors: [] };
      } catch (error: any) {
        return { success: false, exceptionId: null, errors: [{ field: '', message: error.message, code: 'DISPOSITION_FAILED' }] };
      }
    },

    resolveConsensus: async (_: any, args: { input: { entityId: string; attributeCode: string; asOf?: string | null; keptValue: string; reason?: string | null; note: string } }, context: Context) => {
      const { input } = args;
      if (!String(input.note || '').trim()) {
        return { success: false, resolutionId: null, acceptedCount: 0, errors: [{ field: 'note', message: 'A resolution note is required.', code: 'NOTE_REQUIRED' }] };
      }
      // data_quality.resolve_consensus reads the field's disagreements from the dashboard itself.
      const { data, error } = await dq(context).rpc('resolve_consensus', {
        p_entity_id: input.entityId,
        p_attribute_code: input.attributeCode,
        p_as_of: input.asOf || new Date().toISOString().slice(0, 10),
        p_kept_value: input.keptValue,
        p_reason: input.reason || null,
        p_note: input.note,
      });
      if (error) {
        return { success: false, resolutionId: null, acceptedCount: 0, errors: [{ field: '', message: error.message, code: error.code === '40001' ? 'GOLDEN_CHANGED' : 'RESOLVE_FAILED' }] };
      }
      const result = (data || {}) as { resolutionId?: string | null; acceptedCount?: number };
      return { success: true, resolutionId: result.resolutionId ?? null, acceptedCount: result.acceptedCount ?? 0, errors: [] };
    },

    reopenConsensus: async (_: any, args: { input: { entityId: string; attributeCode: string; asOf?: string | null } }, context: Context) => {
      const { input } = args;
      const { data, error } = await dq(context).rpc('reopen_consensus', {
        p_entity_id: input.entityId,
        p_attribute_code: input.attributeCode,
        p_as_of: input.asOf || new Date().toISOString().slice(0, 10),
      });
      if (error) {
        return { success: false, reopenedCount: 0, errors: [{ field: '', message: error.message, code: 'REOPEN_FAILED' }] };
      }
      return { success: true, reopenedCount: Number(data) || 0, errors: [] };
    },

    resolveDQException: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      try {
        const { error } = await dq(context)
          .from('dq_exceptions')
          .update({
            status: input.status, resolution_notes: input.resolutionNotes,
            resolved_at: new Date().toISOString(), resolved_by: context.user?.id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', input.exceptionId);
        
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: '', message: error.message, code: 'RESOLVE_FAILED' }] };
      }
    },

    confirmAttributeReceipt: async (
      _: any,
      args: { entityId: string; attributeCode: string },
      context: Context,
    ) => {
      try {
        const { data, error } = await context.supabase.rpc('confirm_attribute_receipt', {
          p_entity_id: args.entityId,
          p_attribute_code: args.attributeCode,
        });
        if (error) throw error;
        return { success: true, receivedAt: data, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          receivedAt: null,
          errors: [{ field: '', message: error.message, code: 'RECEIPT_FAILED' }],
        };
      }
    },
  },
};

async function resolveAttributeId(context: Context, attributeCode: string | null | undefined) {
  const code = String(attributeCode || '').trim();
  if (!code) return null;
  const { data, error } = await context.supabase
    .schema('metadata_register')
    .from('attribute_register')
    .select('id')
    .eq('attribute_code', code)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`Unknown attribute ${code}`);
  return data.id;
}

async function mapDQRuleRows(context: Context, rows: any[]) {
  const ids = [...new Set(rows.map((row) => row.attribute_id).filter(Boolean))];
  const codes = new Map<string, string>();
  if (ids.length) {
    const { data, error } = await context.supabase
      .schema('metadata_register')
      .from('attribute_register')
      .select('id, attribute_code')
      .in('id', ids);
    if (error) throw error;
    for (const attribute of data || []) codes.set(attribute.id, attribute.attribute_code);
  }
  return rows.map((row) => mapDQRuleRow(row, codes.get(row.attribute_id) || null));
}

function mapDQRuleRow(row: any, attributeCode: string | null = null): any {
  return {
    id: row.id, ruleCode: row.rule_code, ruleName: row.rule_name,
    domainCode: row.domain_code, attributeCode,
    ruleType: row.rule_type, severity: row.rule_severity,
    ruleExpression: row.rule_expression, ruleDescription: row.rule_description,
    thresholdValue: row.threshold_value, isActive: row.is_active,
    autoRemediate: row.auto_remediate, metadata: row.metadata,
    gatesGolden: row.gates_golden === true,
    createdAt: row.created_at, updatedAt: row.updated_at,
    scope: row.client_id ? 'CLIENT' : 'SHARED',
    clientId: row.client_id || null,
    offForClient: row.off_for_client === true,
    canChange: row.can_change === true,
    canSwitch: row.can_switch === true,
    offReason: row.off_reason || null,
    canFork: row.can_fork === true,
    ownCopyCode: row.own_copy_code || null,
    forkedFromCode: row.forked_from_code || null,
    forkedFromName: row.forked_from_name || null,
    forkedAt: row.forked_at || null,
    sharedChangedSinceFork: row.shared_changed_since_fork === true,
  };
}

function mapDQExceptionRow(row: any): any {
  return {
    id: row.id, ruleId: row.rule_id,
    rule: { id: row.dq_rules?.id, ruleCode: row.dq_rules?.rule_code, ruleName: row.dq_rules?.rule_name, ruleType: row.dq_rules?.rule_type, severity: row.dq_rules?.rule_severity },
    entityId: row.entity_id, entityCode: row.master_entities?.entity_code,
    entityName: row.master_entities?.entity_name, domainCode: row.master_entities?.domain_code,
    attributeId: row.attribute_id, exceptionType: row.exception_type,
    exceptionMessage: row.exception_message, expectedValue: row.expected_value,
    actualValue: row.actual_value, severity: row.severity, status: row.status,
    assignedTo: row.assigned_to, resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by, resolutionNotes: row.resolution_notes,
    detectedAt: row.detected_at, validFrom: row.valid_from, validTo: row.valid_to,
    metadata: row.metadata, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
