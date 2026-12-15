/**
 * Due today with the Fundings and Capital calls items added: the items view.ts's dueToday lists,
 * plus confirmed allocations with no funding plan and calls whose notice date is close. Kept apart
 * from view.ts because those tabs' modules build on it.
 */
import { addBusinessDays, dueToday as baseDueToday, scopeKey, type Ctx, type DueItem, type Scope } from './view';
import { dealFundingDesk, SETUP_BLOCKING_DAYS } from './deal-funding';
import { callsDesk } from './calls';
import { fmtUsd } from './format';

export function dueToday(ctx: Ctx, scope: Scope): DueItem[] {
  const asOf = ctx.asOf;
  const items = baseDueToday(ctx, scope);
  const key = scopeKey(scope);
  const blockBy = addBusinessDays(asOf, SETUP_BLOCKING_DAYS);
  for (const d of dealFundingDesk(ctx, scope).deals) {
    if (!d.confirmed || !d.toSetUp) continue;
    const funds = d.lines.filter((l) => l.state === 'NO_PLAN' || l.state === 'MISMATCH').map((l) => l.fund);
    items.push({
      tab: 'funding', item: key,
      text: `${d.deal}: allocation confirmed, funding not set up for ${funds.join(', ')}`,
      tone: !d.closeDate || d.closeDate <= blockBy ? 'breach' : 'watch', when: d.closeDate || asOf,
    });
  }
  const soon = addBusinessDays(asOf, 5);
  for (const p of callsDesk(ctx, scope).plans) {
    if (p.state !== 'TO_SCHEDULE' || !p.noticeDate || p.noticeDate > soon) continue;
    items.push({
      tab: 'calls', item: `fund:${p.fundId}`,
      text: `${p.fund}: capital call of ${fmtUsd(p.amount)} for ${p.callDate} not scheduled, notice ${p.noticeDate < asOf ? 'was due' : 'due'} ${p.noticeDate}`,
      tone: p.noticeDate <= asOf ? 'breach' : 'watch', when: p.noticeDate,
    });
  }
  return items.sort((a, b) => (a.tone === b.tone ? a.when.localeCompare(b.when) : a.tone === 'breach' ? -1 : 1));
}
