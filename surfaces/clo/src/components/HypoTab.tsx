'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import type { MetricChange, Vehicle } from '../lib/data';
import { ATTR } from '../lib/data';
import type { Hypo, HypoCandidate, HypoLeg, HypoTest, HypoTrade, SavedHypo, SplitRow } from '../lib/hypo';
import { countHow } from '../lib/how';
import { fmtBps, fmtDay, fmtMeasure, fmtMeasureChange, fmtNum, fmtPct, fmtUsd } from '../lib/format';
import { activeMention, fmtPar, parseAmount } from '../lib/hypo-parse';
import { inGroup, inIndustry, inRating, positionsIn, type Membership } from '../lib/hypo-drill';
import { sortHypoTests } from '../lib/hypo-view';
import { onIssuer, onSecurity, recordPath } from '../lib/binds';
import { BoundOr, Derived, ErrorPanel, RecordLink } from './common';

export interface ChatMessage { id: number; from: 'you' | 'hypo'; text: string }

/** Which hypo is open: a CLO can keep several, each reopened as it was left. Name it and Save it; New hypo and Delete are beside. */
function HypoBar({ hypos, activeId, hasTrades, save, onSwitch, onNew, onSave, onDelete }: {
  hypos: SavedHypo[]; activeId: string | null; hasTrades: boolean; save: { state: string; error: string | null };
  onSwitch: (id: string) => void; onNew: () => void; onSave: (name: string) => void; onDelete: () => void;
}) {
  const active = hypos.find((h) => h.id === activeId) ?? null;
  const [name, setName] = useState(active?.name ?? '');
  useEffect(() => setName(active?.name ?? ''), [active?.id, active?.name]);
  const dirty = active ? name.trim() !== active.name : name.trim() !== '' || hasTrades;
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
        <input className="x-hypoName" value={name} aria-label="Hypo name" placeholder="Name this hypo" size={22} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onSave(name); }} />
      </Derived>
      <button className="btn btn-sm btn-save" onClick={() => onSave(name)} disabled={!dirty && save.state !== 'error'} title="Keep this hypo under this name, with its trades">Save</button>
      <button className="btn btn-sm" onClick={onNew} title="Start another hypo for this CLO">New hypo</button>
      <button className="btn btn-sm" onClick={onDelete} title="Delete this hypo and its trades">Delete</button>
      <span className={`x-savestate${save.state === 'error' ? ' x-dn' : ''}`} role="status">
        {save.state === 'saving' ? 'Saving…' : save.state === 'saved' ? 'Saved' : save.state === 'error' ? save.error : active ? `Changed ${fmtDay(active.updatedAt)}${active.updatedBy ? ` by ${active.updatedBy}` : ''}` : hasTrades ? 'Not saved to a hypo yet' : ''}
      </span>
    </div>
  );
}

const EXAMPLE = '@Brightwater TLB $5M at 99.5, @Cedar Health TLA -3M, @Northgate TLB max';

/**
 * The line trades are typed in. Type @ and a few letters of a security's or its issuer's name: a drop-down of
 * the securities that fit (the CLO's own first) opens under the line, and picking one writes its name in. Then
 * type the size, and start the next trade with another @, all on the one line. Enter sends the line; the
 * trades are built from it. A name picked from the list is sent with its security, so it cannot be misread.
 */
function Composer({ messages, onSend, onSearch, busy }: {
  messages: ChatMessage[]; busy: boolean;
  onSend: (text: string, picks: Record<string, string>) => void;
  onSearch: (query: string) => Promise<HypoCandidate[]>;
}) {
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [list, setList] = useState<HypoCandidate[]>([]);
  const [searched, setSearched] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const picks = useRef<Record<string, string>>({});
  const box = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const mention = activeMention(text, caret);
  const q = mention && mention.query.replace(/[^A-Za-z0-9]/g, '').length >= 2 ? mention.query : null;
  useEffect(() => {
    if (!q) { setList([]); setSearched(null); return; }
    const mine = ++ticket.current;
    const timer = setTimeout(async () => {
      const r = await onSearch(q);
      if (mine !== ticket.current) return;
      setList(r); setSearched(q); setCursor(0);
    }, 180);
    return () => clearTimeout(timer);
  // onSearch is stable for a CLO; the search follows what is typed.
  }, [q]);
  const pick = (c: HypoCandidate) => {
    if (!mention) return;
    const name = c.name;
    picks.current[name.toLowerCase()] = c.securityId;
    const next = `${text.slice(0, mention.start)}${name} ${text.slice(mention.end)}`;
    setText(next); setList([]); setSearched(null);
    const at = mention.start + name.length + 1;
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(at, at); setCaret(at); });
  };
  const open = Boolean(q) && searched === q;
  const send = () => { if (text.trim()) { onSend(text, picks.current); setText(''); setCaret(0); setList([]); setSearched(null); } };
  const last = messages[messages.length - 1];
  return (
    <div className="x-compose">
      <label htmlFor="x-hypocmd">Add trades. Type <b>@</b> and part of a name, pick the security, then a size and, if you like, a price: <b>@Loan -2M at 99</b>. Several trades fit on one line.</label>
      <div className="x-cmdwrap">
        <input
          id="x-hypocmd" ref={box} value={text} autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded={open && list.length > 0} aria-controls="x-hypolist" aria-autocomplete="list"
          placeholder={EXAMPLE}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
          onKeyUp={(e) => setCaret((e.target as HTMLInputElement).selectionStart ?? text.length)}
          onClick={(e) => setCaret((e.target as HTMLInputElement).selectionStart ?? text.length)}
          onKeyDown={(e) => {
            if (open && list.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % list.length); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c + list.length - 1) % list.length); return; }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(list[cursor] ?? list[0]); return; }
            }
            if (e.key === 'Escape') { setList([]); setSearched(null); return; }
            if (e.key === 'Enter') { e.preventDefault(); send(); }
          }}
        />
        <button className="btn btn-sm" disabled={!text.trim()} onClick={send}>Add</button>
        {open && (
          <ul className="x-suggest" id="x-hypolist" role="listbox" aria-label="Securities that fit">
            {list.length === 0 && <li className="x-nomatch" role="option" aria-selected={false}>No security matches “{q}”.</li>}
            {list.map((c, i) => (
              <li key={c.securityId} role="option" aria-selected={i === cursor} className={i === cursor ? 'on' : undefined} onMouseDown={(e) => { e.preventDefault(); pick(c); }} onMouseEnter={() => setCursor(i)}>
                <span>{c.name}</span>
                <small>{c.issuer}{c.held ? ' · held' : ''}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
      {messages.length === 0 && <p className="x-note">A positive size buys, a negative size sells, and <b>max</b> buys the most the tests allow. A price goes after the size (<b>5M at 99.5</b>, <b>5M @ 99.5</b>) or before it (<b>99.5 5M</b>); with none, the CLO’s own price is used, then the offer, then 100.</p>}
      <div className="x-chatlog" role="log" aria-live="polite">
        {busy && <div className="x-msg hypo"><span className="x-nil">Scoring…</span></div>}
        {last && <div className={`x-msg ${last.from}`}><span>{last.text}</span></div>}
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

function TradeCard({ t, leg, onSet, onRemove, onPick }: {
  t: HypoTrade; leg: HypoLeg | undefined; onSet: (par: number | null, max: boolean) => void; onRemove: () => void; onPick: (id: string) => void;
}) {
  const name = leg?.name || t.query;
  const side = leg?.side ?? (t.max ? 'BUY' : t.par == null ? null : t.par > 0 ? 'BUY' : 'SELL');
  const flip = (to: 'BUY' | 'SELL') => { if (t.par != null && !t.max) onSet(to === 'BUY' ? Math.abs(t.par) : -Math.abs(t.par), false); };
  return (
    <article className={`x-trade${leg?.error ? ' x-out' : ''}`} aria-label={`Trade in ${name}`}>
      <header>
        <div className="x-namebox">
          {leg?.securityId ? <RecordLink path={recordPath.security(leg.securityId)}>{name}</RecordLink> : <b>{name}</b>}
          <small>{leg?.issuer || (t.from === 'idea' ? 'From an idea' : leg ? '' : 'Looking up…')}</small>
        </div>
        <button className="btn btn-sm" aria-label={`Remove ${name}`} onClick={onRemove}>Remove</button>
      </header>
      <div className="x-tradesize">
        <span className="x-seg" role="group" aria-label="Side">
          <button className={side === 'BUY' ? 'on' : undefined} aria-pressed={side === 'BUY'} onClick={() => flip('BUY')}>Buy</button>
          <button className={side === 'SELL' ? 'on' : undefined} aria-pressed={side === 'SELL'} onClick={() => flip('SELL')}>Sell</button>
        </span>
        <ParInput t={t} leg={leg} onSet={onSet} />
        <span className="x-tradestate">{leg?.error ? <span className="x-dn">{leg.error}</span> : leg?.scored ? <span className="x-up">In the pro forma</span> : <span className="x-nil">…</span>}</span>
      </div>
      {leg && (
        <dl className="x-facts">
          <dt>Price</dt><dd>{leg.price == null ? <span className="x-nil">—</span> : <Derived name={`${name} price`} how={() => countHow(`${name} · Price`, fmtNum(leg.price, 2), `Used for cash and as the leg’s price in the pro forma: ${PRICE_FROM[leg.priceSource || 'DEFAULT']}. Type “at 99.5” after an amount to set it.`)}>{fmtNum(leg.price, 2)}</Derived>}</dd>
          <dt>Spread</dt><dd><BoundOr bind={onSecurity({ securityId: leg.securityId, name }, ATTR.spread, 'Spread')} value={leg.fixedRate ? null : leg.spreadBps} shown={fmtBps(leg.spreadBps)} /></dd>
          <dt>Moody’s</dt><dd><BoundOr bind={onSecurity({ securityId: leg.securityId, name }, ATTR.moodys, 'Moody’s facility rating')} value={leg.ratingMoodys} shown={leg.ratingMoodys || ''} /></dd>
          <dt>Cash</dt><dd>{leg.cash == null ? <span className="x-nil">—</span> : <Derived className={leg.cash < 0 ? 'x-up' : undefined} name={`${name} cash`} how={() => countHow(`${name} · Cash`, fmtUsd(leg.cash), 'Par times price over 100. Positive pays out for a buy; negative comes in from a sale.', [{ label: 'Par', value: fmtUsd(leg.par) }, { label: 'Price', value: fmtNum(leg.price, 2) }])}>{fmtUsd(leg.cash)}</Derived>}</dd>
          <dt>Held now</dt><dd><Derived name={`${name} held`} how={() => countHow(`${name} · Held now`, fmtUsd(leg.heldPar ?? 0), 'Funded par of this security in the CLO today, over every position in it.')}>{fmtUsd(leg.heldPar ?? 0)}</Derived></dd>
        </dl>
      )}
      {leg && <p className="x-industry"><BoundOr bind={onIssuer({ issuerId: leg.issuerId, issuer: leg.issuer || '' }, ATTR.industry, 'Moody’s industry')} value={leg.industry} shown={leg.industry || ''} /></p>}
      {leg && leg.candidates.length > 1 && !leg.securityId && <Candidates list={leg.candidates} onPick={onPick} />}
    </article>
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

/** The positions a row reads: the holdings in its bucket or group, and the trades that land in it. */
function Positions({ v, hypo, match, subject }: { v: Vehicle; hypo: Hypo | null; match: (m: Membership) => boolean; subject: string }) {
  const rows = positionsIn(v, hypo, match);
  const total = rows.reduce((a, r) => ({ before: a.before + r.before, after: a.after + r.after }), { before: 0, after: 0 });
  if (!rows.length) return <p className="x-note">No holding or trade falls in {subject}.</p>;
  return (
    <div className="x-frame x-short">
      <table className="da-grid x-table">
        <thead><tr><th className="x-name">Position</th><th className="num">Par before</th><th className="num">Trade</th><th className="num">Par after</th><th>Moody’s</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const how = () => countHow(`${r.name} · ${subject}`, fmtUsd(r.after), 'Funded par of the position as booked, plus the signed par of the trade in it. A sale cannot take a position below zero.', [{ label: 'Par before', value: fmtUsd(r.before) }, { label: 'Trade', value: fmtUsd(r.trade) }]);
            return (
              <tr key={r.key} className={r.trade ? 'x-moved' : undefined}>
                <td className="x-name"><div className="x-namebox">{r.securityId ? <RecordLink path={recordPath.security(r.securityId)}>{r.name}</RecordLink> : <span>{r.name}</span>}<small>{r.issuer}{r.held ? '' : ' · new to this CLO'}</small></div></td>
                <td className="num"><Derived name={`${r.name} par before`} how={how}>{fmtUsd(r.before)}</Derived></td>
                <td className="num">{r.trade ? <Derived className={r.trade > 0 ? 'x-up' : 'x-dn'} name={`${r.name} trade`} how={how}>{r.trade > 0 ? '+' : ''}{fmtUsd(r.trade)}</Derived> : <span className="x-nil">—</span>}</td>
                <td className="num"><Derived name={`${r.name} par after`} how={how}>{fmtUsd(r.after)}</Derived></td>
                <td>{r.rating || <span className="x-nil">—</span>}</td>
              </tr>
            );
          })}
          <tr className="x-total"><td className="x-name"><b>{rows.length} position{rows.length === 1 ? '' : 's'}</b></td><td className="num"><b>{fmtUsd(total.before)}</b></td><td className="num"><b>{total.after - total.before > 0 ? '+' : ''}{fmtUsd(total.after - total.before)}</b></td><td className="num"><b>{fmtUsd(total.after)}</b></td><td /></tr>
        </tbody>
      </table>
    </div>
  );
}

const cushion = (value: number | null, limit: number | null, dir: 'MAX' | 'MIN' | null) => (value == null || limit == null ? null : dir === 'MIN' ? value - limit : limit - value);

/** One test, opened: the pro forma line the engine returned, and for a grouped test the positions in the group. */
function TestDrill({ v, hypo, t }: { v: Vehicle; hypo: Hypo; t: HypoTest }) {
  const name = `${t.ruleName}${t.groupByValue ? ` · ${t.groupByValue}` : ''}`;
  const cb = cushion(t.baselineValue, t.hardLimitValue, t.limitDirection);
  const ca = cushion(t.scenarioValue, t.hardLimitValue, t.limitDirection);
  const how = (what: string, value: string) => () => countHow(`${name} · ${what}`, value, 'The compliance engine’s pro forma for this rule: the CLO scored with all the trades together, against the CLO as booked. The same rule and the same limit.', [
    { label: 'Before', value: `${fmtNum(t.baselineValue, 2)} · ${t.baselineStatus ?? '—'}` }, { label: 'After', value: `${fmtNum(t.scenarioValue, 2)} · ${t.scenarioStatus ?? '—'}` },
    { label: t.limitDirection === 'MIN' ? 'Minimum' : 'Maximum', value: fmtNum(t.hardLimitValue, 2) }, { label: 'Rule', value: t.ruleCode },
  ]);
  const legs = hypo.legs.filter((l) => l.scored && l.par != null);
  return (
    <div className="x-drill x-inline" role="region" aria-label={`Pro forma detail for ${name}`}>
      <h3>{name} <small className="x-sub">pro forma detail</small></h3>
      <dl className="x-facts x-wide">
        <dt>Before</dt><dd><Derived name={`${name} before`} how={how('Before', fmtNum(t.baselineValue, 2))}>{fmtNum(t.baselineValue, 2)}</Derived> <small>{t.baselineStatus ?? '—'}</small></dd>
        <dt>After</dt><dd><Derived name={`${name} after`} how={how('After', fmtNum(t.scenarioValue, 2))}>{fmtNum(t.scenarioValue, 2)}</Derived> <small>{t.scenarioStatus ?? '—'}</small></dd>
        <dt>{t.limitDirection === 'MIN' ? 'Minimum' : 'Maximum'}</dt><dd><Derived name={`${name} limit`} how={how('Limit', fmtNum(t.hardLimitValue, 2))}>{fmtNum(t.hardLimitValue, 2)}</Derived></dd>
        <dt>Cushion before</dt><dd>{cb == null ? <span className="x-nil">—</span> : <Derived className={cb < 0 ? 'x-dn' : undefined} name={`${name} cushion before`} how={how('Cushion before', fmtNum(cb, 2))}>{fmtNum(cb, 2)}</Derived>}</dd>
        <dt>Cushion after</dt><dd>{ca == null ? <span className="x-nil">—</span> : <Derived className={ca < 0 ? 'x-dn' : undefined} name={`${name} cushion after`} how={how('Cushion after', fmtNum(ca, 2))}>{fmtNum(ca, 2)}</Derived>}</dd>
        <dt>Verdict</dt><dd>{VERDICT[t.verdict]?.word ?? t.verdict.toLowerCase().replace(/_/g, ' ')}</dd>
      </dl>
      {t.groupByValue
        ? <><h4>Positions in {t.groupByValue}</h4><Positions v={v} hypo={hypo} match={inGroup(t.groupByValue)} subject={t.groupByValue} /></>
        : <><h4>Trades in this pro forma</h4>
          {legs.length === 0 ? <p className="x-note">No trade is scored yet.</p> : (
            <div className="x-frame x-short">
              <table className="da-grid x-table">
                <thead><tr><th className="x-name">Trade</th><th className="num">Par</th><th className="num">Cash</th><th>Moody’s</th><th>Industry</th></tr></thead>
                <tbody>{legs.map((l) => (
                  <tr key={l.key ?? l.securityId}><td className="x-name">{l.name}<small className="x-sub"> · {l.side === 'SELL' ? 'sell' : 'buy'}</small></td><td className="num">{fmtUsd(l.par)}</td><td className="num">{l.cash == null ? '—' : fmtUsd(l.cash)}</td><td>{l.ratingMoodys || ''}</td><td>{l.industry || ''}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <p className="x-note">This test reads the whole portfolio, so every position is in it; the figures above are the engine’s for it with these trades in.</p></>}
    </div>
  );
}

function TestRow({ v, hypo, t }: { v: Vehicle; hypo: Hypo; t: HypoTest }) {
  const [open, setOpen] = useState(false);
  const vd = VERDICT[t.verdict];
  const name = `${t.ruleName}${t.groupByValue ? ` · ${t.groupByValue}` : ''}`;
  const how = () => countHow(name, fmtNum(t.scenarioValue, 2), 'The compliance engine’s pro forma of the CLO with all the trades together, against the CLO as booked. The same rule, the same limit.', [
    { label: 'Before', value: `${fmtNum(t.baselineValue, 2)} · ${t.baselineStatus ?? '—'}` }, { label: 'After', value: `${fmtNum(t.scenarioValue, 2)} · ${t.scenarioStatus ?? '—'}` },
    { label: t.limitDirection === 'MIN' ? 'Minimum' : 'Maximum', value: fmtNum(t.hardLimitValue, 2) }, { label: 'Verdict', value: t.verdict.toLowerCase().replace(/_/g, ' ') },
  ]);
  return (
    <>
      <tr className={open ? 'x-open' : undefined}>
        <td className="x-name">
          <button className="x-twist" aria-expanded={open} aria-label={`${open ? 'Close' : 'Open'} the pro forma detail for ${name}`} onClick={() => setOpen((o) => !o)}>{open ? '▾' : '▸'}</button>
          {t.ruleName}{t.groupByValue ? <small className="x-sub"> · {t.groupByValue}</small> : null}
        </td>
        <td className="num"><Derived name={`${name} before`} how={how}>{fmtNum(t.baselineValue, 2)}</Derived></td>
        <td className="num"><Derived className={t.scenarioStatus && t.scenarioStatus !== 'PASS' ? 'x-dn' : undefined} name={`${name} after`} how={how}>{fmtNum(t.scenarioValue, 2)}</Derived></td>
        <td className="num"><Derived name={`${name} limit`} how={how}>{fmtNum(t.hardLimitValue, 2)}</Derived></td>
        <td>{vd ? <Derived name={`${name} verdict`} how={how}><span className={`x-st ${vd.tone}`}>{vd.word}</span></Derived> : <span className="x-nil">{t.scenarioStatus && t.scenarioStatus !== 'PASS' ? 'Still failing' : 'Unchanged'}</span>}</td>
      </tr>
      {open && <tr className="x-drillrow"><td colSpan={5}><TestDrill v={v} hypo={hypo} t={t} /></td></tr>}
    </>
  );
}

/** A split of the book (industry or rating). Each bucket opens to the positions in it, before and after. */
function Split({ title, rows, v, hypo, match }: { title: string; rows: SplitRow[]; v: Vehicle; hypo: Hypo; match: (label: string) => (m: Membership) => boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="x-frame x-short">
      <table className="da-grid x-table">
        <thead><tr><th className="x-name">{title}</th><th className="num">Before</th><th className="num">After</th><th className="num">Change</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const how = () => countHow(`${v.name} · ${r.label}`, fmtPct(r.afterPct, 1), 'Funded par in this bucket over collateral par, before and after the trades. A buy adds its par; a sale takes it away. Biggest movers are listed.', [
              { label: 'Par before', value: fmtUsd(r.beforePar) }, { label: 'Par after', value: fmtUsd(r.afterPar) }, { label: 'Share before', value: fmtPct(r.beforePct, 1) }, { label: 'Share after', value: fmtPct(r.afterPct, 1) },
            ]);
            const isOpen = open === r.label;
            return (
              <Fragment key={r.label}>
                <tr className={isOpen ? 'x-open' : undefined}>
                  <td className="x-name"><button className="x-twist" aria-expanded={isOpen} aria-label={`${isOpen ? 'Close' : 'Open'} the positions in ${r.label}`} onClick={() => setOpen(isOpen ? null : r.label)}>{isOpen ? '▾' : '▸'}</button>{r.label}</td>
                  <td className="num"><Derived name={`${r.label} before`} how={how}>{fmtPct(r.beforePct, 1)}</Derived></td>
                  <td className="num"><Derived name={`${r.label} after`} how={how}>{fmtPct(r.afterPct, 1)}</Derived></td>
                  <td className="num"><Derived className={Math.abs(r.changePts) < 0.05 ? 'x-mut' : undefined} name={`${r.label} change`} how={how}>{r.changePts > 0 ? '+' : ''}{fmtNum(r.changePts, 1)} pts</Derived></td>
                </tr>
                {isOpen && <tr className="x-drillrow"><td colSpan={4}><div className="x-drill x-inline"><h3>Positions in {r.label}</h3><Positions v={v} hypo={hypo} match={match(r.label)} subject={r.label} /></div></td></tr>}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Hypo: trades typed on one line (each security picked from a search as it is typed) or promoted from an idea,
 * scored together as one pro forma by the compliance engine. The trades sit in a rail beside the results, so
 * they stay in view while the tests are read. The list of trades lives with the page (index.tsx), so it stays
 * while another tab is open; the figures are the platform's (`cloHypo`). Every test and every bucket opens to
 * the pro forma detail or the positions behind it.
 */
export function HypoTab({ v, trades, hypo, loading, error, messages, onSend, onSearch, onSet, onRemove, onPick, onClear, onRetry, hypos, activeId, save, onSwitch, onNew, onSave, onDelete }: {
  hypos: SavedHypo[]; activeId: string | null; save: { state: string; error: string | null };
  onSwitch: (id: string) => void; onNew: () => void; onSave: (name: string) => void; onDelete: () => void;
  v: Vehicle; trades: HypoTrade[]; hypo: Hypo | null; loading: boolean; error: string | null; messages: ChatMessage[];
  onSend: (text: string, picks: Record<string, string>) => void; onSearch: (query: string) => Promise<HypoCandidate[]>;
  onSet: (key: string, par: number | null, max: boolean) => void; onRemove: (key: string) => void; onPick: (key: string, securityId: string) => void;
  onClear: () => void; onRetry: () => void;
}) {
  const legOf = (t: HypoTrade) => hypo?.legs.find((l) => l.key === t.key);
  const sorted = hypo ? sortHypoTests(hypo.tests) : [];
  const moved = hypo?.measures.filter((m) => m.before != null && m.after != null && Math.abs(m.after - m.before) > 1e-9).slice(0, 4) ?? [];
  const [railOpen, setRailOpen] = useState(true);
  return (
    <>
      <div className="x-hypotools">
        <HypoBar hypos={hypos} activeId={activeId} hasTrades={trades.length > 0} save={save} onSwitch={onSwitch} onNew={onNew} onSave={onSave} onDelete={onDelete} />
      </div>

      {hypo?.scored && (
        <div className="x-verdict" role="status">
          <span className={`x-st ${hypo.approved ? 'ok' : 'breach'}`}>{hypo.approved ? 'Approved' : 'Blocked'}</span>
          <span className="x-vtext">
            {hypo.approved
              ? `No test pushed into breach or made worse.${hypo.cures ? ` ${hypo.cures} failing test${hypo.cures === 1 ? ' is' : 's are'} cured.` : ''}`
              : `${hypo.newBreaches ? `${hypo.newBreaches} test${hypo.newBreaches === 1 ? '' : 's'} newly in breach` : ''}${hypo.newBreaches && hypo.worsensFailing ? ' · ' : ''}${hypo.worsensFailing ? `${hypo.worsensFailing} failing test${hypo.worsensFailing === 1 ? '' : 's'} made worse` : ''}`}
            {loading ? ' Re-scoring…' : ''}
          </span>
          <span className="x-vdeltas">
            {moved.map((m) => (
              <span key={`${m.metric}${m.rank ?? ''}`}><small>{m.label}</small> {fmtMeasure(m.metric, m.before)} → {fmtMeasure(m.metric, m.after)} <Change m={m} /></span>
            ))}
          </span>
          <small className="x-vnote">What-if only. Nothing booked or saved.</small>
        </div>
      )}

      <div className={`x-hypoplan${railOpen ? '' : ' x-railshut'}`}>
        <aside className="x-rail" aria-label="Hypo trades">
          <header>
            <h2>Trades <span className="x-nil">· {trades.length}</span></h2>
            <span className="x-acts">
              {trades.length > 0 && <button className="btn btn-sm" onClick={onClear}>Clear all</button>}
              <button className="btn btn-sm" aria-label={railOpen ? 'Collapse the trade rail' : 'Expand the trade rail'} onClick={() => setRailOpen((o) => !o)}>{railOpen ? '‹' : '›'}</button>
            </span>
          </header>
          {railOpen && (
            <>
              <Composer messages={messages} onSend={onSend} onSearch={onSearch} busy={loading} />
              <div className="x-trades">
                {trades.length === 0 && <p className="x-note">No trades yet. Results show the CLO as booked.</p>}
                {trades.map((t) => <TradeCard key={t.key} t={t} leg={legOf(t)} onSet={(par, max) => onSet(t.key, par, max)} onRemove={() => onRemove(t.key)} onPick={(id) => onPick(t.key, id)} />)}
              </div>
            </>
          )}
        </aside>

        <div className="x-hyporesults">
          {error && !hypo && <ErrorPanel message={`Could not score the trades: ${error}`} onRetry={onRetry} />}
          {!hypo?.scored && trades.length === 0 && <p className="x-note">Add a trade to see the CLO’s pro forma: the key measures, every test that moves or fails, and the book after the trades.</p>}
          {hypo && !hypo.scored && trades.length > 0 && <p className="x-note">No trade can be scored yet. Fix or remove the ones marked in the list.</p>}

          {hypo?.scored && (
            <>
              <div className="x-section x-band">
                <h2>Impact on the key measures</h2>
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
                <p>Every test the trades push into breach, make worse, cure or improve, and any test still failing, listed in that order: new breaches first, then worse, then better, then unchanged. {hypo.tests.length} of {hypo.testsTotal} scored lines are listed. Open a row for its pro forma detail and the positions behind it.</p>
                <div className="x-frame">
                  <table className="da-grid x-table">
                    <thead><tr><th className="x-name">Test</th><th className="num">Before</th><th className="num">After</th><th className="num">Limit</th><th>Result</th></tr></thead>
                    <tbody>{sorted.map((t) => <TestRow key={`${t.ruleCode}|${t.groupByValue ?? ''}`} v={v} hypo={hypo} t={t} />)}</tbody>
                  </table>
                </div>
              </div>

              <div className="x-section x-band">
                <h2>Book after the trades</h2>
                <p>Share of collateral par before and after, the buckets that move most. Open a bucket for the positions in it.</p>
                <div className="x-cols">
                  <Split title="Industry" rows={hypo.industry} v={v} hypo={hypo} match={inIndustry} />
                  <Split title="Moody’s rating" rows={hypo.rating} v={v} hypo={hypo} match={inRating} />
                </div>
                <p className="x-note">A what-if, not a trade: nothing is booked or saved, and buying goes through the allocation and pre-trade flow. As of {fmtDay(hypo.asOfDate)}.</p>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
