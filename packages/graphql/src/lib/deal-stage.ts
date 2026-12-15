/**
 * A deal's pipeline stage on the deal page: the stages it can move through, the path it took
 * over effective time as known at the Knowledge date, the committee's standing, and the move
 * itself. The stage is the deal's DEAL_STAGE value; a move is a manual entry from the As Of
 * date with a reason, and a move to or from a booked stage books or takes back the allocation
 * through the one booking engine (deal-bookings.ts).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { attributeListLabels } from './industry';
import { candidateChangeDays, buildTimelineVersions, type TimelineCell, type VersionSpan } from './entity-timeline';
import { knowledgeInstant, loadWinningValues } from './temporal-attributes';
import { loadIcStanding, type IcStanding } from './ic-memo';
import { afterDealValueWrite, bookingSummary, isBookedStage, type DealBookingResult } from './deal-bookings';
import { writeManualOverride } from './source-write';
import { proceedRefusal } from './certification-store';
import { ALLOCATION_PROCESS } from './allocation-figures';
import { loadEntities } from './fund-surface';
import { attributeVersionRows } from '../resolvers/lineage';

export const STAGE_ATTRIBUTE = 'DEAL_STAGE';
/** The stage that records the committee's approval. Moving to it, or past it, is checked against the IC memo. */
export const IC_STAGE = 'COMMITTEE';
/** A stage that ends the deal without closing. It is not part of the forward path, so it is never checked against the IC memo. */
export const OFF_PATH_STAGES: ReadonlySet<string> = new Set(['CANCELLED']);

export interface DealStageOption {
  code: string;
  label: string;
  order: number;
  /** At this stage the deal's allocation is booked into its funds' positions. */
  books: boolean;
  /** Moving here needs the committee's approval: this stage or a later one on the forward path. */
  needsIc: boolean;
}

export interface DealStageStep {
  stage: string;
  label: string;
  /** First day the deal was at this stage. */
  from: string;
  /** Last day, or null while it still is. */
  to: string | null;
  source: string | null;
  setBy: string | null;
  /** When the value was first recorded. */
  recordedAt: string | null;
  reason: string | null;
}

export interface DealStageReading {
  dealId: string;
  asOfDate: string;
  stage: string | null;
  stageLabel: string | null;
  stages: DealStageOption[];
  /** The stages the deal went through, newest first, as known at the Knowledge date. */
  history: DealStageStep[];
  ic: IcStanding;
}

type Db = SupabaseClient;

function day(value: unknown): string {
  return String(value ?? '').slice(0, 10);
}

function isoDay(value: string | null | undefined): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : new Date().toISOString().slice(0, 10);
}

/** The stage list in order, with which stages book and which need the committee. */
export function stageOptions(entries: ReadonlyMap<string, { label: string; order: number }>): DealStageOption[] {
  const ordered = [...entries].map(([code, entry]) => ({ code, label: entry.label, order: entry.order })).sort((a, b) => a.order - b.order);
  const icOrder = ordered.find((entry) => entry.code === IC_STAGE)?.order;
  return ordered.map((entry) => ({
    ...entry,
    books: isBookedStage(entry.code),
    needsIc: icOrder != null && !OFF_PATH_STAGES.has(entry.code) && entry.order >= icOrder,
  }));
}

/** Whether a move needs a reason because the committee has not approved: a warning the user can go past with one. */
export function icWarning(target: DealStageOption | undefined, ic: Pick<IcStanding, 'clear'>): boolean {
  return Boolean(target?.needsIc) && !ic.clear;
}

async function stageAttribute(supabase: Db): Promise<{ id: string; data_type: string | null }> {
  const { data, error } = await supabase.from('attribute_register').select('id, data_type').eq('attribute_code', STAGE_ATTRIBUTE).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`${STAGE_ATTRIBUTE} is not registered`);
  return data as { id: string; data_type: string | null };
}

async function assertDeal(supabase: Db, dealId: string): Promise<void> {
  const [deal] = await loadEntities(supabase, [dealId]);
  if (!deal || deal.domain_code !== 'DEAL') throw new Error('Deal not found');
}

/** Each span the deal held a stage, oldest first, as the winning value read on each day it could change. */
async function stagePath(supabase: Db, dealId: string, attributeId: string, knowledge: string) {
  const data = await attributeVersionRows(supabase as never, dealId, attributeId, knowledge, { current: true });
  const spans: VersionSpan[] = (data || []).map((row) => ({ validFrom: day(row.valid_from), validTo: row.valid_to ? day(row.valid_to) : null }));
  const days = candidateChangeDays(spans).slice(-60);
  const snapshots: Array<{ day: string; values: Record<string, TimelineCell & { validFrom: string | null }> }> = [];
  for (let index = 0; index < days.length; index += 6) {
    const batch = days.slice(index, index + 6);
    const reads = await Promise.all(batch.map((on) => loadWinningValues(supabase as never, [dealId], [attributeId], on, knowledge)));
    batch.forEach((on, position) => {
      const row = reads[position][0];
      snapshots.push({ day: on, values: row ? { [STAGE_ATTRIBUTE]: { value: row.golden_value, sourceId: row.source_id, validFrom: row.valid_from ? day(row.valid_from) : null } } : {} });
    });
  }
  return buildTimelineVersions(snapshots, [STAGE_ATTRIBUTE]).map((version) => ({
    from: version.effectiveFrom,
    to: version.effectiveTo,
    cell: version.values[STAGE_ATTRIBUTE] as (TimelineCell & { validFrom: string | null }) | undefined,
  })).filter((step) => (step.cell?.value ?? '') !== '');
}

/** Who first recorded each winning value, when and why, among what was known at the Knowledge date. */
async function firstRecorded(supabase: Db, dealId: string, attributeId: string, knowledge: string, cells: Array<{ sourceId: string | null; validFrom: string | null; value: string | null }>) {
  const sourceIds = [...new Set(cells.map((cell) => cell.sourceId).filter(Boolean))] as string[];
  const out = new Map<string, { source: string | null; setBy: string | null; recordedAt: string | null; reason: string | null }>();
  if (!sourceIds.length) return out;
  const rows = await attributeVersionRows(supabase as never, dealId, attributeId, knowledge, { sourceIds });
  const [sources, profiles] = await Promise.all([
    supabase.schema('entity_instances').from('source_registry').select('id, source_name, source_code').in('id', sourceIds),
    (async () => {
      const ids = [...new Set(rows.map((row) => row.created_by).filter(Boolean))] as string[];
      if (!ids.length) return { data: [] as Array<{ id: string; display_name: string | null }> };
      return supabase.schema('tenancy').from('profiles').select('id, display_name').in('id', ids);
    })(),
  ]);
  const sourceName = new Map((sources.data || []).map((row) => [row.id as string, (row.source_name || row.source_code) as string]));
  const person = new Map((profiles.data || []).map((row) => [row.id as string, row.display_name as string | null]));
  for (const cell of cells) {
    const key = `${cell.sourceId}|${cell.validFrom}|${cell.value}`;
    if (out.has(key)) continue;
    const first = rows.find((row) => row.source_id === cell.sourceId && day(row.valid_from) === cell.validFrom && row.golden_value === cell.value);
    out.set(key, {
      source: (cell.sourceId && sourceName.get(cell.sourceId)) || null,
      setBy: first ? (first.created_by ? person.get(first.created_by) || 'Unknown user' : 'System') : null,
      recordedAt: first?.system_from || null,
      reason: first?.override_reason || null,
    });
  }
  return out;
}

/** The deal's stage, its stage list, the path it took and the committee's standing, at As Of and as known at Known. */
export async function loadDealStage(supabase: Db, dealId: string, asOfInput?: string | null, knowledgeInput?: string | null): Promise<DealStageReading> {
  const asOf = isoDay(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  await assertDeal(supabase, dealId);
  const attribute = await stageAttribute(supabase);
  const [entries, path, ic] = await Promise.all([
    attributeListLabels(supabase, STAGE_ATTRIBUTE),
    stagePath(supabase, dealId, attribute.id, knowledge),
    loadIcStanding(supabase, dealId, asOf, knowledgeInput),
  ]);
  const stages = stageOptions(entries);
  const labelOf = (code: string) => stages.find((entry) => entry.code === code)?.label || code;
  const recorded = await firstRecorded(supabase, dealId, attribute.id, knowledge, path.map((step) => ({
    sourceId: step.cell?.sourceId ?? null, validFrom: step.cell?.validFrom ?? null, value: step.cell?.value ?? null,
  })));
  const history: DealStageStep[] = path.map((step) => {
    const code = String(step.cell?.value || '').toUpperCase();
    const who = recorded.get(`${step.cell?.sourceId ?? null}|${step.cell?.validFrom ?? null}|${step.cell?.value ?? null}`);
    return { stage: code, label: labelOf(code), from: step.from, to: step.to, source: who?.source ?? null, setBy: who?.setBy ?? null, recordedAt: who?.recordedAt ?? null, reason: who?.reason ?? null };
  }).reverse();
  const current = history.find((step) => step.from <= asOf && (step.to == null || step.to >= asOf)) || null;
  return { dealId, asOfDate: asOf, stage: current?.stage || null, stageLabel: current?.label || null, stages, history, ic };
}

export class DealStageError extends Error {
  constructor(public code: 'INVALID_STAGE' | 'IC_NOT_APPROVED' | 'NOT_CERTIFIED' | 'NOT_FOUND', message: string) {
    super(message);
  }
}

/**
 * Moves a deal to a stage from the As Of date. A move to a stage that needs the committee's
 * approval, while the IC memo does not show it, needs a reason: the user has been warned and
 * goes ahead. A move to or from Closing or Funded books or takes back the allocation.
 */
export async function setDealStage(supabase: Db, args: {
  dealId: string;
  stage: string;
  asOfDate?: string | null;
  reason?: string | null;
  userId?: string | null;
}): Promise<{ stage: string; asOfDate: string; booking: DealBookingResult | null; summary: string | null; bookingError: string | null }> {
  const asOf = isoDay(args.asOfDate);
  await assertDeal(supabase, args.dealId);
  const attribute = await stageAttribute(supabase);
  const stages = stageOptions(await attributeListLabels(supabase, STAGE_ATTRIBUTE));
  const target = stages.find((entry) => entry.code === String(args.stage || '').trim().toUpperCase());
  if (!target) throw new DealStageError('INVALID_STAGE', `${args.stage} is not a deal stage. Choose one of ${stages.map((entry) => entry.label).join(', ')}.`);
  const reason = String(args.reason || '').trim();
  // The committee's standing as it is now, at the date the move takes effect.
  if (target.needsIc) {
    const ic = await loadIcStanding(supabase, args.dealId, asOf, null);
    if (icWarning(target, ic) && !reason) {
      throw new DealStageError('IC_NOT_APPROVED', `${ic.summary} Give a reason to move the deal to ${target.label} anyway.`);
    }
  }
  const [before] = await loadWinningValues(supabase as never, [args.dealId], [attribute.id], asOf, null);
  const wasBooked = isBookedStage(before?.golden_value);
  // A client can ask that an allocation is certified before it is booked into its funds.
  if (target.books && !wasBooked) {
    const refusal = await proceedRefusal(supabase as never, ALLOCATION_PROCESS, args.dealId, 'The allocation');
    if (refusal) throw new DealStageError('NOT_CERTIFIED', `${refusal} Certify it on the Allocation tab, then move the deal to ${target.label}.`);
  }
  await writeManualOverride(supabase, {
    entityId: args.dealId,
    attribute,
    value: target.code,
    validFrom: asOf,
    reason: reason || `Stage moved to ${target.label} on the deal page`,
    userId: args.userId,
  });
  try {
    // The booking engine brings the positions in line on every move; only a move into or out of a
    // booked stage has anything to say about them.
    const booking = await afterDealValueWrite(supabase, { entityId: args.dealId, attributeCode: STAGE_ATTRIBUTE, asOf, userId: args.userId });
    const summary = booking && (wasBooked || target.books) ? bookingSummary(booking) : null;
    return { stage: target.code, asOfDate: asOf, booking, summary, bookingError: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { stage: target.code, asOfDate: asOf, booking: null, summary: null, bookingError: `The stage was saved, but the deal's positions were not brought in line: ${message}` };
  }
}
