'use client';

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { CapacityRuleList, EngineRunning, type CapacityFundRow } from '@tapestrai/ui';
import type { Attestations, Commitment, Deal, Fund, FundingPlan, OcioData } from '../lib/types';
import { fmtDate, fmtPct, fmtUsd } from '../lib/format';
import { commitmentsOf, type Trees } from '../lib/tree';
import { profileFor, runAllocation, targetHeadroom, type AllocRow, type Allocation, type AllocInput } from '../lib/sharing';
import { capacityFor, loadRuleMeta, proformaFor, readingsOf, type CapacityQuote, type ProformaLine, type RuleMeta } from '../lib/compliance';
import { ATTEST, ATTR, DEAL_CANCELLED, PLAN, PLAN_LABEL, createPlan, isClosedPlan, isPendingPlan, isTradePlan, saveAttestation, writeAttribute, type AttestKey } from '../lib/data';
import { approvePlan, cancelTrade, cannotApprove, cannotCancel, commitPlan, committedOn, directionOf, holdingFor, withdrawPlan } from '../lib/trades';
import { attestState, STANDING, standingOf, type Standing, type StandingResult } from '../lib/eligibility';
import { attestBind, commitmentBind, fundBind, planBind, shownTargetBind, trancheBind } from '../lib/binds';
import { Bound, BoundIf, Derived, ErrorPanel, type Derivation } from './common';
import { AttestSelect } from './Attest';
import type { OpenDealSummary } from '../lib/pipeline';

const M = 1e6;

interface SleeveFacts {
  fund: Fund;
  /** The sleeve's live plan for this deal: the latest one not withdrawn or cancelled. */
  plan: FundingPlan | null;
  /**
   * With no live plan, the sleeve's latest withdrawn or cancelled plan for this deal. Its
   * attestations stand until a new plan is staged, and are carried onto it.
   */
  prior: FundingPlan | null;
  /** The plan is a trade (traded or booked): its amount is fixed in the allocation. */
  committed: boolean;
  /** The sleeve's position in the deal's investment, if it holds it. */
  holding: Commitment | null;
  attest: Attestations;
  quote: CapacityQuote | undefined;
  headroom: { cap: number; basis: string } | null;
  result: StandingResult;
}

type Check = { approved: boolean; lines: ProformaLine[]; error: string | null };

const m2 = (v: number) => (v / M).toFixed(2);
const ATTEST_WORDS: Record<ReturnType<typeof attestState>, string> = { ok: 'Cleared', pending: 'Pending', missing: 'Not taken', fail: 'Failed' };

/**
 * The deal's allocation across mandate sleeves, laid out as the deal page's allocation is: the
 * grid of clients and their sleeves by tranche, and beside it the selected sleeve's panel (its
 * tranche amounts, the bridge from its program to the pacing capital the allocation shares by,
 * its attestations, and compliance with this allocation, read by the deal page's own reader).
 */
export function DealAllocation({ deal, data, trees, asOf, editable: canEdit, onReload, onSummary }: {
  deal: Deal;
  data: OcioData;
  trees: Trees;
  asOf: Date;
  editable: boolean;
  onReload: () => Promise<void> | void;
  onSummary: (s: OpenDealSummary | null) => void;
}) {
  const host = useSurfaceHost();
  const cancelledDeal = deal.stage === DEAL_CANCELLED;
  // A cancelled deal is kept for the record; only its trades can still be cancelled.
  const editable = canEdit && !cancelledDeal;
  const sleeves = useMemo(() => data.funds.filter((f) => f.kind === 'sleeve'), [data.funds]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [overrides, setOverrides] = useState<Record<string, Record<number, number>>>({});
  const [caps, setCaps] = useState<Record<string, CapacityQuote> | null>(null);
  const [meta, setMeta] = useState<Map<string, RuleMeta> | null>(null);
  const [filter, setFilter] = useState<Standing | 'all'>('all');
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Attestations chosen here, shown at once while they save.
  const [attLocal, setAttLocal] = useState<Record<string, Partial<Attestations>>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // The selected sleeve: kept here and mirrored to the URL (the host's param does not re-render on its own write).
  const [sleeveUrl, setSleeveUrl] = host.useQueryParam('sleeve');
  const [sleeveParam, setSleeveLocal] = useState<string | null>(sleeveUrl);
  useEffect(() => { setSleeveLocal(sleeveUrl); }, [sleeveUrl]);
  const setSleeveParam = (id: string) => { setSleeveLocal(id); setSleeveUrl(id); };
  const [run, setRun] = useState(0);
  const securityId = deal.securityId;
  const trancheIds = useMemo(() => deal.tranches.map((t) => t.id), [deal.tranches]);

  useEffect(() => {
    setOverrides({});
    setExcluded(new Set());
    setAttLocal({});
    setChecks({});
  }, [deal.id, host.asOfDate, host.knowledgeDate]);

  useEffect(() => { void loadRuleMeta(host).then(setMeta); }, []);

  const ruleName = (code: string | null | undefined): string => (code ? meta?.get(code)?.ruleName || code : '');
  const isOut = (s: Fund) => excluded.has(s.id) || (!!s.parentId && excluded.has(s.parentId));
  const profiles = useMemo(
    () => new Map(sleeves.map((s) => [s.id, profileFor(s, deal, data.funds, data.commitments, trees, asOf, isOut(s))])),
    // isOut reads excluded
    [sleeves, deal, data, trees, asOf, excluded],
  );

  // What each sleeve's trades on this deal already put in its position. Its book holds it and the
  // allocation counts it again, so capacity backs it out; a commit or a cancelled trade reads again.
  const committedKey = sleeves.map((s) => `${s.id}:${Math.round(committedOn(deal.plans, s.id))}`).join(',');

  // Capacity is asked of the engine only for sleeves whose mandate wants the deal.
  useEffect(() => {
    let cancelled = false;
    setCaps(null);
    const wanted = sleeves.filter((s) => s.eligible && profileFor(s, deal, data.funds, data.commitments, trees, asOf, false).eligible);
    Promise.all(wanted.map(async (s) => [s.id, await capacityFor(host, s.id, securityId, deal.close, committedOn(deal.plans, s.id))] as const)).then((rows) => {
      if (!cancelled) setCaps(Object.fromEntries(rows));
    });
    return () => { cancelled = true; };
    // A new deal, new dates, a re-run or a changed trade reload capacity; the host is stable.
  }, [deal.id, host.asOfDate, host.knowledgeDate, run, committedKey]);

  const facts: SleeveFacts[] = useMemo(() => sleeves.map((s) => {
    const plan = deal.plans.filter((p) => p.fundId === s.id && !isClosedPlan(p.status)).at(-1) || null;
    const prior = plan ? null : deal.plans.filter((p) => p.fundId === s.id && isClosedPlan(p.status)).at(-1) || null;
    // The attestations stand on the live plan, else on the withdrawn one until the sleeve is staged again.
    const from = plan || prior;
    const attest: Attestations = {
      contractual: from?.contractual ?? null, esg: from?.esg ?? null, strategyReview: from?.strategyReview ?? null,
      ...(attLocal[s.id] || {}),
    };
    const mine: Commitment[] = commitmentsOf(s, data.funds, data.commitments);
    const headroom = targetHeadroom(s, deal, mine, trees);
    const quote = caps?.[s.id];
    const result = standingOf({ allocationEligible: s.eligible, profile: profiles.get(s.id)!, quote, headroom, attest });
    return { fund: s, plan, prior, committed: !!plan && isTradePlan(plan.status), holding: holdingFor(data.holdings, s.id, deal.securityId), attest, quote, headroom, result };
  }), [sleeves, deal, attLocal, data, trees, caps, profiles]);
  const factOf = (id: string) => facts.find((f) => f.fund.id === id)!;

  const allocation: Allocation = useMemo(() => {
    const inputs: AllocInput[] = facts.map((f) => {
      const profile = profiles.get(f.fund.id)!;
      // Out of mandate takes no share; a failed attestation leaves the sleeve no capacity.
      const out = f.result.standing === 'out';
      const failed = f.result.failed.length > 0;
      return {
        fund: f.fund,
        profile: out && profile.eligible ? { ...profile, eligible: false, reason: f.result.reasons[0] } : profile,
        engineCap: failed ? 0 : f.quote?.capacity ?? null,
        bindingRule: failed ? `${f.result.failed[0]} failed` : f.quote?.bindingRule ?? null,
        headroom: f.headroom,
      };
    });
    // A committed sleeve keeps its committed amount, spread over the tranches by their hold. A
    // sleeve that holds the investment may be given a negative amount: a sale.
    const hold = deal.tranches.reduce((sum, t) => sum + t.hold, 0);
    const merged: Record<string, Record<number, number>> = { ...overrides };
    const fixed = new Set<string>();
    facts.forEach((f) => {
      if (f.holding) fixed.add(f.fund.id);
      if (!f.committed || !f.plan) return;
      fixed.add(f.fund.id);
      merged[f.fund.id] = Object.fromEntries(deal.tranches.map((t, ti) => [ti, (f.plan!.amount || 0) * (hold ? t.hold / hold : ti === 0 ? 1 : 0)]));
    });
    return runAllocation(deal, inputs, merged, fixed);
  }, [facts, profiles, deal, overrides]);

  const counts = useMemo(() => {
    const c: Record<Standing, number> = { eligible: 0, out: 0, constrained: 0 };
    facts.forEach((f) => { c[f.result.standing] += 1; });
    return c;
  }, [facts]);
  const awaitingCount = facts.filter((f) => f.result.standing === 'eligible' && f.result.awaiting.length).length;
  const paceTotal = allocation.rows.filter((r) => r.ratio > 0).reduce((s, r) => s + r.profile.annual, 0);

  // Each sleeve's amounts by tranche, as the deal page's compliance reader takes them.
  const fundRows: CapacityFundRow[] = useMemo(() => allocation.rows.map((r) => ({
    fundId: r.fund.id,
    fundName: r.fund.name,
    parentFundId: r.fund.parentId,
    cells: deal.tranches.map((t, ti) => ({ trancheId: t.id, amount: r.alloc[ti] || 0 })),
  })), [allocation, deal.tranches]);

  // The deal page's story, for the assistant.
  useEffect(() => {
    onSummary({
      deal: deal.name,
      standings: counts,
      awaitingAttestation: awaitingCount,
      allocated: allocation.allocated,
      hold: allocation.hold,
      sleeves: allocation.rows.map((r) => {
        const f = factOf(r.fund.id);
        return {
          sleeve: r.fund.name,
          client: data.funds.find((c) => c.id === r.fund.parentId)?.name ?? null,
          standing: STANDING[f.result.standing].label,
          why: f.result.reasons,
          awaiting: f.result.awaiting,
          attestations: Object.fromEntries(ATTEST.map((a) => [a.label, f.attest[a.key] || 'Not taken'])),
          annualPace: r.profile.annual,
          sharingRatio: r.ratio,
          capacity: Number.isFinite(r.capacity) ? r.capacity : null,
          capacityBasis: r.binding ? ruleName(r.binding) : null,
          allocation: r.total,
          plan: f.plan ? PLAN_LABEL[f.plan.status || PLAN.draft] || f.plan.status : null,
          // A withdrawn plan with no live one: the sleeve can be staged again, keeping its attestations.
          previousPlan: f.prior ? { status: PLAN_LABEL[f.prior.status || PLAN.draft] || f.prior.status, staged: f.prior.amount == null ? null : fmtUsd(f.prior.amount) || '$0', canStageAgain: !cancelledDeal && Math.abs(r.total) > 0.5 } : null,
        };
      }),
    });
  }, [allocation, counts, awaitingCount, facts]);
  useEffect(() => () => onSummary(null), []);

  const rows = allocation.rows.filter((r) => filter === 'all' || factOf(r.fund.id).result.standing === filter);
  const byClient = data.funds.filter((f) => f.kind === 'client')
    .map((c) => ({ client: c, parent: allocation.parents.find((p) => p.id === c.id), rows: rows.filter((r) => r.fund.parentId === c.id) }))
    .filter((g) => g.rows.length);
  // The selected sleeve is in the URL. Until one is chosen, the first that takes a share, else the first shown.
  const shownIds = byClient.flatMap((g) => g.rows.map((r) => r.fund.id));
  const selectedId = sleeveParam && allocation.rows.some((r) => r.fund.id === sleeveParam)
    ? sleeveParam
    : (rows.find((r) => r.total > 0.5) || rows[0])?.fund.id ?? null;
  const selectedRow = allocation.rows.find((r) => r.fund.id === selectedId) || null;
  const toggleExclude = (id: string) => setExcluded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const anyTyped = Object.values(overrides).some((o) => Object.keys(o).length > 0);
  const unallocated = allocation.unallocated.reduce((s, v) => s + v, 0);
  // Staging writes proposals only: committed sleeves are trades already.
  const toStage = allocation.rows.filter((r) => { const f = factOf(r.fund.id); return !f.committed && (Math.abs(r.total) > 0.5 || !!f.plan); });

  const planValues = (total: number, ratio: number): Record<string, string> => ({
    [ATTR.planAmount]: String(Math.round(total)),
    [ATTR.planRatio]: String(Math.round(ratio * 10000) / 100),
  });
  /** A new plan for a sleeve whose plan was withdrawn starts with the attestations it had. */
  const carried = (f: SleeveFacts): Record<string, string> => Object.fromEntries(
    ATTEST.flatMap((a) => (f.plan || !f.prior?.[a.key] ? [] : [[a.plan, f.prior[a.key] as string]])),
  );
  /** Make a sleeve's new draft plan at its allocation, carrying a withdrawn plan's attestations. */
  const newPlan = (f: SleeveFacts, total: number, ratio: number, extra: Record<string, string> = {}) => {
    const values: Record<string, string> = { ...carried(f), ...planValues(total, ratio), ...extra };
    // An attestation cleared here is left off the new plan.
    for (const [code, v] of Object.entries(values)) if (!v) delete values[code];
    return createPlan(host, deal, f.fund, values);
  };

  /** An attestation saves at once: on the sleeve's plan, or on a new draft plan made for it. */
  const saveAttest = async (fund: Fund, key: AttestKey, value: string) => {
    const def = ATTEST.find((a) => a.key === key)!;
    setAttLocal((m) => ({ ...m, [fund.id]: { ...(m[fund.id] || {}), [key]: value || null } }));
    setMessage(null);
    const f = factOf(fund.id);
    const reason = `OCIO: ${def.label} for ${deal.name} set to ${value || 'not taken'}`;
    if (f.plan) {
      const failed = await saveAttestation(host, f.plan.id, def.plan, value, reason);
      if (failed) { setMessage(`Not saved: ${failed}`); return; }
      // An approved plan whose attestation is no longer cleared goes back to draft.
      if (f.plan.status === PLAN.approved && attestState(key, value) !== 'ok') {
        await writeAttribute(host, f.plan.id, ATTR.planStatus, PLAN.draft, `${reason}: approval withdrawn`);
        await onReload();
      }
      return;
    }
    // Clearing an attestation the sleeve has no plan for saves nothing, unless a withdrawn plan carries it.
    if (!value && !f.prior?.[key]) return;
    const r = allocation.rows.find((x) => x.fund.id === fund.id);
    setBusy('Making a draft funding plan for the attestation…');
    const made = await newPlan(f, r?.total || 0, r?.ratio || 0, { [def.plan]: value });
    setBusy(null);
    if (made.error) { setMessage(`Not saved: ${made.error}`); return; }
    await onReload();
  };

  /**
   * The pre-trade check: the engine's pro forma on each sleeve's allocated amount, less what its
   * trades on this deal already put in its position (the book holds that part).
   */
  const untraded = (r: AllocRow) => r.total - committedOn(deal.plans, r.fund.id);
  const check = async (only?: AllocRow) => {
    const list = (only ? [only] : allocation.rows).filter((r) => untraded(r) > 0.5);
    if (!list.length) {
      if (only) setMessage(`${only.fund.name}'s allocation is all traded: it is in the book already, so there is nothing to check.`);
      return;
    }
    setBusy(only ? `Checking ${only.fund.name} against its rules…` : 'Checking each sleeve against its rules…');
    const out: Record<string, Check> = {};
    await Promise.all(list.map(async (r) => { out[r.fund.id] = await proformaFor(host, r.fund.id, securityId, Math.round(untraded(r)), deal.close); }));
    setChecks((c) => ({ ...c, ...out }));
    setBusy(null);
    if (!only) {
      const worse = Object.values(out).filter((c) => !c.error && !c.approved).length;
      setMessage(`Pre-trade check finished: ${list.length - worse} of ${list.length} sleeve${list.length === 1 ? '' : 's'} pass. Select a sleeve to see its rules.`);
    }
  };

  /** Write each sleeve's allocation to its draft plan, making the plans that do not exist yet. */
  const stage = async () => {
    if (!toStage.length) return;
    setBusy('Staging the funding plans…');
    const problems: string[] = [];
    let made = 0;
    let updated = 0;
    for (const r of toStage) {
      const f = factOf(r.fund.id);
      const values = planValues(r.total, r.ratio);
      if (f.plan) {
        if (!isPendingPlan(f.plan.status)) continue;
        if (Math.round(f.plan.amount || 0) === Math.round(r.total)) continue;
        // A new amount needs approving again.
        const writes = f.plan.status === PLAN.approved ? { ...values, [ATTR.planStatus]: PLAN.draft } : values;
        for (const [code, value] of Object.entries(writes)) {
          const failed = await writeAttribute(host, f.plan.id, code, value, `OCIO: ${deal.name} allocation for ${r.fund.name} staged`);
          if (failed) { problems.push(`${r.fund.name}: ${failed}`); break; }
        }
        updated += 1;
      } else {
        const res = await newPlan(f, r.total, r.ratio);
        if (res.error) problems.push(`${r.fund.name}: ${res.error}`);
        else made += 1;
      }
    }
    setBusy(null);
    setMessage(problems.length
      ? `Some plans were not staged. ${problems.join('; ')}`
      : `Staged ${made + updated} draft funding plan${made + updated === 1 ? '' : 's'} (${made} new, ${updated} updated). Approve a plan once its attestations are cleared, then commit it.`);
    await onReload();
  };

  /** Run one plan action, say what happened, and reload. */
  const act = async (label: string, doIt: () => Promise<string | null>, done: string) => {
    setBusy(`${label}…`);
    setMessage(null);
    const failed = await doIt();
    setBusy(null);
    setMessage(failed ? `${label} did not finish: ${failed}` : done);
    await onReload();
  };
  const planActions = (f: SleeveFacts, r: AllocRow) => {
    const p = f.plan;
    const total = r.total;
    const label = `${f.fund.name}, ${deal.name}`;
    if (!canEdit || busy) return null;
    // A withdrawn plan is resubmitted as a new draft at the sleeve's allocation now.
    if (!p && f.prior && !cancelledDeal) {
      const why = Math.abs(total) <= 0.5 ? 'The sleeve takes nothing in this allocation, so there is nothing to stage.' : null;
      const kept = ATTEST.filter((a) => f.prior![a.key]).length;
      return (
        <span className="x-pacts">
          <button className="btn btn-sm btn-primary" disabled={!!why} title={why || `Make a new draft funding plan for ${fmtUsd(Math.round(total)) || '$0'}, keeping the withdrawn plan’s attestations. Nothing is booked.`} aria-label={`Stage again ${label}`} onClick={() => void act('Stage again', async () => (await newPlan(f, total, r.ratio)).error, `${f.fund.name} staged again as a draft funding plan${kept ? ` with its ${kept} attestation${kept === 1 ? '' : 's'}` : ''}. Approve it once its attestations are cleared, then commit it.`)}>Stage again</button>
        </span>
      );
    }
    if (!p) return null;
    if (isPendingPlan(p.status) && !cancelledDeal) {
      const stale = Math.round(p.amount || 0) !== Math.round(total);
      const why = stale ? 'The allocation differs from the staged amount. Stage again first.' : p.status === PLAN.approved ? null : cannotApprove(p);
      return (
        <span className="x-pacts">
          {p.status === PLAN.approved
            ? <button className="btn btn-sm btn-primary" disabled={!!why} title={why || `Commit as a ${directionOf(f.holding?.amount ?? 0, p.amount || 0).toLowerCase()} dated your As Of date`} aria-label={`Commit ${label}`} onClick={() => void act('Commit', () => commitPlan(host, { plan: p, deal, fund: f.fund, holding: f.holding }), `${f.fund.name} committed: traded, waiting for the books.`)}>Commit</button>
            : <button className="btn btn-sm" disabled={!!why} title={why || 'Approve this plan for commitment'} aria-label={`Approve ${label}`} onClick={() => void act('Approve', () => approvePlan(host, p, deal.name), `${f.fund.name} approved.`)}>Approve</button>}
          <button className="btn btn-sm" title="Drop this plan before it is committed. Nothing was traded." aria-label={`Withdraw ${label}`} onClick={() => void act('Withdraw', () => withdrawPlan(host, p, deal.name), `${f.fund.name} withdrawn.`)}>Withdraw</button>
        </span>
      );
    }
    if (p.status === PLAN.traded) {
      const why = cannotCancel(p, deal.plans);
      return (
        <span className="x-pacts">
          <button className="btn btn-sm" disabled={!!why} title={why || 'Bust the trade: the position goes back to what it was, from the trade date'} aria-label={`Cancel trade ${label}`} onClick={() => void act('Cancel the trade', () => cancelTrade(host, { plan: p, plans: deal.plans, holding: f.holding, dealName: deal.name }), `${f.fund.name}'s trade cancelled; the position is back to its amount before it.`)}>Cancel trade</button>
        </span>
      );
    }
    return null;
  };

  const added = (name: string, shown: string, formula: string, parts: Array<{ label: string; value: string }>, node?: ReactNode) => (
    <Derived name={name} how={() => ({ title: name, value: shown, formula, rows: parts.slice(0, 12), more: parts.length > 12 ? parts.length - 12 : undefined })}>{node ?? shown}</Derived>
  );
  const setOverride = (fundId: string, ti: number, raw: string) => {
    const v = Number(raw.replace(/[$,\s]/g, ''));
    setOverrides((o) => {
      const next = { ...o, [fundId]: { ...(o[fundId] || {}) } };
      if (raw.trim() === '' || !Number.isFinite(v)) delete next[fundId][ti];
      else next[fundId][ti] = v * M;
      return next;
    });
  };
  const standingHow = (f: SleeveFacts): Derivation => ({
    title: `${f.fund.name}: ${STANDING[f.result.standing].label}`,
    value: STANDING[f.result.standing].label,
    formula: 'Out of mandate when the sleeve has no target for this deal’s profile, its investment period has ended, the profile is fully deployed, it is not allocation-eligible, or it was left out. Constrained by compliance when the engine allows nothing more, a target maximum has no headroom, or an attestation failed. Otherwise eligible; a pending attestation is flagged, not held.',
    rows: [
      ...f.result.reasons.map((why) => ({ label: why, value: '' })),
      { label: 'Compliance engine capacity', sub: ruleName(f.quote?.bindingRule) || undefined, value: !f.quote ? 'Not asked' : f.quote.capacity != null ? fmtUsd(f.quote.capacity) || '$0' : 'No rule caps it' },
      { label: 'Headroom under a target maximum', sub: f.headroom?.basis, value: f.headroom ? fmtUsd(f.headroom.cap) || '$0' : 'No maximum typed' },
      ...ATTEST.map((a) => ({ label: a.label, value: f.attest[a.key] || 'Not taken', bind: f.plan || f.prior ? attestBind.plan((f.plan || f.prior)!, a.key) : undefined })),
    ],
  });
  const tile = (key: Standing | 'all', label: string, n: number) => (
    <button key={key} className={`x-stile${filter === key ? ' on' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(filter === key && key !== 'all' ? 'all' : key)}>
      <span>{label}</span>
      <Derived name={`${label} sleeves`} how={() => ({ title: `${deal.name}: ${label.toLowerCase()}`, value: String(n), formula: 'Each sleeve’s standing for this deal, counted.', rows: facts.filter((f) => key === 'all' || f.result.standing === key).slice(0, 14).map((f) => ({ label: f.fund.name, value: STANDING[f.result.standing].label })) })}><b>{n}</b></Derived>
    </button>
  );
  const paceHow = (r: AllocRow): Derivation => ({
    title: `${r.fund.name}: annual pace`,
    value: fmtUsd(r.profile.annual) || '$0',
    formula: 'The sleeve’s program × its strategy target share for this deal’s profile (× its region share when set), less what is already deployed in that profile, divided by the years left in its investment period at your As Of date.',
    rows: [
      { label: 'Program size', value: fmtUsd(r.profile.programUsd) || '—', bind: fundBind.program(r.fund) },
      { label: 'Strategy target share', value: fmtPct(r.profile.strategyPct * 100) || '0%', bind: (r.profile.strategyKey ? shownTargetBind(r.fund, 'strategy', r.profile.strategyKey, 'pct') : null) ?? undefined },
      ...(r.profile.regionPct != null ? [{ label: `Region share (${r.profile.regionSource === 'client' ? 'from the client' : 'sleeve'})`, value: fmtPct(r.profile.regionPct * 100) }] : []),
      { label: 'Profile allocation', value: fmtUsd(r.profile.allocUsd) || '$0' },
      { label: 'Already deployed in this profile', value: fmtUsd(r.profile.deployed) || '$0' },
      { label: 'Years left', value: r.profile.years.toFixed(2) },
      { label: 'Investment period end', value: fmtDate(r.profile.end), bind: fundBind.end(r.fund) },
    ],
  });
  const ratioHow = (r: AllocRow): Derivation => ({
    title: `${r.fund.name}: sharing ratio`,
    value: fmtPct(r.ratio * 100) || '0%',
    formula: 'This sleeve’s annual pace as a share of the annual pace of every eligible sleeve for this deal.',
    rows: allocation.rows.filter((x) => x.ratio > 0).map((x) => ({ label: x.fund.name, value: `${fmtUsd(x.profile.annual) || '$0'} · ${fmtPct(x.ratio * 100) || '0%'}` })),
  });
  const sleeveCellHow = (r: AllocRow, ti: number): Derivation => {
    const t = deal.tranches[ti];
    return {
      title: `${r.fund.name}: ${t.name}`,
      value: fmtUsd(r.alloc[ti] || 0) || '$0',
      formula: 'Its client’s amount of the tranche, split across the client’s sleeves by annual pace and capped at this sleeve’s capacity. A figure you type is kept as typed and marked Adjusted. Nothing is saved until the plans are staged.',
      rows: [{ label: 'Tranche hold', value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) }, { label: 'Sharing ratio', value: fmtPct(r.ratio * 100) || '0%' }, { label: 'By ratio', value: fmtUsd(r.proRata[ti] || 0) || '$0' }, { label: 'Allocated', value: fmtUsd(r.alloc[ti] || 0) || '$0' }],
    };
  };
  const totalHow = (r: AllocRow): Derivation => ({
    title: `${r.fund.name}: total allocation`,
    value: fmtUsd(r.total) || '$0',
    formula: 'Each tranche allocated to clients, then to their sleeves, by annual pace and capped at capacity, with any amount you typed kept as typed.',
    rows: deal.tranches.map((t, ti) => ({ label: t.name, sub: r.overridden[ti] ? 'Typed' : undefined, value: fmtUsd(r.alloc[ti] || 0) || '$0' })),
  });
  const cols = 5 + deal.tranches.length;
  // The engine is running: asking each sleeve's capacity (on open, a re-run or new dates), staging, a
  // pre-trade check or a plan action. Amounts and exclusions wait for it.
  const running = !caps || !!busy;
  const runLabel = busy || 'Allocation engine running: asking the compliance engine for each sleeve’s capacity…';
  // A sleeve past its capacity: what it is over by. The cells that put it there are its typed amounts,
  // else every amount it takes.
  const overBy = (r: AllocRow) => (r.overCap && Number.isFinite(r.capacity) ? r.total - r.capacity : 0);
  const overCell = (r: AllocRow, ti: number) => r.overCap && ((r.alloc[ti] || 0) > 0.5) && (r.overridden[ti] || !r.overridden.some(Boolean));
  const anyOver = allocation.rows.some((r) => r.overCap);
  const overHow = (r: AllocRow): Derivation => ({
    title: `${r.fund.name}: over capacity`,
    value: fmtUsd(overBy(r)) || '$0',
    formula: 'The sleeve’s total allocation less its capacity: the least of the engine’s room under the hard compliance limits and the headroom under a typed target maximum. A typed amount is kept as typed even past capacity; staging it would breach the limit.',
    rows: [
      { label: 'Total allocation', value: fmtUsd(r.total) || '$0' },
      { label: 'Capacity', sub: r.binding ? ruleName(r.binding) : undefined, value: fmtUsd(r.capacity) || '$0' },
      ...deal.tranches.map((t, ti) => ({ label: t.name, sub: r.overridden[ti] ? 'Typed' : undefined, value: fmtUsd(r.alloc[ti] || 0) || '$0' })),
    ],
  });

  return (
    <>
      <section className="x-dsec">
        <div className="x-stiles" role="group" aria-label="Filter sleeves by standing">
          {tile('all', 'All sleeves', facts.length)}
          {tile('eligible', 'Eligible', counts.eligible)}
          {tile('constrained', 'Constrained by compliance', counts.constrained)}
          {tile('out', 'Out of mandate', counts.out)}
          <div className="x-stile static"><span>Awaiting attestation</span><Derived name="Awaiting attestation" how={() => ({ title: `${deal.name}: awaiting attestation`, value: String(awaitingCount), formula: 'Eligible sleeves with an attestation pending or not yet taken. They take their share; their plan cannot be approved until it clears.', rows: facts.filter((f) => f.result.standing === 'eligible' && f.result.awaiting.length).map((f) => ({ label: f.fund.name, value: f.result.awaiting.join(', ') })) })}><b className={awaitingCount ? 'warn' : undefined}>{awaitingCount}</b></Derived></div>
        </div>
      </section>
      <section className="x-dsec">
        <div className="da-sechead">
          <div>
            <h2>Allocation grid</h2>
            <p className="da-note">The pacing allocation: each tranche goes to clients, then to their sleeves, by each sleeve’s annual pace, capped at its capacity. Out-of-mandate and constrained sleeves take nothing. Select a sleeve to see its pacing bridge, attestations and compliance. Amounts in $M.</p>
          </div>
          <div className="page-actions">
            <EngineRunning running={running} label={runLabel} />
            <button className="btn btn-sm" onClick={() => setCollapsed(new Set())}>Expand all</button>
            <button className="btn btn-sm" onClick={() => setCollapsed(new Set(byClient.map((g) => g.client.id)))}>Collapse all</button>
            <button className="btn btn-sm" disabled={!caps || !!busy} title="Read capacity again and run the same allocation, keeping every amount you typed and every exclusion" onClick={() => { setRun((n) => n + 1); setMessage('Allocation re-run. Amounts you typed and exclusions were kept.'); }}>Re-run</button>
            <button className="btn btn-sm" disabled={running || (!anyTyped && !excluded.size)} onClick={() => { setOverrides({}); setExcluded(new Set()); setMessage('Every typed amount and exclusion was removed.'); }}>Clear</button>
            <button className="btn btn-sm" disabled={!caps || !!busy} title="Run the engine’s pro forma on every sleeve’s allocated amount" onClick={() => void check()}>Pre-trade check</button>
            <button className="btn btn-sm btn-primary" disabled={!editable || !caps || !!busy || !toStage.length} title="Write each sleeve’s allocation to its draft funding plan. Nothing is booked." onClick={stage}>Stage funding plans</button>
          </div>
        </div>
        {message && <div className="xp-empty" role="status">{message}</div>}
        {caps && Object.values(caps).some((q) => q.error) && (
          <ErrorPanel message={`The compliance engine could not size every sleeve, so those caps use target maximums only. ${[...new Set(Object.values(caps).map((q) => q.error).filter(Boolean))].join('; ')}`} />
        )}
        {anyOver && <p className="da-gridkey"><i className="over" aria-hidden="true" /> Over capacity: the sleeve takes more than the room under its compliance limits or target maximum, usually from an amount typed in. Right-click the total for how much.</p>}
        <div className="da-main">
          <div className={`da-gridwrap x-gridwrap${running ? ' running' : ''}`} aria-busy={running}>
            <table className="da-grid x-alloc">
              <thead>
                <tr>
                  <th>Portfolio</th>
                  <th>Standing</th>
                  <th className="num" title="Remaining profile allocation ÷ years left in the investment period, in $M">Annual pace</th>
                  <th className="num" title="Annual pace ÷ the sum of all eligible sleeves">Sharing ratio</th>
                  {deal.tranches.map((t) => (
                    <th key={t.id} className="num da-tcol">
                      <span>{t.name}</span>
                      <small className="x-thold"><Bound {...trancheBind(t)} value={fmtUsd(t.hold)}>{m2(t.hold)}</Bound> of {t.size != null ? m2(t.size) : '—'}</small>
                    </th>
                  ))}
                  <th className="num">Total allocation</th>
                </tr>
              </thead>
              <tbody>
                {byClient.map(({ client, parent, rows: rs }) => {
                  const total = parent?.total ?? rs.reduce((s, r) => s + r.total, 0);
                  const open = !collapsed.has(client.id);
                  const pace = rs.reduce((s, r) => s + r.profile.annual, 0);
                  return (
                    <Fragment key={client.id}>
                      <tr className="par">
                        <td>
                          <div className="da-name">
                            <button type="button" className="da-caret" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${client.name}`} onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(client.id)) n.delete(client.id); else n.add(client.id); return n; })}>{open ? '▾' : '▸'}</button>
                            <span>
                              <b>{client.name}</b>
                              <small>{rs.length} sleeve{rs.length === 1 ? '' : 's'}</small>
                            </span>
                            <button className="btn btn-sm" disabled={!editable || running} title="Leave this client and all its sleeves out of this deal" onClick={() => toggleExclude(client.id)}>{excluded.has(client.id) ? 'Include' : 'Exclude'}</button>
                          </div>
                        </td>
                        <td />
                        <td className="num">{added(`${client.name} annual pace`, m2(pace), 'Its sleeves’ annual pace added up, in $M.', rs.map((r) => ({ label: r.fund.name, value: m2(r.profile.annual) })))}<small>{pace > 0 ? `${Math.round((total / pace) * 100)}% used` : ''}</small></td>
                        <td className="num"><b>{added(`${client.name} sharing ratio`, fmtPct(rs.reduce((s, r) => s + r.ratio, 0) * 100) || '0%', 'Its sleeves’ sharing ratios added up.', rs.map((r) => ({ label: r.fund.name, value: fmtPct(r.ratio * 100) || '0%' })))}</b></td>
                        {deal.tranches.map((t, ti) => {
                          const amount = parent?.alloc[ti] ?? 0;
                          const takes = !!parent && parent.ratio > 0;
                          return (
                            <td key={t.id} className={`num ${takes ? 'act' : 'na'}${parent?.overridden[ti] ? ' ovr' : ''}`}>
                              {takes ? (
                                <>
                                  <Derived name={`${client.name} ${t.name} allocation`} how={() => ({ title: `${client.name}: ${t.name}`, value: fmtUsd(amount) || '$0', formula: parent?.overridden[ti] ? 'The amount you typed for this client, split across its sleeves by annual pace and capped at their capacity.' : 'The tranche hold, less any amount typed for a client, shared across clients by their eligible sleeves’ annual pace and capped at those sleeves’ capacity.', rows: [{ label: 'Tranche hold', value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) }, { label: 'Client sharing ratio', value: fmtPct((parent?.ratio || 0) * 100) || '0%' }, ...rs.map((r) => ({ label: r.fund.name, sub: r.overridden[ti] ? 'Typed' : undefined, value: fmtUsd(r.alloc[ti] || 0) || '$0' }))] })}>
                                    <input
                                      defaultValue={m2(amount)}
                                      key={`${client.id}-${ti}-${Math.round(amount)}`}
                                      aria-label={`${client.name} ${t.name} allocation in $M`}
                                      disabled={!editable || running}
                                      onBlur={(e) => {
                                        const raw = e.target.value.trim();
                                        if (raw === '') setOverride(client.id, ti, '');
                                        else if (raw !== m2(amount)) setOverride(client.id, ti, raw);
                                      }}
                                    />
                                  </Derived>
                                  <small className={parent?.overridden[ti] || parent?.imbalance[ti] ? 'fs-warn' : undefined}>{parent?.imbalance[ti] ? 'Sleeves do not add up' : parent?.overridden[ti] ? 'Override' : parent?.cappedAt[ti] ? 'Capped' : t.hold ? `${fmtPct((amount / t.hold) * 100)} of hold` : ''}</small>
                                </>
                              ) : <span className="da-natag">{excluded.has(client.id) ? 'Excluded' : 'No eligible sleeve'}</span>}
                            </td>
                          );
                        })}
                        <td className="num"><b>{added(`${client.name} total allocation`, m2(total), 'What its sleeves take across every tranche, added up, in $M.', rs.map((r) => ({ label: r.fund.name, value: m2(r.total) })))}</b><small>{allocation.hold ? `${fmtPct((total / allocation.hold) * 100)} of hold` : ''}</small></td>
                      </tr>
                      {open && rs.map((r) => {
                        const f = factOf(r.fund.id);
                        const st = f.result.standing;
                        // The live plan, else the withdrawn one the sleeve can stage again.
                        const shownPlan = f.plan || f.prior;
                        const takes = st !== 'out' && r.profile.targeted && (r.ratio > 0 || f.committed || !!f.holding);
                        return (
                          <tr key={r.fund.id} className={`sub x-st-${st}${selectedId === r.fund.id ? ' sel' : ''}`} onClick={() => setSleeveParam(r.fund.id)}>
                            <td>
                              <div className="da-name">
                                <span>
                                  <b>{r.fund.name}</b>
                                  <small>{r.profile.strategyKey ? r.profile.strategyKey.split('/').map((c) => data.taxonomy.labels[c] || c).join(' › ') : 'No target for this profile'}</small>
                                </span>
                              </div>
                            </td>
                            <td className="x-stcell">
                              <Derived name={`${r.fund.name} standing`} how={() => standingHow(f)}><span className={`da-st ${STANDING[st].tone}`}>{STANDING[st].label}</span></Derived>
                              {f.result.reasons[0] ? <small>{f.result.reasons[0]}</small>
                                : f.result.awaiting.length > 0 ? <small className="fs-warn">Awaiting {f.result.awaiting.length} attestation{f.result.awaiting.length === 1 ? '' : 's'}</small> : null}
                              {shownPlan && <small>Plan <Bound {...planBind.status(shownPlan)} value={shownPlan.status || PLAN.draft}>{PLAN_LABEL[shownPlan.status || PLAN.draft] || shownPlan.status}</Bound></small>}
                            </td>
                            <td className="num"><Derived name={`${r.fund.name} annual pace`} how={() => paceHow(r)}>{m2(r.profile.annual)}</Derived><small>{r.profile.annual > 0 ? `${Math.round((r.total / r.profile.annual) * 100)}% used` : ''}</small></td>
                            <td className="num"><Derived name={`${r.fund.name} sharing ratio`} how={() => ratioHow(r)}><b>{fmtPct(r.ratio * 100) || '0%'}</b></Derived></td>
                            {deal.tranches.map((t, ti) => (
                              <td key={t.id} className={`num ${takes ? 'act' : 'na'}${overCell(r, ti) ? ' over' : r.overridden[ti] && !f.committed ? ' ovr' : ''}`}>
                                {takes ? (
                                  <>
                                    <Derived name={`${r.fund.name} ${t.name} allocation`} how={() => sleeveCellHow(r, ti)}>
                                      <input
                                        defaultValue={m2(r.alloc[ti] || 0)}
                                        key={`${r.fund.id}-${ti}-${Math.round(r.alloc[ti] || 0)}`}
                                        aria-label={`${r.fund.name} ${t.name} allocation in $M`}
                                        disabled={!editable || f.committed || running}
                                        onBlur={(e) => {
                                          const raw = e.target.value.trim();
                                          if (raw === '') setOverride(r.fund.id, ti, '');
                                          else if (raw !== m2(r.alloc[ti] || 0)) setOverride(r.fund.id, ti, raw);
                                        }}
                                      />
                                    </Derived>
                                    <small className={r.overridden[ti] && !f.committed ? 'fs-warn' : undefined}>{f.committed ? 'Committed' : r.overridden[ti] ? ((r.alloc[ti] || 0) < 0 ? 'Sale' : 'Override') : r.cappedAt[ti] ? 'Capped' : t.hold ? `${fmtPct(((r.alloc[ti] || 0) / t.hold) * 100) || '0%'} of hold` : ''}</small>
                                  </>
                                ) : (
                                  <Derived name={`${r.fund.name} standing`} how={() => standingHow(f)}><span className="da-natag" title={f.result.reasons.join(' · ') || undefined}>{st === 'out' ? 'Mandate' : st === 'constrained' ? 'Compliance' : 'No pace'}</span></Derived>
                                )}
                              </td>
                            ))}
                            <td className={`num${r.overCap ? ' over' : ''}`}><b><Derived name={`${r.fund.name} total allocation`} how={() => totalHow(r)}>{m2(r.total)}</Derived></b>{r.overCap
                              ? <Derived name={`${r.fund.name} over capacity`} how={() => overHow(r)}><span className="da-overtag">Over by {m2(overBy(r))}</span></Derived>
                              : <small>{allocation.hold ? `${fmtPct((r.total / allocation.hold) * 100) || '0%'} of hold` : ''}</small>}</td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
                {!byClient.length && <tr><td colSpan={cols}><span className="da-note">No sleeve has this standing.</span></td></tr>}
              </tbody>
              <tfoot>
                <tr><td colSpan={4}>Allocated</td>{deal.tranches.map((t, ti) => <td key={t.id} className="num">{added(`${t.name} allocated`, m2(t.hold - allocation.unallocated[ti]), 'What every sleeve takes of this tranche, added up, in $M.', allocation.rows.filter((r) => (r.alloc[ti] || 0) > 0).map((r) => ({ label: r.fund.name, value: m2(r.alloc[ti] || 0) })))}</td>)}<td className="num">{added('Total allocated', m2(allocation.allocated), 'Every sleeve’s allocation across every tranche, added up, in $M.', allocation.rows.filter((r) => r.total > 0).map((r) => ({ label: r.fund.name, value: m2(r.total) })))}</td></tr>
                <tr><td colSpan={4}>Target hold</td>{deal.tranches.map((t) => <td key={t.id} className="num"><Bound {...trancheBind(t)} value={fmtUsd(t.hold)}>{m2(t.hold)}</Bound></td>)}<td className="num">{added('Total target hold', m2(allocation.hold), 'The hold on each tranche, added up, in $M.', deal.tranches.map((t) => ({ label: t.name, value: m2(t.hold) })))}</td></tr>
                <tr><td colSpan={4}>Unallocated</td>{allocation.unallocated.map((u, ti) => <td key={ti} className="num">{added(`${deal.tranches[ti]?.name || 'Tranche'} unallocated`, m2(u), 'The tranche’s hold less what the sleeves take of it, in $M.', [{ label: 'Hold', value: m2(deal.tranches[ti]?.hold || 0) }, { label: 'Allocated', value: m2((deal.tranches[ti]?.hold || 0) - u) }])}</td>)}<td className="num">{added('Total unallocated', m2(unallocated), 'Target hold less everything allocated, in $M.', [{ label: 'Target hold', value: m2(allocation.hold) }, { label: 'Allocated', value: m2(allocation.allocated) }])}</td></tr>
              </tfoot>
            </table>
          </div>
          <aside className={`da-panel x-sleevepanel${running ? ' running' : ''}`} aria-label="Selected sleeve" aria-busy={running}>
            {selectedRow ? (
              <SleevePanel
                key={selectedRow.fund.id}
                row={selectedRow}
                facts={factOf(selectedRow.fund.id)}
                client={data.funds.find((c) => c.id === selectedRow.fund.parentId) || null}
                deal={deal}
                allocation={allocation}
                paceTotal={paceTotal}
                fundRows={fundRows}
                readings={readingsOf(selectedRow.fund.id, caps?.[selectedRow.fund.id], trancheIds, meta)}
                labels={data.taxonomy.labels}
                ruleName={ruleName}
                capsLoaded={!!caps}
                check={checks[selectedRow.fund.id] || null}
                editable={editable}
                busy={running}
                overHow={() => overHow(selectedRow)}
                excluded={excluded.has(selectedRow.fund.id)}
                clientExcluded={!!selectedRow.fund.parentId && excluded.has(selectedRow.fund.parentId)}
                hidden={!shownIds.includes(selectedRow.fund.id)}
                onExclude={() => toggleExclude(selectedRow.fund.id)}
                onAttest={(key, value) => void saveAttest(selectedRow.fund, key, value)}
                onCheck={() => void check(selectedRow)}
                planActions={planActions(factOf(selectedRow.fund.id), selectedRow)}
                standingHow={() => standingHow(factOf(selectedRow.fund.id))}
                paceHow={() => paceHow(selectedRow)}
                ratioHow={() => ratioHow(selectedRow)}
                cellHow={(ti) => sleeveCellHow(selectedRow, ti)}
                totalHow={() => totalHow(selectedRow)}
              />
            ) : <p className="da-note x-panelnote">Select a sleeve to see its allocation, pacing bridge, attestations and compliance.</p>}
          </aside>
        </div>
      </section>
    </>
  );
}

// ---------- the selected sleeve ----------

function SleevePanel({ row, facts: f, client, deal, allocation, paceTotal, fundRows, readings, labels, ruleName, capsLoaded, check, editable, busy, excluded, clientExcluded, hidden, onExclude, onAttest, onCheck, planActions, standingHow, overHow, paceHow, ratioHow, cellHow, totalHow }: {
  row: AllocRow;
  facts: SleeveFacts;
  client: Fund | null;
  deal: Deal;
  allocation: Allocation;
  paceTotal: number;
  fundRows: CapacityFundRow[];
  readings: ReturnType<typeof readingsOf>;
  /** Taxonomy labels by code. */
  labels: Record<string, string>;
  /** A compliance rule's name for its code; any other basis as given. */
  ruleName: (code: string | null | undefined) => string;
  capsLoaded: boolean;
  check: Check | null;
  editable: boolean;
  busy: boolean;
  excluded: boolean;
  /** The sleeve's client is left out, so the sleeve is too. */
  clientExcluded: boolean;
  /** The grid's standing filter or a collapsed client hides the row. */
  hidden: boolean;
  onExclude: () => void;
  onAttest: (key: AttestKey, value: string) => void;
  onCheck: () => void;
  planActions: ReactNode;
  standingHow: () => Derivation;
  /** How far past capacity the sleeve is, when it is. */
  overHow: () => Derivation;
  paceHow: () => Derivation;
  ratioHow: () => Derivation;
  cellHow: (ti: number) => Derivation;
  totalHow: () => Derivation;
}) {
  const host = useSurfaceHost();
  const p = row.profile;
  const st = f.result.standing;
  const share = allocation.allocated ? row.total / allocation.allocated : 0;
  const byRatio = row.proRata.reduce((s, v) => s + (v || 0), 0);
  const capacity = Number.isFinite(row.capacity) ? row.capacity : null;
  const paceUse = p.annual > 0 ? row.total / p.annual : 0;
  const tone = paceUse > 1.0005 ? 'breach' : paceUse >= 0.85 ? 'near' : 'ok';
  const fig = (name: string, how: () => Derivation, shown: string) => <Derived name={name} how={how}>{shown}</Derived>;
  const step = (name: string, shown: string, formula: string, parts: Derivation['rows']) => fig(`${row.fund.name} ${name}`, () => ({ title: `${row.fund.name}: ${name}`, value: shown, formula, rows: parts }), shown);
  const asked = st !== 'out' || !!f.plan;

  return (
    <>
      <div className="da-ph">
        <div className="da-phrow">
          <div>
            <small>{client ? `Sleeve of ${client.name}` : 'Sleeve'}</small>
            <h3><a href={host.href(`/funds/${row.fund.id}/overview`)}>{row.fund.name}</a></h3>
          </div>
          <button type="button" className="btn btn-sm" disabled={!editable || clientExcluded || busy} title="Leave this sleeve out of this deal; its share goes to the other eligible sleeves" onClick={onExclude}>{excluded ? 'Include' : 'Exclude entirely'}</button>
        </div>
        <div className="da-big">{fig(`${row.fund.name} total`, totalHow, fmtUsd(row.total) || '$0')}</div>
        {row.overCap && <Derived name={`${row.fund.name} over capacity`} how={overHow}><span className="da-overtag">Over capacity by {m2(row.total - row.capacity)}</span></Derived>}
        <p className="da-note">{(share * 100).toFixed(1)}% of the allocated hold{allocation.hold ? `, ${((row.total / allocation.hold) * 100).toFixed(1)}% of our hold` : ''}</p>
        <div className="x-phstate">
          <Derived name={`${row.fund.name} standing`} how={standingHow}><span className={`da-st ${STANDING[st].tone}`}>{STANDING[st].label}</span></Derived>
          {f.plan
            ? <Bound {...planBind.status(f.plan)} value={f.plan.status || PLAN.draft}><span className={`da-st ${isTradePlan(f.plan.status) ? 'ok' : f.plan.status === PLAN.approved ? 'pend' : 'near'}`}>{PLAN_LABEL[f.plan.status || PLAN.draft] || f.plan.status}</span></Bound>
            : f.prior
              ? <span className="da-note">Plan <Bound {...planBind.status(f.prior)} value={f.prior.status || PLAN.draft}>{(PLAN_LABEL[f.prior.status || PLAN.draft] || f.prior.status || '').toLowerCase()}</Bound>{f.prior.amount != null && <> at <BoundIf bind={planBind.amount(f.prior)} value={fmtUsd(f.prior.amount)}>{fmtUsd(f.prior.amount) || '$0'}</BoundIf></>}. Stage again to resubmit it.</span>
              : <span className="da-note">No funding plan yet</span>}
          {f.plan?.amount != null && <span className="da-note"><BoundIf bind={planBind.amount(f.plan)} value={fmtUsd(f.plan.amount)}>{fmtUsd(f.plan.amount) || '$0'}</BoundIf> staged{f.plan.direction ? ` · ${f.plan.direction}` : ''}</span>}
        </div>
        {f.result.reasons.length > 0 && <p className="da-note">{f.result.reasons.join(' · ')}</p>}
        {planActions}
        {hidden && <p className="da-note">This sleeve is hidden by the grid&apos;s filter or a collapsed client.</p>}
      </div>

      <section>
        <h4>Tranche allocations</h4>
        <table className="da-mini">
          <thead><tr><th>Tranche</th><th className="num">Amount</th><th className="num">vs ratio</th></tr></thead>
          <tbody>
            {deal.tranches.map((t, ti) => {
              const amount = row.alloc[ti] || 0;
              const base = row.proRata[ti] || 0;
              const delta = amount - base;
              const note = f.committed ? 'Committed: fixed at the traded amount'
                : row.overridden[ti] ? 'Typed in the grid'
                  : row.cappedAt[ti] ? `Capped at capacity${row.binding ? `, ${ruleName(row.binding)}` : ''}`
                    : row.ratio > 0 ? 'By sharing ratio' : f.result.reasons[0] || 'Takes no share';
              return (
                <tr key={t.id}>
                  <td><b>{t.name}</b><small>{note}</small></td>
                  <td className="num">{fig(`${row.fund.name} ${t.name} amount`, () => cellHow(ti), m2(amount))}</td>
                  <td className={`num ${delta > 50_000 ? 'up' : delta < -50_000 ? 'dn' : ''}`}>{row.ratio > 0 || f.committed || row.overridden[ti]
                    ? fig(`${row.fund.name} ${t.name} against its ratio`, () => ({
                      title: `${row.fund.name}, ${t.name} against its sharing ratio`,
                      value: Math.abs(delta) < 50_000 ? '0.00' : m2(delta),
                      formula: 'The amount less this sleeve’s share of its client’s amount in the tranche by sharing ratio. A cap, a typed amount or a commitment moves it. Differences under 0.05 show as 0.00.',
                      rows: [{ label: 'Amount', value: m2(amount) }, { label: 'By sharing ratio', value: m2(base) }, { label: 'Sharing ratio', value: fmtPct(row.ratio * 100) || '0%' }],
                    }), Math.abs(delta) < 50_000 ? '0.00' : `${delta > 0 ? '+' : ''}${m2(delta)}`)
                    : 'n/a'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h4>Bridge to pacing capital</h4>
        <p className="da-note">From the sleeve&apos;s program to the annual pace the allocation shares the deal by, then to what it takes. In $M.</p>
        <table className="x-bridge">
          <tbody>
            <tr><td>Program size</td><td><Bound {...fundBind.program(row.fund)} value={fmtUsd(p.programUsd)}>{m2(p.programUsd)}</Bound></td></tr>
            <tr><td>× Strategy target share<small>{p.strategyKey ? labels[p.strategyKey.split('/').slice(-1)[0]] || p.strategyKey.split('/').slice(-1)[0] : 'No target for this profile'}</small></td><td><BoundIf bind={p.strategyKey ? shownTargetBind(row.fund, 'strategy', p.strategyKey, 'pct') : null} value={fmtPct(p.strategyPct * 100)}>{fmtPct(p.strategyPct * 100) || '0%'}</BoundIf></td></tr>
            {p.regionPct != null && <tr><td>× Region share<small>{p.regionSource === 'client' ? 'From the client' : 'The sleeve’s own'}</small></td><td>{step('region share', fmtPct(p.regionPct * 100) || '0%', 'The deal’s region target as a share of the program: the sleeve’s own when it has one, else its client’s.', [{ label: 'Source', value: p.regionSource === 'client' ? 'Client' : 'Sleeve' }])}</td></tr>}
            <tr className="sum"><td>Profile allocation</td><td>{step('profile allocation', m2(p.allocUsd), 'Program size × strategy target share (× region share when set).', [{ label: 'Program size', value: fmtUsd(p.programUsd) || '—', bind: fundBind.program(row.fund) }, { label: 'Strategy target share', value: fmtPct(p.strategyPct * 100) || '0%' }, ...(p.regionPct != null ? [{ label: 'Region share', value: fmtPct(p.regionPct * 100) }] : [])])}</td></tr>
            <tr><td>− Already deployed in this profile<small>{p.inProfile} commitment{p.inProfile === 1 ? '' : 's'}</small></td><td>{step('deployed in this profile', m2(p.deployed), 'Original commitments of the sleeve tagged with this deal’s strategy (and region when a region share applies), added up.', [{ label: 'Commitments', value: String(p.inProfile) }, { label: 'Deployed', value: fmtUsd(p.deployed) || '$0' }])}</td></tr>
            <tr className="sum"><td>Remaining in this profile</td><td>{step('remaining in this profile', m2(p.remaining), 'Profile allocation less what is already deployed in it.', [{ label: 'Profile allocation', value: fmtUsd(p.allocUsd) || '$0' }, { label: 'Deployed', value: fmtUsd(p.deployed) || '$0' }])}</td></tr>
            <tr><td>÷ Years left in the investment period<small>Ends <Bound {...fundBind.end(row.fund)} value={fmtDate(p.end)}>{fmtDate(p.end)}</Bound></small></td><td>{step('years left', p.years.toFixed(2), 'From your As Of date to the end of the investment period, in years.', [{ label: 'Investment period end', value: fmtDate(p.end), bind: fundBind.end(row.fund) }])}</td></tr>
            <tr className="sum"><td><b>Annual pace</b></td><td><b>{fig(`${row.fund.name} annual pace`, paceHow, m2(p.annual))}</b></td></tr>
            <tr><td>Sharing ratio<small>Of {m2(paceTotal)} across every eligible sleeve</small></td><td>{fig(`${row.fund.name} sharing ratio`, ratioHow, fmtPct(row.ratio * 100) || '0%')}</td></tr>
            <tr><td>By ratio, before caps</td><td>{step('share by ratio', m2(byRatio), 'The sleeve’s share of our hold of each tranche by sharing ratio, before any cap or typed amount, added up.', deal.tranches.map((t, ti) => ({ label: t.name, value: m2(row.proRata[ti] || 0) })))}</td></tr>
            <tr><td>Capacity cap<small>{!capsLoaded ? 'Asking the engine…' : capacity == null ? 'No rule or target maximum caps it' : ruleName(row.binding)}</small></td><td>{capacity == null ? <span className="x-nil">·</span> : step('capacity', m2(capacity), `The least of the engine’s capacity under the hard compliance limits and the headroom under a typed target maximum.${committedOn(deal.plans, row.fund.id) > 0.5 ? ' What this deal has already traded into the position is backed out of the book first, so it is not counted twice.' : ''}`, [{ label: 'Compliance engine', sub: ruleName(f.quote?.bindingRule) || undefined, value: f.quote?.capacity != null ? fmtUsd(f.quote.capacity) || '$0' : 'No rule caps it' }, ...(committedOn(deal.plans, row.fund.id) > 0.5 ? [{ label: 'Traded on this deal, backed out', value: fmtUsd(committedOn(deal.plans, row.fund.id)) || '$0' }] : []), { label: 'Target maximum headroom', sub: f.headroom?.basis, value: f.headroom ? fmtUsd(f.headroom.cap) || '$0' : 'None typed' }])}</td></tr>
            {f.holding && <tr><td>Held now</td><td><Bound {...commitmentBind.amount(f.holding)} value={fmtUsd(f.holding.amount)}>{m2(f.holding.amount)}</Bound></td></tr>}
            <tr className={`sum${row.overCap ? ' x-over' : ''}`}><td><b>Allocated on this deal</b>{row.overCap && <small>Over the capacity cap by {m2(row.total - row.capacity)}</small>}</td><td><b>{fig(`${row.fund.name} allocated`, totalHow, m2(row.total))}</b></td></tr>
            <tr><td>Share of this year&apos;s pace</td><td>{step('share of the annual pace', p.annual > 0 ? `${Math.round(paceUse * 100)}%` : 'n/a', 'The allocation on this deal over the sleeve’s annual pace.', [{ label: 'Allocated', value: m2(row.total) }, { label: 'Annual pace', value: m2(p.annual) }])}</td></tr>
          </tbody>
        </table>
        <div className={`da-gauge ${tone}`}><i style={{ width: `${Math.min(100, paceUse * 100)}%` }} /></div>
      </section>

      <section>
        <h4>Attestations</h4>
        {!asked ? <p className="da-note">Out of mandate: the sleeve is not asked to attest for this deal.</p> : (
          <>
            <p className="da-note">{f.prior
              ? 'These are the withdrawn plan’s answers. They carry onto the new plan when the sleeve is staged again; changing one stages it again at once. The plan cannot be approved until all three clear.'
              : 'Each saves at once on the sleeve’s funding plan; a draft plan is made if it has none. The plan cannot be approved until all three clear.'}</p>
            <table className="x-attest">
              <tbody>
                {ATTEST.map((a) => {
                  const state = attestState(a.key, f.attest[a.key]);
                  return (
                    <tr key={a.key}>
                      <td>{a.label}<small className={state === 'fail' ? 'fs-warn' : undefined}>{ATTEST_WORDS[state]}</small></td>
                      <td><AttestSelect k={a.key} value={f.attest[a.key]} bind={f.plan || f.prior ? attestBind.plan((f.plan || f.prior)!, a.key) : null} editable={editable && !busy} label={`${row.fund.name}, ${deal.name}`} onChange={(v) => onAttest(a.key, v)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section>
        <h4>Compliance with this allocation</h4>
        {!capsLoaded ? <p className="da-note">Asking the compliance engine…</p>
          : st === 'out' && !f.quote ? <p className="da-note">Out of mandate: the engine is not asked about this sleeve.</p>
            : f.quote?.error ? <ErrorPanel message={`The compliance engine could not size this sleeve: ${f.quote.error}`} />
              : (
                <CapacityRuleList fundId={row.fund.id} readings={readings} rows={fundRows} tranches={deal.tranches} Figure={Derived} onOpenHypo={row.total > 0.5 && !busy ? onCheck : undefined} hypoLabel="Run the pre-trade check">
                  {check && (
                    <div className="x-check">
                      <b>Pre-trade check on {fmtUsd(Math.round(Math.max(0, row.total - committedOn(deal.plans, row.fund.id))))}{committedOn(deal.plans, row.fund.id) > 0.5 ? ', the amount not yet traded' : ''}</b>
                      {check.error ? <span className="da-st na" title={check.error}>Not scored</span>
                        : check.approved ? <span className="da-st ok">Passes every rule</span>
                          : <span className="da-st breach">{check.lines.filter((l) => !l.approved).length} rule{check.lines.filter((l) => !l.approved).length === 1 ? '' : 's'} worse</span>}
                      {check.lines.filter((l) => !l.approved).slice(0, 8).map((l) => (
                        <span key={`${l.ruleCode}|${l.groupByValue ?? ''}`} className="da-note">{l.ruleName}{l.groupByValue ? ` (${l.groupByValue})` : ''}: {l.verdict}</span>
                      ))}
                    </div>
                  )}
                </CapacityRuleList>
              )}
      </section>
    </>
  );
}
