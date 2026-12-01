/**
 * The cash flows behind one record's XIRR or MOIC attribute. golden_master.calc_cash_flows
 * lists them with the same rules the figure is solved with; this adds the names a person reads.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEntities } from './fund-surface';

export interface CalcCashFlow {
  date: string;
  /** Signed as stored: money in negative. An opening value is negative. */
  amount: number;
  /** OPENING and CLOSING are the period's values; FLOW is cash that moved. */
  kind: 'OPENING' | 'FLOW' | 'CLOSING';
  recordId: string;
  recordName: string;
  recordDomainCode: string;
  attributeCode: string;
  attributeName: string;
  /** The attribute the date is read from. Null for a value dated by the period. */
  dateAttributeCode: string | null;
  dateAttributeName: string | null;
}

export interface CalcCashFlows {
  /** XIRR or MOIC. */
  function: string;
  flows: CalcCashFlow[];
}

interface Listed {
  function: string;
  flows: Array<{ kind: CalcCashFlow['kind']; date: string; amount: number | string; recordId: string; amountCode: string; dateCode: string | null }>;
}

/** Null when the attribute is not an XIRR or MOIC formula, or the database cannot list its flows yet. */
export async function loadCalcCashFlows(
  supabase: SupabaseClient,
  args: { entityId: string; attributeCode: string; startDate: string | null; endDate: string | null; knowledge: string | null },
): Promise<CalcCashFlows | null> {
  const { data, error } = await supabase.schema('golden_master').rpc('calc_cash_flows', {
    p_entity_id: args.entityId,
    p_attribute_code: args.attributeCode,
    p_start: args.startDate,
    p_end: args.endDate,
    p_knowledge: args.knowledge,
  });
  if (error) {
    // The function arrives with its migration; the calculation still reads without it.
    if (error.code === 'PGRST202') return null;
    throw new Error(error.message);
  }
  const listed = data as Listed | null;
  if (!listed) return null;

  const codes = [...new Set(listed.flows.flatMap((flow) => (flow.dateCode ? [flow.amountCode, flow.dateCode] : [flow.amountCode])))];
  const [records, attributes] = await Promise.all([
    loadEntities(supabase, [...new Set(listed.flows.map((flow) => flow.recordId))]),
    codes.length ? supabase.from('attribute_register').select('attribute_code, attribute_name').in('attribute_code', codes) : Promise.resolve({ data: [], error: null }),
  ]);
  if (attributes.error) throw new Error(attributes.error.message);
  const record = new Map(records.map((row) => [row.id, row]));
  const name = new Map((attributes.data || []).map((row) => [row.attribute_code as string, row.attribute_name as string]));

  return {
    function: listed.function,
    flows: listed.flows.map((flow) => {
      const entity = record.get(flow.recordId);
      return {
        date: flow.date,
        amount: Number(flow.amount),
        kind: flow.kind,
        recordId: flow.recordId,
        recordName: entity?.entity_name || entity?.entity_code || flow.recordId,
        recordDomainCode: entity?.domain_code || '',
        attributeCode: flow.amountCode,
        attributeName: name.get(flow.amountCode) || flow.amountCode,
        dateAttributeCode: flow.dateCode,
        dateAttributeName: flow.dateCode ? name.get(flow.dateCode) || flow.dateCode : null,
      };
    }),
  };
}
