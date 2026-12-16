/**
 * The stage and amount rules for an investor in a fundraise (docs/CRM.md, "Fundraising"),
 * applied on the server to every change, wherever it comes from.
 *
 *   Moving to a stage that holds an amount (soft circle, committed, closed) sets the amount to
 *   the ask when the amount is zero.
 *   Moving to a stage before those sets the amount to zero.
 *   Entering an amount above zero on a stage before soft circle moves it to the first stage that
 *   holds an amount.
 *
 * Which stages hold an amount is data: `holds_amount` on each CRM_RAISE_STAGE value.
 */

export interface RaiseStage { code: string; order: number; holdsAmount: boolean }
export interface RaiseState { stage: string | null; ask: number; amount: number }
export interface RaiseChange { stage?: string | null; ask?: number | null; amount?: number | null }

export function stagesFromList(values: Array<{ code: string; order: number; metadata: Record<string, unknown> }>): RaiseStage[] {
  return [...values]
    .sort((a, b) => a.order - b.order)
    .map((value) => ({ code: value.code, order: value.order, holdsAmount: value.metadata.holds_amount === true }));
}

const money = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** The state after a change, with the rules applied. Throws on a stage the list does not have. */
export function applyRaiseChange(stages: RaiseStage[], before: RaiseState, change: RaiseChange): RaiseState {
  const byCode = new Map(stages.map((stage) => [stage.code, stage]));
  const firstHolding = stages.find((stage) => stage.holdsAmount)?.code ?? null;
  const ask = change.ask === undefined || change.ask === null ? money(before.ask) : money(change.ask);
  let stage = change.stage === undefined || change.stage === null ? before.stage : change.stage;
  if (stage && !byCode.has(stage)) throw new Error(`No such raise stage: ${stage}.`);
  let amount = change.amount === undefined || change.amount === null ? money(before.amount) : money(change.amount);
  const stageChanged = stage !== before.stage;
  const holds = (code: string | null) => Boolean(code && byCode.get(code)?.holdsAmount);

  if (change.amount !== undefined && change.amount !== null && amount > 0 && !holds(stage) && !stageChanged) {
    // An amount entered on an early stage means the investor has indicated: soft circle.
    stage = firstHolding;
  } else if (stageChanged && holds(stage) && amount === 0) {
    amount = ask;
  } else if (stageChanged && !holds(stage)) {
    amount = 0;
  }
  if (!holds(stage)) amount = 0;
  return { stage, ask, amount };
}

/** Which values a change writes: only those that differ from before. */
export function changedValues(before: RaiseState, after: RaiseState): Array<{ code: 'RAISE_INV_STAGE' | 'RAISE_INV_ASK' | 'RAISE_INV_AMOUNT'; value: string }> {
  const out: Array<{ code: 'RAISE_INV_STAGE' | 'RAISE_INV_ASK' | 'RAISE_INV_AMOUNT'; value: string }> = [];
  if (after.stage && after.stage !== before.stage) out.push({ code: 'RAISE_INV_STAGE', value: after.stage });
  if (after.ask !== money(before.ask)) out.push({ code: 'RAISE_INV_ASK', value: String(after.ask) });
  if (after.amount !== money(before.amount)) out.push({ code: 'RAISE_INV_AMOUNT', value: String(after.amount) });
  return out;
}
