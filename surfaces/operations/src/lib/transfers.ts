/**
 * Equity transfers between affiliated fund entities: the check a proposal must pass, and saving
 * it. The check reads the affiliation records (FUND_AFFILIATION) for what is allowed, and the
 * forecast for whether the sending entity keeps its buffer, so nothing names a fund or a kind.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { OpsAffiliation, OpsTransfer } from './data';
import { Ctx, forecastView } from './view';

export interface TransferDraft {
  fromId: string;
  toId: string;
  kind: 'CONTRIBUTION' | 'DISTRIBUTION' | 'RETURN_OF_CAPITAL';
  amount: number;
  date: string;
  reason: string;
  affiliationId: string | null;
}

export interface TransferCheck {
  ok: boolean;
  affiliation: OpsAffiliation | null;
  items: Array<{ label: string; ok: boolean; note?: string }>;
  afterLowest: number | null;
  buffer: number;
}

/** A contribution goes down from the upper entity; a distribution or return of capital comes up from the lower one. */
export function affiliationFor(ctx: Ctx, draft: Pick<TransferDraft, 'fromId' | 'toId' | 'kind'>): OpsAffiliation | null {
  return ctx.book.affiliations.find((a) => (draft.kind === 'CONTRIBUTION'
    ? a.upperId === draft.fromId && a.lowerId === draft.toId && a.allowsContribution
    : a.lowerId === draft.fromId && a.upperId === draft.toId && (draft.kind === 'DISTRIBUTION' ? a.allowsDistribution : a.allowsReturnOfCapital))) ?? null;
}

export function transferCheck(ctx: Ctx, draft: TransferDraft): TransferCheck {
  const items: TransferCheck['items'] = [];
  const chosen = Boolean(draft.fromId && draft.toId && draft.fromId !== draft.toId);
  items.push({ label: 'Two different entities chosen', ok: chosen });
  const affiliation = chosen ? affiliationFor(ctx, draft) : null;
  items.push({ label: 'An affiliation allows it', ok: Boolean(affiliation), note: chosen && !affiliation ? `no affiliation lets ${ctx.fundName(draft.fromId)} make this kind of transfer to ${ctx.fundName(draft.toId)}` : undefined });
  items.push({ label: 'Amount above zero', ok: draft.amount > 0 });
  items.push({ label: 'Value date on or after the As Of date', ok: Boolean(draft.date) && draft.date >= ctx.asOf });
  let afterLowest: number | null = null;
  let buffer = 0;
  if (chosen && draft.amount > 0 && draft.date) {
    // The sender's own forecast with the transfer added.
    const pending: OpsTransfer = { id: 'draft', name: 'Proposed transfer', fromId: draft.fromId, toId: draft.toId, affiliationId: affiliation?.id ?? null, kind: draft.kind, amount: draft.amount, date: draft.date, status: 'PROPOSED', reason: draft.reason };
    const book = { ...ctx.book, transfers: [...ctx.book.transfers, pending], funds: ctx.book.funds.map((f) => (f.parentId === draft.fromId ? { ...f, parentId: null } : f)) };
    const f = forecastView(new Ctx(book), { kind: 'fund', id: draft.fromId }, false);
    afterLowest = Math.min(f.opening, ...f.weeks.map((w) => w.closing));
    buffer = f.buffer;
    items.push({ label: 'The sender keeps its buffer', ok: afterLowest >= buffer, note: afterLowest < buffer ? 'its projected cash would fall below its minimum buffer' : undefined });
  }
  return { ok: items.every((i) => i.ok), affiliation, items, afterLowest, buffer };
}

const CREATE = `mutation OpsProposeTransfer($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;
const OVERRIDE = `mutation OpsTransferValue($input: ManualOverrideInput!) {
  submitManualOverride(input: $input) { success errors { message } }
}`;

/** Save a proposed transfer: the record and its links, then each field as a manual entry so it has a source. */
export async function proposeTransfer(host: SurfaceHost, ctx: Ctx, draft: TransferDraft): Promise<string | null> {
  const from = ctx.fund.get(draft.fromId); const to = ctx.fund.get(draft.toId);
  if (!from || !to) return 'Choose both entities.';
  const name = `${draft.kind === 'CONTRIBUTION' ? 'Contribution' : draft.kind === 'DISTRIBUTION' ? 'Distribution' : 'Return of capital'} to ${to.name}`;
  const links = [
    { childEntityId: from.id, relationshipCode: 'XFER_FROM_FUND', relationshipType: 'Transfer from' },
    { childEntityId: to.id, relationshipCode: 'XFER_TO_FUND', relationshipType: 'Transfer to' },
    ...(draft.affiliationId ? [{ childEntityId: draft.affiliationId, relationshipCode: 'XFER_AFFILIATION', relationshipType: 'Transfer under affiliation' }] : []),
  ];
  const made = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE, {
    input: {
      entityCode: `${from.code}-XFER-${draft.date.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`,
      entityName: name,
      domainCode: 'FUND_TRANSFER',
      templateCode: 'FUND_TRANSFER_STANDARD',
      description: draft.reason || `Proposed on the Operations hub from ${from.name}.`,
      attributes: {},
      childRelationships: links.map((l) => ({ parentEntityId: from.id, childEntityId: l.childEntityId, relationshipType: l.relationshipType, relationshipCode: l.relationshipCode, isPrimary: true, validFrom: ctx.asOf })),
    },
  });
  const id = made.data?.createEntity.entity?.id ?? null;
  const failed = made.error?.message || made.data?.createEntity.errors?.[0]?.message;
  if (!id || failed) return failed || 'The transfer was not saved.';
  const values: Array<[string, string]> = [
    ['XFER_KIND', draft.kind], ['XFER_AMOUNT', String(draft.amount)], ['XFER_VALUE_DATE', draft.date], ['XFER_STATUS', 'PROPOSED'],
    ...(draft.reason ? [['XFER_REASON', draft.reason] as [string, string]] : []),
  ];
  for (const [code, value] of values) {
    const r = await host.mutate<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(OVERRIDE, {
      input: { entityId: id, attributeCode: code, value, validFrom: ctx.asOf, overrideReason: 'Proposed on the Operations hub' },
    });
    const problem = r.error?.message || (r.data?.submitManualOverride.success ? null : r.data?.submitManualOverride.errors?.[0]?.message || 'not saved');
    if (problem) return `${code}: ${problem}`;
  }
  return null;
}
