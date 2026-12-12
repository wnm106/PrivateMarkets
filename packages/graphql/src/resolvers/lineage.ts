import { Context } from '../context';
import { loadAttributeSequences, pickPersistedWinner, sequenceLabel, sequencePosition, storedRuleLabel } from '../lib/attribute-sequence';
import { knowledgeCutoff, loadOnReadValues, mergeOnReadLineage } from '../lib/on-read-values';
import { dirtyAttributeCodes } from './calculation';
import { planVersionDelete } from '../lib/source-version';
import { ManualOverrideError, OPEN_SYSTEM_TO, refreshCalculations, versionCopy, writeManualOverride } from '../lib/source-write';
import { requireIsoDate } from '../lib/input-guards';
import { writeGoldenValue } from '../lib/golden-write';
import { buildTimelineVersions, candidateChangeDays, type TimelineCell, type VersionSpan } from '../lib/entity-timeline';
import { knowledgeInstant, loadWinningValues } from '../lib/temporal-attributes';
import { ok } from '../lib/db-result';
import { loadRecordPins } from '../lib/source-pins';
import { loadRecordHolds } from '../lib/gate-holds';
import { attachValueSources } from '../lib/value-sources';
import { loadValueDocuments } from '../lib/value-documents';
import { afterDealValueWrite, bookingSummary } from '../lib/deal-bookings';


function dateOnly(value: string): string {
  return String(value).slice(0, 10);
}

function dayBefore(isoDate: string): string {
  const [year, month, day] = dateOnly(isoDate).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Refresh calculations for the record that just changed (lib/source-write.ts). */
async function refreshEntityCalculations(context: Context, entityId: string) {
  await refreshCalculations(context.supabase, entityId);
}

/** The shared reader that names each value row's attribute and source (lib/value-sources.ts). */
function attachAttributeSources(context: Context, rows: any[]) {
  return attachValueSources(context.supabase as any, rows);
}

/** A stored version written again over new valid dates, as a fresh system-time row. */
/**
 * Removes one current version. The same source's version that ends the day before it runs on
 * over the removed days, so the prior value resumes. Both changes are new system-time rows, so a
 * knowledge date before now still sees what was there.
 */
async function removeVersion(context: Context, current: any, now: string) {
  const { data: siblings, error: siblingError } = await context.supabase
    .from('entity_attribute_values')
    .select('*')
    .eq('entity_id', current.entity_id)
    .eq('attribute_id', current.attribute_id)
    .eq('source_id', current.source_id)
    .eq('system_to', OPEN_SYSTEM_TO);
  if (siblingError) throw siblingError;

  const plan = planVersionDelete(siblings || [], current);
  const closing = [current.id, ...(plan.extend ? [plan.extend.id] : [])];
  const { error: closeError } = await context.supabase
    .from('entity_attribute_values')
    .update({ system_to: now })
    .in('id', closing);
  if (closeError) throw closeError;

  if (plan.extend) {
    const { error: insertError } = await context.supabase
      .from('entity_attribute_values')
      .insert(versionCopy(plan.extend, dateOnly(plan.extend.valid_from), plan.extendTo, now, context.user?.id));
    if (insertError) throw insertError;
  }
  return plan;
}

/**
 * The stored versions of one attribute on one record that were recorded by a knowledge instant,
 * oldest recorded first: the raw history the lineage readers work from. With current, only the
 * versions still believed then. The deal page's stage history (lib/deal-stage.ts) reads here.
 */
export async function attributeVersionRows(
  supabase: Context['supabase'],
  entityId: string,
  attributeId: string,
  knowledge: string,
  options: { current?: boolean; sourceIds?: string[] } = {},
): Promise<Array<{ source_id: string; valid_from: string; valid_to: string | null; golden_value: string | null; system_from: string; created_by: string | null; override_reason: string | null }>> {
  let query = supabase
    .from('entity_attribute_values')
    .select('source_id, valid_from, valid_to, golden_value, system_from, created_by, override_reason')
    .eq('entity_id', entityId)
    .eq('attribute_id', attributeId)
    .lte('system_from', knowledge);
  if (options.current) query = query.gt('system_to', knowledge);
  if (options.sourceIds) query = query.in('source_id', options.sourceIds);
  const { data, error } = await query.order('system_from', { ascending: true }).limit(1000);
  if (error) throw error;
  return (data || []) as any;
}

export const lineageResolvers = {
  Query: {
    fieldLineage: async (_: any, args: { entityId: string; asOfDate?: string; knowledgeDate?: string }, context: Context) => {
      const asOf = args.asOfDate || new Date().toISOString().split('T')[0];
      const knownAt = knowledgeCutoff(args.knowledgeDate);
      
      let query = context.supabase
        .from('entity_attribute_values')
        .select('*')
        .eq('entity_id', args.entityId)
        .lte('valid_from', asOf)
        .gte('valid_to', asOf);
      query = knownAt
        ? query.lte('system_from', knownAt).gt('system_to', knownAt)
        : query.eq('system_to', OPEN_SYSTEM_TO);
      const { data, error } = await query.order('precedence_rank', { ascending: true });
      
      if (error) throw error;

      const rows = await attachAttributeSources(context, data || []);
      
      const byAttribute = new Map<string, any[]>();
      rows.forEach((row: any) => {
        const code = row.attribute_code;
        if (!byAttribute.has(code)) byAttribute.set(code, []);
        byAttribute.get(code)!.push(row);
      });
      
      const sequences = await loadAttributeSequences(context.supabase, args.entityId, [...byAttribute.keys()]);
      // The place in an uploaded document each value was read from, when it was read from one.
      const documents = await loadValueDocuments(context.supabase as any, rows);
      const dirty = await dirtyAttributeCodes(context, args.entityId);
      const pins = await loadRecordPins(context, args.entityId, knownAt);
      const holds = await loadRecordHolds(context, args.entityId, knownAt);

      const built = Array.from(byAttribute.entries()).map(([code, values]) => {
        const sequence = sequences.get(code) ?? { chain: [], tier: 'source' as const };
        const winningRecord = pickPersistedWinner(values);
        const ordered = [
          ...(winningRecord ? [winningRecord] : []),
          ...values
            .filter((row) => row !== winningRecord)
            .sort((a, b) =>
              sequencePosition(a.source_code, sequence.chain, a.precedence_rank ?? 999) -
              sequencePosition(b.source_code, sequence.chain, b.precedence_rank ?? 999)
            ),
        ];
        
        return {
          attributeCode: code,
          attributeName: winningRecord?.attribute_name ?? values[0]?.attribute_name,
          currentValue: winningRecord?.golden_value ?? null,
          competingValues: ordered.map((v: any) => {
            const sequenceIndex = sequence.chain.indexOf(v.source_code);
            return {
              source: v.source_code,
              sourceName: v.source_name,
              value: v.golden_value,
              precedenceRank: sequenceIndex >= 0 ? sequenceIndex + 1 : v.precedence_rank,
              validFrom: v.valid_from,
              validTo: v.valid_to,
              confidenceScore: v.confidence_score,
              receivedAt: v.received_at || v.last_received_at || v.system_from,
              document: documents.get(v) ?? null,
              // A value held at the gate is never the winner, so the winner's row carries none.
              heldBy: v === winningRecord ? null : holds.get(code)?.get(v.source_code) ?? null,
            };
          }),
          resolutionRule: storedRuleLabel(winningRecord?.resolution_rule_applied) || sequenceLabel(sequence),
          lastUpdated: winningRecord?.system_from,
          calcDirty: dirty.has(code),
          // In force when the stored decision says the pin chose the winner.
          pinnedSource: pins.has(code)
            ? {
                ...pins.get(code)!,
                inForce: winningRecord?.resolution_rule_applied === 'PINNED_SOURCE',
                heldBy: holds.get(code)?.get(pins.get(code)!.sourceCode)?.ruleCode ?? null,
              }
            : null,
        };
      });

      const reads = await loadOnReadValues(context.supabase, args.entityId, asOf, args.knowledgeDate);
      return mergeOnReadLineage(built, reads, asOf);
    },

    entityActivity: async (
      _: any,
      args: { entityId: string; knowledgeDate?: string; attributeCode?: string | null; limit?: number },
      context: Context
    ) => {
      const knownAt = knowledgeCutoff(args.knowledgeDate);
      const limit = Math.min(Math.max(args.limit ?? 40, 1), 100);
      let query = context.supabase
        .from('entity_attribute_values')
        .select('id, attribute_id, source_id, golden_value, system_from, system_to, created_by, valid_from, valid_to')
        .eq('entity_id', args.entityId);
      if (args.attributeCode) {
        const { data: attributes, error: attributeError } = await context.supabase
          .from('attribute_register')
          .select('id')
          .eq('attribute_code', args.attributeCode)
          .limit(1);
        if (attributeError) throw attributeError;
        const attribute = attributes?.[0];
        if (!attribute) return [];
        query = query.eq('attribute_id', attribute.id);
      }
      query = query.order('system_from', { ascending: false }).limit(limit);
      if (knownAt) query = query.lte('system_from', knownAt);
      const { data, error } = await query;
      if (error) throw error;

      const rows = await attachAttributeSources(context, data || []);
      const userIds = [...new Set(rows.map((row) => row.created_by).filter(Boolean))];
      const names = new Map<string, string>();
      if (userIds.length > 0) {
        const { data: profiles } = ok(await context.supabase
          .schema('tenancy')
          .from('profiles')
          .select('id, display_name')
          .in('id', userIds));
        for (const profile of profiles || []) {
          if (profile.display_name) names.set(profile.id, profile.display_name);
        }
      }

      return rows
        .map((row) => ({
          id: row.id,
          attributeCode: row.attribute_code,
          attributeName: row.attribute_name || row.attribute_code,
          value: row.golden_value,
          updatedAt: row.system_from,
          updatedBy: (row.created_by && names.get(row.created_by)) || (row.created_by ? 'Unknown user' : 'System'),
          sourceName: row.source_name || null,
          sourceCode: row.source_code || null,
          validFrom: dateOnly(row.valid_from),
          validTo: dateOnly(row.valid_to),
          current: knownAt
            ? new Date(row.system_to).getTime() > new Date(knownAt).getTime()
            : String(row.system_to).startsWith('9999'),
        }))
        .sort((a, b) => {
          const byTime = String(b.updatedAt).localeCompare(String(a.updatedAt));
          if (byTime !== 0) return byTime;
          return String(b.validFrom).localeCompare(String(a.validFrom));
        });
    },
    
    entityTimeline: async (
      _: any,
      args: { entityId: string; knowledgeDate?: string; limit?: number },
      context: Context
    ) => {
      const knownAt = knowledgeCutoff(args.knowledgeDate);
      const knowledge = knownAt || knowledgeInstant(null);
      const limit = Math.min(Math.max(args.limit ?? 120, 1), 250);

      // The effective spans of every version believed at the knowledge time. Only the days
      // come from here; the value on each day comes from the shared winning-value reader.
      const spans: Array<VersionSpan & { attributeId: string }> = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await context.supabase
          .from('entity_attribute_values')
          .select('attribute_id, valid_from, valid_to')
          .eq('entity_id', args.entityId)
          .lte('system_from', knowledge)
          .gt('system_to', knowledge)
          .order('valid_from', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        for (const row of data || []) {
          spans.push({ attributeId: row.attribute_id, validFrom: dateOnly(row.valid_from), validTo: row.valid_to ? dateOnly(row.valid_to) : null });
        }
        if (!data || data.length < 1000) break;
      }
      const attributeIds = [...new Set(spans.map((span) => span.attributeId))];
      if (!attributeIds.length) return { attributes: [], versions: [], truncated: false };

      const { data: attributes, error: attributeError } = await context.supabase
        .from('attribute_register')
        .select('id, attribute_code, attribute_name')
        .in('id', attributeIds);
      if (attributeError) throw attributeError;
      const codeOf = new Map<string, string>();
      const register = (attributes || [])
        .map((row: any) => {
          codeOf.set(row.id, row.attribute_code);
          return { attributeCode: row.attribute_code as string, attributeName: (row.attribute_name || row.attribute_code) as string };
        })
        .sort((a, b) => a.attributeName.localeCompare(b.attributeName));
      const codes = register.map((attribute) => attribute.attributeCode);

      // One more day than the limit, so the oldest version kept can still say what changed.
      const allDays = candidateChangeDays(spans);
      const days = allDays.slice(-(limit + 1));
      const snapshots: Array<{ day: string; values: Record<string, TimelineCell> }> = [];
      for (let index = 0; index < days.length; index += 6) {
        const batch = days.slice(index, index + 6);
        const reads = await Promise.all(batch.map((day) => loadWinningValues(context.supabase as any, [args.entityId], attributeIds, day, knowledge)));
        batch.forEach((day, position) => {
          const values: Record<string, TimelineCell> = {};
          for (const row of reads[position]) {
            const code = codeOf.get(row.attribute_id);
            if (code) values[code] = { value: row.golden_value, sourceId: row.source_id };
          }
          snapshots.push({ day, values });
        });
      }

      let versions = buildTimelineVersions(snapshots, codes);
      const truncated = allDays.length > days.length;
      // When older days were cut, the first day read is only the baseline for the next one.
      if (truncated) versions = versions.slice(1);
      versions = versions.slice(-limit);

      const sourceIds = [...new Set(versions.flatMap((version) => Object.values(version.values).map((cell) => cell.sourceId)).filter(Boolean))] as string[];
      const sourceNames = new Map<string, string>();
      if (sourceIds.length) {
        const { data: sources, error: sourceError } = await context.supabase
          .schema('entity_instances')
          .from('source_registry')
          .select('id, source_name, source_code')
          .in('id', sourceIds);
        if (sourceError) throw sourceError;
        for (const source of sources || []) sourceNames.set(source.id, source.source_name || source.source_code);
      }

      return {
        attributes: register,
        truncated,
        versions: versions.reverse().map((version) => ({
          effectiveFrom: version.effectiveFrom,
          effectiveTo: version.effectiveTo,
          changed: version.changed,
          values: codes.map((code) => {
            const cell = version.values[code];
            return {
              attributeCode: code,
              value: cell?.value ?? null,
              sourceName: cell?.sourceId ? sourceNames.get(cell.sourceId) || null : null,
            };
          }),
        })),
      };
    },

    temporalHistory: async (
      _: any,
      args: { entityId: string; attributeCode: string; fromDate: string; toDate: string },
      context: Context
    ) => {
      const fromDate = requireIsoDate(args.fromDate, 'fromDate');
      const toDate = requireIsoDate(args.toDate, 'toDate');
      const { data: attrDef } = ok(await context.supabase
        .from('attribute_register')
        .select('*')
        .eq('attribute_code', args.attributeCode)
        .single());
      
      if (!attrDef) return [];
      
      // A value overlaps the window when it starts by the window's end AND ends on or after its start.
      const { data, error } = await context.supabase
        .from('entity_attribute_values')
        .select('*')
        .eq('entity_id', args.entityId)
        .eq('attribute_id', attrDef.id)
        .lte('valid_from', toDate)
        .gte('valid_to', fromDate)
        .order('valid_from', { ascending: true });

      if (error) throw error;

      const rows = await attachAttributeSources(context, data || []);
      return rows.map((row: any) => ({
        value: row.golden_value,
        validFrom: row.valid_from,
        validTo: row.valid_to,
        systemFrom: row.system_from,
        systemTo: row.system_to,
        source: row.source_code,
        isOverride: row.is_manual_override,
      }));
    },
  },
  
  Mutation: {
    updateAttribute: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      
      try {
        const { data: attrDef } = ok(await context.supabase
          .from('attribute_register')
          .select('*')
          .eq('attribute_code', input.attributeCode)
          .single());
        
        if (!attrDef) throw new Error(`Attribute not found: ${input.attributeCode}`);
        
        // Replace only this source, from validFrom until its next later value. Earlier dates
        // keep their value. The preference trigger keeps the other sources and stamps the winner.
        const goldenValueId = await writeGoldenValue(context.supabase, {
          entityId: input.entityId,
          attributeId: attrDef.id,
          sourceId: input.sourceId,
          validFrom: input.validFrom,
          value: {
            golden_value: input.value,
            precedence_rank: input.isOverride ? 1 : attrDef.default_precedence_rank,
            is_manual_override: input.isOverride || false,
            override_reason: input.overrideReason ?? null,
          },
        });
        
        return { success: true, goldenValueId, errors: [] };
      } catch (error: any) {
        return { success: false, goldenValueId: null, errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }] };
      }
    },
    
    splitValidTime: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      const userId = context.user?.id;
      
      try {
        const { data, error } = await context.supabase.rpc('split_valid_time', {
          p_eav_id: input.eavId,
          p_split_date: input.splitDate,
          p_new_value: input.newValue,
          p_source_id: input.sourceId,
          p_user_id: userId,
        });
        
        if (error) throw error;
        
        return { success: true, newEavId: data, errors: [] };
      } catch (error: any) {
        return { success: false, newEavId: null, errors: [{ field: '', message: error.message, code: 'SPLIT_FAILED' }] };
      }
    },
    
    submitManualOverride: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      try {
        const { data: attrDef, error: attrError } = await context.supabase
          .from('attribute_register')
          .select('id, data_type')
          .eq('attribute_code', input.attributeCode)
          .maybeSingle();
        if (attrError) throw attrError;
        if (!attrDef) throw new Error(`Attribute not found: ${input.attributeCode}`);

        // The same writer chat, workflows and Excel use (lib/source-write.ts).
        const written = await writeManualOverride(context.supabase, {
          entityId: input.entityId,
          attribute: attrDef,
          value: input.value,
          validFrom: input.validFrom,
          reason: input.overrideReason,
          userId: context.user?.id,
        });
        await refreshEntityCalculations(context, input.entityId);
        // A deal's new stage books its allocation into its funds' positions, or takes it back out.
        // The value is saved either way; a booking that fails is said.
        try {
          await afterDealValueWrite(context.supabase, { entityId: input.entityId, attributeCode: input.attributeCode, asOf: input.validFrom, userId: context.user?.id });
        } catch (error: any) {
          return { success: true, goldenValueId: written.id, errors: [{ field: 'attributeCode', message: `Saved, but the deal's positions were not brought in line: ${error.message}`, code: 'BOOKING_FAILED' }] };
        }
        return { success: true, goldenValueId: written.id, errors: [] };
      } catch (error: any) {
        const code = error instanceof ManualOverrideError ? error.code : 'OVERRIDE_FAILED';
        return { success: false, goldenValueId: null, errors: [{ field: '', message: error.message, code }] };
      }
    },
    
    addCompetingSource: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      
      try {
        const { data: attrDef } = ok(await context.supabase
          .from('attribute_register')
          .select('*')
          .eq('attribute_code', input.attributeCode)
          .single());
        
        if (!attrDef) throw new Error(`Attribute not found: ${input.attributeCode}`);

        const validFrom = input.validFrom || new Date().toISOString().split('T')[0];

        const { data: sourceRow, error: sourceLookupError } = await context.supabase
          .schema('entity_instances')
          .from('source_registry')
          .select('id, source_code, precedence_rank')
          .eq('id', input.sourceId)
          .single();
        if (sourceLookupError || !sourceRow) throw sourceLookupError || new Error('Source not found');

        // A new value for this source versions that source only, from validFrom until its
        // next later value. Other sources stay current and earlier dates keep their value.
        const attributeValueId = await writeGoldenValue(context.supabase, {
          entityId: input.entityId,
          attributeId: attrDef.id,
          sourceId: sourceRow.id,
          validFrom,
          value: {
            golden_value: input.value,
            precedence_rank: sourceRow.precedence_rank ?? attrDef.default_precedence_rank,
            is_manual_override: sourceRow.source_code === 'MANUAL',
          },
        });

        await refreshEntityCalculations(context, input.entityId);

        return { success: true, attributeValueId, errors: [] };
      } catch (error: any) {
        return { success: false, attributeValueId: null, errors: [{ field: '', message: error.message, code: 'ADD_SOURCE_FAILED' }] };
      }
    },

    deleteCompetingSource: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      const asOf = input.asOfDate || new Date().toISOString().split('T')[0];
      const now = new Date().toISOString();

      try {
        const { data: attrDef } = ok(await context.supabase
          .from('attribute_register')
          .select('id')
          .eq('attribute_code', input.attributeCode)
          .single());
        if (!attrDef) throw new Error(`Attribute not found: ${input.attributeCode}`);

        const { data: current, error: currentError } = await context.supabase
          .from('entity_attribute_values')
          .select('*')
          .eq('entity_id', input.entityId)
          .eq('attribute_id', attrDef.id)
          .eq('source_id', input.sourceId)
          .lte('valid_from', asOf)
          .gte('valid_to', asOf)
          .eq('system_to', OPEN_SYSTEM_TO)
          .maybeSingle();
        if (currentError) throw currentError;
        if (!current) throw new Error('No current source value covers that as-of date');

        // A value that starts on this date is removed outright, and the source's prior value resumes.
        if (dateOnly(current.valid_from) >= asOf) {
          await removeVersion(context, current, now);
          await refreshEntityCalculations(context, input.entityId);
          return { success: true, errors: [] };
        }

        // Close what we believe right now. A knowledge date before this moment still sees the value.
        const { error: closeError } = await context.supabase
          .from('entity_attribute_values')
          .update({ system_to: now })
          .eq('id', current.id);
        if (closeError) throw closeError;

        // Keep the value visible for as-of dates before the deletion date.
        const started = dateOnly(current.valid_from);
        if (started < asOf) {
          const ended = dayBefore(asOf);
          if (ended >= started) {
            const { error: insertError } = await context.supabase
              .from('entity_attribute_values')
              .insert(versionCopy(current, started, ended, now, context.user?.id));
            if (insertError) throw insertError;
          }
        }

        await refreshEntityCalculations(context, input.entityId);

        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: '', message: error.message, code: 'DELETE_SOURCE_FAILED' }] };
      }
    },

    deleteAttributeVersion: async (_: any, args: { input: { entityId: string; versionId: string } }, context: Context) => {
      const now = new Date().toISOString();
      try {
        const { data: current, error: currentError } = await context.supabase
          .from('entity_attribute_values')
          .select('*')
          .eq('id', args.input.versionId)
          .eq('entity_id', args.input.entityId)
          .eq('system_to', OPEN_SYSTEM_TO)
          .maybeSingle();
        if (currentError) throw currentError;
        if (!current) throw new Error('That version was already replaced or deleted. Reload the timeline.');

        await removeVersion(context, current, now);
        await refreshEntityCalculations(context, args.input.entityId);
        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: '', message: error.message, code: 'DELETE_VERSION_FAILED' }] };
      }
    },

    clearManualOverride: async (_: any, args: { input: { entityId: string; attributeCode: string; asOf?: string | null } }, context: Context) => {
      const { input } = args;
      const asOf = input.asOf || new Date().toISOString().split('T')[0];
      const now = new Date().toISOString();

      try {
        const { data: attrDef, error: attrError } = await context.supabase
          .from('attribute_register')
          .select('id')
          .eq('attribute_code', input.attributeCode)
          .single();
        if (attrError || !attrDef) throw attrError || new Error(`Attribute not found: ${input.attributeCode}`);

        const { data: manualSource, error: sourceError } = await context.supabase
          .schema('entity_instances')
          .from('source_registry')
          .select('id')
          .eq('source_code', 'MANUAL')
          .maybeSingle();
        if (sourceError) throw sourceError;

        const { data: currentRows, error: currentError } = await context.supabase
          .from('entity_attribute_values')
          .select('*')
          .eq('entity_id', input.entityId)
          .eq('attribute_id', attrDef.id)
          .lte('valid_from', asOf)
          .gte('valid_to', asOf)
          .eq('system_to', OPEN_SYSTEM_TO);
        if (currentError) throw currentError;

        const rows = currentRows || [];
        const manuals = rows.filter((row) => row.is_manual_override === true || (manualSource?.id && row.source_id === manualSource.id));
        if (manuals.length === 0) throw new Error('No manual override is current on that date.');

        const systemRows = rows.filter((row) => !manuals.some((manual) => manual.id === row.id) && String(row.golden_value ?? '').trim() !== '');
        if (systemRows.length === 0) {
          throw new Error('No system source has a value to take ownership. The override was left in place.');
        }

        for (const current of manuals) {
          const { error: closeError } = await context.supabase
            .from('entity_attribute_values')
            .update({ system_to: now })
            .eq('id', current.id);
          if (closeError) throw closeError;

          const started = dateOnly(current.valid_from);
          if (started < asOf) {
            const ended = dayBefore(asOf);
            if (ended >= started) {
              const { error: insertError } = await context.supabase.from('entity_attribute_values').insert({
                entity_id: current.entity_id,
                client_id: current.client_id,
                attribute_id: current.attribute_id,
                source_id: current.source_id,
                golden_value: current.golden_value,
                golden_value_jsonb: current.golden_value_jsonb,
                golden_value_numeric: current.golden_value_numeric,
                golden_value_date: current.golden_value_date,
                golden_value_timestamp: current.golden_value_timestamp,
                golden_value_boolean: current.golden_value_boolean,
                valid_from: started,
                valid_to: ended,
                system_from: now,
                system_to: OPEN_SYSTEM_TO,
                precedence_rank: current.precedence_rank,
                confidence_score: current.confidence_score,
                is_manual_override: current.is_manual_override,
                override_reason: current.override_reason,
                metadata: current.metadata,
                last_received_at: current.received_at || current.last_received_at,
                created_by: context.user?.id,
              });
              if (insertError) throw insertError;
            }
          }
        }

        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: '', message: error.message, code: 'CLEAR_OVERRIDE_FAILED' }] };
      }
    },
  },
};
