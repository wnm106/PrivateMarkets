import { Context } from '../context';

/**
 * Golden-source gating: a data quality rule flagged gatesGolden holds a source
 * value that fails it out of the golden record, and the next source wins. The
 * database decides (golden_master.preference_decision) and keeps the log
 * (data_quality.golden_gate_holds). Nothing here decides; these read and map.
 * See docs/DATA_QUALITY_RULES.md, "Gating the golden source".
 */

/** A held value on one source row of a record's Sources panel. */
export interface GateHoldNote {
  ruleCode: string;
  ruleName: string;
  message: string | null;
  status: string;
  heldAt: string | null;
}

interface RecordHoldRow {
  attribute_code: string;
  source_code: string;
  held_value: string | null;
  rule_code: string;
  rule_name: string;
  message: string | null;
  status: string;
  held_at: string | null;
}

/** The values held at the gate on one record, as known at the Knowledge date, by attribute and then source. */
export async function loadRecordHolds(context: Context, entityId: string, knownAt: string | null): Promise<Map<string, Map<string, GateHoldNote>>> {
  const { data, error } = await context.supabase
    .schema('golden_master')
    .rpc('record_gate_holds', { p_entity_id: entityId, p_knowledge: knownAt });
  // A database without gating yet shows no holds rather than an error.
  if (error) {
    if (/record_gate_holds|does not exist|schema cache/i.test(error.message || '')) return new Map();
    throw error;
  }
  const holds = new Map<string, Map<string, GateHoldNote>>();
  for (const row of (data || []) as RecordHoldRow[]) {
    const bySource = holds.get(row.attribute_code) ?? new Map<string, GateHoldNote>();
    if (!bySource.has(row.source_code)) {
      bySource.set(row.source_code, {
        ruleCode: row.rule_code,
        ruleName: row.rule_name,
        message: row.message,
        status: row.status,
        heldAt: row.held_at,
      });
    }
    holds.set(row.attribute_code, bySource);
  }
  return holds;
}

export interface GateScopeArgs {
  domainCode?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  knowledgeDate?: string | null;
  entityId?: string | null;
  mine?: boolean | null;
}

function scopeParams(args: GateScopeArgs) {
  return {
    p_domain_code: args.domainCode || null,
    p_from_date: args.fromDate || null,
    p_to_date: args.toDate || null,
    p_knowledge_date: args.knowledgeDate || null,
    p_entity_id: args.entityId || null,
    p_mine: args.mine === true,
  };
}

const num = (value: unknown) => (typeof value === 'number' ? value : Number(value) || 0);

/** What the gate held, by gating rule: the Quality card's line and the Gated list. */
export async function gateSummary(context: Context, args: GateScopeArgs) {
  const { data, error } = await context.supabase.rpc('dq_gate_summary', scopeParams(args));
  if (error) throw error;
  const row = (data || {}) as any;
  return {
    held: num(row.held),
    records: num(row.records),
    sources: num(row.sources),
    raised: num(row.raised),
    opened: num(row.opened),
    cleared: num(row.cleared),
    gatingRules: num(row.gatingRules),
    rules: ((row.rules || []) as any[]).map((rule) => ({
      ruleId: rule.ruleId,
      ruleCode: rule.ruleCode,
      ruleName: rule.ruleName,
      ruleDescription: rule.ruleDescription ?? null,
      severity: rule.severity,
      domainCode: rule.domainCode ?? null,
      attributeCode: rule.attributeCode ?? null,
      attributeName: rule.attributeName ?? null,
      shared: rule.shared === true,
      held: num(rule.held),
      raised: num(rule.raised),
      records: num(rule.records),
      opened: num(rule.opened),
      cleared: num(rule.cleared),
      sources: ((rule.sources || []) as any[]).map((source) => ({
        sourceCode: source.sourceCode,
        sourceName: source.sourceName || source.sourceCode,
        priority: source.priority ?? null,
        held: num(source.held),
      })),
      wonInstead: ((rule.wonInstead || []) as any[]).map((won) => ({
        sourceCode: won.sourceCode ?? null,
        sourceName: won.sourceName || 'None, left blank',
        records: num(won.records),
      })),
    })),
  };
}

/** One gating rule's holds, record by record. */
export async function gateHolds(context: Context, args: GateScopeArgs & { ruleId: string; limit?: number | null; offset?: number | null }) {
  const { data, error } = await context.supabase.rpc('dq_gate_holds', {
    p_rule_id: args.ruleId,
    ...scopeParams(args),
    p_limit: args.limit ?? 100,
    p_offset: args.offset ?? 0,
  });
  if (error) throw error;
  const row = (data || {}) as any;
  return {
    total: num(row.total),
    holds: ((row.holds || []) as any[]).map((hold) => ({
      id: hold.id,
      entityId: hold.entityId,
      entityCode: hold.entityCode,
      entityName: hold.entityName,
      domainCode: hold.domainCode,
      attributeCode: hold.attributeCode,
      attributeName: hold.attributeName || hold.attributeCode,
      sourceCode: hold.sourceCode,
      sourceName: hold.sourceName || hold.sourceCode,
      priority: hold.priority ?? null,
      pinned: hold.pinned === true,
      heldValue: hold.heldValue ?? null,
      message: hold.message ?? null,
      wonSourceCode: hold.wonSourceCode ?? null,
      wonSourceName: hold.wonSourceName ?? null,
      wonValue: hold.wonValue ?? null,
      status: hold.status,
      open: hold.open === true,
      openedAt: hold.openedAt,
      closedAt: hold.closedAt ?? null,
      raisedAt: hold.raisedAt ?? null,
      note: hold.note ?? null,
      openedInPeriod: hold.openedInPeriod === true,
      closedInPeriod: hold.closedInPeriod === true,
    })),
  };
}
