import { Context } from '../context';
import { ComplianceEngine } from '../lib/compliance-engine';
import { assertAllocationInputsOnDeal, loadAllocationDraft, loadDealScoreAnchors, previewFromDraft, stageAllocationWhatIf } from '../lib/allocation-store';
import { adjustments as allocationAdjustments, holds as allocationHolds } from './allocation';
import { assertMayScoreDeal, runDealHypo, type DealScoreArgs } from '../lib/deal-hypo';
import { assertWhatIfKnowledge, dealSurfaceResults, loadDealScorePlans, ownRulesFilter, ruleVersionsAt, scoreDealFunds } from '../lib/deal-compliance';
import { conditionValueKey, type RelationshipHopRef } from '../lib/compliance-population';
import { parseFundBoardResultPayload, selectLatestFundResults } from '../lib/fund-board-results';
import { knowledgeInstant } from '../lib/fund-surface';
import { bookedScenario } from '../lib/deal-bookings';
import { quoteWithoutBookedPar } from '../lib/compliance-capacity';
import { ok } from '../lib/db-result';
import { fundQuoteFromLines, fundsInTreeOrder, looksLikeId, mapWithLimit, pickSecurity, type SecurityRow } from '../lib/security-capacity';
import { solveCapacityLines } from '../lib/allocation-store';
import { conditionRow, populationRows, toSnakeDim } from '../lib/condition-rows';
import { groupBy, loaderFor } from '../lib/request-loaders';
import { callerClientId, enqueueJob } from './jobs';

// `compliance` lives in a non-public Postgres schema; every call must go
// through `.schema('compliance')` first (same convention as tenancy.ts /
// source.ts -- supabase-js only supports schema switching via
// `.schema(name).from(table)` / `.schema(name).rpc(fn)`).
function cx(context: Context) {
  return context.supabase.schema('compliance');
}

export const complianceResolvers = {
  Query: {
    complianceRules: async (_: any, args: { filter?: any }, context: Context) => {
      let query = cx(context).from('rules').select('*').order('created_at', { ascending: false });

      if (args.filter?.ruleCode?.equals) query = query.eq('rule_code', args.filter.ruleCode.equals);
      if (args.filter?.ruleCode?.contains) query = query.ilike('rule_code', `%${args.filter.ruleCode.contains}%`);
      if (args.filter?.ruleCategory) query = query.eq('rule_category', args.filter.ruleCategory);
      if (args.filter?.anchorDomainCode) query = query.eq('anchor_domain_code', args.filter.anchorDomainCode);
      if (args.filter?.isActive !== undefined) query = query.eq('is_active', args.filter.isActive);

      const { data, error } = await query;
      if (error) {
        console.error('Error fetching compliance rules:', error);
        throw new Error('Failed to fetch compliance rules');
      }
      return (data || []).map(mapRule);
    },

    complianceRule: async (_: any, args: { id?: string; ruleCode?: string }, context: Context) => {
      let query = cx(context).from('rules').select('*');
      if (args.id) query = query.eq('id', args.id);
      else if (args.ruleCode) query = query.eq('rule_code', args.ruleCode);
      else throw new Error('Must provide id or ruleCode');

      const { data, error } = await query.maybeSingle();
      if (error) {
        console.error('Error fetching compliance rule:', error);
        throw new Error('Failed to fetch compliance rule');
      }
      return data ? mapRule(data) : null;
    },

    complianceEvaluationRuns: async (_: any, args: { ruleId?: string; first?: number }, context: Context) => {
      let query = cx(context).from('rule_evaluation_runs').select('*').order('started_at', { ascending: false });
      if (args.ruleId) query = query.eq('rule_id', args.ruleId);
      query = query.limit(args.first || 20);

      const { data, error } = await query;
      if (error) {
        console.error('Error fetching compliance evaluation runs:', error);
        throw new Error('Failed to fetch compliance evaluation runs');
      }
      return (data || []).map(mapRun);
    },

    complianceEvaluationRun: async (_: any, args: { id: string }, context: Context) => {
      const { data, error } = await cx(context).from('rule_evaluation_runs').select('*').eq('id', args.id).maybeSingle();
      if (error) {
        console.error('Error fetching compliance evaluation run:', error);
        throw new Error('Failed to fetch compliance evaluation run');
      }
      return data ? mapRun(data) : null;
    },

    complianceResults: async (_: any, args: { filter?: any; pagination?: any }, context: Context) => {
      let query = cx(context).from('rule_evaluation_results').select('*', { count: 'exact' }).order('evaluated_at', { ascending: false });

      if (args.filter?.ruleId?.equals) query = query.eq('rule_id', args.filter.ruleId.equals);
      if (args.filter?.anchorEntityId?.equals) query = query.eq('anchor_entity_id', args.filter.anchorEntityId.equals);
      if (args.filter?.status) query = query.eq('status', args.filter.status);
      if (args.filter?.runId?.equals) query = query.eq('run_id', args.filter.runId.equals);

      // The same offset cursor the other connections use. At most 500 a page.
      const first = Math.min(Math.max(Number(args.pagination?.first) || 50, 1), 500);
      const after = args.pagination?.after ? parseInt(atob(args.pagination.after), 10) : -1;
      const offset = Number.isFinite(after) && after >= 0 ? after + 1 : 0;
      query = query.range(offset, offset + first - 1);

      const { data, error, count } = await query;
      if (error) {
        console.error('Error fetching compliance results:', error);
        throw new Error('Failed to fetch compliance results');
      }

      const edges = (data || []).map((row: any, index: number) => ({ node: mapResult(row), cursor: btoa(String(offset + index)) }));
      return {
        edges,
        pageInfo: {
          hasNextPage: (count || 0) > offset + edges.length,
          hasPreviousPage: offset > 0,
          startCursor: edges[0]?.cursor ?? null,
          endCursor: edges[edges.length - 1]?.cursor ?? null,
        },
        totalCount: count || 0,
      };
    },

    complianceResultContributors: async (_: any, args: { resultId: string }, context: Context) => {
      return loadResultContributors(context, args.resultId);
    },

    complianceResultExplanation: async (_: any, args: { resultId: string }, context: Context) => {
      return loadResultExplanation(context, args.resultId);
    },

    complianceResultLineRecords: async (_: any, args: { resultId: string; side: string; lineOrder: number }, context: Context) => {
      return loadResultLineRecords(context, args.resultId, args.side, args.lineOrder);
    },

    compliancePopulationPreview: async (_: any, args: { input: any }, context: Context) => {
      return previewPopulation(context, args.input);
    },

    complianceTargetBoard: async (_: any, args: { domainCode?: string | null; entityIds?: string[] | null; includeDescendants?: boolean | null }, context: Context) => {
      return loadTargetBoard(context, args.domainCode || null, scopeOf(args.entityIds), Boolean(args.includeDescendants));
    },

    complianceDashboard: async (_: any, args: { asOfDate?: string | null; knowledgeDate?: string | null; domainCode?: string | null; entityIds?: string[] | null }, context: Context) => {
      return loadComplianceDashboard(context, args.asOfDate || null, args.knowledgeDate || null, args.domainCode || null, scopeOf(args.entityIds));
    },

    evaluateComplianceProforma: async (_: any, args: {
      anchorEntityId: string;
      legs: Array<{ securityId?: string | null; securityCode?: string | null; par: number; attributes?: Record<string, unknown> | null }>;
      asOfDate: string;
      knowledgeDate?: string | null;
      sourceScope?: string | null;
      ruleCodes?: string[] | null;
    }, context: Context) => {
      try {
        const engine = new ComplianceEngine(context.supabase);
        const score = await engine.evaluateProforma({
          anchorEntityId: args.anchorEntityId,
          legs: args.legs,
          asOfDate: args.asOfDate,
          knowledgeDate: args.knowledgeDate || undefined,
          sourceScope: args.sourceScope,
          ruleCodes: args.ruleCodes,
        });
        return { ...score, errors: [] };
      } catch (error: any) {
        console.error('Error evaluating compliance proforma:', error);
        return { approved: false, lines: [], errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }] };
      }
    },

    complianceSnapshot: async (_: any, args: {
      anchorEntityId: string;
      asOfDate: string;
      knowledgeDate?: string | null;
      sourceScope?: string | null;
      ruleCodes?: string[] | null;
    }, context: Context) => {
      try {
        const engine = new ComplianceEngine(context.supabase);
        const lines = await engine.proformaSnapshot({
          anchorEntityId: args.anchorEntityId,
          legs: [],
          asOfDate: args.asOfDate,
          knowledgeDate: args.knowledgeDate || undefined,
          sourceScope: args.sourceScope,
          ruleCodes: args.ruleCodes,
        });
        return { lines, errors: [] };
      } catch (error: any) {
        console.error('Error scoring the compliance snapshot:', error);
        return { lines: [], errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }] };
      }
    },

    investmentCapacity: async (_: any, args: {
      anchorEntityId: string;
      securityId?: string | null;
      securityCode?: string | null;
      asOfDate: string;
      knowledgeDate?: string | null;
      sourceScope?: string | null;
      ruleCodes?: string[] | null;
      limitKind?: string | null;
      legs?: Array<{ securityId?: string | null; securityCode?: string | null; par: number; attributes?: Record<string, unknown> | null }> | null;
      probeAttributes?: Record<string, unknown> | null;
      probeParAttributes?: string[] | null;
      bookedPar?: number | null;
    }, context: Context) => {
      try {
        const requested = args.limitKind ? args.limitKind.toUpperCase() : 'HARD';
        if (requested !== 'HARD' && requested !== 'SOFT') {
          throw new Error('limitKind is HARD or SOFT');
        }
        const engine = new ComplianceEngine(context.supabase);
        const quote = await engine.investmentCapacity({
          anchorEntityId: args.anchorEntityId,
          securityId: args.securityId,
          securityCode: args.securityCode,
          asOfDate: args.asOfDate,
          knowledgeDate: args.knowledgeDate || undefined,
          sourceScope: args.sourceScope,
          ruleCodes: args.ruleCodes,
          limitKind: requested,
          legs: args.legs,
          probeAttributes: args.probeAttributes,
          probeParAttributes: args.probeParAttributes,
        });
        // The anchor's book already holds the commitment being sized; the caller counts it again.
        return { ...quoteWithoutBookedPar(quote, args.bookedPar), errors: [] };
      } catch (error: any) {
        console.error('Error calculating investment capacity:', error);
        return {
          capacityPar: null,
          bindingRuleCode: null,
          bindingGroup: null,
          lines: [],
          errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }],
        };
      }
    },

    securityCapacity: async (_: any, args: {
      security: string;
      asOfDate: string;
      knowledgeDate?: string | null;
      limitKind?: string | null;
    }, context: Context) => {
      return loadSecurityCapacity(context, args);
    },
  },

  Mutation: {
    createComplianceRule: async (_: any, args: { input: any }, context: Context) => {
      try {
        const { input } = args;
        const { data, error } = await cx(context)
          .from('rules')
          .insert({
            rule_code: input.ruleCode,
            rule_name: input.ruleName,
            rule_category: input.ruleCategory,
            anchor_domain_code: input.anchorDomainCode,
            applies_to_all: input.appliesToAll ?? true,
            description: input.description,
            metadata: input.metadata || {},
            created_by: context.user?.id,
          })
          .select()
          .single();

        if (error) throw error;
        return { rule: mapRule(data), errors: [] };
      } catch (error: any) {
        console.error('Error creating compliance rule:', error);
        return { rule: null, errors: [{ field: 'general', message: error.message, code: 'CREATE_FAILED' }] };
      }
    },

    updateComplianceRule: async (_: any, args: { id: string; input: any }, context: Context) => {
      try {
        const { id, input } = args;
        const updateData: any = { updated_at: new Date().toISOString() };
        if (input.ruleName !== undefined) updateData.rule_name = input.ruleName;
        if (input.ruleCategory !== undefined) updateData.rule_category = input.ruleCategory;
        if (input.appliesToAll !== undefined) updateData.applies_to_all = input.appliesToAll;
        if (input.isActive !== undefined) updateData.is_active = input.isActive;
        if (input.description !== undefined) updateData.description = input.description;
        if (input.metadata !== undefined) updateData.metadata = input.metadata;

        const { data, error } = await cx(context).from('rules').update(updateData).eq('id', id).select().single();
        if (error) throw error;
        return { rule: mapRule(data), errors: [] };
      } catch (error: any) {
        console.error('Error updating compliance rule:', error);
        return { rule: null, errors: [{ field: 'general', message: error.message, code: 'UPDATE_FAILED' }] };
      }
    },

    deleteComplianceRule: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { error } = await cx(context).from('rules').delete().eq('id', args.id);
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error: any) {
        console.error('Error deleting compliance rule:', error);
        return { success: false, errors: [{ field: 'general', message: error.message, code: 'DELETE_FAILED' }] };
      }
    },

    createComplianceRuleVersion: async (_: any, args: { input: any }, context: Context) => {
      try {
        const { input } = args;

        // The live version is read only for the settings a new version inherits.
        // It is not closed: resolve_rule_version prefers the higher version from
        // its valid_from, so the live one stays in effect until then.
        const { data: existingVersions, error: existingError } = await cx(context)
          .from('rule_versions')
          .select('id, version_number, limit_direction, consolidate_descendants')
          .eq('rule_id', input.ruleId)
          .order('version_number', { ascending: false })
          .limit(1);
        if (existingError) throw existingError;
        const previous = existingVersions?.[0];

        // Direction is set on the fund limit. Keep the previous version's value only
        // so a test that has not been given a fund limit yet still breaches the same way.
        const limitDirection = input.limitDirection || previous?.limit_direction || null;
        // The editor does not show fund consolidation, so a new version keeps the previous setting.
        // A parent fund's limits measure the aggregate, so a new rule rolls its child funds up.
        const consolidateDescendants = typeof input.consolidateDescendants === 'boolean'
          ? input.consolidateDescendants
          : previous ? Boolean(previous.consolidate_descendants) : true;

        const version = {
          valid_from: input.validFrom,
          valid_to: input.validTo || '9999-12-31',
          rule_name: input.ruleName,
          description: input.description,
          change_reason: input.changeReason,
          base_domain_code: input.baseDomainCode,
          base_rollup_path: toSnakeHops(input.baseRollupPath),
          group_by_path: toSnakeHops(input.groupByPath),
          group_by_attribute_code: input.groupByAttributeCode,
          numerator_attribute_code: input.numeratorAttributeCode,
          numerator_aggregation: input.numeratorAggregation,
          numerator_dimension: toSnakeDim(input.numeratorDimension),
          denominator_dimension: toSnakeDim(input.denominatorDimension),
          group_by_dimension: toSnakeDim(input.groupByDimension),
          result_transform: input.resultTransform || 'NONE',
          denominator_attribute_code: input.denominatorAttributeCode,
          denominator_aggregation: input.denominatorAggregation,
          denominator_scope: input.denominatorScope || 'SAME_GROUP',
          denominator_source: input.denominatorSource || 'BASE',
          denominator_constant_value: input.denominatorConstantValue,
          result_unit: input.resultUnit || 'RATIO',
          limit_direction: limitDirection,
          soft_limit_value: input.softLimitValue,
          hard_limit_value: input.hardLimitValue,
          hard_limit_attribute_code: input.hardLimitAttributeCode,
          soft_limit_factor: input.softLimitFactor,
          consolidate_descendants: consolidateDescendants,
          default_source_scope: input.defaultSourceScope || 'GOLDEN',
          metadata: input.metadata || {},
        };
        const conditions = (input.conditions || []).map((cond: any, idx: number) => {
          const { rule_version_id: _versionId, ...row } = conditionRow('', cond, { condition_order: cond.conditionOrder ?? idx + 1 });
          return row;
        });

        // One transaction: the version, its conditions and its measure lines are all saved or none is.
        const { data: versionId, error } = await cx(context).rpc('create_rule_version', {
          p_rule_id: input.ruleId,
          p_version: version,
          p_conditions: conditions,
          p_measure_lines: measureLineRows(input.measureLines || []),
        });
        if (error) throw error;
        if (!versionId) throw new Error('The rule version was not saved.');

        const { data: stored, error: readError } = await cx(context)
          .from('rule_versions')
          .select('*, conditions:rule_conditions(*)')
          .eq('id', versionId)
          .single();
        if (readError) throw readError;
        const [mapped] = await withMeasureLines(context, [stored]);
        return { version: mapped, errors: [] };
      } catch (error: any) {
        console.error('Error creating compliance rule version:', error);
        return { version: null, errors: [{ field: 'general', message: error.message, code: 'CREATE_FAILED' }] };
      }
    },

    createComplianceScopeAssignment: async (_: any, args: { input: any }, context: Context) => {
      try {
        const { input } = args;
        const { data, error } = await cx(context)
          .from('rule_scope_assignments')
          .insert({
            rule_id: input.ruleId,
            scope_type: input.scopeType,
            entity_id: input.entityId,
            include_children: input.includeChildren ?? false,
            notes: input.notes,
            created_by: context.user?.id,
          })
          .select()
          .single();

        if (error) throw error;
        return { scopeAssignment: mapScopeAssignment(data), errors: [] };
      } catch (error: any) {
        console.error('Error creating compliance scope assignment:', error);
        return { scopeAssignment: null, errors: [{ field: 'general', message: error.message, code: 'CREATE_FAILED' }] };
      }
    },

    upsertComplianceThreshold: async (_: any, args: { input: any }, context: Context) => {
      try {
        const input = args.input;
        // A target belongs to one record. There is no rule-wide limit, and a new
        // target takes no numbers from the rule: what is typed is the limit.
        if (!input.entityId) {
          return {
            threshold: null,
            errors: [{ field: 'entityId', message: 'A target must name the record it is for. Set it on each record that uses the rule.', code: 'ENTITY_REQUIRED' }],
          };
        }
        const row: Record<string, unknown> = {
          rule_id: input.ruleId,
          entity_id: input.entityId,
          group_value: input.groupValue ? String(input.groupValue).trim() : null,
          rank_from: input.rankFrom ?? null,
          rank_to: input.rankTo ?? null,
          soft_limit_value: input.softLimitValue ?? null,
          hard_limit_value: input.hardLimitValue ?? null,
          applies: input.applies !== false,
          notes: input.notes || null,
          updated_at: new Date().toISOString(),
        };
        if (input.limitDirection === 'MIN' || input.limitDirection === 'MAX') {
          row.limit_direction = input.limitDirection;
        } else if (!input.id) {
          row.limit_direction = 'MAX';
        }
        const query = input.id
          ? cx(context).from('rule_thresholds').update(row).eq('id', input.id)
          : cx(context).from('rule_thresholds').insert(row);
        const { data, error } = await query.select().single();
        if (error) throw error;
        return { threshold: mapThreshold(data), errors: [] };
      } catch (error: any) {
        console.error('Error saving compliance threshold:', error);
        return { threshold: null, errors: [{ field: 'general', message: error.message, code: 'SAVE_FAILED' }] };
      }
    },

    deleteComplianceThreshold: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { error } = await cx(context).from('rule_thresholds').delete().eq('id', args.id);
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error: any) {
        console.error('Error deleting compliance threshold:', error);
        return { success: false, errors: [{ field: 'general', message: error.message, code: 'DELETE_FAILED' }] };
      }
    },

    deleteComplianceScopeAssignment: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { error } = await cx(context).from('rule_scope_assignments').delete().eq('id', args.id);
        if (error) throw error;
        return { success: true, errors: [] };
      } catch (error: any) {
        console.error('Error deleting compliance scope assignment:', error);
        return { success: false, errors: [{ field: 'general', message: error.message, code: 'DELETE_FAILED' }] };
      }
    },

    evaluateComplianceRule: async (_: any, args: { input: any }, context: Context) => {
      try {
        if (!context.user) throw new Error('Not authenticated');
        const engine = new ComplianceEngine(context.supabase);
        const { run } = await engine.evaluateRule({
          ruleCode: args.input.ruleCode,
          asOfDate: args.input.asOfDate,
          knowledgeDate: args.input.knowledgeDate,
          sourceScope: args.input.sourceScope,
          triggeredBy: context.user?.id,
          anchorEntityId: args.input.entityId || undefined,
          scenarioCode: args.input.scenarioCode || undefined,
          allFunds: Boolean(args.input.allFunds),
        });

        const { data: ruleRow } = ok(await cx(context).from('rules').select('*').eq('id', run.ruleId).maybeSingle());

        return {
          run: {
            id: run.id,
            ruleId: run.ruleId,
            rule: ruleRow ? mapRule(ruleRow) : null,
            ruleVersionId: run.ruleVersionId,
            asOfDate: run.asOfDate,
            knowledgeDate: run.knowledgeDate,
            sourceScope: run.sourceScope,
            runStatus: run.runStatus,
            errorMessage: run.errorMessage,
            resultCount: run.resultCount,
            breachCount: run.breachCount,
            triggeredBy: run.triggeredBy,
            startedAt: run.startedAt,
            completedAt: run.completedAt,
          },
          errors: [],
        };
      } catch (error: any) {
        console.error('Error evaluating compliance rule:', error);
        return { run: null, errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }] };
      }
    },

    enqueueComplianceRun: async (_: any, args: { input: { ruleCodes?: string[]; asOfDate: string; knowledgeDate?: string | null; targets?: Array<{ domainCode?: string | null; entityIds?: Array<string | null> | null }> | null } }, context: Context) => {
      try {
        if (!context.user) throw new Error('Not authenticated');
        const asOfDate = args.input.asOfDate;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) throw new Error('The As Of date must be written as YYYY-MM-DD.');
        const clientId = await callerClientId(context);
        if (!clientId) throw new Error('Choose a client before running compliance.');
        // The entity types to score, and the records of each. Omit to score everything.
        const targets = normalizeComplianceTargets(args.input.targets);
        const targetDomains = new Set(targets.map((target) => target.domainCode));
        const requested = (args.input.ruleCodes ?? []).filter((code) => typeof code === 'string' && code.trim() !== '');
        // The board lists every rule of the type, another client's included; the worker scores
        // only this client's rules, so keep the codes it can use. With targets, keep only the
        // rules anchored on those entity types (or, with no ruleCodes, every rule of them).
        const { data: usable, error: usableError } = await cx(context)
          .from('rules')
          .select('rule_code, anchor_domain_code')
          .eq('is_active', true)
          .or(ownRulesFilter(clientId));
        if (usableError) throw usableError;
        const scoped = (usable || []).filter((row) => !targetDomains.size || targetDomains.has(String(row.anchor_domain_code)));
        if (targetDomains.size && scoped.length === 0) {
          throw new Error(`No active rule is anchored on ${targets.map((target) => target.domainCode).join(', ')} for this client.`);
        }
        const usableCodes = new Set(scoped.map((row) => row.rule_code as string));
        // Empty ruleCodes means "every rule in scope"; that is the whole set with targets, and
        // the worker's everything when there are none.
        const ruleCodes = requested.length
          ? requested.filter((code) => usableCodes.has(code))
          : (targetDomains.size ? [...usableCodes].sort() : []);
        // A Known day reads as the end of that day in UTC, as the dashboard read does.
        const knowledgeDate = args.input.knowledgeDate ? dashboardKnowledgeInstant(args.input.knowledgeDate) : null;
        const signature = ruleCodes.length || targets.length ? complianceScopeSignature(ruleCodes, targets) : null;
        const runId = await enqueueJob(context, {
          clientId,
          jobType: 'compliance.evaluate',
          payload: {
            ruleCodes,
            asOfDate,
            ...(knowledgeDate ? { knowledgeDate } : {}),
            ...(targets.length ? { targets } : {}),
          },
          dedupeKey: signature
            ? `compliance.evaluate:${clientId}:${asOfDate}:${signature}`
            : `compliance.evaluate:${clientId}:${asOfDate}`,
        });
        return { runId, errors: [] };
      } catch (error: any) {
        console.error('Error queuing compliance run:', error);
        return { runId: null, errors: [{ field: 'general', message: error.message, code: 'ENQUEUE_FAILED' }] };
      }
    },

    scoreDealCompliance: async (_: any, args: DealScoreArgs, context: Context) => {
      try {
        const userId = await assertMayScoreDeal(context, args.dealId);
        const holds = allocationHolds(args.holds);
        const adjustments = allocationAdjustments(args.adjustments);
        // Reading rules and scoring use the service role, so the caller's right to
        // this deal is settled above with their own JWT, and every read that decides
        // what is scored below is either made as the caller or limited to the deal's client.
        const writer = context.supabaseAdmin || context.supabase;

        let dealCode: string;
        let asOf: string;
        let clientId: string | null;
        let fundIds: Set<string>;
        let knowledgeDate: string;
        let nothingSaved = false;
        const savedBook = holds == null && adjustments == null;
        if (savedBook) {
          // The open page scores the book already saved on the deal. Nothing is
          // rebuilt or written: the funds holding it are read as the caller.
          // Scored as of the user's dates: the book as it was known then.
          const anchors = await loadDealScoreAnchors(context.supabase, args.dealId, args.asOfDate, args.knowledgeDate);
          dealCode = anchors.dealCode;
          asOf = anchors.asOf;
          clientId = anchors.clientId;
          fundIds = new Set(anchors.fundIds);
          knowledgeDate = anchors.knowledge;
          if (!fundIds.size) {
            // Nothing is saved on the deal yet, so no fund holds it. Score the funds the
            // allocation grid offers it to, on their books as they stand: the deal adds
            // nothing until it is saved, and a Hypo run tests the amounts shown.
            const draft = await loadAllocationDraft(
              context.supabase, args.dealId, args.asOfDate, null, null, args.knowledgeDate, context.user?.id ?? null,
            );
            fundIds = new Set(previewFromDraft(draft).rows.map((row) => row.fundId));
            nothingSaved = true;
          }
        } else {
          // An edit is staged as a what-if the rules read at one knowledge instant.
          // The draft is read as the caller, so it holds only the tranches and funds
          // they can see, and the saved allocation is never changed.
          // Capacity does not depend on the edited amounts, so the lines the grid's
          // preview read for this user are reused rather than read again.
          const draft = await loadAllocationDraft(
            context.supabase, args.dealId, args.asOfDate, holds, adjustments, args.knowledgeDate, context.user?.id ?? null,
          );
          assertWhatIfKnowledge(draft.knowledge);
          assertAllocationInputsOnDeal(draft, holds, adjustments);
          const staged = await stageAllocationWhatIf(writer, draft, userId);
          dealCode = draft.dealCode;
          asOf = draft.asOf;
          clientId = draft.clientId;
          fundIds = new Set(staged.preview.rows.map((row) => row.fundId));
          knowledgeDate = staged.knowledgeDate;
        }

        // Which rules this deal is scored on, for which funds, is one database
        // function shared with the hypo and capacity.
        const compliance = writer.schema('compliance');
        // The service role sees every client's rules. Only the shared ones and the deal client's own are scored.
        const plans = await loadDealScorePlans(compliance, fundIds, asOf, clientId);
        if (!plans.length) throw new Error('No compliance rules with limits are assigned to the funds on this deal.');
        const versionByRule = await ruleVersionsAt(compliance, plans.map((plan) => plan.rule.id), asOf, knowledgeDate);

        // Every rule in one database call. A staged what-if is readable at its knowledge instant only.
        const failures: string[] = [];
        const results = await scoreDealFunds(compliance, plans, asOf, dealCode, userId, knowledgeDate);

        const { data: scenarioAttribute } = ok(await writer
          .from('attribute_register')
          .select('id')
          .eq('attribute_code', 'POSITION_SCENARIO_CODE')
          .maybeSingle());
        // This deal's proposal positions, as known at the score's knowledge instant. Read
        // with the service role, so only positions held by the funds scored here count:
        // a deal code is unique within a client, not across clients.
        const { data: scenarioRows, error: scenarioError } = scenarioAttribute
          ? await writer
            .from('entity_attribute_values')
            .select('entity_id')
            .eq('attribute_id', scenarioAttribute.id)
            .in('golden_value', [dealCode, bookedScenario(dealCode)])
            .lte('system_from', knowledgeDate)
            .gte('system_to', knowledgeDate)
          : { data: [], error: null };
        if (scenarioError) throw new Error(scenarioError.message);
        const scenarioIds = [...new Set((scenarioRows || []).map((row) => row.entity_id as string))];
        const { data: ownPositions, error: ownError } = scenarioIds.length
          ? await writer
            .from('master_entities')
            .select('id')
            .in('id', scenarioIds)
            .eq('client_id', clientId ?? '00000000-0000-0000-0000-000000000000')
          : { data: [], error: null };
        if (ownError) throw new Error(ownError.message);
        const proposalIds = new Set((ownPositions || []).map((row) => row.id as string));
        // A confirmed deal's proposals are booked into its funds' real positions, which the
        // saved book counts in their place. A what-if counts the proposals themselves.
        if (savedBook && proposalIds.size) {
          const { data: bookedRows, error: bookedError } = await writer
            .from('entity_relationships')
            .select('child_entity_id')
            .eq('relationship_code', 'POSITION_BOOKED_INTO')
            .in('parent_entity_id', [...proposalIds])
            .lte('system_from', knowledgeDate)
            .gte('system_to', knowledgeDate);
          if (bookedError) throw new Error(bookedError.message);
          for (const row of bookedRows || []) proposalIds.add(row.child_entity_id as string);
        }
        const impacted = dealSurfaceResults(results, fundIds, proposalIds);
        const dealResultIds = impacted
          .filter((result) => (result.contributingEntityIds || []).some((id) => proposalIds.has(id)))
          .map((result) => result.id);

        return {
          rules: plans.map(({ rule: row, groupLabel }) => {
            const version = versionByRule.get(row.id);
            return {
              groupLabel,
              id: row.id,
              ruleCode: row.rule_code,
              ruleName: row.rule_name,
              ruleCategory: row.rule_category,
              resultUnit: version?.result_unit || null,
              limitDirection: version?.limit_direction || null,
              groupByAttributeCode: version?.group_by_attribute_code || null,
              consolidateDescendants: Boolean(version?.consolidate_descendants),
              isActive: row.is_active,
            };
          }),
          results: impacted,
          dealResultIds,
          nothingSaved,
          errors: failures.map((message) => ({ field: 'general', message, code: 'EVALUATE_FAILED' })),
        };
      } catch (error: any) {
        console.error('Error scoring deal compliance:', error);
        return { rules: [], results: [], dealResultIds: [], nothingSaved: false, errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }] };
      }
    },

    runDealHypo: async (_: any, args: DealScoreArgs, context: Context) => {
      const ranAt = new Date().toISOString();
      try {
        const run = await runDealHypo(context, args, true);
        return {
          scenarioCode: run.scenarioCode,
          asOfDate: run.asOfDate,
          ranAt,
          rules: run.rules,
          before: run.before,
          after: run.after,
          allocations: run.allocations,
          errors: run.errors,
        };
      } catch (error: any) {
        console.error('Error running the Hypo compliance test:', error);
        return {
          scenarioCode: null,
          asOfDate: null,
          ranAt,
          rules: [],
          before: [],
          after: [],
          allocations: [],
          errors: [{ field: 'general', message: error.message, code: 'HYPO_FAILED' }],
        };
      }
    },
  },

  // Each field reads every parent asked for in the same request at once (lib/request-loaders.ts).
  ComplianceRule: {
    versions: async (parent: any, _: any, context: Context) => {
      return loaderFor(context, 'complianceVersionsByRule', async (ruleIds) => {
        const { data } = ok(await cx(context)
          .from('rule_versions')
          .select('*, conditions:rule_conditions(*)')
          .in('rule_id', [...ruleIds])
          .order('version_number', { ascending: false }));
        const mapped = await withMeasureLines(context, data || []);
        const byRule = new Map<string, any[]>();
        (data || []).forEach((row: any, index: number) => {
          const list = byRule.get(row.rule_id) || [];
          list.push(mapped[index]);
          byRule.set(row.rule_id, list);
        });
        return byRule;
      }, () => [] as any[]).load(parent.id);
    },

    currentVersion: async (parent: any, args: { asOfDate?: string; knowledgeDate?: string }, context: Context) => {
      // Every rule in the list is resolved in one call, with its conditions and
      // amounts. One call per rule ran past the Worker's subrequest limit on a
      // long rule book. The loader is keyed by the dates asked for, and the
      // "now" defaults are taken once per batch so every rule reads the same instant.
      const key = `complianceCurrentVersion:${args.asOfDate || ''}:${args.knowledgeDate || ''}`;
      return loaderFor(context, key, async (ruleIds) => {
        const now = new Date().toISOString();
        const { data: versions } = ok(await cx(context).rpc('resolve_rule_versions', {
          p_rule_ids: [...ruleIds],
          p_as_of_date: args.asOfDate || now.slice(0, 10),
          p_knowledge_date: args.knowledgeDate || now,
        }));
        const rows = ((versions || []) as any[]).filter((row) => row?.id);
        if (!rows.length) return new Map<string, any>();
        const { data: conditions } = ok(await cx(context)
          .from('rule_conditions')
          .select('*')
          .in('rule_version_id', rows.map((row) => row.id)));
        const byVersion = groupBy((conditions || []) as any[], 'rule_version_id');
        const withConditions = rows.map((row) => ({ ...row, conditions: byVersion.get(row.id) || [] }));
        const mapped = await withMeasureLines(context, withConditions);
        return new Map(withConditions.map((row, index) => [row.rule_id as string, mapped[index]]));
      }, () => null as any).load(parent.id);
    },

    scopeAssignments: async (parent: any, _: any, context: Context) => {
      return loaderFor(context, 'complianceScopesByRule', async (ruleIds) => {
        const { data } = ok(await cx(context).from('rule_scope_assignments').select('*').in('rule_id', [...ruleIds]));
        const rows = (data || []) as any[];
        const labels = await entityLabels(context, rows.map((row) => row.entity_id));
        const mapped = rows.map((row) => {
          const label = labels.get(row.entity_id);
          return { ruleId: row.rule_id as string, item: { ...mapScopeAssignment(row), entityCode: label?.entity_code || null, entityName: label?.entity_name || null } };
        });
        const byRule = new Map<string, any[]>();
        for (const { ruleId, item } of mapped) byRule.set(ruleId, [...(byRule.get(ruleId) || []), item]);
        return byRule;
      }, () => [] as any[]).load(parent.id);
    },
  },

  ComplianceEvaluationRun: {
    rule: async (parent: any, _: any, context: Context) => {
      if (!parent.ruleId) return null;
      return loaderFor(context, 'complianceRuleById', async (ids) => {
        const { data } = ok(await cx(context).from('rules').select('*').in('id', [...ids]));
        return new Map(((data || []) as any[]).map((row) => [row.id as string, mapRule(row)]));
      }, () => null as any).load(parent.ruleId);
    },
    results: async (parent: any, _: any, context: Context) => {
      return loaderFor(context, 'complianceResultsByRun', async (runIds) => {
        const { data } = ok(await cx(context).from('rule_evaluation_results').select('*').in('run_id', [...runIds]));
        const rows = (data || []) as any[];
        const labels = await entityLabels(context, rows.map((row) => row.anchor_entity_id));
        const byRun = new Map<string, any[]>();
        for (const row of rows) {
          const label = labels.get(row.anchor_entity_id);
          const item = { ...mapResult(row), anchorEntityCode: label?.entity_code || null, anchorEntityName: label?.entity_name || null };
          byRun.set(row.run_id, [...(byRun.get(row.run_id) || []), item]);
        }
        return byRun;
      }, () => [] as any[]).load(parent.id);
    },
  },
};

function toSnakeHops(hops?: Array<{ relationshipCode: string; direction: string; recursive?: boolean }>) {
  return (hops || []).map((h) => ({
    relationship_code: h.relationshipCode,
    direction: h.direction,
    recursive: h.recursive ?? false,
  }));
}

function toCamelDim(dim: any) {
  if (!dim || Object.keys(dim).length === 0) return null;
  const relationshipPath = Array.isArray(dim.relationship_path)
    ? dim.relationship_path.map((h: any) => ({
        relationshipCode: h.relationship_code,
        direction: h.direction,
        recursive: h.recursive ?? false,
      }))
    : [];
  return {
    sourceScope: dim.source_scope ?? null,
    offsetUnit: dim.offset_unit ?? null,
    offsetAmount: dim.offset_amount ?? null,
    snapTo: dim.snap_to ?? null,
    knowledgeMode: dim.knowledge_mode ?? null,
    relationshipPath,
  };
}

function toCamelHops(hops: any): Array<{ relationshipCode: string; direction: string; recursive: boolean }> {
  return (hops || []).map((h: any) => ({
    relationshipCode: h.relationship_code,
    direction: h.direction,
    recursive: h.recursive ?? false,
  }));
}

function mapRule(row: any) {
  return {
    id: row.id,
    ruleCode: row.rule_code,
    ruleName: row.rule_name,
    ruleCategory: row.rule_category,
    anchorDomainCode: row.anchor_domain_code,
    appliesToAll: row.applies_to_all,
    isActive: row.is_active,
    description: row.description,
    metadata: row.metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
  };
}

/** Measure lines as rows for compliance.create_rule_version, each with its filter conditions. */
function measureLineRows(lines: any[]) {
  const rows: any[] = [];
  for (const side of ['NUMERATOR', 'DENOMINATOR', 'LIMIT']) {
    const sideLines = (lines || []).filter((line) => line.side === side);
    sideLines.forEach((line, index) => {
      const filters = [
        ...(line.conditions || []).filter((cond: any) => cond.attributeCode).map((cond: any) => ({ ...cond, filterRole: 'WHERE' })),
        ...(line.totalConditions || []).filter((cond: any) => cond.attributeCode).map((cond: any) => ({ ...cond, filterRole: 'TOTAL' })),
      ];
      rows.push({
        side,
        line_order: index + 1,
        label: line.label || null,
        kind: line.kind,
        sign: line.sign === -1 ? -1 : 1,
        attribute_code: line.attributeCode || null,
        dimension: toSnakeDim(line.dimension),
        expression: line.expression ?? null,
        path: toSnakeHops(line.path),
        weight_attribute_code: line.weightAttributeCode || null,
        value_path: toSnakeHops(line.valuePath),
        transform: line.transform || null,
        price_attribute_code: line.priceAttributeCode || null,
        pct: line.pct ?? null,
        pct_attribute_code: line.pctAttributeCode || null,
        pct_path: toSnakeHops(line.pctPath),
        total_path: line.totalPath?.length ? toSnakeHops(line.totalPath) : null,
        required: Boolean(line.required),
        conditions: filters.map((cond, order) => {
          const { rule_version_id: _versionId, ...row } = conditionRow('', cond, {
            applies_to: 'LINE',
            filter_role: cond.filterRole,
            condition_group: 1,
            condition_order: order + 1,
          });
          return row;
        }),
      });
    });
  }
  return rows;
}

async function withMeasureLines(context: Context, rows: any[]) {
  const ids = rows.map((row) => row.id).filter(Boolean);
  if (!ids.length) return rows.map((row) => mapVersion(row, row.conditions || [], []));

  const { data: lineRows, error } = await cx(context)
    .from('rule_measure_lines')
    .select('*')
    .in('rule_version_id', ids)
    .order('line_order', { ascending: true });
  if (error) throw error;
  const lines = lineRows || [];
  const lineIds = lines.map((line: any) => line.id);
  let conditions: any[] = [];
  if (lineIds.length) {
    const { data: condRows, error: condError } = await cx(context)
      .from('rule_conditions')
      .select('*')
      .in('measure_line_id', lineIds);
    if (condError) throw condError;
    conditions = condRows || [];
  }
  return rows.map((row) => mapVersion(
    row,
    row.conditions || [],
    lines
      .filter((line: any) => line.rule_version_id === row.id)
      .map((line: any) => ({
        ...line,
        conditions: conditions.filter((cond) => cond.measure_line_id === line.id),
      })),
  ));
}

function mapMeasureLine(row: any) {
  const conditions = row.conditions || [];
  return {
    id: row.id,
    side: row.side,
    lineOrder: row.line_order,
    label: row.label,
    kind: row.kind,
    sign: row.sign,
    attributeCode: row.attribute_code,
    dimension: toCamelDim(row.dimension),
    expression: row.expression ?? null,
    path: toCamelHops(row.path),
    weightAttributeCode: row.weight_attribute_code,
    valuePath: toCamelHops(row.value_path),
    transform: row.transform,
    priceAttributeCode: row.price_attribute_code,
    pct: row.pct == null ? null : Number(row.pct),
    pctAttributeCode: row.pct_attribute_code,
    pctPath: toCamelHops(row.pct_path),
    totalPath: toCamelHops(row.total_path),
    required: Boolean(row.required),
    conditions: conditions.filter((cond: any) => cond.filter_role !== 'TOTAL').map(mapCondition),
    totalConditions: conditions.filter((cond: any) => cond.filter_role === 'TOTAL').map(mapCondition),
  };
}

function mapVersion(row: any, conditions: any[], lines: any[] = []) {
  return {
    id: row.id,
    ruleId: row.rule_id,
    versionNumber: row.version_number,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    systemFrom: row.system_from,
    systemTo: row.system_to,
    ruleName: row.rule_name,
    description: row.description,
    changeReason: row.change_reason,
    baseDomainCode: row.base_domain_code,
    baseRollupPath: toCamelHops(row.base_rollup_path),
    groupByPath: toCamelHops(row.group_by_path),
    groupByAttributeCode: row.group_by_attribute_code,
    numeratorAttributeCode: row.numerator_attribute_code,
    numeratorAggregation: row.numerator_aggregation,
    numeratorDimension: toCamelDim(row.numerator_dimension),
    denominatorDimension: toCamelDim(row.denominator_dimension),
    groupByDimension: toCamelDim(row.group_by_dimension),
    resultTransform: row.result_transform || 'NONE',
    denominatorAttributeCode: row.denominator_attribute_code,
    denominatorAggregation: row.denominator_aggregation,
    denominatorScope: row.denominator_scope,
    denominatorSource: row.denominator_source || 'BASE',
    denominatorConstantValue: row.denominator_constant_value,
    resultUnit: row.result_unit,
    limitDirection: row.limit_direction,
    softLimitValue: row.soft_limit_value,
    hardLimitValue: row.hard_limit_value,
    hardLimitAttributeCode: row.hard_limit_attribute_code,
    softLimitFactor: row.soft_limit_factor,
    defaultSourceScope: row.default_source_scope,
    consolidateDescendants: Boolean(row.consolidate_descendants),
    isActive: row.is_active,
    conditions: conditions.filter((condition) => !condition.measure_line_id).map(mapCondition),
    measureLines: lines.map(mapMeasureLine),
    metadata: row.metadata,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

function mapCondition(row: any) {
  return {
    id: row.id,
    ruleVersionId: row.rule_version_id,
    appliesTo: row.applies_to,
    conditionGroup: row.condition_group,
    conditionOrder: row.condition_order,
    attributeCode: row.attribute_code,
    attributeDimension: toCamelDim(row.attribute_dimension),
    operator: row.operator,
    value: row.value,
    compareAttributeCode: row.compare_attribute_code,
    compareDimension: toCamelDim(row.compare_dimension),
    leftExpression: row.left_expression ?? null,
    rightExpression: row.right_expression ?? null,
    logicOperator: row.logic_operator,
    createdAt: row.created_at,
  };
}

async function entityLabels(context: Context, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const labels = new Map<string, { entity_code: string; entity_name: string }>();
  if (unique.length === 0) return labels;
  const { data, error } = await context.supabase
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name')
    .in('id', unique);
  if (error) throw new Error(error.message);
  for (const row of data || []) labels.set(row.id, row);
  return labels;
}

function mapScopeAssignment(row: any) {
  return {
    id: row.id,
    ruleId: row.rule_id,
    scopeType: row.scope_type,
    entityId: row.entity_id,
    includeChildren: row.include_children,
    notes: row.notes,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

function mapRun(row: any) {
  return {
    id: row.id,
    ruleId: row.rule_id,
    ruleVersionId: row.rule_version_id,
    asOfDate: row.as_of_date,
    knowledgeDate: row.knowledge_date,
    sourceScope: row.source_scope,
    runStatus: row.run_status,
    errorMessage: row.error_message,
    resultCount: row.result_count,
    breachCount: row.breach_count,
    triggeredBy: row.triggered_by,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

function mapThreshold(row: any, rule?: { rule_code?: string; rule_name?: string }, entity?: { entity_code?: string; entity_name?: string }) {
  return {
    id: row.id,
    ruleId: row.rule_id,
    ruleCode: rule?.rule_code || null,
    ruleName: rule?.rule_name || null,
    entityId: row.entity_id,
    entityCode: entity?.entity_code || null,
    entityName: entity?.entity_name || null,
    groupValue: row.group_value,
    rankFrom: row.rank_from,
    rankTo: row.rank_to,
    limitDirection: row.limit_direction || null,
    softLimitValue: row.soft_limit_value,
    hardLimitValue: row.hard_limit_value,
    applies: row.applies !== false,
    notes: row.notes,
  };
}

/** Active funds the caller can see, without benchmark records. */
async function activeFunds(context: Context): Promise<Array<{ id: string; entity_code: string; entity_name: string }>> {
  const { data, error } = await context.supabase
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name, metadata')
    .eq('domain_code', 'FUND')
    .eq('is_active', true)
    .order('entity_code');
  if (error) throw new Error(error.message);
  // Benchmark records carry metadata.bench. Decided from that flag, not the code.
  return (data || []).filter((row) => (row.metadata as { bench?: unknown } | null)?.bench !== true);
}

/** Each fund's parent fund, by FUND_PARENT link. */
async function fundParents(context: Context, fundIds: string[]): Promise<Map<string, string>> {
  if (!fundIds.length) return new Map();
  const { data, error } = await context.supabase
    .schema('entity_instances')
    .from('entity_relationships')
    .select('parent_entity_id, child_entity_id')
    .eq('relationship_code', 'FUND_PARENT')
    .in('child_entity_id', fundIds);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row: { parent_entity_id: string; child_entity_id: string }) => [row.child_entity_id, row.parent_entity_id]));
}

/** Securities whose id, code or name matches what was typed, closest first. */
async function findSecurities(context: Context, query: string): Promise<SecurityRow[]> {
  const text = query.trim();
  if (!text) return [];
  let read = context.supabase
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code')
    .eq('domain_code', 'SECURITY')
    .eq('is_active', true)
    .limit(25);
  if (looksLikeId(text)) {
    read = read.eq('id', text);
  } else {
    // Commas, brackets and wildcards would change the filter itself.
    const term = text.replace(/[,()*%\\]/g, ' ').trim();
    read = read.or(`entity_code.ilike.%${term}%,entity_name.ilike.%${term}%`);
  }
  const { data, error } = await read;
  if (error) throw new Error(error.message);
  return (data || []).map((row: any) => ({ id: row.id, entityCode: row.entity_code, entityName: row.entity_name, domainCode: row.domain_code }));
}

/**
 * One security's capacity in every fund. The funds each rule is scored for
 * come from compliance.deal_score_plans. Against the hard limit, every scored
 * fund is read together the way the deal page reads it (solveCapacityLines:
 * deal_capacity_observations a few funds at a time, solved by
 * compliance-capacity.ts). That path solves to the hard limit only, so a soft
 * limit runs ComplianceEngine.investmentCapacity per fund. A fund no rule is
 * scored for is listed and not run.
 */
async function loadSecurityCapacity(context: Context, args: {
  security: string;
  asOfDate: string;
  knowledgeDate?: string | null;
  limitKind?: string | null;
}) {
  const started = Date.now();
  const limitKind = args.limitKind ? args.limitKind.toUpperCase() : 'HARD';
  const knowledgeDate = knowledgeInstant(args.knowledgeDate);
  const empty = (message: string, code: string, found: SecurityRow | null = null, others: SecurityRow[] = []) => ({
    query: args.security,
    security: found,
    otherMatches: others,
    asOfDate: args.asOfDate,
    knowledgeDate,
    limitKind,
    method: limitKind === 'SOFT' ? 'PER_FUND' : 'BATCHED',
    funds: [],
    elapsedMs: Date.now() - started,
    errors: [{ field: 'security', message, code }],
  });
  if (limitKind !== 'HARD' && limitKind !== 'SOFT') return empty('limitKind is HARD or SOFT', 'BAD_INPUT');
  try {
    const { found, others } = pickSecurity(args.security, await findSecurities(context, args.security));
    if (!found) return empty(`No security matches "${args.security}"`, 'NOT_FOUND');

    const funds = await activeFunds(context);
    const fundIds = funds.map((row) => row.id);
    const [parentOf, plans] = await Promise.all([
      fundParents(context, fundIds),
      loadDealScorePlans(cx(context), fundIds, args.asOfDate),
    ]);
    const rulesByFund = new Map<string, string[]>();
    for (const plan of plans) {
      for (const fundId of plan.anchorIds) {
        const list = rulesByFund.get(fundId) || [];
        list.push(plan.rule.rule_code);
        rulesByFund.set(fundId, list);
      }
    }
    const ordered = fundsInTreeOrder(funds.map((row) => ({
      id: row.id,
      entityCode: row.entity_code,
      entityName: row.entity_name,
      parentFundId: parentOf.get(row.id) || null,
    })));

    if (limitKind === 'HARD') {
      const scoredIds = ordered.filter((fund) => rulesByFund.has(fund.id)).map((fund) => fund.id);
      const solved = await solveCapacityLines(context.supabase, {
        fundIds: scoredIds,
        securityIds: [found.id],
        legFor: (securityId, par) => ({ security_id: securityId, tranche_id: null, par, unfunded: false }),
        asOf: args.asOfDate,
        knowledge: knowledgeDate,
        dealCode: null,
      });
      const linesByFund = new Map<string, typeof solved>();
      for (const line of solved) {
        const list = linesByFund.get(line.fundId) || [];
        list.push(line);
        linesByFund.set(line.fundId, list);
      }
      return {
        query: args.security,
        security: found,
        otherMatches: others,
        asOfDate: args.asOfDate,
        knowledgeDate,
        limitKind,
        method: 'BATCHED',
        funds: ordered.map((fund) => {
          const ruleCodes = (rulesByFund.get(fund.id) || []).sort();
          const quote = ruleCodes.length
            ? fundQuoteFromLines(linesByFund.get(fund.id) || [])
            : { capacityPar: null, bindingRuleCode: null, bindingGroup: null, lines: [] };
          return {
            fundId: fund.id,
            fundCode: fund.entityCode,
            fundName: fund.entityName,
            parentFundId: fund.parentFundId,
            scored: ruleCodes.length > 0,
            ruleCodes,
            ...quote,
            elapsedMs: null,
            errors: [],
          };
        }),
        elapsedMs: Date.now() - started,
        errors: [],
      };
    }

    const engine = new ComplianceEngine(context.supabase);
    const rows = await mapWithLimit(ordered, 3, async (fund) => {
      const ruleCodes = (rulesByFund.get(fund.id) || []).sort();
      const base = {
        fundId: fund.id,
        fundCode: fund.entityCode,
        fundName: fund.entityName,
        parentFundId: fund.parentFundId,
        scored: ruleCodes.length > 0,
        ruleCodes,
      };
      if (!ruleCodes.length) {
        return { ...base, capacityPar: null, bindingRuleCode: null, bindingGroup: null, lines: [], elapsedMs: 0, errors: [] };
      }
      const fundStarted = Date.now();
      try {
        const quote = await engine.investmentCapacity({
          anchorEntityId: fund.id,
          securityId: found.id,
          asOfDate: args.asOfDate,
          knowledgeDate,
          ruleCodes,
          limitKind: limitKind as 'HARD' | 'SOFT',
        });
        return { ...base, ...quote, elapsedMs: Date.now() - fundStarted, errors: [] };
      } catch (error: any) {
        return {
          ...base,
          capacityPar: null,
          bindingRuleCode: null,
          bindingGroup: null,
          lines: [],
          elapsedMs: Date.now() - fundStarted,
          errors: [{ field: 'general', message: error.message, code: 'EVALUATE_FAILED' }],
        };
      }
    });

    return {
      query: args.security,
      security: found,
      otherMatches: others,
      asOfDate: args.asOfDate,
      knowledgeDate,
      limitKind,
      method: 'PER_FUND',
      funds: rows,
      elapsedMs: Date.now() - started,
      errors: [],
    };
  } catch (error: any) {
    console.error('Error calculating security capacity:', error);
    return empty(error.message, 'EVALUATE_FAILED');
  }
}

/** How many entities of one type the Compliance board lists. */
const TARGET_ENTITY_CAP = 1000;

/** How deep a scope's sub-entities are followed (a fund, its sleeves, theirs). */
const SCOPE_DEPTH = 6;

/** The records a board or its results are limited to; null when the whole type is read. */
function scopeOf(ids: Array<string | null> | null | undefined): string[] | null {
  if (ids == null) return null;
  return [...new Set(ids.map((id) => String(id ?? '').trim()).filter(Boolean))];
}

/**
 * The Compliance board: every entity type an active rule is anchored on, and for the
 * chosen type its entities (nested by the relationship types that link that
 * type to itself), its active rules, the open thresholds and which entities each
 * rule is scored for today. Nothing here names an entity type or relationship:
 * the types come from the rules' anchors and the nesting from relationship_types.
 * Only entity types active for the caller's client are offered, so a shared rule
 * anchored on a type the client does not run is never shown.
 */
async function loadTargetBoard(context: Context, domainCode: string | null, scope: string[] | null = null, includeDescendants = false) {
  const ruleResult = await cx(context)
    .from('rules')
    .select('id, rule_code, rule_name, rule_category, anchor_domain_code, is_active, metadata')
    .eq('is_active', true)
    .order('rule_name');
  if (ruleResult.error) throw new Error(ruleResult.error.message);
  const allRules = ruleResult.data || [];
  const allRuleIds = allRules.map((row) => row.id);
  const candidateCodes = [...new Set(allRules.map((row) => row.anchor_domain_code as string))];

  const [domainResult, targetResult] = await Promise.all([
    candidateCodes.length
      ? context.supabase.from('domain_types').select('domain_code, domain_name').in('domain_code', candidateCodes).eq('is_active', true)
      : Promise.resolve({ data: [] as any[], error: null }),
    allRuleIds.length
      ? cx(context).from('rule_thresholds').select('rule_id, entity_id').in('rule_id', allRuleIds).eq('valid_to', '9999-12-31')
      : Promise.resolve({ data: [] as any[], error: null }),
  ]);
  if (domainResult.error) throw new Error(domainResult.error.message);
  if (targetResult.error) throw new Error(targetResult.error.message);
  const domainName = new Map((domainResult.data || []).map((row: any) => [row.domain_code as string, row.domain_name as string]));
  // The public domain_types view applies the client's module scope, client scoping and
  // hidden types; a rule whose anchor type it does not return is not for this client.
  const scopedRules = allRules.filter((row) => domainName.has(row.anchor_domain_code));
  const domainCodes = [...new Set(scopedRules.map((row) => row.anchor_domain_code as string))];
  const domainOfRule = new Map(scopedRules.map((row) => [row.id as string, row.anchor_domain_code as string]));
  const thresholdCount = new Map<string, number>();
  for (const row of (targetResult.data || []) as Array<{ rule_id: string; entity_id: string | null }>) {
    const code = domainOfRule.get(row.rule_id);
    if (!code || !row.entity_id) continue;
    thresholdCount.set(code, (thresholdCount.get(code) || 0) + 1);
  }
  const types = domainCodes
    .map((code) => ({
      domainCode: code,
      domainName: domainName.get(code) || code,
      ruleCount: scopedRules.filter((row) => row.anchor_domain_code === code).length,
      targetedCount: thresholdCount.get(code) || 0,
    }))
    .sort((a, b) => (b.targetedCount - a.targetedCount) || a.domainName.localeCompare(b.domainName));

  const chosen = domainCode && types.some((type) => type.domainCode === domainCode) ? domainCode : null;
  const empty = { types, domainCode: chosen, entities: [], entityCount: 0, entitiesCapped: false, rules: [], thresholds: [], enrollments: [] };
  if (!chosen) return empty;

  const rules = scopedRules.filter((row) => row.anchor_domain_code === chosen);
  const ruleIds = rules.map((row) => row.id);
  const linkTypeResult = await context.supabase.from('relationship_types').select('relationship_code').eq('parent_domain_code', chosen).eq('child_domain_code', chosen);
  if (linkTypeResult.error) throw new Error(linkTypeResult.error.message);
  const linkCodes = (linkTypeResult.data || []).map((row: any) => row.relationship_code as string);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  // A board for some records (a surface's fund, its sleeves) reads those, and with
  // includeDescendants the records under them by the type's own links, to SCOPE_DEPTH.
  let scopeIds = scope;
  if (scopeIds && includeDescendants && linkCodes.length) {
    const seen = new Set(scopeIds);
    let frontier = [...scopeIds];
    for (let depth = 0; depth < SCOPE_DEPTH && frontier.length; depth += 1) {
      const { data, error } = await context.supabase
        .schema('entity_instances')
        .from('entity_relationships')
        .select('child_entity_id')
        .in('relationship_code', linkCodes)
        .in('parent_entity_id', frontier)
        .lte('valid_from', today)
        .gte('valid_to', today)
        .gt('system_to', now);
      if (error) throw new Error(error.message);
      frontier = [];
      for (const row of (data || []) as Array<{ child_entity_id: string }>) {
        if (!seen.has(row.child_entity_id)) {
          seen.add(row.child_entity_id);
          frontier.push(row.child_entity_id);
        }
      }
    }
    scopeIds = [...seen];
  }
  let entityRead = context.supabase
    .schema('entity_instances')
    .from('master_entities')
    .select('id, entity_code, entity_name, metadata')
    .eq('domain_code', chosen)
    .eq('is_active', true);
  if (scopeIds) entityRead = entityRead.in('id', scopeIds.length ? scopeIds : ['00000000-0000-0000-0000-000000000000']);
  const entityResult = await entityRead.order('entity_name').range(0, TARGET_ENTITY_CAP);
  if (entityResult.error) throw new Error(entityResult.error.message);
  // Benchmark records carry metadata.bench. Decided from that flag, not the code.
  const listed = (entityResult.data || []).filter((row: any) => (row.metadata as { bench?: unknown } | null)?.bench !== true);
  const entitiesCapped = listed.length > TARGET_ENTITY_CAP;
  const entities = listed.slice(0, TARGET_ENTITY_CAP);
  const entityIds = entities.map((row: any) => row.id as string);
  const entityById = new Map(entities.map((row: any) => [row.id as string, row]));
  const [linkResult, versionResult, thresholdResult, planResult] = await Promise.all([
    linkCodes.length
      ? context.supabase
        .schema('entity_instances')
        .from('entity_relationships')
        .select('parent_entity_id, child_entity_id')
        .in('relationship_code', linkCodes)
        .lte('valid_from', today)
        .gte('valid_to', today)
        .gt('system_to', now)
      : Promise.resolve({ data: [] as any[], error: null }),
    ruleIds.length
      ? cx(context)
        .from('rule_versions')
        .select('rule_id, version_number, result_unit, limit_direction, group_by_attribute_code, consolidate_descendants, metadata')
        .in('rule_id', ruleIds)
        .eq('is_active', true)
      : Promise.resolve({ data: [] as any[], error: null }),
    ruleIds.length
      ? cx(context).from('rule_thresholds').select('*').in('rule_id', ruleIds).eq('valid_to', '9999-12-31')
      : Promise.resolve({ data: [] as any[], error: null }),
    // Which entities each rule is scored for is decided once, by compliance.deal_score_plans.
    entityIds.length && ruleIds.length
      ? cx(context).rpc('deal_score_plans', { p_fund_ids: entityIds, p_as_of_date: today })
      : Promise.resolve({ data: [] as unknown[], error: null }),
  ]);
  if (linkResult.error) throw new Error(linkResult.error.message);
  if (versionResult.error) throw new Error(versionResult.error.message);
  if (thresholdResult.error) throw new Error(thresholdResult.error.message);
  if (planResult.error) throw new Error(planResult.error.message);

  const parentOf = new Map<string, string>();
  for (const link of (linkResult.data || []) as Array<{ parent_entity_id: string; child_entity_id: string }>) {
    if (link.parent_entity_id !== link.child_entity_id && entityById.has(link.parent_entity_id) && entityById.has(link.child_entity_id)) {
      parentOf.set(link.child_entity_id, link.parent_entity_id);
    }
  }
  const versionByRule = new Map<string, any>();
  for (const version of versionResult.data || []) {
    const current = versionByRule.get(version.rule_id);
    if (!current || version.version_number > current.version_number) versionByRule.set(version.rule_id, version);
  }
  const ruleById = new Map(rules.map((row) => [row.id, row]));
  // What one group of a grouped rule is called: the rule's own label, else the attribute's name.
  const groupCodes = [...new Set([...versionByRule.values()].map((version) => version.group_by_attribute_code).filter(Boolean))] as string[];
  const attributeResult = groupCodes.length
    ? await context.supabase.from('attribute_register').select('attribute_code, attribute_name').in('attribute_code', groupCodes)
    : { data: [] as any[], error: null };
  if (attributeResult.error) throw new Error(attributeResult.error.message);
  const attributeName = new Map((attributeResult.data || []).map((row: any) => [row.attribute_code as string, row.attribute_name as string]));

  return {
    ...empty,
    entities: entities.map((row: any) => ({
      entityId: row.id,
      entityCode: row.entity_code,
      entityName: row.entity_name,
      parentEntityId: parentOf.get(row.id) || null,
    })),
    entityCount: entities.length,
    entitiesCapped,
    rules: rules.map((row) => {
      const version = versionByRule.get(row.id);
      return {
        id: row.id,
        ruleCode: row.rule_code,
        ruleName: row.rule_name,
        ruleCategory: row.rule_category,
        resultUnit: version?.result_unit || null,
        limitDirection: version?.limit_direction || null,
        groupByAttributeCode: version?.group_by_attribute_code || null,
        groupLabel: version?.group_by_attribute_code
          ? ((row.metadata as { group_label?: string } | null)?.group_label || attributeName.get(version.group_by_attribute_code) || null)
          : null,
        limitMode: version?.metadata?.limitMode === 'RANK' || version?.metadata?.limitMode === 'NAMED' ? version.metadata.limitMode : 'UNIFORM',
        consolidateDescendants: Boolean(version?.consolidate_descendants),
        isActive: row.is_active,
      };
    }),
    thresholds: (thresholdResult.data || [])
      .filter((row: any) => !row.entity_id || entityById.has(row.entity_id))
      .map((row: any) => mapThreshold(row, ruleById.get(row.rule_id), row.entity_id ? entityById.get(row.entity_id) : undefined)),
    enrollments: ((planResult.data || []) as Array<{ rule_id: string; anchor_ids: string[] | null }>)
      .filter((row) => ruleById.has(row.rule_id))
      .map((row) => ({ ruleId: row.rule_id, entityIds: (row.anchor_ids || []).filter((id) => entityById.has(id)) })),
  };
}

/** A date-only knowledge date means everything known by the end of that day. */
function dashboardKnowledgeInstant(value: string | null): string | null {
  if (!value) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
}

/** True when the data changed (latestChange) after the run (evaluatedAt), compared by instant. */
function staleAfter(latestChange: string | null, evaluatedAt: string | null): boolean {
  if (!latestChange || !evaluatedAt) return false;
  const change = Date.parse(latestChange);
  const score = Date.parse(evaluatedAt);
  return Number.isFinite(change) && Number.isFinite(score) && change > score;
}

interface ComplianceRunTarget {
  domainCode: string;
  /** Empty means every record of the type; non-empty means only these records. */
  entityIds: string[];
}

/**
 * The entity types a compliance run is aimed at, and the records of each. One row
 * per type (ids merged). An empty or omitted entityIds list means the whole type.
 */
function normalizeComplianceTargets(
  input: Array<{ domainCode?: string | null; entityIds?: Array<string | null> | null }> | null | undefined,
): ComplianceRunTarget[] {
  const byDomain = new Map<string, Set<string>>();
  for (const raw of input ?? []) {
    const domainCode = String(raw?.domainCode ?? '').trim().toUpperCase();
    if (!domainCode) continue;
    const ids = byDomain.get(domainCode) ?? new Set<string>();
    for (const id of raw?.entityIds ?? []) {
      const value = String(id ?? '').trim();
      if (value) ids.add(value);
    }
    byDomain.set(domainCode, ids);
  }
  return [...byDomain.entries()].map(([domainCode, ids]) => ({ domainCode, entityIds: [...ids].sort() }));
}

/** A short, stable key for a run's scope, so two different scopes do not dedupe each other. */
function complianceScopeSignature(ruleCodes: string[], targets: ComplianceRunTarget[]): string {
  const raw = `${[...ruleCodes].sort().join(',')}|${targets
    .map((target) => `${target.domainCode}:${[...target.entityIds].sort().join(',')}`)
    .sort()
    .join(';')}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash = Math.imul(hash ^ raw.charCodeAt(i), 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}${raw.length.toString(16)}`;
}

/**
 * Every entity type with results, every active rule, the current thresholds,
 * and the newest result per rule, entity, group and rank at the given dates.
 * Nothing here names an entity type: the types come from the rules' anchors.
 */
async function loadComplianceDashboard(context: Context, asOfDate: string | null, knowledgeDate: string | null, domainCode: string | null = null, scope: string[] | null = null) {
  let ruleRead = cx(context)
    .from('rules')
    .select('id, rule_code, rule_name, rule_category, anchor_domain_code, is_active')
    .eq('is_active', true);
  // One entity type's rules only, when the page shows one type.
  if (domainCode) ruleRead = ruleRead.eq('anchor_domain_code', domainCode);
  const ruleResult = await ruleRead.order('rule_name');
  if (ruleResult.error) throw new Error(ruleResult.error.message);
  const rules = ruleResult.data || [];
  const ruleIds = rules.map((row) => row.id);
  const candidateCodes = [...new Set(rules.map((row) => row.anchor_domain_code as string))];

  const [versionResult, thresholdResult, latestResult, domainResult] = await Promise.all([
    ruleIds.length
      ? cx(context)
        .from('rule_versions')
        .select('rule_id, version_number, result_unit, limit_direction, group_by_attribute_code, soft_limit_value, hard_limit_value')
        .in('rule_id', ruleIds)
        .eq('is_active', true)
      : Promise.resolve({ data: [] as any[], error: null }),
    ruleIds.length
      ? cx(context)
        .from('rule_thresholds')
        .select('*')
        .in('rule_id', ruleIds)
        .eq('valid_to', '9999-12-31')
      : Promise.resolve({ data: [] as any[], error: null }),
    ruleIds.length
      ? cx(context).rpc('latest_results_as_of', {
        p_rule_ids: ruleIds,
        p_as_of_date: asOfDate,
        p_knowledge_date: dashboardKnowledgeInstant(knowledgeDate),
      })
      : Promise.resolve({ data: [] as unknown[], error: null }),
    candidateCodes.length
      ? context.supabase.from('domain_types').select('domain_code, domain_name').in('domain_code', candidateCodes).eq('is_active', true)
      : Promise.resolve({ data: [] as any[], error: null }),
  ]);
  if (versionResult.error) throw new Error(versionResult.error.message);
  if (thresholdResult.error) throw new Error(thresholdResult.error.message);
  if (latestResult.error) throw new Error(latestResult.error.message);
  if (domainResult.error) throw new Error(domainResult.error.message);

  const versionByRule = new Map<string, any>();
  for (const version of versionResult.data || []) {
    const current = versionByRule.get(version.rule_id);
    if (!current || version.version_number > current.version_number) versionByRule.set(version.rule_id, version);
  }
  const domainName = new Map((domainResult.data || []).map((row: any) => [row.domain_code, row.domain_name]));
  // The public domain_types view applies the client's module scope, client scoping and
  // hidden types; a rule whose anchor type it does not return is not for this client.
  const scopedRules = rules.filter((row) => domainName.has(row.anchor_domain_code));
  const domainCodes = [...new Set(scopedRules.map((row) => row.anchor_domain_code as string))];
  const scopedRuleIds = new Set(scopedRules.map((row) => row.id));
  const ruleById = new Map(scopedRules.map((row) => [row.id, row]));
  // A surface's panel reads its own records' results only.
  const inScope = scope ? new Set(scope) : null;
  const latest = (selectLatestFundResults(parseFundBoardResultPayload(latestResult.data)) as Array<any>)
    .filter((row) => scopedRuleIds.has(row.rule_id) && (!inScope || inScope.has(row.anchor_entity_id)));

  // The latest write of each rule's referenced attributes, to flag a result stale when
  // the data changed after the run that produced it. Best-effort: no client, no flag.
  const staleSince = new Map<string, string>();
  // The compliance watch keeps the exact set of stale results (a rule, a record, a date). When it
  // is there, a result is stale only if it is in the set; the watermark below is the fallback.
  const dirtyKeys = new Set<string>();
  let dirtyKnown = false;
  try {
    const staleClientId = await callerClientId(context);
    if (staleClientId && scopedRuleIds.size) {
      const asOfDates = [...new Set(latest.map((row) => String(row.as_of_date || '').slice(0, 10)).filter(Boolean))];
      if (asOfDates.length) {
        const { data: dirty, error: dirtyError } = await cx(context).rpc('dirty_results', {
          p_rule_ids: [...scopedRuleIds],
          p_client_id: staleClientId,
          p_as_of_dates: asOfDates,
        });
        if (!dirtyError && Array.isArray(dirty)) {
          dirtyKnown = true;
          for (const d of dirty as Array<{ rule_id: string; anchor_id: string | null; as_of_date: string }>) {
            dirtyKeys.add(`${d.rule_id}|${d.anchor_id ?? '*'}|${String(d.as_of_date).slice(0, 10)}`);
          }
        }
      }
    }
    if (staleClientId && scopedRuleIds.size && !dirtyKnown) {
      const { data: watermarks, error: watermarkError } = await cx(context).rpc('rule_stale_watermarks', {
        p_rule_ids: [...scopedRuleIds],
        p_client_id: staleClientId,
      });
      if (!watermarkError && Array.isArray(watermarks)) {
        for (const w of watermarks as Array<{ rule_id: string; latest_change: string | null }>) {
          if (w.latest_change) staleSince.set(w.rule_id, w.latest_change);
        }
      }
    }
  } catch {
    // A caller in more than one client cannot pick one; leave the flag off.
  }

  const entityById = new Map<string, { entity_code?: string; entity_name?: string }>();
  for (const row of latest) {
    entityById.set(row.anchor_entity_id, { entity_code: row.anchor_entity_code, entity_name: row.anchor_entity_name });
  }

  const domains = domainCodes.map((code) => {
    const domainRules = scopedRules.filter((row) => row.anchor_domain_code === code);
    const ids = new Set(domainRules.map((row) => row.id));
    const rows = latest.filter((row) => ids.has(row.rule_id));
    const count = (status: string) => rows.filter((row) => row.status === status).length;
    return {
      domainCode: code,
      domainName: domainName.get(code) || code,
      ruleCount: domainRules.length,
      entityCount: new Set(rows.map((row) => row.anchor_entity_id)).size,
      resultCount: rows.length,
      passCount: count('PASS'),
      softBreachCount: count('SOFT_BREACH'),
      hardBreachCount: count('HARD_BREACH'),
      noDataCount: count('NO_DATA'),
    };
  }).filter((domain) => domain.resultCount > 0);

  return {
    asOfDate,
    knowledgeDate,
    domains,
    rules: scopedRules.map((row) => {
      const version = versionByRule.get(row.id);
      return {
        id: row.id,
        ruleCode: row.rule_code,
        ruleName: row.rule_name,
        ruleCategory: row.rule_category,
        anchorDomainCode: row.anchor_domain_code,
        resultUnit: version?.result_unit || null,
        limitDirection: version?.limit_direction || null,
        groupByAttributeCode: version?.group_by_attribute_code || null,
        softLimitValue: version?.soft_limit_value ?? null,
        hardLimitValue: version?.hard_limit_value ?? null,
      };
    }),
    thresholds: (thresholdResult.data || [])
      .filter((row) => scopedRuleIds.has(row.rule_id))
      .map((row) => mapThreshold(row, ruleById.get(row.rule_id), row.entity_id ? entityById.get(row.entity_id) : undefined)),
    results: latest.map((row) => {
      const latestChange = staleSince.get(row.rule_id) || null;
      const day = String(row.as_of_date || '').slice(0, 10);
      const stale = dirtyKnown
        ? dirtyKeys.has(`${row.rule_id}|${row.anchor_entity_id}|${day}`) || dirtyKeys.has(`${row.rule_id}|*|${day}`)
        : staleAfter(latestChange, row.evaluated_at);
      return {
        ...mapResult(row),
        anchorEntityCode: row.anchor_entity_code || null,
        anchorEntityName: row.anchor_entity_name || null,
        stale,
      };
    }),
  };
}

function mapResult(row: any) {
  return {
    id: row.id,
    runId: row.run_id,
    ruleId: row.rule_id,
    ruleVersionId: row.rule_version_id,
    anchorEntityId: row.anchor_entity_id,
    groupByValue: row.group_by_value,
    asOfDate: row.as_of_date,
    knowledgeDate: row.knowledge_date,
    sourceScope: row.source_scope,
    numeratorValue: row.numerator_value,
    denominatorValue: row.denominator_value,
    computedValue: row.computed_value,
    limitDirection: row.limit_direction,
    softLimitValue: row.soft_limit_value,
    hardLimitValue: row.hard_limit_value,
    status: row.status,
    breachAmount: row.breach_amount,
    contributingEntityIds: row.contributing_entity_ids,
    contributingCount: row.contributing_count,
    rankPosition: row.rank_position,
    detail: row.detail,
    evaluatedAt: row.evaluated_at,
  };
}

const POPULATION_CAP = 20000;

function hopsFromDimension(dim: any): RelationshipHopRef[] {
  const raw = dim?.relationshipPath || [];
  return raw
    .map((h: any) => ({
      relationshipCode: h.relationshipCode,
      direction: (h.direction || 'UP').toUpperCase(),
      recursive: !!h.recursive,
    }))
    .filter((h: RelationshipHopRef) => h.relationshipCode);
}

/**
 * The records a rule's conditions select, before the rule is saved. Matched by
 * compliance.preview_population with the evaluator's own condition matcher, as
 * of the user's dates. Nothing is interpreted here.
 */
async function previewPopulation(context: Context, input: any) {
  const domainCode = input?.domainCode;
  if (!domainCode) throw new Error('domainCode is required');
  const limit = Math.min(Math.max(Number(input.limit ?? 25) || 25, 1), 100);
  const offset = Math.max(Number(input.offset ?? 0) || 0, 0);
  const asOf = input.asOfDate || new Date().toISOString().slice(0, 10);
  // A Knowledge date of a day means what was known by the end of it.
  const knowledge = knowledgeInstant(input.knowledgeDate);

  const active = (input.conditions || []).filter((c: any) => c?.attributeCode);
  const rows = populationRows(active);
  const { data, error } = await cx(context).rpc('preview_population', {
    p_domain_code: domainCode,
    p_conditions: rows,
    p_as_of_date: asOf,
    p_knowledge_date: knowledge,
    p_limit: limit,
    p_offset: offset,
    p_cap: POPULATION_CAP,
  });
  if (error) throw new Error(error.message);
  const result = (data || {}) as { total?: number; scanned?: number; truncated?: boolean; rows?: Array<{ entityId: string; entityCode: string; entityName: string | null; values: Array<string | null> }> };
  // The form keys each column by the condition's path and attribute.
  const keys = active.map((c: any) => conditionValueKey(hopsFromDimension(c.attributeDimension), c.attributeCode));
  const page = (result.rows || []).map((row) => ({
    entityId: row.entityId,
    entityCode: row.entityCode,
    entityName: row.entityName,
    values: Object.fromEntries(keys.map((key: string, index: number) => [key, row.values?.[index] ?? null])),
  }));
  return {
    total: result.total ?? 0,
    scanned: result.scanned ?? 0,
    truncated: Boolean(result.truncated),
    rows: await withParentRecords(context, domainCode, page),
  };
}

// The records each match belongs to, so a list of positions shows its funds and securities.
// A composite (an intersection type such as a position) is the combination of its member records.
async function withParentRecords<T extends { entityId: string }>(context: Context, domainCode: string, rows: T[]) {
  if (!rows.length) return rows.map((row) => ({ ...row, parents: [] as any[] }));
  const [{ data: related, error }, { data: types }] = await Promise.all([
    context.supabase
      .from('entity_master')
      .select('entity_id, parent_relationships, child_relationships')
      .in('entity_id', rows.map((row) => row.entityId)),
    context.supabase
      .from('intersection_types')
      .select('intersection_code, intersection_type_members(domain_code)')
      .eq('is_active', true),
  ]);
  if (error) throw new Error(`Failed to load parent records: ${error.message}`);
  const members = new Set<string>();
  for (const type of types || []) {
    if (String(type.intersection_code).toUpperCase() !== String(domainCode).toUpperCase()) continue;
    for (const member of (type as any).intersection_type_members || []) members.add(String(member.domain_code).toUpperCase());
  }
  const byEntity = new Map<string, any>((related || []).map((row: any) => [row.entity_id, row]));
  return rows.map((row) => {
    const source = byEntity.get(row.entityId);
    const seen = new Set<string>();
    const parents: any[] = [];
    const add = (rel: any, side: 'parent' | 'child') => {
      const id = rel?.[`${side}_entity_id`];
      const domain = String(rel?.[`${side}_domain_code`] || '').toUpperCase();
      if (!id || id === row.entityId || seen.has(id)) return;
      const isCompositeMember = members.has(domain);
      // Up the tree is always a parent. Down the tree counts only when it is a member of this composite.
      if (side === 'child' && !isCompositeMember) return;
      seen.add(id);
      parents.push({
        domainCode: domain,
        entityId: id,
        entityCode: rel[`${side}_entity_code`] ?? null,
        entityName: rel[`${side}_entity_name`] ?? null,
        relationshipCode: rel.relationship_code ?? null,
        isCompositeMember,
      });
    };
    for (const rel of source?.parent_relationships || []) add(rel, 'parent');
    for (const rel of source?.child_relationships || []) add(rel, 'child');
    return { ...row, parents };
  });
}





async function entityHeaders(context: Context, ids: string[]) {
  const info = new Map<string, { code: string; name: string | null; domain: string | null }>();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 200) {
    const { data } = ok(await context.supabase.schema('entity_instances').from('master_entities').select('id, entity_code, entity_name, domain_code').in('id', unique.slice(i, i + 200)));
    for (const row of data || []) info.set(row.id, { code: row.entity_code, name: row.entity_name, domain: row.domain_code });
  }
  return info;
}

/** What a stored result is made of (compliance.explain_result), with the anchor named. */
async function loadResultExplanation(context: Context, resultId: string) {
  const { data, error } = await cx(context).rpc('explain_result', { p_result_id: resultId });
  if (error || !data) throw new Error(error?.message || 'Result not found');
  const explanation = data as Record<string, any>;
  const anchor = (await entityHeaders(context, [explanation.anchor_entity_id])).get(explanation.anchor_entity_id);
  return {
    ...explanation,
    anchor: { entity_id: explanation.anchor_entity_id, entity_code: anchor?.code ?? null, entity_name: anchor?.name ?? null, domain_code: anchor?.domain ?? explanation.anchor_domain_code ?? null },
  };
}

/** The records behind one amount of a result (compliance.result_line_records), largest first. */
async function loadResultLineRecords(context: Context, resultId: string, side: string, lineOrder: number) {
  const { data, error } = await cx(context).rpc('result_line_records', { p_result_id: resultId, p_side: side, p_line_order: lineOrder });
  if (error) throw new Error(`Could not load the records: ${error.message}`);
  const rowsIn: any[] = data || [];
  const info = await entityHeaders(context, rowsIn.flatMap((row) => [row.entity_id, row.subject_id]));
  const num = (value: unknown) => (value == null ? null : Number(value));
  const withContribution = rowsIn.filter((row) => row.contribution != null);
  const contributionTotal = withContribution.length ? withContribution.reduce((sum, row) => sum + Number(row.contribution), 0) : null;
  const valueTotal = rowsIn.reduce((sum, row) => sum + (row.value == null ? 0 : Number(row.value)), 0);
  const rows = rowsIn.map((row) => {
    const own = info.get(row.entity_id);
    const subject = row.subject_id && row.subject_id !== row.entity_id ? info.get(row.subject_id) : undefined;
    const contribution = num(row.contribution);
    // A share is of what the records add up to; for a bucket with no per-record contribution, of its value.
    const share = contribution != null
      ? (contributionTotal ? (contribution / contributionTotal) * 100 : null)
      : (valueTotal && row.value != null ? (Number(row.value) / valueTotal) * 100 : null);
    return {
      entityId: row.entity_id,
      entityCode: own?.code || row.entity_id,
      entityName: own?.name ?? null,
      domainCode: own?.domain ?? null,
      subjectId: subject ? row.subject_id : null,
      subjectCode: subject?.code ?? null,
      subjectName: subject?.name ?? null,
      subjectDomainCode: subject?.domain ?? null,
      attributeCode: row.attribute_code ?? null,
      value: num(row.value),
      weight: num(row.weight),
      contribution,
      sharePercent: share,
    };
  });
  rows.sort((a, b) => Math.abs(b.contribution ?? b.value ?? 0) - Math.abs(a.contribution ?? a.value ?? 0));
  return { resultId, side, lineOrder, total: rows.length, contributionTotal, rows };
}

async function loadResultContributors(context: Context, resultId: string) {
  const { data: result, error } = await cx(context).from('rule_evaluation_results').select('*').eq('id', resultId).maybeSingle();
  if (error || !result) throw new Error('Result not found');
  const { data: version, error: versionError } = await cx(context).from('rule_versions').select('*').eq('id', result.rule_version_id).maybeSingle();
  if (versionError || !version) throw new Error('Rule version not found');

  // A rule built from amounts stores no contributor list. Rebuild it per amount.
  const { count: amountCount } = await cx(context).from('rule_measure_lines').select('id', { count: 'exact', head: true }).eq('rule_version_id', result.rule_version_id);
  if ((amountCount || 0) > 0) {
    const { data: contributed, error: contributedError } = await cx(context).rpc('measure_line_contributors', { p_result_id: resultId });
    if (contributedError) throw new Error(`Could not load the records: ${contributedError.message}`);
    const rowsIn: any[] = contributed || [];
    const entityIds = [...new Set(rowsIn.map((row) => row.entity_id as string))];
    const info = new Map<string, { code: string; name: string | null }>();
    for (let i = 0; i < entityIds.length; i += 200) {
      const { data } = ok(await context.supabase.schema('entity_instances').from('master_entities').select('id, entity_code, entity_name').in('id', entityIds.slice(i, i + 200)));
      for (const row of data || []) info.set(row.id, { code: row.entity_code, name: row.entity_name });
    }
    const totals = new Map<string, number>();
    const amountKey = (row: any) => `${row.amount_side}:${row.amount_order}`;
    const contribution = (row: any) => (row.amount_kind === 'COUNT' ? 1 : row.amount_value == null ? null : Number(row.amount_value) * (row.amount_sign === -1 ? -1 : 1));
    for (const row of rowsIn) totals.set(amountKey(row), (totals.get(amountKey(row)) || 0) + (contribution(row) ?? 0));
    const rows = rowsIn.map((row) => {
      const value = contribution(row);
      const total = totals.get(amountKey(row)) || 0;
      const known = info.get(row.entity_id);
      return {
        entityId: row.entity_id,
        entityCode: known?.code || row.entity_id,
        entityName: known?.name ?? null,
        numeratorValue: value,
        sharePercent: total && value != null ? (value / total) * 100 : null,
        values: {},
        amountLabel: row.amount_label || (row.amount_side === 'DENOMINATOR' ? 'Denominator' : 'Amount'),
        amountSide: row.amount_side,
        order: `${row.amount_side === 'NUMERATOR' ? 0 : 1}:${String(row.amount_order).padStart(3, '0')}`,
      };
    });
    rows.sort((a, b) => a.order.localeCompare(b.order) || (b.numeratorValue ?? -Infinity) - (a.numeratorValue ?? -Infinity));
    return { resultId, baseDomainCode: null, numeratorAggregation: null, columns: [], rows, total: rows.length };
  }

  // Each contributor's numerator as the evaluator read it (compliance.result_contributor_values).
  const aggregation = version.numerator_aggregation || null;
  const { data: contributed, error: contributedError } = await cx(context).rpc('result_contributor_values', { p_result_id: resultId });
  if (contributedError) throw new Error(`Could not load the records: ${contributedError.message}`);
  const reads = [
    { code: version.numerator_attribute_code as string | null, role: 'NUMERATOR', key: 'numerator_text' },
    { code: version.denominator_attribute_code as string | null, role: 'DENOMINATOR', key: 'denominator_text' },
    { code: version.group_by_attribute_code as string | null, role: 'GROUP', key: 'group_text' },
  ].filter((read) => !!read.code);
  const ids: string[] = result.contributing_entity_ids || [];
  const rows = ((contributed || []) as any[]).map((row) => {
    const values: Record<string, string | null> = {};
    for (const read of reads) values[read.code as string] = row[read.key] ?? null;
    return {
      entityId: row.entity_id as string,
      entityCode: (row.entity_code as string) || row.entity_id,
      entityName: (row.entity_name as string | null) ?? null,
      numeratorValue: row.numerator_value == null ? null : Number(row.numerator_value),
      sharePercent: null as number | null,
      values,
    };
  });
  const total = rows.reduce((sum, row) => sum + (row.numeratorValue ?? 0), 0);
  for (const row of rows) row.sharePercent = total && row.numeratorValue != null ? (row.numeratorValue / total) * 100 : null;
  rows.sort((a, b) => (b.numeratorValue ?? -Infinity) - (a.numeratorValue ?? -Infinity));

  return {
    resultId,
    baseDomainCode: version.base_domain_code ?? null,
    numeratorAggregation: aggregation,
    columns: [...new Map(reads.map((read) => [read.code as string, { code: read.code as string, label: read.code as string, role: read.role }])).values()],
    rows,
    total: ids.length,
  };
}
