/**
 * What the Hypo tab says about a pro forma, worked out once so the screen, the chat reply and what
 * the assistant is told agree. Pure: no React. Every figure is the engine's or a sum of its legs.
 */
import type { Hypo, HypoLeg, HypoTrade } from './hypo';
import { fmtMeasure, fmtMeasureChange } from './format';
import { fmtPar } from './hypo-parse';

const r2 = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

/** A leg as one line: "Buy $5M Brightwater TLB at 99.5". */
export function legLine(l: HypoLeg): string {
  const name = l.name || (l.query ? `@${l.query}` : 'a security');
  if (l.par == null) return l.max ? `Buy max of ${name}` : name;
  return `${l.par > 0 ? 'Buy' : 'Sell'} ${fmtPar(Math.abs(l.par))} ${name}${l.price != null ? ` at ${l.price}` : ''}`;
}

/** The chat's reply once a pro forma is back: the verdict, then the measures that moved most. */
export function summaryText(h: Hypo): string {
  const failed = h.legs.filter((l) => l.error);
  const parts: string[] = [];
  if (!h.scored) {
    parts.push('Nothing to score yet.');
  } else {
    const n = h.legs.filter((l) => l.scored).length;
    parts.push(h.approved
      ? `Pro forma of ${n} trade${n === 1 ? '' : 's'}: the engine approves. No test is pushed into breach or made worse.${h.cures ? ` ${h.cures} failing test${h.cures === 1 ? ' is' : 's are'} cured.` : ''}`
      : `Pro forma of ${n} trade${n === 1 ? '' : 's'}: blocked. ${h.newBreaches ? `${h.newBreaches} test${h.newBreaches === 1 ? '' : 's'} newly in breach` : ''}${h.newBreaches && h.worsensFailing ? ', ' : ''}${h.worsensFailing ? `${h.worsensFailing} failing test${h.worsensFailing === 1 ? '' : 's'} worse` : ''}.`);
    const moved = h.measures.filter((m) => m.before != null && m.after != null && Math.abs(m.after - m.before) > 1e-9)
      .sort((a, b) => Math.abs(b.gainPctOfCushion ?? 0) - Math.abs(a.gainPctOfCushion ?? 0)).slice(0, 4);
    if (moved.length) parts.push(moved.map((m) => `${m.label} ${fmtMeasure(m.metric, m.before)} to ${fmtMeasure(m.metric, m.after)} (${fmtMeasureChange(m.metric, (m.after as number) - (m.before as number))})`).join('; ') + '.');
  }
  if (failed.length) parts.push(`Left out: ${failed.map((l) => `${l.name || `@${l.query}`} (${l.error})`).join('; ')}`);
  return parts.join(' ');
}

/** The Hypo tab's story for the assistant: the trades, the verdict and what moved, the failing tests first. */
export function hypoStory(trades: readonly HypoTrade[], h: Hypo | null): Record<string, unknown> | null {
  if (!trades.length) return { trades: [], note: 'No trades have been entered. Trades are typed in the Hypo chat (@Name $5M buys, @Name -3M sells, @Name max buys the most the tests allow) or added from an idea on the Opportunities tab. Nothing is saved.' };
  if (!h) return null;
  return {
    asOf: h.asOfDate,
    trades: h.legs.map((l) => ({
      trade: l.name || l.query, obligor: l.issuer, side: l.side, par: l.par == null ? null : Math.round(l.par), max: l.max, boundBy: l.binding, price: l.price, priceFrom: l.priceSource,
      cash: l.cash, held: Math.round(l.heldPar), industry: l.industry, moodys: l.ratingMoodys, spreadBps: l.spreadBps, inProforma: l.scored, problem: l.error,
    })),
    verdict: !h.scored ? 'not scored' : h.approved ? 'approved' : 'blocked',
    testsCured: h.cures, newBreaches: h.newBreaches, failingTestsWorse: h.worsensFailing, failingTestsBetter: h.improvesFailing,
    measures: h.measures.map((m) => ({ measure: m.label, before: r2(m.before), after: r2(m.after), limit: r2(m.limit), gainBetterIsPositive: r2(m.gain) })),
    cash: h.cash, collateral: h.collateral,
    tests: h.tests.slice(0, 60).map((t) => ({ test: t.ruleName, group: t.groupByValue, before: r2(t.baselineValue), after: r2(t.scenarioValue), limit: r2(t.hardLimitValue), verdict: t.verdict, beforeStatus: t.baselineStatus, afterStatus: t.scenarioStatus })),
    testsTotal: h.testsTotal,
    industryAfter: h.industry.map((s) => ({ industry: s.label, beforePct: r2(s.beforePct, 1), afterPct: r2(s.afterPct, 1), changePts: r2(s.changePts, 1) })),
    ratingAfter: h.rating.map((s) => ({ rating: s.label, beforePct: r2(s.beforePct, 1), afterPct: r2(s.afterPct, 1), changePts: r2(s.changePts, 1) })),
    problems: h.errors,
  };
}
