'use client';

import { useState } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Deal, OcioData } from '../lib/types';
import { fmtDate, fmtPct, fmtUsd, parseDay } from '../lib/format';
import type { Trees } from '../lib/tree';
import { ATTEST, DEAL_CANCELLED, PLAN, isPendingPlan, isTradePlan } from '../lib/data';
import { cancelDeal } from '../lib/trades';
import { dealBind, planBind, trancheBind } from '../lib/binds';
import { Bound, Derived, Empty, ErrorPanel, type Derivation } from './common';
import { DealAllocation } from './DealAllocation';
import { dealViews, LIVE_STAGES, type DealView, type OpenDealSummary } from '../lib/pipeline';

export type { OpenDealSummary };



// ---------- the deal's own page ----------

function DealPage({ view, data, trees, asOf, editable, backHref, onReload, onSummary }: {
  view: DealView;
  data: OcioData;
  trees: Trees;
  asOf: Date;
  editable: boolean;
  /** The pipeline list, as a link: the page's way back. */
  backHref: string;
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
    const r = await cancelDeal(host, deal, data.holdings);
    setBusy(false);
    setConfirming(false);
    const done = `${r.withdrawn} pending plan${r.withdrawn === 1 ? '' : 's'} withdrawn, ${r.cancelled} trade${r.cancelled === 1 ? '' : 's'} cancelled and taken back out of the positions.`;
    const kept = r.kept.length ? ` Kept: ${r.kept.map((k) => `${k.name} (${k.why})`).join('; ')}` : '';
    setNote(r.error ? `The deal was not fully cancelled: ${r.error}` : `${deal.name} cancelled. ${done}${kept}`);
    await onReload();
  };
  return (
    <main className="x-dealpage" aria-label={`Allocate ${deal.name}`}>
      <header className="x-dhead">
        <div>
          <span className="da-chip">Allocate</span>
          <h1>{deal.name}</h1>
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
          <SurfaceLink className="btn btn-sm" href={backHref}>Back to pipeline</SurfaceLink>
        </div>
      </header>
      {confirming && (
        <div className="x-dialog" role="alertdialog" aria-label="Cancel the deal">
          <h2>Cancel {deal.name}?</h2>
          <p className="da-note">
            Its stage becomes Cancelled and {pendingCount} pending plan{pendingCount === 1 ? ' is' : 's are'} withdrawn. Nothing is deleted.
            {trades.length > 0 && ` ${trades.length} trade${trades.length === 1 ? ' is' : 's are'} already made: each the books have not taken is cancelled and its amount taken back out of the sleeve's position. A booked trade is kept; it needs a sale or decrease to reverse it.`}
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
        : <DealAllocation key={deal.id} deal={deal} data={data} trees={trees} asOf={asOf} editable={editable} onReload={onReload} onSummary={onSummary} />}
    </main>
  );
}

// ---------- the pipeline ----------

export function PipelineView({ data, trees, asOf, editable, selected, dealHref, onReload, onSummary }: {
  data: OcioData;
  trees: Trees;
  asOf: Date;
  editable: boolean;
  /** The deal whose page is open (?deal=), or null for the list. */
  selected: string | null;
  /** The URL of a deal's page, or of the list for null. Opening a deal goes there, as a page. */
  dealHref: (id: string | null) => string;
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
  const openView = every.find((v) => v.deal.id === selected) || null;
  // A selected deal opens on its own page, in place of the list.
  if (openView) return <DealPage key={openView.deal.id} view={openView} data={data} trees={trees} asOf={asOf} editable={editable} backHref={dealHref(null)} onReload={onReload} onSummary={onSummary} />;
  const views = every.filter((v) => showCancelled || !v.cancelled);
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
                <tr key={v.deal.id} className="x-rowlink" onClick={() => host.navigate(dealHref(v.deal.id))}>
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
      {selected && !openView && <p className="da-note">That deal is not in the pipeline at your As Of date. <a href={host.href(`/deals/${selected}`)}>Open its record</a>.</p>}
    </main>
  );
}
