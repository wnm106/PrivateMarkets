/**
 * Where an entry came from, when it came from a position's cash flow: the cash flow record and what it
 * gave the event. The page binds the entry's date to the cash flow's date and names the cash flow's
 * amount and face in the cash and face figures, so right-click reaches the cash flow's own values.
 */

export interface FlowSource {
  id: string;
  label: string | null;
  /** The cash flow's date, as the event took it. */
  date: string;
  amount: number;
  face: number | null;
}

export function flowSource(
  kind: string | null | undefined,
  id: string | null | undefined,
  label: string | null | undefined,
  date: string | null | undefined,
  amount: number | null | undefined,
  face: number | null | undefined,
): FlowSource | null {
  if (kind !== 'POSITION_CASHFLOW' || !id) return null;
  return { id, label: label || null, date: String(date || '').slice(0, 10), amount: Number(amount ?? 0), face: face == null ? null : Number(face) };
}
