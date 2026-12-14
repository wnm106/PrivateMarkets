/**
 * How each Model tab figure with no attribute of its own is worked out, in words, with the records
 * behind it. Every number came back from cloModel: tests from the compliance engine, the rest from
 * clo-model.ts on the server. Nothing is recomputed here.
 */
import type { BindTarget, Derivation } from '../components/common';
import type { Vehicle } from './data';
import { fmtDay, fmtMeasure, fmtNum, fmtPct, fmtSigned, fmtTest, fmtUsd } from './format';
import {
  MODEL_ATTR, SET_LABEL, SET_MEANING, SPLIT_LABEL, bucketMembers,
  type CloModel, type FillRef, type KpiAcross, type SetKey, type SplitDimension, type TargetRow, type TestAcross,
} from './model';

const LISTED = 12;

export const onTarget = (r: TargetRow, name: string, code: string, label: string): BindTarget | null =>
  r.targetId ? { entityId: r.targetId, entityName: `Target: ${name}`, domainCode: 'CLO_MODEL_TARGET', code, name: label } : null;
export const onFill = (f: FillRef, name: string, code: string, label: string): BindTarget => ({ entityId: f.positionId, entityName: name, domainCode: 'POSITION', code, name: label });
export const onSecurityPrice = (m: CloModel, securityId: string): BindTarget | null => {
  const s = m.securities.find((x) => x.securityId === securityId);
  if (!s?.priceSource) return null;
  return { entityId: securityId, entityName: s.name, domainCode: 'SECURITY', code: s.priceSource, name: s.priceSource === 'CURRENT_PRICE' ? 'Current price' : 'Offer price' };
};

export const nameOf = (m: CloModel, securityId: string) => m.securities.find((s) => s.securityId === securityId)?.name ?? securityId;

function fillRows(r: TargetRow, name: string): NonNullable<Derivation['rows']> {
  return r.fillList.map((f) => ({
    label: `${fmtDay(f.tradeDate)}${f.inWarehouseFund ? ' · warehouse fund' : ''}${f.unsettled ? ' · unsettled' : ''}`,
    sub: `at ${fmtNum(f.cost, 2)}`,
    value: fmtUsd(f.par),
    bind: onFill(f, name, MODEL_ATTR.par, 'Funded par'),
  }));
}

export function rowHow(m: CloModel, r: TargetRow, key: 'filled' | 'remaining' | 'progress' | 'fillPrice' | 'costDrift' | 'priceDrift'): Derivation {
  const name = nameOf(m, r.securityId);
  const title = `${name} · `;
  switch (key) {
    case 'filled': return { title: `${title}Filled`, value: fmtUsd(r.filledPar), formula: 'Funded par of every booked position in this security, in the CLO fund and its warehouse fund, added up. A fill counts from its trade date; one within its settlement window is marked unsettled.', rows: fillRows(r, name) };
    case 'remaining': return { title: `${title}Remaining`, value: fmtUsd(r.remainingPar), formula: 'Target par less filled par, never below zero. A dropped target has nothing remaining. Blended buys this par at today’s price.', rows: [
      { label: 'Target par', value: fmtUsd(r.targetPar), bind: onTarget(r, name, MODEL_ATTR.targetPar, 'Target par') ?? undefined },
      { label: 'Filled', value: fmtUsd(r.filledPar) },
    ] };
    case 'progress': return { title: `${title}Progress`, value: fmtPct(r.progressPct, 0), formula: 'Filled par over target par.', rows: [
      { label: 'Filled', value: fmtUsd(r.filledPar) },
      { label: 'Target par', value: fmtUsd(r.targetPar), bind: onTarget(r, name, MODEL_ATTR.targetPar, 'Target par') ?? undefined },
    ] };
    case 'fillPrice': return { title: `${title}Fill price`, value: fmtNum(r.fillPrice, 2), formula: 'The price paid on each fill (its cost basis price), weighted by its par.', rows: r.fillList.map((f) => ({ label: fmtDay(f.tradeDate), sub: fmtUsd(f.par), value: fmtNum(f.cost, 2), bind: onFill(f, name, MODEL_ATTR.cost, 'Cost basis price') })) };
    case 'costDrift': return { title: `${title}Cost drift`, value: fmtUsd(r.costDrift), formula: '(Fill price less target price) × filled par ÷ 100. Positive means the fills cost more than planned.', rows: [
      { label: 'Fill price', value: fmtNum(r.fillPrice, 2) },
      { label: 'Target price', value: fmtNum(r.targetPrice, 2), bind: onTarget(r, name, MODEL_ATTR.targetPrice, 'Target price') ?? undefined },
      { label: 'Filled', value: fmtUsd(r.filledPar) },
    ] };
    case 'priceDrift': return { title: `${title}Price drift`, value: fmtUsd(r.priceDrift), formula: '(Today’s price less target price) × remaining par ÷ 100: what the rest will cost over plan if bought today. Positive is dearer.', rows: [
      { label: 'Today’s price', value: fmtNum(r.currentPrice, 2), bind: onSecurityPrice(m, r.securityId) ?? undefined },
      { label: 'Target price', value: fmtNum(r.targetPrice, 2), bind: onTarget(r, name, MODEL_ATTR.targetPrice, 'Target price') ?? undefined },
      { label: 'Remaining', value: fmtUsd(r.remainingPar) },
    ] };
  }
}

type TotalKey = 'modelPar' | 'filledPar' | 'remainingPar' | 'progressPct' | 'costDrift' | 'priceDrift' | 'unplannedPar' | 'unsettledPar';

export function totalHow(m: CloModel, key: TotalKey): Derivation {
  const t = m.totals;
  const rows = (pick: (r: TargetRow) => number | null, filter: (r: TargetRow) => boolean = () => true) => {
    const list = m.rows.filter(filter).filter((r) => (pick(r) ?? 0) !== 0).sort((a, b) => Math.abs(pick(b) ?? 0) - Math.abs(pick(a) ?? 0));
    return { rows: list.slice(0, LISTED).map((r) => ({ label: nameOf(m, r.securityId), sub: r.state === 'UNPLANNED' ? 'not in the model' : undefined, value: fmtUsd(pick(r)) })), more: list.length > LISTED ? list.length - LISTED : undefined };
  };
  const active = (r: TargetRow) => r.targetId != null && r.state !== 'DROPPED';
  switch (key) {
    case 'modelPar': return { title: 'Model par', value: fmtUsd(t.modelPar), formula: `Target par of every active target, added up (${t.activeTargets} active, ${t.droppedTargets} dropped).${t.targetPar != null ? ` The CLO’s target initial par is ${fmtUsd(t.targetPar)}.` : ''}`, ...rows((r) => r.targetPar, active) };
    case 'filledPar': return { title: 'Filled', value: fmtUsd(t.filledPar), formula: 'Funded par of every booked position of the CLO fund and its warehouse fund, added up, planned or not.', ...rows((r) => r.filledPar) };
    case 'remainingPar': return { title: 'Remaining to buy', value: fmtUsd(t.remainingPar), formula: 'Each active target’s par less what is filled of it, never below zero, added up.', ...rows((r) => r.remainingPar, active) };
    case 'progressPct': return { title: 'Filled toward the model', value: fmtPct(t.progressPct, 1), formula: 'Filled par counted up to each active target’s par (an overfill counts only to its target), over model par. Fills outside the model do not count.', rows: [{ label: 'Model par', value: fmtUsd(t.modelPar) }, { label: 'Remaining', value: fmtUsd(t.remainingPar) }] };
    case 'costDrift': return { title: 'Cost drift', value: fmtUsd(t.costDrift), formula: 'Each target’s (fill price less target price) × filled par ÷ 100, added up. Positive means fills cost more than planned.', ...rows((r) => r.costDrift) };
    case 'priceDrift': return { title: 'Price drift', value: fmtUsd(t.priceDrift), formula: 'Each target’s (today’s price less target price) × remaining par ÷ 100, added up: the rest of the model costs this much over plan at today’s prices.', ...rows((r) => r.priceDrift) };
    case 'unplannedPar': return { title: 'Filled outside the model', value: fmtUsd(t.unplannedPar), formula: 'Funded par of fills in a security with no active target: not in the model, or its target dropped.', ...rows((r) => r.filledPar, (r) => r.state === 'UNPLANNED' || r.state === 'DROPPED') };
    case 'unsettledPar': return { title: 'Unsettled', value: fmtUsd(t.unsettledPar), formula: 'Funded par of fills still within their settlement window (CLO_IS_UNSETTLED on the position). They count from the trade date.', ...rows((r) => r.unsettledPar) };
  }
}

export function setFigureHow(m: CloModel, set: SetKey, key: 'par' | 'count' | 'obligors' | 'weightedPrice' | 'weightedSpreadBps' | 'parBuild'): Derivation {
  const f = m.sets[set].figures;
  const list = [...m.sets[set].positions].sort((a, b) => b.par - a.par);
  const rows = list.slice(0, LISTED).map((p) => ({ label: nameOf(m, p.securityId), sub: p.source === 'REMAINING' ? 'rest of target at today’s price' : p.source === 'TARGET' ? 'target' : 'fill', value: `${fmtUsd(p.par)} at ${fmtNum(p.price, 2)}` }));
  const more = list.length > LISTED ? list.length - LISTED : undefined;
  const base = `${SET_LABEL[set]}: ${SET_MEANING[set]}`;
  switch (key) {
    case 'par': return { title: `${SET_LABEL[set]} · Par`, value: fmtUsd(f.par), formula: `${base} Par of each position, added up.`, rows, more };
    case 'count': return { title: `${SET_LABEL[set]} · Positions`, value: String(f.count), formula: `${base} Each fill, remaining buy and target counts once.`, rows, more };
    case 'obligors': return { title: `${SET_LABEL[set]} · Obligors`, value: String(f.obligors), formula: `${base} Distinct obligor groups (an issuer with none is its own group).`, rows, more };
    case 'weightedPrice': return { title: `${SET_LABEL[set]} · Weighted price`, value: fmtNum(f.weightedPrice, 2), formula: `${base} Each position’s price (fill cost, today’s price or target price) weighted by par.`, rows, more };
    case 'weightedSpreadBps': return { title: `${SET_LABEL[set]} · Weighted spread`, value: `${fmtNum(f.weightedSpreadBps, 0)} bps`, formula: `${base} Each floating-rate position’s spread weighted by par. Fixed-rate loans are left out. The WAS test is the engine’s figure to report.`, rows, more };
    case 'parBuild': return { title: `${SET_LABEL[set]} · Par build`, value: fmtUsd(f.parBuild), formula: `${base} Par less what it costs: par × (1 − price ÷ 100), added up. Buying below 100 builds par for the OC tests.`, rows, more };
  }
}

export function kpiAcrossHow(m: CloModel, k: KpiAcross, set: SetKey | 'drift'): Derivation {
  const label = `${k.metric}${k.rank != null ? ` (rank ${k.rank})` : ''}`;
  if (set === 'drift') {
    return { title: `${k.ruleName} · Blended against Model`, value: fmtMeasure(k.metric === 'OC' || k.metric === 'IC' ? 'PCT' : k.metric, k.drift), formula: `Blended less Model, turned around for a maximum, so a positive figure means the fills so far, with the rest bought at today’s prices, test better than the plan. ${label} limit ${fmtMeasure(k.metric === 'OC' || k.metric === 'IC' ? 'PCT' : k.metric, k.limit)}.`, rows: [
      { label: 'Model', value: fmtMeasure(k.metric === 'OC' || k.metric === 'IC' ? 'PCT' : k.metric, k.model) },
      { label: 'Blended', value: fmtMeasure(k.metric === 'OC' || k.metric === 'IC' ? 'PCT' : k.metric, k.blended) },
    ] };
  }
  const value = k[set];
  const t = m.tests.find((x) => x.ruleCode === k.ruleCode && !x.group);
  const st = t?.[set];
  const rows: NonNullable<Derivation['rows']> = [];
  if (st?.numerator != null) rows.push({ label: 'Numerator', value: fmtNum(st.numerator, 2) });
  if (st?.denominator != null) rows.push({ label: 'Denominator', value: fmtNum(st.denominator, 2) });
  rows.push({ label: `Limit (${k.direction === 'MIN' ? 'minimum' : 'maximum'})`, value: fmtNum(k.limit, 2) });
  return {
    title: `${k.ruleName} · ${SET_LABEL[set]}`,
    value: fmtMeasure(k.metric === 'OC' || k.metric === 'IC' ? 'PCT' : k.metric, value),
    formula: `Scored by the compliance engine as of ${fmtDay(m.asOfDate)} on the ${SET_LABEL[set]} portfolio. ${SET_MEANING[set]} ${set === 'model' ? 'The CLO’s booked holdings are left out; the targets are its only positions.' : set === 'blended' ? 'The rest of each target is added to the book as a planned buy.' : 'Fills in the warehouse fund are added to the CLO’s own book.'} Coverage tests read the planned notes.${set === 'filled' && m.beforeClosing && (k.metric === 'OC' || k.metric === 'IC') ? ' Before closing the book is part built, so this is shown, not judged.' : ''}`,
    rows,
  };
}

export function testAcrossHow(m: CloModel, t: TestAcross, set: SetKey): Derivation {
  const st = t[set];
  return {
    title: `${t.ruleName}${t.group ? ` · ${t.group}` : ''} · ${SET_LABEL[set]}`,
    value: st ? fmtTest(t, st.value) : '—',
    formula: `Scored by the compliance engine as of ${fmtDay(m.asOfDate)} on the ${SET_LABEL[set]} portfolio: ${SET_MEANING[set]}${t.slipping ? ' It passes in the Model but not in Blended: the fills so far, at today’s prices, no longer reach the plan.' : ''}`,
    rows: st ? [
      ...(st.numerator != null ? [{ label: 'Numerator', value: fmtNum(st.numerator, 2) }] : []),
      ...(st.denominator != null ? [{ label: 'Denominator', value: fmtNum(st.denominator, 2) }] : []),
      { label: `Limit (${t.direction === 'MIN' ? 'minimum' : 'maximum'})`, value: fmtTest(t, st.limit) },
      { label: 'Cushion', value: st.cushion == null ? '—' : `${fmtTest(t, st.cushion)} (${fmtPct(st.cushionPct, 1)} of the limit)` },
    ] : [],
  };
}

export function bucketHow(m: CloModel, dimension: SplitDimension, key: string, label: string, set: SetKey | 'drift'): Derivation {
  const b = m.drift.find((d) => d.dimension === dimension)?.buckets.find((x) => x.key === key);
  if (set === 'drift') {
    return { title: `${SPLIT_LABEL[dimension]} · ${label} · Blended less Model`, value: fmtSigned(b?.driftPts ?? null, 1, ' pts'), formula: 'The bucket’s share of Blended par less its share of Model par, in percentage points. Positive means the portfolio is heading heavier here than planned.', rows: [
      { label: 'Model', value: fmtPct(b?.modelPct ?? null, 1) }, { label: 'Blended', value: fmtPct(b?.blendedPct ?? null, 1) }, { label: 'Filled', value: fmtPct(b?.filledPct ?? null, 1) },
    ] };
  }
  const members = bucketMembers(m, set, dimension, key);
  const total = m.sets[set].figures.par;
  return {
    title: `${SPLIT_LABEL[dimension]} · ${label} · ${SET_LABEL[set]}`,
    value: fmtPct(set === 'model' ? b?.modelPct : set === 'blended' ? b?.blendedPct : b?.filledPct, 1),
    formula: `Par of the ${SET_LABEL[set]} positions in this bucket over the set’s par (${fmtUsd(total)}). ${SET_MEANING[set]}`,
    rows: members.slice(0, LISTED).map((p) => ({ label: nameOf(m, p.securityId), sub: p.source === 'REMAINING' ? 'rest of target' : p.source === 'TARGET' ? 'target' : 'fill', value: fmtUsd(p.par) })),
    more: members.length > LISTED ? members.length - LISTED : undefined,
  };
}

/** The open CLO's model status line for the assistant and the summary. */
export function modelLine(v: Vehicle, m: CloModel): string {
  const t = m.totals;
  return `${v.name}: ${t.activeTargets} active targets, ${fmtUsd(t.modelPar)} of model par, ${fmtPct(t.progressPct, 0)} filled toward it, ${fmtUsd(t.remainingPar)} left to buy.`;
}
