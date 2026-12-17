'use client';

import { useEffect, useRef, useState } from 'react';
import type { MetricChange, Vehicle } from '../lib/data';
import { ATTR } from '../lib/data';
import type { Hypo, HypoCandidate, HypoLeg, HypoTest, HypoTrade, SavedHypo, SplitRow } from '../lib/hypo';
import { countHow } from '../lib/how';
import { fmtBps, fmtDay, fmtMeasure, fmtMeasureChange, fmtNum, fmtPct, fmtUsd } from '../lib/format';
import { fmtPar, parseAmount } from '../lib/hypo-parse';
import { onIssuer, onSecurity, recordPath } from '../lib/binds';
import { BoundOr, Derived, ErrorPanel, RecordLink } from './common';

export interface ChatMessage { id: number; from: 'you' | 'hypo'; text: string }

/** Which hypo is open: a CLO can keep several, each reopened as it was left. */
function HypoBar({ hypos, activeId, save, onSwitch, onNew, onRename, onDelete }: {
  hypos: SavedHypo[]; activeId: string | null; save: { state: string; error: string | null };
  onSwitch: (id: string) => void; onNew: () => void; onRename: (name: string) => void; onDelete: () => void;
}) {
  const active = hypos.find((h) => h.id === activeId) ?? null;
  const [name, setName] = useState(active?.name ?? '');
  useEffect(() => setName(active?.name ?? ''), [active?.id, active?.name]);
  const commit = () => { const n = name.trim(); if (n && n !== (active?.name ?? '')) onRename(n); else setName(active?.name ?? ''); };
  return (
    <div className="x-hypobar">
      <label className="x-hypopick">
        <span>Hypo</span>
        <select value={activeId ?? ''} aria-label="Choose a hypo" onChange={(e) => e.target.value && onSwitch(e.target.value)}>
          {!active && <option value="">New hypo (kept when you add a trade)</option>}
          {hypos.map((h) => <option key={h.id} value={h.id}>{h.name} · {h.trades.length} trade{h.trades.length === 1 ? '' : 's'}</option>)}
        </select>
      </label>
      <Derived name="Hypo name" how={() => countHow(active?.name ?? 'New hypo', `${hypos.length} kept`, 'Each hypo is kept by name for this CLO and reopened as you left it. Names are unique within a CLO. The trades are kept as typed; the pro forma is scored again each time it is opened, at the dates then in force.',
        active ? [{ label: 'Started by', value: active.createdBy || '—' }, { label: 'Started', value: fmtDay(active.createdAt) }, { label: 'Last changed by', value: active.updatedBy || '—' }, { label: 'Last changed', value: fmtDay(active.updatedAt) }] : undefined)}>
        <input className="x-hypoName" value={name} aria-label="Hypo name" placeholder="Name this hypo" size={22} onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </Derived>
      <button className="btn btn-sm" onClick={onNew} title="Start another hypo for this CLO">New hypo</button>
      <button className="btn btn-sm" onClick={onDelete} title="Delete this hypo and its trades">Delete</button>
      <span className={`x-savestate${save.state === 'error' ? ' x-dn' : ''}`} role="status">
        {save.state === 'saving' ? 'Saving…' : save.state === 'saved' ? 'Saved' : save.state === 'error' ? save.error : active ? `Changed ${fmtDay(active.updatedAt)}${active.updatedBy ? ` by ${active.updatedBy}` : ''}` : ''}
      </span>
    </div>
  );
}

const EXAMPLE = '@BrightwaterTLB $5M, @CedarHealthTLA -3M, @NorthgateTLB max';

/** What the user typed, and what came back. Enter sends; Shift+Enter starts a new line. */
function Chat({ messages, onSend, busy }: { messages: ChatMessage[]; onSend: (text: string) => void; busy: boolean }) {
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [messages.length]);
  const send = () => { if (text.trim()) { onSend(text); setText(''); } };
  return (
    <div className="x-chat">
      <div className="x-chatlog" ref={log} role="log" aria-live="polite">
        {messages.length === 0 && (
          <p className="x-note">
            Type trades with an @ and the security’s name. A positive par buys, a negative par sells, and <b>max</b> buys the most the tests allow with the other trades in place. Several at once are fine: <code>{EXAMPLE}</code>
          </p>
        )}
        {messages.map((m) => <div key={m.id} className={`x-msg ${m.from}`}><span>{m.text}</span></div>)}
        {busy && <div className="x-msg hypo"><span className="x-nil">Scoring…</span></div>}
      </div>
      <div className="x-chatbox">
        <textarea
          value={text} rows={2} aria-label="Hypo trades" placeholder={EXAMPLE}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
        />
        <button className="btn btn-sm" disabled={!text.trim()} onClick={send}>Send</button>
      </div>
    </div>
  );
}

const PRICE_FROM: Record<string, string> = { QUOTED: 'the price typed', HELD: 'the CLO’s own price for the holding', OFFER: 'the offer price', DEFAULT: 'no price is recorded, so 100' };

/** The par of one trade: typed in, or Max. */
function ParInput({ t, leg, onSet }: { t: HypoTrade; leg: HypoLeg | undefined; onSet: (par: number | null, max: boolean) => void }) {
  const shown = t.max ? 'max' : t.par == null ? '' : fmtPar(t.par);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const v = text.trim().toLowerCase();
    if (v === 'max') { onSet(null, true); return; }
    const par = parseAmount(v);
    if (par == null) { setText(shown); return; }
    onSet(par, false);
  };
  return (
    <span className="x-parbox">
      <input value={text} aria-label={`Par for ${t.query}`} size={9} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      <button className={`x-chip${t.max ? ' on' : ''}`} title="Buy the most the tests allow, given the other trades" onClick={() => onSet(null, true)}>Max</button>
      {t.max && leg?.par != null && <small className="x-note">{leg.binding ? `held by ${leg.binding}` : 'sized'}</small>}
    </span>
  );
}

function Candidates({ list, onPick }: { list: HypoCandidate[]; onPick: (id: string) => void }) {
  return (
    <span className="x-cands">
      {list.map((c) => <button key={c.securityId} className="x-chip" onClick={() => onPick(c.securityId)} title={c.held ? 'Held by this CLO' : 'Not held'}>{c.issuer ? `${c.issuer} · ` : ''}{c.name}{c.held ? ' (held)' : ''}</button>)}
    </span>
  );
}

function TradeRow({ v, t, leg, onSet, onRemove, onPick }: {
  v: Vehicle; t: HypoTrade; leg: HypoLeg | undefined; onSet: (par: number | null, max: boolean) => void; onRemove: () => void; onPick: (id: string) => void;
}) {
  const name = leg?.name || t.query;
  const side = leg?.side ?? (t.max ? 'BUY' : t.par == null ? null : t.par > 0 ? 'BUY' : 'SELL');
  const out = Boolean(leg?.error);
  return (
    <tr className={out ? 'x-out' : undefined}>
      <td><span className={`x-st ${side === 'SELL' ? 'near' : side === 'BUY' ? 'ok' : 'na'}`}>{side === 'SELL' ? 'Sell' : side === 'BUY' ? 'Buy' : '—'}</span></td>
      <td className="x-name">
        <div className="x-namebox">
          {leg?.securityId ? <RecordLink path={recordPath.security(leg.securityId)}>{name}</RecordLink> : <span>{name}</span>}
          <small>{leg?.issuer || (t.from === 'idea' ? 'From an idea' : leg ? '' : 'Looking up…')}</small>
        </div>
      </td>
      <td><ParInput t={t} leg={leg} onSet={onSet} /></td>
      <td className="num">{leg?.price == null ? <span className="x-nil">—</span> : (
        <Derived name={`${name} price`} how={() => countHow(`${name} · Price`, fmtNum(leg.price, 2), `Used for cash and as the leg’s price in the pro forma: ${PRICE_FROM[leg.priceSource || 'DEFAULT']}. Type “at 99.5” after an amount to set it.`)}>{fmtNum(leg.price, 2)}</Derived>
      )}</td>
      <td className="num">{leg?.cash == null ? <span className="x-nil">—</span> : (
        <Derived className={leg.cash < 0 ? 'x-up' : undefined} name={`${name} cash`} how={() => countHow(`${name} · Cash`, fmtUsd(leg.cash), 'Par times price over 100. Positive pays out for a buy; negative comes in from a sale.', [{ label: 'Par', value: fmtUsd(leg.par) }, { label: 'Price', value: fmtNum(leg.price, 2) }])}>{fmtUsd(leg.cash)}</Derived>
      )}</td>
      <td className="num"><Derived name={`${name} held`} how={() => countHow(`${name} · Held now`, fmtUsd(leg?.heldPar ?? 0), 'Funded par of this security in the CLO today, over every position in it.')}>{fmtUsd(leg?.heldPar ?? 0)}</Derived></td>
      <td className="num"><BoundOr bind={leg ? onSecurity({ securityId: leg.securityId, name }, ATTR.spread, 'Spread') : null} value={leg?.fixedRate ? null : leg?.spreadBps} shown={fmtBps(leg?.spreadBps)} /></td>
      <td><BoundOr bind={leg ? onSecurity({ securityId: leg.securityId, name }, ATTR.moodys, 'Moody’s facility rating') : null} value={leg?.ratingMoodys} shown={leg?.ratingMoodys || ''} /></td>
      <td><BoundOr bind={leg ? onIssuer({ issuerId: leg.issuerId, issuer: leg.issuer || '' }, ATTR.industry, 'Moody’s industry') : null} value={leg?.industry} shown={leg?.industry || ''} /></td>
      <td className="x-why">
        {leg?.error ? <span className="x-dn">{leg.error}</span> : leg?.scored ? <span className="x-up">In the pro forma</span> : <span className="x-nil">…</span>}
        {leg && leg.candidates.length > 1 && !leg.securityId && <Candidates list={leg.candidates} onPick={onPick} />}
      </td>
      <td><button className="btn btn-sm" aria-label={`Remove ${name}`} onClick={onRemove}>Remove</button></td>
    </tr>
  );
}

const Change = ({ m }: { m: MetricChange }) => {
  if (m.before == null || m.after == null) return <span className="x-nil">—</span>;
  const raw = m.after - m.before;
  const tone = m.gain == null || Math.abs(m.gain) < 1e-9 ? 'x-mut' : m.gain > 0 ? 'x-up' : 'x-dn';
  return <Derived className={tone} name={`${m.label} change`} how={() => countHow(`${m.label} · Change`, fmtMeasureChange(m.metric, raw), 'The compliance engine’s pro forma: the CLO scored with all the trades together, less the CLO scored as booked. Green is better: lower for a maximum, higher for a minimum.', [
    { label: 'Before', value: fmtMeasure(m.metric, m.before) }, { label: 'After', value: fmtMeasure(m.metric, m.after) },
    { label: m.direction === 'MIN' ? 'Minimum' : 'Maximum', value: fmtMeasure(m.metric, m.limit) },
    { label: 'Gain, share of the cushion', value: m.gainPctOfCushion == null ? '—' : `${fmtNum(m.gainPctOfCushion, 1)}%` },
  ])}>{fmtMeasureChange(m.metric, raw)}</Derived>;
};

const VERDICT: Record<string, { word: string; tone: string }> = {
  NEW_BREACH: { word: 'New breach', tone: 'breach' }, DETERIORATES: { word: 'Worse', tone: 'breach' }, CURED: { word: 'Cured', tone: 'ok' }, IMPROVES: { word: 'Better', tone: 'ok' },
};

function TestRow({ t }: { t: HypoTest }) {
  const vd = VERDICT[t.verdict];
  const name = `${t.ruleName}${t.groupByValue ? ` · ${t.groupByValue}` : ''}`;
  const how = () => countHow(name, fmtNum(t.scenarioValue, 2), 'The compliance engine’s pro forma of the CLO with all the trades together, against the CLO as booked. The same rule, the same limit.', [
    { label: 'Before', value: `${fmtNum(t.baselineValue, 2)} · ${t.baselineStatus ?? '—'}` }, { label: 'After', value: `${fmtNum(t.scenarioValue, 2)} · ${t.scenarioStatus ?? '—'}` },
    { label: t.limitDirection === 'MIN' ? 'Minimum' : 'Maximum', value: fmtNum(t.hardLimitValue, 2) }, { label: 'Verdict', value: t.verdict.toLowerCase().replace(/_/g, ' ') },
  ]);
  return (
    <tr>
      <td className="x-name">{t.ruleName}{t.groupByValue ? <small className="x-sub"> · {t.groupByValue}</small> : null}</td>
      <td className="num"><Derived name={`${name} before`} how={how}>{fmtNum(t.baselineValue, 2)}</Derived></td>
      <td className="num"><Derived className={t.scenarioStatus && t.scenarioStatus !== 'PASS' ? 'x-dn' : undefined} name={`${name} after`} how={how}>{fmtNum(t.scenarioValue, 2)}</Derived></td>
      <td className="num"><Derived name={`${name} limit`} how={how}>{fmtNum(t.hardLimitValue, 2)}</Derived></td>
      <td>{vd ? <Derived name={`${name} verdict`} how={how}><span className={`x-st ${vd.tone}`}>{vd.word}</span></Derived> : <span className="x-nil">{t.scenarioStatus && t.scenarioStatus !== 'PASS' ? 'Still failing' : 'Unchanged'}</span>}</td>
    </tr>
  );
}

function Split({ title, rows, v }: { title: string; rows: SplitRow[]; v: Vehicle }) {
  return (
    <div className="x-frame x-short">
      <table className="da-grid x-table">
        <thead><tr><th className="x-name">{title}</th><th className="num">Before</th><th className="num">After</th><th className="num">Change</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const how = () => countHow(`${v.name} · ${r.label}`, fmtPct(r.afterPct, 1), 'Funded par in this bucket over collateral par, before and after the trades. A buy adds its par; a sale takes it away. Biggest movers are listed.', [
              { label: 'Par before', value: fmtUsd(r.beforePar) }, { label: 'Par after', value: fmtUsd(r.afterPar) }, { label: 'Share before', value: fmtPct(r.beforePct, 1) }, { label: 'Share after', value: fmtPct(r.afterPct, 1) },
            ]);
            return (
              <tr key={r.label}>
                <td className="x-name">{r.label}</td>
                <td className="num"><Derived name={`${r.label} before`} how={how}>{fmtPct(r.beforePct, 1)}</Derived></td>
                <td className="num"><Derived name={`${r.label} after`} how={how}>{fmtPct(r.afterPct, 1)}</Derived></td>
                <td className="num"><Derived className={Math.abs(r.changePts) < 0.05 ? 'x-mut' : undefined} name={`${r.label} change`} how={how}>{r.changePts > 0 ? '+' : ''}{fmtNum(r.changePts, 1)} pts</Derived></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Hypo: trades typed in a chat or promoted from an idea, scored together as one pro forma by the
 * compliance engine. The list of trades and the chat live with the page (index.tsx), so they stay
 * while another tab is open; the figures are the platform's (`cloHypo`).
 */
export function HypoTab({ v, trades, hypo, loading, error, messages, onSend, onSet, onRemove, onPick, onClear, onRetry, hypos, activeId, save, onSwitch, onNew, onRename, onDelete }: {
  hypos: SavedHypo[]; activeId: string | null; save: { state: string; error: string | null };
  onSwitch: (id: string) => void; onNew: () => void; onRename: (name: string) => void; onDelete: () => void;
  v: Vehicle; trades: HypoTrade[]; hypo: Hypo | null; loading: boolean; error: string | null; messages: ChatMessage[];
  onSend: (text: string) => void; onSet: (key: string, par: number | null, max: boolean) => void; onRemove: (key: string) => void; onPick: (key: string, securityId: string) => void;
  onClear: () => void; onRetry: () => void;
}) {
  const legOf = (t: HypoTrade) => hypo?.legs.find((l) => l.key === t.key);
  const sorted = hypo ? [...hypo.tests].sort((a, b) => Number(Boolean(a.groupByValue)) - Number(Boolean(b.groupByValue))) : [];
  return (
    <>
      <div className="x-section x-band">
        <h2>Trades</h2>
        <HypoBar hypos={hypos} activeId={activeId} save={save} onSwitch={onSwitch} onNew={onNew} onRename={onRename} onDelete={onDelete} />
        <p>Type the trades you are weighing. Each is a buy or a sale of one security; all of them are scored together against the CLO as booked on the As Of date. The hypo is kept as you go, and its pro forma is scored again whenever you open it.</p>
        <Chat messages={messages} onSend={onSend} busy={loading} />
        {trades.length > 0 && (
          <div className="x-frame x-short">
            <table className="da-grid x-table">
              <thead>
                <tr><th>Side</th><th className="x-name">Security</th><th>Par</th><th className="num">Price</th><th className="num">Cash</th><th className="num">Held now</th><th className="num">Spread</th><th>Moody’s</th><th>Industry</th><th>Status</th><th><button className="btn btn-sm" onClick={onClear}>Clear all</button></th></tr>
              </thead>
              <tbody>
                {trades.map((t) => <TradeRow key={t.key} v={v} t={t} leg={legOf(t)} onSet={(par, max) => onSet(t.key, par, max)} onRemove={() => onRemove(t.key)} onPick={(id) => onPick(t.key, id)} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {error && !hypo && <ErrorPanel message={`Could not score the trades: ${error}`} onRetry={onRetry} />}

      {hypo?.scored && (
        <>
          <div className="x-section x-band">
            <h2>Pro forma</h2>
            <p>
              <span className={`x-st ${hypo.approved ? 'ok' : 'breach'}`}>{hypo.approved ? 'Approved' : 'Blocked'}</span>{' '}
              {hypo.approved
                ? `The engine finds no test pushed into breach or made worse.${hypo.cures ? ` ${hypo.cures} failing test${hypo.cures === 1 ? ' is' : 's are'} cured.` : ''}`
                : `${hypo.newBreaches ? `${hypo.newBreaches} test${hypo.newBreaches === 1 ? '' : 's'} newly in breach` : ''}${hypo.newBreaches && hypo.worsensFailing ? ' and ' : ''}${hypo.worsensFailing ? `${hypo.worsensFailing} failing test${hypo.worsensFailing === 1 ? '' : 's'} made worse` : ''}.`}
              {loading ? ' Re-scoring…' : ''}
            </p>
            <div className="x-cards">
              {hypo.collateral && (
                <div className="x-card na"><header><b>Collateral par</b></header>
                  <span className="x-big"><Derived name="Collateral par after" how={() => countHow(`${v.name} · Collateral par after`, fmtUsd(hypo.collateral!.parAfter), 'Collateral par as booked, plus the par of each buy and less the par of each sale.', [{ label: 'As booked', value: fmtUsd(hypo.collateral!.parBefore) }, { label: 'Net par traded', value: fmtUsd(hypo.collateral!.parAfter - hypo.collateral!.parBefore) }])}>{fmtUsd(hypo.collateral.parAfter)}</Derived></span>
                  <dl><dt>As booked</dt><dd>{fmtUsd(hypo.collateral.parBefore)}</dd><dt>Holdings</dt><dd><Derived name="Holdings after" how={() => countHow(`${v.name} · Holdings after`, String(hypo.collateral!.countAfter), 'Holdings as booked, plus each security bought that the CLO does not hold, less each one sold out entirely.', [{ label: 'As booked', value: String(hypo.collateral!.countBefore) }])}>{hypo.collateral.countBefore} to {hypo.collateral.countAfter}</Derived></dd></dl></div>
              )}
              {hypo.cash && (
                <div className="x-card na"><header><b>Principal cash</b></header>
                  <span className="x-big"><Derived className={hypo.cash.after < 0 ? 'x-dn' : undefined} name="Principal cash after" how={() => countHow(`${v.name} · Principal cash after`, fmtUsd(hypo.cash!.after), 'Principal collection account balance, less what the buys cost and plus what the sales bring in, each at its price. The engine does not test cash; a negative figure means the buys need more cash than is on hand.', [{ label: 'As booked', value: fmtUsd(hypo.cash!.before) }, { label: 'Net paid out', value: fmtUsd(hypo.cash!.net) }])}>{fmtUsd(hypo.cash.after)}</Derived></span>
                  <dl><dt>As booked</dt><dd>{fmtUsd(hypo.cash.before)}</dd><dt>Net paid out</dt><dd>{fmtUsd(hypo.cash.net)}</dd></dl></div>
              )}
              {hypo.cash && (
                <div className="x-card na"><header><b>Interest, one period</b></header>
                  <span className="x-big"><Derived className={hypo.cash.interestChange < 0 ? 'x-dn' : 'x-up'} name="Interest change" how={() => countHow(`${v.name} · Interest change`, fmtUsd(hypo.cash!.interestChange), 'Each leg’s par times the benchmark plus its spread (or a fixed coupon), for one payment period, added up. A sale takes its interest away.')}>{hypo.cash.interestChange > 0 ? '+' : ''}{fmtUsd(hypo.cash.interestChange)}</Derived></span>
                  <dl><dt>Trades scored</dt><dd>{hypo.legs.filter((l) => l.scored).length}</dd></dl></div>
              )}
            </div>
            <div className="x-frame x-short">
              <table className="da-grid x-table">
                <thead><tr><th className="x-name">Measure</th><th className="num">Before</th><th className="num">After</th><th className="num">Change</th><th className="num">Limit</th></tr></thead>
                <tbody>
                  {hypo.measures.map((m) => (
                    <tr key={`${m.metric}${m.rank ?? ''}`}>
                      <td className="x-name">{m.label}</td>
                      <td className="num"><Derived name={`${m.label} before`} how={() => countHow(`${m.label} · Before`, fmtMeasure(m.metric, m.before), 'The CLO as booked, scored by the compliance engine.')}>{fmtMeasure(m.metric, m.before)}</Derived></td>
                      <td className="num"><Derived name={`${m.label} after`} how={() => countHow(`${m.label} · After`, fmtMeasure(m.metric, m.after), 'The CLO with all the trades together, scored by the compliance engine’s pro forma.')}>{fmtMeasure(m.metric, m.after)}</Derived></td>
                      <td className="num"><Change m={m} /></td>
                      <td className="num"><Derived name={`${m.label} limit`} how={() => countHow(`${m.label} · Limit`, fmtMeasure(m.metric, m.limit), 'The limit in the indenture for this test.')}>{fmtMeasure(m.metric, m.limit)}</Derived></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="x-section x-band">
            <h2>Tests that move or fail</h2>
            <p>Every test the trades push into breach, make worse, cure or improve, and any test still failing, then the ungrouped tests. {hypo.tests.length} of {hypo.testsTotal} scored lines are listed.</p>
            <div className="x-frame">
              <table className="da-grid x-table">
                <thead><tr><th className="x-name">Test</th><th className="num">Before</th><th className="num">After</th><th className="num">Limit</th><th>Result</th></tr></thead>
                <tbody>{sorted.map((t) => <TestRow key={`${t.ruleCode}|${t.groupByValue ?? ''}`} t={t} />)}</tbody>
              </table>
            </div>
          </div>

          <div className="x-section x-band">
            <h2>Book after the trades</h2>
            <p>Share of collateral par before and after, the buckets that move most.</p>
            <div className="x-cols">
              <Split title="Industry" rows={hypo.industry} v={v} />
              <Split title="Moody’s rating" rows={hypo.rating} v={v} />
            </div>
            <p className="x-note">A what-if, not a trade: nothing is booked or saved, and buying goes through the allocation and pre-trade flow. As of {fmtDay(hypo.asOfDate)}.</p>
          </div>
        </>
      )}
      {hypo && !hypo.scored && trades.length > 0 && <p className="x-note">No trade can be scored yet. Fix or remove the ones marked in the list.</p>}
    </>
  );
}
