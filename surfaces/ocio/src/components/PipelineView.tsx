'use client';

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Attestations, Commitment, Deal, Fund, FundingPlan, OcioData } from '../lib/types';
import { fmtDate, fmtPct, fmtUsd, parseDay } from '../lib/format';
import { commitmentsOf, type Trees } from '../lib/tree';
import { profileFor, runAllocation, targetHeadroom, type Allocation, type AllocInput } from '../lib/sharing';
import { capacityFor, proformaFor, type CapacityQuote, type ProformaLine } from '../lib/compliance';
import { ATTEST, ATTR, DEAL_CANCELLED, PLAN, PLAN_LABEL, createPlan, isClosedPlan, isPendingPlan, isTradePlan, loadAgreements, loadDocuments, saveAttestation, setAgreementLink, writeAttribute, type Agreement, type AttestKey } from '../lib/data';
import { approvePlan, cancelDeal, cancelTrade, cannotApprove, cannotCancel, commitPlan, directionOf, holdingFor, withdrawPlan } from '../lib/trades';
import { attestState } from '../lib/eligibility';
import { STANDING, standingOf, type Standing, type StandingResult } from '../lib/eligibility';
import { attestBind, commitmentBind, dealBind, fundBind, planBind, shownTargetBind, trancheBind } from '../lib/binds';
import { Bound, BoundIf, Derived, Empty, ErrorPanel, type Derivation } from './common';
import { AttestSelect } from './Attest';
import { dealViews, LIVE_STAGES, type DealView, type OpenDealSummary } from '../lib/pipeline';

export type { OpenDealSummary };

const M = 1e6;

interface SleeveFacts {
  fund: Fund;
  /** The sleeve's live plan for this deal: the latest one not withdrawn or cancelled. */
  plan: FundingPlan | null;
  /** The plan is a trade (traded or booked): its amount is fixed in the allocation. */
  committed: boolean;
  /** The sleeve's position in the deal's investment, if it holds it. */
  holding: Commitment | null;
  attest: Attestations;
  quote: CapacityQuote | undefined;
  headroom: { cap: number; basis: string } | null;
  result: StandingResult;
}

// ---------- allocation inside the deal drawer ----------

function AllocationGrid({ deal, data, trees, asOf, editable: canEdit, onReload, onSummary }: {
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
  const [filter, setFilter] = useState<Standing | 'all'>('all');
  const [checks, setChecks] = useState<Record<string, { approved: boolean; lines: ProformaLine[]; error: string | null }> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Attestations chosen here, shown at once while they save.
  const [attLocal, setAttLocal] = useState<Record<string, Partial<Attestations>>>({});
  const [run, setRun] = useState(0);
  const securityId = deal.securityId;

  useEffect(() => {
    setOverrides({});
    setExcluded(new Set());
    setAttLocal({});
  }, [deal.id, host.asOfDate, host.knowledgeDate]);

  const isOut = (s: Fund) => excluded.has(s.id) || (!!s.parentId && excluded.has(s.parentId));
  const profiles = useMemo(
    () => new Map(sleeves.map((s) => [s.id, profileFor(s, deal, data.funds, data.commitments, trees, asOf, isOut(s))])),
    // isOut reads excluded
    [sleeves, deal, data, trees, asOf, excluded],
  );

  // Capacity is asked of the engine only for sleeves whose mandate wants the deal.
  useEffect(() => {
    let cancelled = false;
    setCaps(null);
    setChecks(null);
    const wanted = sleeves.filter((s) => s.eligible && profileFor(s, deal, data.funds, data.commitments, trees, asOf, false).eligible);
    Promise.all(wanted.map(async (s) => [s.id, await capacityFor(host, s.id, securityId, deal.close)] as const)).then((rows) => {
      if (!cancelled) setCaps(Object.fromEntries(rows));
    });
    return () => { cancelled = true; };
    // A new deal, new dates or a re-run reload capacity; the host is stable.
  }, [deal.id, host.asOfDate, host.knowledgeDate, run]);

  const facts: SleeveFacts[] = useMemo(() => sleeves.map((s) => {
    const plan = deal.plans.filter((p) => p.fundId === s.id && !isClosedPlan(p.status)).at(-1) || null;
    const attest: Attestations = {
      contractual: plan?.contractual ?? null, esg: plan?.esg ?? null, strategyReview: plan?.strategyReview ?? null,
      ...(attLocal[s.id] || {}),
    };
    const mine: Commitment[] = commitmentsOf(s, data.funds, data.commitments);
    const headroom = targetHeadroom(s, deal, mine, trees);
    const quote = caps?.[s.id];
    const result = standingOf({ allocationEligible: s.eligible, profile: profiles.get(s.id)!, quote, headroom, attest });
    return { fund: s, plan, committed: !!plan && isTradePlan(plan.status), holding: holdingFor(data.holdings, s.id, deal.securityId), attest, quote, headroom, result };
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

  // The drawer's story, for the assistant.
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
          allocation: r.total,
          plan: f.plan ? PLAN_LABEL[f.plan.status || PLAN.draft] || f.plan.status : null,
        };
      }),
    });
  }, [allocation, counts, awaitingCount]);
  useEffect(() => () => onSummary(null), []);

  const rows = allocation.rows.filter((r) => filter === 'all' || factOf(r.fund.id).result.standing === filter);
  const byClient = data.funds.filter((f) => f.kind === 'client')
    .map((c) => ({ client: c, parent: allocation.parents.find((p) => p.id === c.id), rows: rows.filter((r) => r.fund.parentId === c.id) }))
    .filter((g) => g.rows.length);
  const toggleExclude = (id: string) => setExcluded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const anyTyped = Object.values(overrides).some((o) => Object.keys(o).length > 0);
  const unallocated = allocation.unallocated.reduce((s, v) => s + v, 0);
  // Staging writes proposals only: committed sleeves are trades already.
  const toStage = allocation.rows.filter((r) => { const f = factOf(r.fund.id); return !f.committed && (Math.abs(r.total) > 0.5 || !!f.plan); });

  const planValues = (total: number, ratio: number): Record<string, string> => ({
    [ATTR.planAmount]: String(Math.round(total)),
    [ATTR.planRatio]: String(Math.round(ratio * 10000) / 100),
  });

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
    if (!value) return;
    const r = allocation.rows.find((x) => x.fund.id === fund.id);
    setBusy('Making a draft funding plan for the attestation…');
    const made = await createPlan(host, deal, fund, { ...planValues(r?.total || 0, r?.ratio || 0), [def.plan]: value });
    setBusy(null);
    if (made.error) { setMessage(`Not saved: ${made.error}`); return; }
    await onReload();
  };

  const check = async () => {
    setBusy('Checking each sleeve against its rules…');
    const out: Record<string, { approved: boolean; lines: ProformaLine[]; error: string | null }> = {};
    await Promise.all(allocation.rows.filter((r) => r.total > 0.5).map(async (r) => { out[r.fund.id] = await proformaFor(host, r.fund.id, securityId, Math.round(r.total), deal.close); }));
    setChecks(out);
    setBusy(null);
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
        const res = await createPlan(host, deal, r.fund, values);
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
  const act = async (label: string, run: () => Promise<string | null>, done: string) => {
    setBusy(`${label}…`);
    setMessage(null);
    const failed = await run();
    setBusy(null);
    setMessage(failed ? `${label} did not finish: ${failed}` : done);
    await onReload();
  };
  const planActions = (f: SleeveFacts, total: number) => {
    const p = f.plan;
    if (!p || !canEdit || busy) return null;
    const label = `${f.fund.name}, ${deal.name}`;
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
  const m2 = (v: number) => (v / M).toFixed(2);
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
      { label: 'Compliance engine capacity', sub: f.quote?.bindingRule || undefined, value: !f.quote ? 'Not asked' : f.quote.capacity != null ? fmtUsd(f.quote.capacity) || '$0' : 'No rule caps it' },
      { label: 'Headroom under a target maximum', sub: f.headroom?.basis, value: f.headroom ? fmtUsd(f.headroom.cap) || '$0' : 'No maximum typed' },
      ...ATTEST.map((a) => ({ label: a.label, value: f.attest[a.key] || 'Not taken', bind: f.plan ? attestBind.plan(f.plan, a.key) : undefined })),
    ],
  });
  const tile = (key: Standing | 'all', label: string, n: number) => (
    <button key={key} className={`x-stile${filter === key ? ' on' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(filter === key && key !== 'all' ? 'all' : key)}>
      <span>{label}</span>
      <Derived name={`${label} sleeves`} how={() => ({ title: `${deal.name}: ${label.toLowerCase()}`, value: String(n), formula: 'Each sleeve’s standing for this deal, counted.', rows: facts.filter((f) => key === 'all' || f.result.standing === key).slice(0, 14).map((f) => ({ label: f.fund.name, value: STANDING[f.result.standing].label })) })}><b>{n}</b></Derived>
    </button>
  );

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
            <h2>Allocation</h2>
            <p className="da-note">The pacing allocation: each tranche goes to clients, then to their sleeves, by each sleeve’s annual pace (what is left of its profile allocation over the years left in its investment period), capped at its capacity. Out-of-mandate and constrained sleeves take nothing. Type an amount to keep it; exclude to leave a client or sleeve out. Amounts in $M.</p>
          </div>
        </div>
        {message && <div className="xp-empty" role="status">{message}</div>}
        {caps && Object.values(caps).some((q) => q.error) && (
          <ErrorPanel message={`The compliance engine could not size every sleeve, so those caps use target maximums only. ${[...new Set(Object.values(caps).map((q) => q.error).filter(Boolean))].join('; ')}`} />
        )}
        <div className="da-toolbar">
          {!caps && <span className="da-note">Asking the compliance engine for each sleeve&apos;s capacity…</span>}
          {busy && <span className="da-note">{busy}</span>}
          <span style={{ marginLeft: 'auto' }}>
            <button className="btn btn-sm" disabled={!caps || !!busy} title="Read capacity again and run the same allocation, keeping every amount you typed and every exclusion" onClick={() => { setRun((n) => n + 1); setMessage('Allocation re-run. Amounts you typed and exclusions were kept.'); }}>Re-run</button>{' '}
            <button className="btn btn-sm" disabled={!anyTyped && !excluded.size} onClick={() => { setOverrides({}); setExcluded(new Set()); setMessage('Every typed amount and exclusion was removed.'); }}>Clear</button>{' '}
            <button className="btn btn-sm" disabled={!caps || !!busy} onClick={check}>Pre-trade check</button>{' '}
            <button className="btn btn-sm btn-primary" disabled={!editable || !caps || !!busy || !toStage.length} title="Write each sleeve’s allocation to its draft funding plan. Nothing is booked." onClick={stage}>Stage funding plans</button>
          </span>
        </div>
        <div className="da-gridwrap x-gridwrap">
          <table className="da-grid x-alloc">
            <thead>
              <tr>
                <th>Portfolio</th>
                <th>Standing</th>
                {ATTEST.map((a) => <th key={a.key} title={a.label}>{a.short}</th>)}
                <th className="num" title="Remaining profile allocation ÷ years left in the investment period">Annual pace</th>
                <th className="num" title="Annual pace ÷ the sum of all eligible sleeves">Sharing ratio</th>
                <th>Capacity</th>
                <th className="num" title="What the sleeve holds of this investment now, in $M">Held</th>
                {deal.tranches.map((t) => <th key={t.id} className="num da-tcol">{t.name}<small> {(t.hold / M).toFixed(2)} of {t.size != null ? (t.size / M).toFixed(0) : '—'}</small></th>)}
                <th className="num">Total</th>
                <th>Plan</th>
                {checks && <th>Pre-trade check</th>}
              </tr>
            </thead>
            <tbody>
              {byClient.map(({ client, parent, rows: rs }) => {
                const total = parent?.total ?? rs.reduce((s, r) => s + r.total, 0);
                return (
                  <Fragment key={client.id}>
                    <tr className="par">
                      <td>
                        <b>{client.name}</b>{' '}
                        <button className="btn btn-sm" disabled={!editable} title="Leave this client and all its sleeves out of this deal" onClick={() => toggleExclude(client.id)}>{excluded.has(client.id) ? 'Include' : 'Exclude'}</button>
                      </td>
                      <td colSpan={2 + ATTEST.length - 1} />
                      <td className="num">{added(`${client.name} annual pace`, m2(rs.reduce((s, r) => s + r.profile.annual, 0)), 'Its sleeves’ annual pace added up, in $M.', rs.map((r) => ({ label: r.fund.name, value: m2(r.profile.annual) })))}</td>
                      <td className="num"><b>{added(`${client.name} sharing ratio`, fmtPct(rs.reduce((s, r) => s + r.ratio, 0) * 100) || '0%', 'Its sleeves’ sharing ratios added up.', rs.map((r) => ({ label: r.fund.name, value: fmtPct(r.ratio * 100) || '0%' })))}</b></td>
                      <td />
                      <td />
                      {deal.tranches.map((t, ti) => {
                        const amount = parent?.alloc[ti] ?? 0;
                        const open = !!parent && parent.ratio > 0;
                        return (
                          <td key={t.id} className="num act">
                            <Derived name={`${client.name} ${t.name} allocation`} how={() => ({ title: `${client.name}: ${t.name}`, value: fmtUsd(amount) || '$0', formula: parent?.overridden[ti] ? 'The amount you typed for this client, split across its sleeves by annual pace and capped at their capacity.' : 'The tranche hold, less any amount typed for a client, shared across clients by their eligible sleeves’ annual pace and capped at those sleeves’ capacity.', rows: [{ label: 'Tranche hold', value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) }, { label: 'Client sharing ratio', value: fmtPct((parent?.ratio || 0) * 100) || '0%' }, ...rs.map((r) => ({ label: r.fund.name, sub: r.overridden[ti] ? 'Typed' : undefined, value: fmtUsd(r.alloc[ti] || 0) || '$0' }))] })}>
                              <input
                                defaultValue={open ? (amount / M).toFixed(2) : ''}
                                key={`${client.id}-${ti}-${Math.round(amount)}`}
                                aria-label={`${client.name} ${t.name} allocation in $M`}
                                disabled={!editable || !open}
                                onBlur={(e) => {
                                  const raw = e.target.value.trim();
                                  if (raw === '') setOverride(client.id, ti, '');
                                  else if (raw !== (amount / M).toFixed(2)) setOverride(client.id, ti, raw);
                                }}
                              />
                            </Derived>
                            <small className={parent?.overridden[ti] || parent?.imbalance[ti] ? 'fs-warn' : undefined}>{parent?.imbalance[ti] ? 'Sleeves do not add up' : parent?.overridden[ti] ? 'Adjusted' : parent?.cappedAt[ti] ? 'Capped' : excluded.has(client.id) ? 'Excluded' : t.hold ? `${fmtPct((amount / t.hold) * 100)} of tranche` : ''}</small>
                          </td>
                        );
                      })}
                      <td className="num"><b>{added(`${client.name} total allocation`, m2(total), 'What its sleeves take across every tranche, added up, in $M.', rs.map((r) => ({ label: r.fund.name, value: m2(r.total) })))}</b></td>
                      <td />
                      {checks && <td />}
                    </tr>
                    {rs.map((r) => {
                      const p = r.profile;
                      const f = factOf(r.fund.id);
                      const chk = checks?.[r.fund.id];
                      const worse = chk?.lines.filter((l) => !l.approved) || [];
                      const st = f.result.standing;
                      const takes = st !== 'out' && p.targeted;
                      return (
                        <tr key={r.fund.id} className={`sub x-st-${st}`}>
                          <td>
                            <b>{r.fund.name}</b>
                            <small> {p.strategyKey ? p.strategyKey.split('/').map((c) => data.taxonomy.labels[c] || c).join(' › ') : ''}</small>{' '}
                            <button className="btn btn-sm" disabled={!editable || (!!r.fund.parentId && excluded.has(r.fund.parentId))} title="Leave this sleeve out of this deal" onClick={() => toggleExclude(r.fund.id)}>{excluded.has(r.fund.id) ? 'Include' : 'Exclude'}</button>
                          </td>
                          <td className="x-stcell">
                            <Derived name={`${r.fund.name} standing`} how={() => standingHow(f)}><span className={`da-st ${STANDING[st].tone}`}>{STANDING[st].label}</span></Derived>
                            {f.result.reasons[0] && <small>{f.result.reasons.join(' · ')}</small>}
                            {st === 'eligible' && f.result.awaiting.length > 0 && <small className="fs-warn">Awaiting {f.result.awaiting.length} attestation{f.result.awaiting.length === 1 ? '' : 's'}</small>}
                          </td>
                          {ATTEST.map((a) => (
                            <td key={a.key}>
                              {/* A sleeve out of mandate is not asked to attest, unless it already has a plan. */}
                              {st === 'out' && !f.plan
                                ? <span className="x-nil">·</span>
                                : <AttestSelect k={a.key} value={f.attest[a.key]} bind={f.plan ? attestBind.plan(f.plan, a.key) : null} editable={editable && !busy} label={`${r.fund.name}, ${deal.name}`} onChange={(v) => void saveAttest(r.fund, a.key, v)} />}
                            </td>
                          ))}
                          <td className="num"><Derived name={`${r.fund.name} annual pace`} how={() => ({ title: `${r.fund.name}: annual pace`, value: fmtUsd(p.annual) || '$0', formula: 'The sleeve’s program × its strategy target share for this deal’s profile (× its region share when set), less what is already deployed in that profile, divided by the years left in its investment period at your As Of date.', rows: [{ label: 'Program size', value: fmtUsd(p.programUsd) || '—', bind: fundBind.program(r.fund) }, { label: 'Strategy target share', value: fmtPct(p.strategyPct * 100) || '0%', bind: (p.strategyKey ? shownTargetBind(r.fund, 'strategy', p.strategyKey, 'pct') : null) ?? undefined }, ...(p.regionPct != null ? [{ label: `Region share (${p.regionSource === 'client' ? 'from the client' : 'sleeve'})`, value: fmtPct(p.regionPct * 100) }] : []), { label: 'Profile allocation', value: fmtUsd(p.allocUsd) || '$0' }, { label: 'Already deployed in this profile', value: fmtUsd(p.deployed) || '$0' }, { label: 'Years left', value: p.years.toFixed(2) }, { label: 'Investment period end', value: fmtDate(p.end), bind: fundBind.end(r.fund) }] })}>{(p.annual / M).toFixed(2)}</Derived></td>
                          <td className="num"><Derived name={`${r.fund.name} sharing ratio`} how={() => ({ title: `${r.fund.name}: sharing ratio`, value: fmtPct(r.ratio * 100) || '0%', formula: 'This sleeve’s annual pace as a share of the annual pace of every eligible sleeve for this deal.', rows: allocation.rows.filter((x) => x.ratio > 0).map((x) => ({ label: x.fund.name, value: `${fmtUsd(x.profile.annual) || '$0'} · ${fmtPct(x.ratio * 100) || '0%'}` })) })}><span className="da-share"><i style={{ width: `${(r.ratio * 100).toFixed(1)}%` }} /></span><b>{fmtPct(r.ratio * 100) || '0%'}</b></Derived></td>
                          <td>
                            {!takes ? <span className="x-nil">·</span>
                              : !caps ? <span className="da-note">…</span>
                                : r.capacity === Infinity ? <span className="da-note">No rule caps it</span>
                                  : <Derived name={`${r.fund.name} capacity`} how={() => standingHow(f)}><b>{(r.capacity / M).toFixed(2)}</b><small> {r.binding || ''}</small></Derived>}
                          </td>
                          <td className="num">{f.holding ? <Bound {...commitmentBind.amount(f.holding)} value={fmtUsd(f.holding.amount)}>{(f.holding.amount / M).toFixed(2)}</Bound> : <span className="x-nil">·</span>}</td>
                          {deal.tranches.map((t, ti) => (
                            <td key={t.id} className="num act">
                              <Derived name={`${r.fund.name} ${t.name} allocation`} how={() => ({ title: `${r.fund.name}: ${t.name}`, value: fmtUsd(r.alloc[ti] || 0) || '$0', formula: 'Its client’s amount of the tranche, split across the client’s sleeves by annual pace and capped at this sleeve’s capacity. A figure you type is kept as typed and marked Adjusted. Nothing is saved until the plans are staged.', rows: [{ label: 'Tranche hold', value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) }, { label: 'Sharing ratio', value: fmtPct(r.ratio * 100) || '0%' }, { label: 'By ratio', value: fmtUsd(r.proRata[ti] || 0) || '$0' }, { label: 'Allocated', value: fmtUsd(r.alloc[ti] || 0) || '$0' }] })}>
                                <input
                                  defaultValue={r.alloc[ti] != null ? ((r.alloc[ti] || 0) / M).toFixed(2) : ''}
                                  key={`${r.fund.id}-${ti}-${Math.round(r.alloc[ti] || 0)}`}
                                  aria-label={`${r.fund.name} ${t.name} allocation in $M`}
                                  disabled={!editable || f.committed || (r.ratio <= 0 && !f.holding)}
                                  onBlur={(e) => {
                                    const raw = e.target.value.trim();
                                    if (raw === '') setOverride(r.fund.id, ti, '');
                                    else if (raw !== ((r.alloc[ti] || 0) / M).toFixed(2)) setOverride(r.fund.id, ti, raw);
                                  }}
                                />
                              </Derived>
                              <small className={r.overridden[ti] && !f.committed ? 'fs-warn' : undefined}>{f.committed ? 'Committed' : r.overridden[ti] ? ((r.alloc[ti] || 0) < 0 ? 'Sale' : 'Adjusted') : r.cappedAt[ti] ? 'Capped' : ''}</small>
                            </td>
                          ))}
                          <td className="num"><Derived name={`${r.fund.name} total allocation`} how={() => ({ title: `${r.fund.name}: total allocation`, value: fmtUsd(r.total) || '$0', formula: 'Each tranche allocated to clients, then to their sleeves, by annual pace and capped at capacity, with any amount you typed kept as typed.', rows: deal.tranches.map((t, ti) => ({ label: t.name, sub: r.overridden[ti] ? 'Typed' : undefined, value: fmtUsd(r.alloc[ti] || 0) || '$0' })) })}><b>{(r.total / M).toFixed(2)}</b></Derived>{r.overCap && <small className="fs-warn"> Over capacity</small>}</td>
                          <td className="x-nw">
                            {f.plan
                              ? <>
                                <Bound {...planBind.status(f.plan)} value={f.plan.status || PLAN.draft}><span className={`da-st ${isTradePlan(f.plan.status) ? 'ok' : f.plan.status === PLAN.approved ? 'pend' : 'near'}`}>{PLAN_LABEL[f.plan.status || PLAN.draft] || f.plan.status}</span></Bound>
                                {f.plan.amount != null && <small> <BoundIf bind={planBind.amount(f.plan)} value={fmtUsd(f.plan.amount)}>{fmtUsd(f.plan.amount) || '$0'}</BoundIf>{f.plan.direction ? ` · ${f.plan.direction}` : ''}</small>}
                                {planActions(f, r.total)}
                              </>
                              : <span className="x-nil">·</span>}
                          </td>
                          {checks && (
                            <td>
                              {!chk ? <span className="x-nil">·</span>
                                : chk.error ? <span className="da-st na" title={chk.error}>Not scored</span>
                                  : chk.approved ? <span className="da-st ok">Passes</span>
                                    : <span className="da-st breach" title={worse.map((l) => `${l.ruleName}${l.groupByValue ? ` (${l.groupByValue})` : ''}: ${l.verdict}`).join('\n')}>{worse.length} rule{worse.length === 1 ? '' : 's'} worse</span>}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
              {!byClient.length && <tr><td colSpan={8 + ATTEST.length + deal.tranches.length + (checks ? 1 : 0)}><span className="da-note">No sleeve has this standing.</span></td></tr>}
            </tbody>
            <tfoot>
              <tr><td colSpan={6 + ATTEST.length}>Allocated</td>{deal.tranches.map((t, ti) => <td key={t.id} className="num">{added(`${t.name} allocated`, m2(t.hold - allocation.unallocated[ti]), 'What every sleeve takes of this tranche, added up, in $M.', allocation.rows.filter((r) => (r.alloc[ti] || 0) > 0).map((r) => ({ label: r.fund.name, value: m2(r.alloc[ti] || 0) })))}</td>)}<td className="num">{added('Total allocated', m2(allocation.allocated), 'Every sleeve’s allocation across every tranche, added up, in $M.', allocation.rows.filter((r) => r.total > 0).map((r) => ({ label: r.fund.name, value: m2(r.total) })))}</td><td />{checks && <td />}</tr>
              <tr><td colSpan={6 + ATTEST.length}>Target hold</td>{deal.tranches.map((t) => <td key={t.id} className="num"><Bound {...trancheBind(t)} value={fmtUsd(t.hold)}>{(t.hold / M).toFixed(2)}</Bound></td>)}<td className="num">{added('Total target hold', m2(allocation.hold), 'The hold on each tranche, added up, in $M.', deal.tranches.map((t) => ({ label: t.name, value: m2(t.hold) })))}</td><td />{checks && <td />}</tr>
              <tr><td colSpan={6 + ATTEST.length}>Unallocated</td>{allocation.unallocated.map((u, ti) => <td key={ti} className="num">{added(`${deal.tranches[ti]?.name || 'Tranche'} unallocated`, m2(u), 'The tranche’s hold less what the sleeves take of it, in $M.', [{ label: 'Hold', value: m2(deal.tranches[ti]?.hold || 0) }, { label: 'Allocated', value: m2((deal.tranches[ti]?.hold || 0) - u) }])}</td>)}<td className="num">{added('Total unallocated', m2(unallocated), 'Target hold less everything allocated, in $M.', [{ label: 'Target hold', value: m2(allocation.hold) }, { label: 'Allocated', value: m2(allocation.allocated) }])}</td><td />{checks && <td />}</tr>
            </tfoot>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------- agreements: the LPA or co-invest agreement behind the deal ----------

function Agreements({ deal, data, editable }: { deal: Deal; data: OcioData; editable: boolean }) {
  const host = useSurfaceHost();
  const plans = deal.plans;
  const ids = useMemo(() => [deal.id, ...plans.map((p) => p.id)], [deal.id, plans]);
  const [byEntity, setByEntity] = useState<Record<string, Agreement[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [docs, setDocs] = useState<Agreement[] | null>(null);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState(deal.id);
  const [busy, setBusy] = useState(false);
  const key = ids.join(',');

  const reload = async () => {
    const r = await loadAgreements(host, ids);
    setByEntity(r.byEntity);
    setError(r.error);
  };
  useEffect(() => { setByEntity(null); void reload(); }, [key]);
  useEffect(() => {
    if (!picking || docs) return;
    void loadDocuments(host).then((r) => { setDocs(r.list); if (r.error) setError(r.error); });
  }, [picking]);

  const link = async (doc: Agreement, entityId: string, linked: boolean) => {
    setBusy(true);
    const r = await setAgreementLink(host, doc, entityId, linked);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    if (r.doc && docs) setDocs(docs.map((d) => (d.id === r.doc!.id ? r.doc! : d)));
    setPicking(false);
    await reload();
  };

  const dealDocs = byEntity?.[deal.id] || [];
  const nameOf = (fundId: string) => data.funds.find((f) => f.id === fundId)?.name || 'Sleeve';
  const q = query.trim().toLowerCase();
  const pickable = (docs || []).filter((d) => !d.entities.some((e) => e.entityId === target) && (!q || `${d.title} ${d.typeName} ${d.fileName}`.toLowerCase().includes(q))).slice(0, 12);
  const docLink = (d: Agreement) => <a href={host.href(`/documents/${d.id}`)}>{d.title}</a>;

  return (
    <section className="x-dsec">
      <div className="da-sechead">
        <div>
          <h2>Agreements</h2>
          <p className="da-note">The fund agreement (LPA) or co-invest agreement every mandate signs is linked to the deal and applies to each sleeve’s plan. A side letter for one sleeve is linked to that sleeve’s plan.</p>
        </div>
        <div className="cr-tools">
          <button className="btn btn-sm" disabled={!editable} onClick={() => { setPicking((v) => !v); setTarget(deal.id); }}>{picking ? 'Cancel' : 'Link a document'}</button>
        </div>
      </div>
      {error && <ErrorPanel message={error} />}
      {picking && (
        <div className="x-picker">
          <div className="da-toolbar">
            <label>Link to <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value={deal.id}>The deal: applies to every sleeve</option>
              {plans.map((p) => <option key={p.id} value={p.id}>{nameOf(p.fundId)}’s plan only</option>)}
            </select></label>
            <input className="pipe-search" type="search" placeholder="Search documents by title or type" aria-label="Search documents" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {!docs ? <p className="da-note">Loading documents…</p> : !pickable.length ? <p className="da-note">No document matches. Upload it on the Documents page first, then link it here.</p> : (
            <table className="da-grid fit">
              <thead><tr><th>Document</th><th>Type</th><th>Dated</th><th /></tr></thead>
              <tbody>
                {pickable.map((d) => (
                  <tr key={d.id}>
                    <td>{d.title}<small> {d.fileName}</small></td>
                    <td>{d.typeName}</td>
                    <td>{d.documentDate ? fmtDate(parseDay(d.documentDate)!) : ''}</td>
                    <td><button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void link(d, target, true)}>Link</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {!byEntity ? <p className="da-note">Loading agreements…</p> : (
        <table className="da-grid fit x-agree">
          <thead><tr><th>Applies to</th><th>Agreement</th><th>Type</th><th /></tr></thead>
          <tbody>
            {!dealDocs.length && <tr><td>The deal</td><td colSpan={3}><span className="da-note">No agreement linked yet.</span></td></tr>}
            {dealDocs.map((d) => (
              <tr key={d.id}>
                <td>The deal · every sleeve</td>
                <td>{docLink(d)}</td>
                <td>{d.typeName}</td>
                <td><button className="btn btn-sm" disabled={!editable || busy} onClick={() => void link(d, deal.id, false)}>Unlink</button></td>
              </tr>
            ))}
            {plans.flatMap((p) => (byEntity[p.id] || []).map((d) => (
              <tr key={`${p.id}-${d.id}`}>
                <td>{nameOf(p.fundId)} only</td>
                <td>{docLink(d)}</td>
                <td>{d.typeName}</td>
                <td><button className="btn btn-sm" disabled={!editable || busy} onClick={() => void link(d, p.id, false)}>Unlink</button></td>
              </tr>
            )))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ---------- the drawer ----------

function DealDrawer({ view, data, trees, asOf, editable, onClose, onReload, onSummary }: {
  view: DealView;
  data: OcioData;
  trees: Trees;
  asOf: Date;
  editable: boolean;
  onClose: () => void;
  onReload: () => Promise<void> | void;
  onSummary: (s: OpenDealSummary | null) => void;
}) {
  const host = useSurfaceHost();
  const deal = view.deal;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const trades = deal.plans.filter((p) => isTradePlan(p.status));
  const pendingCount = deal.plans.filter((p) => isPendingPlan(p.status)).length;
  const cancel = async () => {
    setBusy(true);
    const r = await cancelDeal(host, deal);
    setBusy(false);
    setConfirming(false);
    setNote(r.error ? `The deal was not fully cancelled: ${r.error}` : `${deal.name} cancelled. ${r.withdrawn} pending plan${r.withdrawn === 1 ? '' : 's'} withdrawn.`);
    await onReload();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="x-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="x-drawer" role="dialog" aria-label={`Allocate ${deal.name}`}>
        <header className="x-dhead">
          <div>
            <span className="da-chip">Allocate</span>
            <h2>{deal.name}</h2>
            <div className="x-chips">
              {[deal.tags.cat, deal.tags.ac, deal.tags.st, deal.tags.sub, deal.tags.rg, deal.tags.ty].filter(Boolean).map((c) => <span key={c!} className="da-chip">{data.taxonomy.labels[c!] || c}</span>)}
              {deal.manager && <span className="da-chip" title="Manager">{deal.manager}</span>}
            </div>
          </div>
          <div className="x-dfacts">
            <span>Stage <b><Bound {...dealBind.stage(deal)} value={view.stageLabel}>{view.stageLabel}</Bound></b></span>
            <span>Close <b>{deal.close ? <Bound {...dealBind.close(deal)} value={deal.close}>{fmtDate(parseDay(deal.close)!)}</Bound> : '—'}</b></span>
            <span>Deal size <b>{deal.size != null ? <Bound {...dealBind.size(deal)} value={fmtUsd(deal.size)}>{fmtUsd(deal.size)}</Bound> : '—'}</b></span>
            <span>Our hold <b><Derived name={`${deal.name} our hold`} how={() => ({ title: `${deal.name}: our hold`, value: fmtUsd(view.hold), formula: 'The hold amount on each of the deal’s tranches, added up.', rows: deal.tranches.map((t) => ({ label: t.name, value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) })) })}>{fmtUsd(view.hold) || '$0'}</Derived></b></span>
          </div>
          <div className="x-dacts">
            {editable && !view.cancelled && <button className="btn btn-sm" disabled={busy} onClick={() => setConfirming(true)}>Cancel deal</button>}
            <a className="btn btn-sm" href={host.href(`/deals/${deal.id}`)}>Open the record</a>
            <button className="btn btn-sm" onClick={onClose} aria-label="Close">Close</button>
          </div>
        </header>
        {confirming && (
          <div className="x-dialog" role="alertdialog" aria-label="Cancel the deal">
            <h2>Cancel {deal.name}?</h2>
            <p className="da-note">
              Its stage becomes Cancelled and {pendingCount} pending plan{pendingCount === 1 ? ' is' : 's are'} withdrawn. Nothing is deleted.
              {trades.length > 0 && ` ${trades.length} sleeve${trades.length === 1 ? ' has' : 's have'} already traded: cancel each trade below if the books have not taken it; a booked trade needs a sale to reverse it.`}
            </p>
            <div className="x-formacts">
              <button className="btn btn-sm" disabled={busy} onClick={() => setConfirming(false)}>Keep the deal</button>
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void cancel()}>{busy ? 'Cancelling…' : 'Cancel the deal'}</button>
            </div>
          </div>
        )}
        {note && <div className="xp-empty" role="status">{note}</div>}
        {view.cancelled && <div className="xp-empty" role="status">This deal is cancelled. Its plans are kept for the record.{trades.some((p) => p.status === PLAN.traded) ? ' A trade not yet booked can still be cancelled below.' : ''}</div>}
        {deal.tranches.length === 0
          ? <ErrorPanel message="This deal has no tranche to allocate." />
          : <AllocationGrid key={deal.id} deal={deal} data={data} trees={trees} asOf={asOf} editable={editable} onReload={onReload} onSummary={onSummary} />}
        <Agreements deal={deal} data={data} editable={editable} />
      </aside>
    </>
  );
}

// ---------- the pipeline ----------

export function PipelineView({ data, trees, asOf, editable, selected, onSelect, onReload, onSummary }: {
  data: OcioData;
  trees: Trees;
  asOf: Date;
  editable: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onReload: () => Promise<void> | void;
  onSummary: (s: OpenDealSummary | null) => void;
}) {
  const [cat, setCat] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const host = useSurfaceHost();
  const every = dealViews(data, asOf);
  // A cancelled deal is kept for the record, out of the way unless asked for.
  const cancelledCount = every.filter((v) => v.cancelled).length;
  const views = every.filter((v) => showCancelled || !v.cancelled || v.deal.id === selected);
  if (!views.length) return <Empty>No pipeline deals are classified for OCIO yet.</Empty>;
  const cats = trees.roots.strategy.children.filter((c) => views.some((v) => v.deal.tags.cat === c.code));
  const stages = (data.stages.length ? data.stages : [...new Set(views.map((v) => v.deal.stage || ''))].map((c) => ({ code: c, label: c })))
    .filter((s) => showCancelled || s.code !== DEAL_CANCELLED);
  const q = query.trim().toLowerCase();
  // The search and the attention filter narrow the matrix too; a cell narrows only the list.
  const searched = views.filter((v) => (!q || [v.deal.name, v.deal.manager, v.deal.sector].some((s) => (s || '').toLowerCase().includes(q))) && (!attentionOnly || v.needsAttention));
  const shown = searched.filter((v) => (!cat || v.deal.tags.cat === cat) && (!stage || v.deal.stage === stage));
  const open = views.filter((v) => v.deal.stage !== 'CLOSED' && !v.cancelled);
  const attention = open.filter((v) => v.needsAttention);
  const maxCount = Math.max(1, ...cats.flatMap((c) => stages.map((s) => searched.filter((v) => v.deal.tags.cat === c.code && v.deal.stage === s.code).length)));
  const openView = every.find((v) => v.deal.id === selected) || null;
  const sum = (list: DealView[]) => list.reduce((a, v) => a + v.hold, 0);
  const holdHow = (title: string, list: DealView[]): Derivation => ({
    title,
    value: `${list.length} deal${list.length === 1 ? '' : 's'} · ${fmtUsd(sum(list)) || '$0'}`,
    formula: 'The pipeline deals here, and the hold on their tranches added up.',
    rows: list.slice(0, 12).map((v) => ({ label: v.deal.name, sub: v.stageLabel, value: fmtUsd(v.hold) || '$0' })),
    more: list.length > 12 ? list.length - 12 : undefined,
  });
  const pick = (c: string | null, s: string | null) => { setCat(c); setStage(s); };
  const fact = (label: string, value: string, how: () => Derivation, big = false) => (
    <div className={`da-fact${big ? ' big' : ''}`}><span>{label}</span><strong><Derived name={label} how={how}>{value}</Derived></strong></div>
  );

  return (
    <main>
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Pipeline</span>
          <h1>Deal pipeline</h1>
          <p>Where every deal sits in its life cycle, across categories. Pick a cell to filter the list, then open a deal to allocate it across mandate sleeves.</p>
        </div>
        <div className="da-facts">
          {fact('Open deals', String(open.length), () => ({ title: 'Open deals', value: String(open.length), formula: 'Pipeline deals classified for these programs that have not closed, at your As Of date.', rows: open.slice(0, 12).map((v) => ({ label: v.deal.name, value: v.stageLabel, bind: dealBind.stage(v.deal) })) }), true)}
          {fact('Deal size', fmtUsd(open.reduce((s, v) => s + (v.deal.size || 0), 0)) || '$0', () => ({ title: 'Deal size', value: fmtUsd(open.reduce((s, v) => s + (v.deal.size || 0), 0)), formula: 'The deal value of every open deal, added up.', rows: open.slice(0, 12).map((v) => ({ label: v.deal.name, value: fmtUsd(v.deal.size) || '—', bind: dealBind.size(v.deal) })), more: open.length > 12 ? open.length - 12 : undefined }))}
          {fact('Our target hold', fmtUsd(sum(open)) || '$0', () => holdHow('Our target hold', open))}
          {fact('Staged', fmtUsd(open.reduce((s, v) => s + v.staged, 0)) || '$0', () => ({ title: 'Staged for review', value: fmtUsd(open.reduce((s, v) => s + v.staged, 0)) || '$0', formula: 'Draft funding plans across the open pipeline, added up. Nothing is booked until a person approves them.', rows: open.filter((v) => v.staged).slice(0, 12).map((v) => ({ label: v.deal.name, value: fmtUsd(v.staged) })) }))}
        </div>
        <div className="da-holdbox">
          <div className="da-holdtop"><span>Need attention</span><b><Derived name="Deals that need attention" how={() => ({ title: 'Deals that need attention', value: String(attention.length), formula: 'Open deals in a live stage (Allocation or Closing) with less than 99% of the hold staged, or a sleeve’s attestation not yet cleared.', rows: attention.slice(0, 12).map((v) => ({ label: v.deal.name, sub: v.stageLabel, value: v.openAttestations ? `${v.openAttestations} open attestation${v.openAttestations === 1 ? '' : 's'}` : `${fmtPct((v.staged / (v.hold || 1)) * 100) || '0%'} staged` })) })}>{attention.length}</Derived></b></div>
          <div className="da-bar"><i style={{ width: `${open.length ? Math.min(100, (attention.length / open.length) * 100) : 0}%` }} /></div>
          <p>{attention.length ? `${attention.length} of ${open.length} open deals need a look.` : 'No open deal needs attention.'}</p>
        </div>
      </header>

      <div className="pipe-board">
        <table className="pipe-mx" aria-label="Deals by category and stage">
          <thead>
            <tr>
              <th><button type="button" className="hb" aria-pressed={!cat && !stage} onClick={() => pick(null, null)}>Category<span className="sx">Our hold by stage</span></button></th>
              {stages.map((s) => {
                const vs = searched.filter((v) => v.deal.stage === s.code);
                return (
                  <th key={s.code}>
                    <button type="button" className="hb" aria-pressed={!cat && stage === s.code} onClick={() => pick(null, stage === s.code && !cat ? null : s.code)}>
                      {s.label}<span className="sx">{vs.length} deal{vs.length === 1 ? '' : 's'}, {fmtUsd(sum(vs)) || '$0'}</span>
                    </button>
                  </th>
                );
              })}
              <th>All stages</th>
            </tr>
          </thead>
          <tbody>
            {cats.map((c) => {
              const inCat = searched.filter((v) => v.deal.tags.cat === c.code);
              return (
                <tr key={c.code}>
                  <th>
                    <button type="button" className="hb" aria-pressed={cat === c.code && !stage} onClick={() => pick(cat === c.code && !stage ? null : c.code, null)}>
                      {c.name}<span className="sx">{inCat.length} deal{inCat.length === 1 ? '' : 's'}, {fmtUsd(inCat.reduce((a, v) => a + (v.deal.size || 0), 0)) || '$0'} deal size</span>
                    </button>
                  </th>
                  {stages.map((s) => {
                    const vs = inCat.filter((v) => v.deal.stage === s.code);
                    const attn = vs.filter((v) => v.needsAttention);
                    const pressed = cat === c.code && stage === s.code;
                    return (
                      <td key={s.code}>
                        <button type="button" className={`cb${vs.length ? '' : ' zero'}`} style={{ ['--t' as string]: vs.length / maxCount }} aria-pressed={pressed} title={`Filter the list to ${c.name} · ${s.label}`} onClick={() => (pressed ? pick(null, null) : pick(c.code, s.code))}>
                          <Derived name={`${c.name} ${s.label} deals`} how={() => holdHow(`${c.name} · ${s.label}`, vs)}><span className="n">{vs.length}</span></Derived>
                          {vs.length ? <Derived name={`${c.name} ${s.label} hold`} how={() => holdHow(`${c.name} · ${s.label}`, vs)}><span className="d">{fmtUsd(sum(vs))}</span></Derived> : <span className="d">none</span>}
                          {attn.length > 0 && <Derived name={`${c.name} ${s.label} deals needing attention`} how={() => holdHow(`${c.name} · ${s.label}: needs attention`, attn)}><span className="at">{attn.length}</span></Derived>}
                        </button>
                      </td>
                    );
                  })}
                  <td className="tc">
                    <button type="button" className="cb" aria-pressed={cat === c.code && !stage} onClick={() => pick(cat === c.code && !stage ? null : c.code, null)}>
                      <Derived name={`${c.name} deals`} how={() => holdHow(`${c.name} · all stages`, inCat)}><span className="n">{inCat.length}</span></Derived>
                      <Derived name={`${c.name} hold`} how={() => holdHow(`${c.name} · all stages`, inCat)}><span className="d">{fmtUsd(sum(inCat)) || '$0'}</span></Derived>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="pipe-tools">
        <div className="l">
          <input className="pipe-search" type="search" placeholder="Search deal, manager or sector" aria-label="Search deals" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="button" className="pipe-chip" aria-pressed={attentionOnly} onClick={() => setAttentionOnly((v) => !v)}>Needs attention</button>
          {cancelledCount > 0 && <button type="button" className="pipe-chip" aria-pressed={showCancelled} onClick={() => setShowCancelled((v) => !v)}>Show cancelled ({cancelledCount})</button>}
          {cat && <button type="button" className="pipe-chip on" onClick={() => setCat(null)}>{cats.find((c) => c.code === cat)?.name || cat} ×</button>}
          {stage && <button type="button" className="pipe-chip on" onClick={() => setStage(null)}>{stages.find((s) => s.code === stage)?.label || stage} ×</button>}
        </div>
      </div>
      <p className="pipe-count">Showing {shown.length} of {views.length} deals. Select a deal to allocate it.</p>
      <div className="da-gridwrap x-gridwrap">
        <table className="da-grid">
          <thead><tr><th>Deal</th><th>Stage</th><th className="num">Deal size</th><th className="num">Our hold</th><th>Staged</th><th>Flags</th><th className="num">Close</th></tr></thead>
          <tbody>
            {shown.map((v) => {
              const idx = stages.findIndex((s) => s.code === v.deal.stage);
              return (
                <tr key={v.deal.id} className={`x-rowlink${selected === v.deal.id ? ' sel' : ''}`} onClick={() => onSelect(v.deal.id)}>
                  <td>
                    <div className="da-name">
                      <span>
                        <b>{v.deal.name}</b> <span className="x-mut">{v.deal.description}</span>
                        <small>{[v.deal.tags.cat, v.deal.tags.st, v.deal.tags.rg].filter(Boolean).map((c) => data.taxonomy.labels[c!] || c).join(' · ')}</small>
                      </span>
                    </div>
                  </td>
                  <td><Bound {...dealBind.stage(v.deal)} value={v.stageLabel}><span className="pipe-stg"><span className="pipe-trk" aria-hidden="true">{stages.map((s, j) => <i key={s.code} className={j <= idx ? 'on' : ''} />)}</span>{v.stageLabel}</span></Bound></td>
                  <td className="num">{v.deal.size != null ? <Bound {...dealBind.size(v.deal)} value={fmtUsd(v.deal.size)}>{fmtUsd(v.deal.size)}</Bound> : '—'}</td>
                  <td className="num"><Derived name={`${v.deal.name} our hold`} how={() => ({ title: `${v.deal.name}: our hold`, value: fmtUsd(v.hold), formula: 'The hold amount on each of the deal’s tranches, added up.', rows: v.deal.tranches.map((t) => ({ label: t.name, value: fmtUsd(t.hold) || '$0', bind: trancheBind(t) })) })}>{fmtUsd(v.hold) || '$0'}</Derived></td>
                  <td className="x-nw">{v.staged ? <Derived name={`${v.deal.name} staged`} how={() => ({ title: `${v.deal.name}: staged for review`, value: fmtUsd(v.staged), formula: 'Draft funding plans for this deal, added up, as a share of our hold.', rows: v.deal.plans.map((p) => ({ label: data.funds.find((f) => f.id === p.fundId)?.name || p.name, sub: p.status || 'DRAFT', value: fmtUsd(p.amount) || '$0', bind: planBind.amount(p) })) })}><span className="pipe-prog"><i style={{ width: `${Math.min(100, (v.staged / (v.hold || 1)) * 100)}%` }} />{fmtPct((v.staged / (v.hold || 1)) * 100)}</span></Derived> : <span className="x-nil">·</span>}</td>
                  <td>
                    {LIVE_STAGES.has(v.deal.stage || '') && v.closeDays != null && v.closeDays <= 21 && v.closeDays >= 0 ? <span className="da-st x-st-info">Closes in {v.closeDays} days</span> : null}
                    {LIVE_STAGES.has(v.deal.stage || '') && !v.staged ? <span className="da-st near">Not allocated</span> : null}
                    {v.openAttestations > 0 && <Derived name={`${v.deal.name} open attestations`} how={() => ({ title: `${v.deal.name}: open attestations`, value: String(v.openAttestations), formula: 'Pending funding plans with an attestation not yet cleared.', rows: v.deal.plans.filter((p) => p.status !== 'FUNDED' && ATTEST.some((a) => !(a.ok as readonly string[]).includes(p[a.key] || ''))).map((p) => ({ label: data.funds.find((f) => f.id === p.fundId)?.name || p.name, value: ATTEST.map((a) => `${a.short}: ${p[a.key] || 'not taken'}`).join(' · ') })) })}><span className="da-st near">{v.openAttestations} attestation{v.openAttestations === 1 ? '' : 's'} open</span></Derived>}
                  </td>
                  <td className="num">{v.deal.close ? <Bound {...dealBind.close(v.deal)} value={v.deal.close}>{fmtDate(parseDay(v.deal.close)!)}</Bound> : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {openView && <DealDrawer key={openView.deal.id} view={openView} data={data} trees={trees} asOf={asOf} editable={editable} onClose={() => onSelect(null)} onReload={onReload} onSummary={onSummary} />}
      {selected && !openView && <p className="da-note">That deal is not in the pipeline at your As Of date. <a href={host.href(`/deals/${selected}`)}>Open its record</a>.</p>}
    </main>
  );
}
