'use client';

import { useMemo } from 'react';
import type { Ctx, DueItem, Scope } from '../lib/view';
import { dueToday } from '../lib/due';
import { TAB_INFO, type TabKey } from '../lib/tab-info';
import { fmtCount, fmtDay } from '../lib/format';
import { Derived, Facts, Table, type Derivation } from './common';

const where = (d: DueItem) => TAB_INFO[d.tab as TabKey]?.label ?? d.tab;
const toneText = (d: DueItem) => (d.tone === 'breach' ? 'Blocking' : 'To watch');

/** What must be done before today's cut-offs for the selection in the tree. Each item opens the tab where it is worked. */
export function DueTodayTab({ ctx, scope, onOpen }: { ctx: Ctx; scope: Scope; onOpen: (tab: string, item: string | null) => void }) {
  const items = useMemo(() => dueToday(ctx, scope), [ctx, scope]);
  const blocking = items.filter((d) => d.tone === 'breach');
  const watch = items.filter((d) => d.tone === 'watch');
  const inView = ctx.scopeLabel(scope);
  const listHow = (title: string, list: DueItem[], formula: string): Derivation => ({
    title, value: fmtCount(list.length), formula,
    rows: list.slice(0, 40).map((d) => ({ label: d.text, sub: where(d), value: fmtDay(d.when) })),
    more: Math.max(0, list.length - 40),
  });
  const itemHow = (d: DueItem): Derivation => ({
    title: d.text, value: toneText(d),
    formula: `Raised from the ${where(d)} tab for ${inView} at ${fmtDay(ctx.asOf)}. ${d.tone === 'breach' ? 'Blocking: it stops a payment, funding or draw, or breaks a facility term, until it is cleared.' : 'To watch: it falls due soon or needs checking, but blocks nothing yet.'}`,
    rows: [{ label: 'Date', value: fmtDay(d.when) }, { label: 'Worked on', value: where(d) }],
  });
  return (
    <>
      <Facts items={[
        { label: 'Blocking', tone: blocking.length ? 'dn' : null, value: <Derived name="Blocking items" how={() => listHow('Blocking items', blocking, 'Failed or returned payments and payments past their value date, fundings due within two business days that are not ready, facility tests in breach, borrowing base deficiencies and certificates past due.')}>{fmtCount(blocking.length)}</Derived> },
        { label: 'To watch', value: <Derived name="Items to watch" how={() => listHow('Items to watch', watch, 'Payments due today, transfers proposed but not instructed within two business days, certificates due within seven days, facilities not scored at the As Of date and stale bank balances.')}>{fmtCount(watch.length)}</Derived> },
        { label: 'Items', value: <Derived name="Items due" how={() => listHow('Items due', items, `Everything due for ${inView} at ${fmtDay(ctx.asOf)}, blocking first, then earliest first.`)}>{fmtCount(items.length)}</Derived> },
      ]} />
      <Table head={['Date', 'Item', 'Worked on', 'Status']} empty={`Nothing due for ${inView}.`}
        rows={items.map((d) => [
          <Derived key="w" name="Due date" className="x-date" how={() => itemHow(d)}>{fmtDay(d.when)}</Derived>,
          <Derived key="t" name="Due item" how={() => itemHow(d)}>
            <button type="button" className="x-link" title={`Open ${where(d)}`} onClick={() => onOpen(d.tab, d.item)}>{d.text}</button>
          </Derived>,
          <Derived key="g" name="Worked on" how={() => itemHow(d)}>{where(d)}</Derived>,
          <Derived key="s" name="Due status" how={() => itemHow(d)}><span className={`da-st ${d.tone === 'breach' ? 'breach' : 'near'}`}>{toneText(d)}</span></Derived>,
        ])} />
    </>
  );
}
