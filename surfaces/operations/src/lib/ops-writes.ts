/**
 * What the Fundings and Capital calls tabs save, each only when a person presses its button: a
 * funding plan for a fund's share of a deal, a plan marked approved, and a scheduled capital call.
 * Records are made the way Propose transfer makes one (transfers.ts): the record and its links,
 * then each field as a manual entry so it has a source and a date.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { Ctx } from './view';
import type { CallPlan } from './calls';
import { CALL_PART_LABEL } from './calls';
import type { FundingLine, Split } from './deal-funding';

const CREATE = `mutation OpsCreateRecord($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;
const OVERRIDE = `mutation OpsRecordValue($input: ManualOverrideInput!) {
  submitManualOverride(input: $input) { success errors { message } }
}`;

const stamp = () => Date.now().toString(36).toUpperCase();
const codePart = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

async function setValues(host: SurfaceHost, entityId: string, values: Array<[string, string]>, validFrom: string, reason: string): Promise<string | null> {
  for (const [code, value] of values) {
    const r = await host.mutate<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(OVERRIDE, {
      input: { entityId, attributeCode: code, value, validFrom, overrideReason: reason },
    });
    const problem = r.error?.message || (r.data?.submitManualOverride.success ? null : r.data?.submitManualOverride.errors?.[0]?.message || 'not saved');
    if (problem) return `${code}: ${problem}`;
  }
  return null;
}

async function createRecord(host: SurfaceHost, input: {
  entityCode: string; entityName: string; domainCode: string; templateCode: string; description: string; validFrom: string;
  links: Array<{ childEntityId: string; relationshipCode: string; relationshipType: string }>;
}): Promise<{ id: string | null; error: string | null }> {
  const made = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE, {
    input: {
      entityCode: input.entityCode, entityName: input.entityName, domainCode: input.domainCode, templateCode: input.templateCode,
      description: input.description, attributes: {},
      asOfDate: input.validFrom,
      // parentEntityId is required by the input type and ignored for a child link: the new record is the parent.
      childRelationships: input.links.map((l) => ({ parentEntityId: l.childEntityId, childEntityId: l.childEntityId, relationshipType: l.relationshipType, relationshipCode: l.relationshipCode, isPrimary: true, validFrom: input.validFrom })),
    },
  });
  const id = made.data?.createEntity.entity?.id ?? null;
  const failed = made.error?.message || made.data?.createEntity.errors?.[0]?.message || null;
  return { id: failed ? null : id, error: failed || (id ? null : 'The record was not saved.') };
}

/**
 * Save a draft funding plan for one fund's share of a deal, split as given. A share whose plan falls
 * short of its allocation gets a second plan for the rest. Nothing is booked: the plan says how the
 * fund will pay, and the Funding checks then work out whether it is ready.
 */
export async function setUpFunding(host: SurfaceHost, ctx: Ctx, line: FundingLine, deal: string, split: Pick<Split, 'cash' | 'line' | 'call'>, edited: boolean): Promise<string | null> {
  const fund = ctx.fund.get(line.fundId);
  if (!fund) return 'The fund is not in the book.';
  if (split.cash + split.line + split.call <= 0) return 'The plan adds up to nothing.';
  const made = await createRecord(host, {
    entityCode: `${fund.code}-FUND-${codePart(deal)}-${stamp()}`,
    entityName: `${deal} · ${fund.name}`,
    domainCode: 'DEAL_FUNDING_PLAN',
    templateCode: 'DEAL_FUNDING_PLAN_STANDARD',
    description: `How ${fund.name} pays its share of ${deal}. Set up on the Operations hub.`,
    validFrom: ctx.asOf,
    links: [
      { childEntityId: line.dealId, relationshipCode: 'FUNDING_DEAL', relationshipType: 'Funding for deal' },
      { childEntityId: line.fundId, relationshipCode: 'FUNDING_FUND', relationshipType: 'Funding by fund' },
    ],
  });
  if (!made.id) return made.error;
  return setValues(host, made.id, [
    ['FUNDING_CASH_AMOUNT', String(split.cash)], ['FUNDING_LINE_AMOUNT', String(split.line)], ['FUNDING_CALL_AMOUNT', String(split.call)],
    ['FUNDING_STATUS', 'DRAFT'], ['FUNDING_ORDER_POLICY', 'POLICY'], ['FUNDING_IS_MANUAL', edited ? 'true' : 'false'],
  ], ctx.asOf, 'Set up on the Operations hub');
}

/** Mark a draft funding plan approved. */
export async function approvePlan(host: SurfaceHost, ctx: Ctx, planId: string): Promise<string | null> {
  return setValues(host, planId, [['FUNDING_STATUS', 'APPROVED']], ctx.asOf, 'Approved on the Operations hub');
}

/**
 * Save the call as a scheduled capital call on the fund, with what it pays for in its notice text,
 * and give each funding plan it pays the call's notice date, so the ladder counts the call once.
 */
export async function scheduleCall(host: SurfaceHost, ctx: Ctx, plan: CallPlan): Promise<string | null> {
  const fund = ctx.fund.get(plan.fundId);
  if (!fund) return 'The fund is not in the book.';
  if (plan.amount <= 0) return 'There is nothing to call.';
  const parts = plan.parts.filter((p) => p.included && p.amount > 0).map((p) => `${CALL_PART_LABEL[p.part]} ${Math.round(p.amount).toLocaleString('en-US')}`);
  const less = [
    plan.cashApplied > 0 ? `less cash on hand ${Math.round(plan.cashApplied).toLocaleString('en-US')}` : '',
    plan.scheduledAmount > 0 ? `less calls already scheduled ${Math.round(plan.scheduledAmount).toLocaleString('en-US')}` : '',
  ].filter(Boolean);
  const notice = `${plan.noticeDate ? `Notice by ${plan.noticeDate}. ` : ''}Covers to ${plan.coversThrough}: ${parts.join(', ')}${less.length ? `, ${less.join(', ')}` : ''}.`;
  const made = await createRecord(host, {
    entityCode: `${fund.code}-CALL-${plan.callDate.replace(/-/g, '')}-${stamp()}`,
    entityName: `Capital call ${plan.callDate}`,
    domainCode: 'CAPITAL_ACTIVITY',
    templateCode: 'CAPITAL_ACTIVITY_STANDARD',
    description: `Scheduled on the Operations hub. ${notice}`,
    validFrom: ctx.asOf,
    links: [{ childEntityId: plan.fundId, relationshipCode: 'ACTIVITY_FUND', relationshipType: 'Activity of fund' }],
  });
  if (!made.id) return made.error;
  const failed = await setValues(host, made.id, [
    ['ACTIVITY_KIND', 'CAPITAL_CALL'], ['ACTIVITY_STATUS', 'SCHEDULED'], ['ACTIVITY_DATE', plan.callDate],
    ['ACTIVITY_AMOUNT', String(plan.amount)], ['ACTIVITY_NOTICE', notice.slice(0, 480)],
  ], ctx.asOf, 'Scheduled on the Operations hub');
  if (failed) return failed;
  if (!plan.noticeDate) return null;
  for (const planId of plan.plansCovered) {
    const problem = await setValues(host, planId, [['FUNDING_CALL_NOTICE_DATE', plan.noticeDate]], ctx.asOf, `Paid by the capital call of ${plan.callDate}`);
    if (problem) return problem;
  }
  return null;
}

/**
 * Enter an expected flow on a position with no schedule: a cash flow record on the position, marked
 * Expected. The books leave an expected flow out until it is marked received, so nothing posts; the
 * Cash ladder shows it on its date.
 */
export async function addExpectedFlow(host: SurfaceHost, ctx: Ctx, input: { positionId: string; type: string; label: string; date: string; amount: number }): Promise<string | null> {
  const position = ctx.position.get(input.positionId);
  if (!position) return 'The position is not in the book.';
  if (!(input.amount > 0)) return 'Give an amount above zero.';
  if (!input.date || input.date < ctx.asOf) return 'Give a date on or after the As Of date.';
  const made = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE, {
    input: {
      entityCode: `${codePart(position.code || position.name)}-EXP-${stamp()}`,
      entityName: `${position.name}: ${input.label.toLowerCase()} expected ${input.date}`,
      domainCode: 'CASH_FLOW', templateCode: 'STANDARD_CASHFLOW',
      description: `Expected ${input.label.toLowerCase()} entered on the Operations hub's Cash ladder.`,
      attributes: {}, asOfDate: ctx.asOf,
      // childEntityId is required by the input type and ignored for a parent link: the new record is the child.
      parentRelationships: [{ parentEntityId: input.positionId, childEntityId: input.positionId, relationshipType: 'Position cash flow', relationshipCode: 'POSITION_CASHFLOW', isPrimary: true, validFrom: ctx.asOf }],
    },
  });
  const id = made.data?.createEntity.entity?.id ?? null;
  const failed = made.error?.message || made.data?.createEntity.errors?.[0]?.message || (id ? null : 'The record was not saved.');
  if (failed || !id) return failed;
  return setValues(host, id, [
    ['CASHFLOW_TYPE', input.type], ['CASHFLOW_DATE', input.date], ['AMOUNT', String(input.amount)], ['PAYMENT_STATUS', 'EXPECTED'],
    ...(position.currency ? [['CURRENCY', position.currency] as [string, string]] : []),
  ], ctx.asOf, 'Expected flow entered on the Cash ladder');
}
