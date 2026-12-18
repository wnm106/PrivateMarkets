'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { ChartFrame } from '@tapestrai/ui';
import { addRaiseInvestor, createRaise, setRaiseInvestor } from '../lib/data';
import { dayOf, fmtCount, fmtDay, fmtPct } from '../lib/format';
import { daysSinceTouch } from '../lib/metrics';
import { Ctx, fmtMoneyShort, type CompanyRow, type InvestorLine, type RaiseRow } from '../lib/view';
import { bind, Bar, Bound, Derived, gridHeight, Nil, Section, Since, Spinner, Tiles, Val } from './common';
import { cadenceHow, listHow } from './how';

const M = 1e6;

const raiseVal = (r: RaiseRow, code: string, name: string, shown?: string) =>
  <Val id={r.raise.id} domain="FUNDRAISE" code={code} name={name} value={r.raise.values[code]} shown={shown} entityName={r.raise.name} />;

function totalsHow(ctx: Ctx, r: RaiseRow, what: string, value: string, formula: string, pick: (l: InvestorLine) => number) {
  return () => ({
    title: `${r.raise.name}: ${what}`, value, formula,
    rows: r.lines.filter((l) => pick(l)).map((l) => ({ label: l.company?.name ?? l.inv.name, sub: ctx.listLabel('CRM_RAISE_STAGE', l.stage), value: fmtMoneyShort(pick(l)), bind: bind(l.inv.id, 'RAISE_INVESTOR', 'RAISE_INV_AMOUNT', 'Indicated or Committed', l.inv.name) })),
  });
}

export function FundraisingTab({ ctx, editable, onSaved, onSelect }: { ctx: Ctx; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => (ctx.book.raises || []).map((r) => ctx.raiseRow(r.id)), [ctx]);
  const pipeline = useMemo(() => ctx.raisePipeline(), [ctx]);
  const columns = useMemo<SurfaceGridColumn<RaiseRow>[]>(() => [
    { id: 'raise', header: 'Campaign', value: (r) => r.raise.name, minWidth: 220, flex: 2, cell: (r) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelect(`raise:${r.raise.id}`)}>{r.raise.name}</button>{r.raise.fundName && <small>{r.raise.fundName}</small>}</span> },
    { id: 'status', header: 'Status', value: (r) => ctx.listLabel('CRM_RAISE_STATUS', r.status), minWidth: 120, cell: (r) => raiseVal(r, 'RAISE_STATUS', 'Status', ctx.listLabel('CRM_RAISE_STATUS', r.status)) },
    { id: 'investors', header: 'Investors', kind: 'number', value: (r) => r.lines.length, minWidth: 100, cell: (r) => <Derived name="Investors" how={totalsHow(ctx, r, 'investors', fmtCount(r.lines.length), 'Investors in the campaign at any stage.', (l) => l.amount || l.ask || 1)}>{fmtCount(r.lines.length)}</Derived> },
    { id: 'close', header: 'First close', value: (r) => r.firstClose, minWidth: 120, cell: (r) => raiseVal(r, 'RAISE_FIRST_CLOSE', 'First Close', fmtDay(r.firstClose)) },
    { id: 'left', header: 'Days left', kind: 'number', value: (r) => r.totals.daysLeft, minWidth: 100, cell: (r) => <Derived name="Days left" how={() => ({ title: 'Days to first close', value: r.totals.daysLeft == null ? '—' : String(r.totals.daysLeft), formula: 'Days from the As Of date to the first close.', rows: [{ label: 'First Close', value: fmtDay(r.firstClose), bind: bind(r.raise.id, 'FUNDRAISE', 'RAISE_FIRST_CLOSE', 'First Close', r.raise.name) }] })}>{r.totals.daysLeft == null ? '—' : fmtCount(r.totals.daysLeft)}</Derived> },
    { id: 'progress', header: 'Progress', value: (r) => r.totals.pct, kind: 'number', minWidth: 260, flex: 2, cell: (r) => <Derived name="Indicated against target" how={totalsHow(ctx, r, 'indicated', fmtMoneyShort(r.totals.indicated), 'Amounts at soft circle, committed and closed, against the target.', (l) => (ctx.stages.find((s) => s.code === l.stage)?.holdsAmount ? l.amount : 0))}><span className="x-barcell"><Bar share={r.totals.pct} />{`${fmtMoneyShort(r.totals.indicated)} of ${fmtMoneyShort(r.target)} (${fmtPct(r.totals.pct)})`}</span></Derived> },
    { id: 'weighted', header: 'Weighted', value: (r) => r.totals.wpct, kind: 'number', minWidth: 110, cell: (r) => <Derived name="Weighted" how={totalsHow(ctx, r, 'weighted', fmtMoneyShort(r.totals.weighted), 'Each investor\'s amount (its ask while the amount is zero) times its stage\'s probability, over the target.', (l) => (l.amount || l.ask) * l.probability)}>{fmtPct(r.totals.wpct)}</Derived> },
  ], [ctx, onSelect]);
  const closeRows = (list: RaiseRow[], value: (r: RaiseRow) => string) => list.map((r) => ({
    label: r.raise.name, sub: `${ctx.listLabel('CRM_RAISE_STATUS', r.status)}${r.firstClose ? ` · first close ${fmtDay(r.firstClose)}` : ''}`, value: value(r),
  }));
  return (
    <>
      {editable && <div className="x-toolbar"><button className="btn btn-sm btn-primary" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'New campaign'}</button></div>}
      {adding && <RaiseForm ctx={ctx} onDone={(id) => { setAdding(false); if (id) { onSaved(); onSelect(`raise:${id}`); } }} />}
      <Tiles items={[
        { key: 'open', label: 'Open closes', value: <Derived name="Open closes" how={() => ({ title: 'Open fundraising closes', value: fmtCount(pipeline.open.length), formula: 'Campaigns whose status is not marked done (closed or stopped) in the raise status list.', rows: closeRows(pipeline.open, (r) => r.firstClose ? fmtDay(r.firstClose) : '—') })}>{fmtCount(pipeline.open.length)}</Derived> },
        { key: 'next', label: 'Next first close', value: pipeline.next && pipeline.next.firstClose ? <Derived name="Next first close" how={() => ({ title: 'Next first close', value: fmtDay(pipeline.next?.firstClose ?? null), formula: 'The open campaign with the earliest First Close on or after the As Of date.', rows: pipeline.open.filter((r) => r.firstClose && r.firstClose >= ctx.asOf).map((r) => ({ label: r.raise.name, value: fmtDay(r.firstClose), bind: bind(r.raise.id, 'FUNDRAISE', 'RAISE_FIRST_CLOSE', 'First Close', r.raise.name) })) })}>{fmtDay(pipeline.next.firstClose)}</Derived> : <Nil why="No open campaign has a first close ahead" />, note: pipeline.next ? `${pipeline.next.raise.name}${pipeline.next.totals.daysLeft != null ? ` · ${fmtCount(pipeline.next.totals.daysLeft)} days` : ''}` : undefined },
        { key: 'progress', label: 'Indicated against target', value: <Derived name="Open closes: indicated against target" how={() => ({ title: 'Open closes: indicated against target', value: pipeline.target ? `${fmtMoneyShort(pipeline.indicated)} of ${fmtMoneyShort(pipeline.target)} (${fmtPct(pipeline.indicated / pipeline.target)})` : fmtMoneyShort(pipeline.indicated), formula: 'Amounts at soft circle, committed and closed across every open campaign, against their targets.', rows: closeRows(pipeline.open, (r) => `${fmtMoneyShort(r.totals.indicated)} of ${fmtMoneyShort(r.target)}`) })}>{pipeline.target ? `${fmtMoneyShort(pipeline.indicated)} of ${fmtMoneyShort(pipeline.target)} (${fmtPct(pipeline.indicated / pipeline.target)})` : fmtMoneyShort(pipeline.indicated)}</Derived> },
        { key: 'weighted', label: 'Weighted pipeline', value: <Derived name="Weighted pipeline" how={() => ({ title: 'Weighted pipeline', value: fmtMoneyShort(pipeline.weighted), formula: 'Each investor\'s amount (its ask while the amount is zero) times its stage\'s probability, added across every open campaign.', rows: closeRows(pipeline.open, (r) => fmtMoneyShort(r.totals.weighted)) })}>{fmtMoneyShort(pipeline.weighted)}</Derived> },
      ]} />
      <Section title="Campaigns" aside="Pipeline by close">
        <host.Grid<RaiseRow> rows={rows} columns={columns} rowId={(r) => r.raise.id} height="calc(100vh - 390px)" rowHeight={44} emptyMessage="No campaign yet. Choose New campaign to start one." />
      </Section>
    </>
  );
}

function RaiseForm({ ctx, onDone }: { ctx: Ctx; onDone: (id: string | null) => void }) {
  const host = useSurfaceHost();
  const [f, setF] = useState({ name: '', target: '', hardCap: '', firstClose: '', owner: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const money = (v: string) => (v.trim() ? Number(v) * M : null);
  const save = async () => {
    if (!f.name.trim()) { setError('Give the campaign a name.'); return; }
    setBusy(true); setError(null);
    const r = await createRaise(host, { name: f.name.trim(), target: money(f.target), hardCap: money(f.hardCap), firstClose: f.firstClose || null, owner: f.owner || null });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone(r.data ?? null);
  };
  return (
    <Section title="New campaign">
      <div className="x-formgrid">
        <label>Name<input value={f.name} onChange={set('name')} placeholder="Fund III" /></label>
        <label>Target ($M)<input inputMode="decimal" value={f.target} onChange={set('target')} /></label>
        <label>Hard cap ($M)<input inputMode="decimal" value={f.hardCap} onChange={set('hardCap')} /></label>
        <label>First close<input type="date" value={f.firstClose} onChange={set('firstClose')} /></label>
        <label>Owner
          <select value={f.owner} onChange={set('owner')}>
            <option value="">Nobody yet</option>
            {ctx.team.filter((t) => t.member).map((t) => <option key={t.key} value={t.email || t.name}>{t.name}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts">
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner />Saving…</> : 'Start campaign'}</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => onDone(null)}>Cancel</button>
      </div>
    </Section>
  );
}

/** One raise: story, progress bar, terms and the stage funnel. */
export function RaiseTab({ ctx, raiseId }: { ctx: Ctx; raiseId: string }) {
  const r = ctx.raiseRow(raiseId);
  const t = r.totals;
  const notIn = ctx.notInRaise(raiseId).length;
  const story = `${r.raise.name} has ${fmtMoneyShort(t.indicated)} indicated of ${fmtMoneyShort(r.target)} (${fmtPct(t.pct)})${t.daysLeft != null ? ` with ${t.daysLeft} days to first close` : ''}. The weighted pipeline reaches ${fmtPct(t.wpct)} of target.`;
  const indicatedHow = totalsHow(ctx, r, 'indicated', fmtMoneyShort(t.indicated), 'Amounts at soft circle, committed and closed.', (l) => (ctx.stages.find((s) => s.code === l.stage)?.holdsAmount ? l.amount : 0));
  return (
    <>
      <div className="x-headline">
        <p className="x-hl"><Derived name="Campaign story" how={indicatedHow}>{story}</Derived></p>
        <p className="x-hlsub">
          Gap to target <Derived name="Gap to target" how={() => ({ title: 'Gap to target', value: fmtMoneyShort(t.gap), formula: 'Target less indicated.', rows: [{ label: 'Target', value: fmtMoneyShort(r.target), bind: bind(r.raise.id, 'FUNDRAISE', 'RAISE_TARGET', 'Target', r.raise.name) }, { label: 'Indicated', value: fmtMoneyShort(t.indicated) }] })}>{fmtMoneyShort(t.gap)}</Derived>
          {t.paceNeeded != null && <>, pace needed <Derived name="Pace needed" how={() => ({ title: 'Pace needed per week', value: fmtMoneyShort(t.paceNeeded), formula: 'The gap to target over the weeks left to first close.', rows: [{ label: 'Gap', value: fmtMoneyShort(t.gap) }, { label: 'Days left', value: String(t.daysLeft ?? '—') }] })}>{fmtMoneyShort(t.paceNeeded)} a week</Derived></>}
          ; <Derived name="Investors not in the campaign" how={() => ({ title: 'CRM investors not in the campaign', value: fmtCount(notIn), formula: 'Companies with the investor role or under the Investors lens, not do not contact or archived, with no place in this campaign.', rows: ctx.notInRaise(raiseId).slice(0, 40).map((x) => ({ label: x.company.name, value: x.owner?.name ?? '' })) })}>{fmtCount(notIn)}</Derived> CRM investors are not in it yet.
        </p>
      </div>
      <ProgressChart ctx={ctx} r={r} />
      <Tiles items={[
        { key: 'target', label: 'Target', value: raiseVal(r, 'RAISE_TARGET', 'Target', fmtMoneyShort(r.target)) },
        { key: 'cap', label: 'Hard cap', value: raiseVal(r, 'RAISE_HARD_CAP', 'Hard Cap', fmtMoneyShort(r.hardCap)) },
        { key: 'close', label: 'First close', value: raiseVal(r, 'RAISE_FIRST_CLOSE', 'First Close', fmtDay(r.firstClose)), note: t.daysLeft != null ? `${t.daysLeft} days left` : undefined },
        { key: 'weighted', label: 'Weighted', value: <Derived name="Weighted" how={totalsHow(ctx, r, 'weighted', fmtMoneyShort(t.weighted), 'Each investor\'s amount (its ask while the amount is zero) times its stage\'s probability.', (l) => (l.amount || l.ask) * l.probability)}>{fmtMoneyShort(t.weighted)}</Derived> },
      ]} />
      <Section title="By stage">
        <div className="x-funnel">
          {ctx.stages.map((s) => {
            const at = t.byStage.find((b) => b.code === s.code) ?? { count: 0, amount: 0 };
            return (
              <div key={s.code} className="x-funcard">
                <span>{ctx.listLabel('CRM_RAISE_STAGE', s.code)}</span>
                <strong><Derived name={`${ctx.listLabel('CRM_RAISE_STAGE', s.code)} investors`} how={totalsHow(ctx, r, ctx.listLabel('CRM_RAISE_STAGE', s.code), fmtMoneyShort(at.amount), `Investors at this stage, ${Math.round(s.probability * 100)}% probability.`, (l) => (l.stage === s.code ? (l.amount || l.ask) : 0))}>{fmtCount(at.count)}</Derived></strong>
                <Derived className="x-funamt" name={`${ctx.listLabel('CRM_RAISE_STAGE', s.code)} amount`} how={totalsHow(ctx, r, ctx.listLabel('CRM_RAISE_STAGE', s.code), fmtMoneyShort(at.amount), 'Amount at this stage: each investor\'s amount, or its ask while the amount is zero.', (l) => (l.stage === s.code ? (l.amount || l.ask) : 0))}>{fmtMoneyShort(at.amount)}</Derived>
              </div>
            );
          })}
        </div>
      </Section>
    </>
  );
}

/** Committed, soft circled and weighted pipeline over a 0 to hard cap scale, with the target marked. */
function ProgressChart({ ctx, r }: { ctx: Ctx; r: RaiseRow }) {
  const t = r.totals;
  const scale = Math.max(r.hardCap ?? 0, r.target ?? 0, t.indicated + t.weighted, 1);
  const segs = [
    { key: 'c', label: 'Committed', v: t.committed, cls: 'x-seg-c' },
    { key: 's', label: 'Soft circled', v: t.soft, cls: 'x-seg-s' },
    { key: 'w', label: 'Weighted pipeline', v: Math.max(0, t.weighted - t.indicated * 0), cls: 'x-seg-w' },
  ];
  return (
    <div className="x-chartbox">
      <ChartFrame label={`${r.raise.name}: committed, soft circled and weighted pipeline against target`} height={64}>
        {({ width }) => {
          const w = Math.max(0, width - 2);
          const x = (v: number) => 1 + (v / scale) * w;
          let at = 0;
          const target = r.target ? x(r.target) : null;
          return (
            <g>
              <rect x={1} y={14} width={w} height={22} rx={4} className="x-seg-bg" />
              {segs.map((s) => { const from = at; at += s.v; return s.v > 0 ? <rect key={s.key} x={x(from)} y={14} width={Math.max(1, x(at) - x(from))} height={22} className={s.cls} /> : null; })}
              {target != null && <><line x1={target} x2={target} y1={8} y2={42} className="x-target" /><text x={Math.min(target, width - 4)} y={56} textAnchor={target > width - 60 ? 'end' : 'middle'} className="x-charttext">Target {fmtMoneyShort(r.target)}</text></>}
              <text x={1} y={56} className="x-charttext">$0</text>
              <text x={width - 1} y={8} textAnchor="end" className="x-charttext">{r.hardCap ? `Hard cap ${fmtMoneyShort(r.hardCap)}` : ''}</text>
            </g>
          );
        }}
      </ChartFrame>
      <div className="x-legend">
        {segs.map((s) => <span key={s.key}><i className={s.cls} />{s.label} <Derived name={s.label} how={totalsHow(ctx, r, s.label.toLowerCase(), fmtMoneyShort(s.v), s.key === 'c' ? 'Amounts at committed or closed.' : s.key === 's' ? 'Amounts at soft circle.' : 'Each investor\'s amount (its ask while zero) times its stage probability.', (l) => { const st = ctx.stages.find((x) => x.code === l.stage); return s.key === 'c' ? (st?.committed ? l.amount : 0) : s.key === 's' ? (st?.holdsAmount && !st.committed ? l.amount : 0) : (l.amount || l.ask) * l.probability; })}>{fmtMoneyShort(s.v)}</Derived></span>)}
      </div>
    </div>
  );
}

/** A money amount in $M, saved when it changes and the field is left. */
function MoneyEdit({ value, label, disabled, onSave }: { value: number; label: string; disabled: boolean; onSave: (v: number) => void }) {
  const [text, setText] = useState(value ? String(Math.round((value / M) * 100) / 100) : '');
  const commit = () => { const v = text.trim() ? Number(text) * M : 0; if (Number.isFinite(v) && Math.abs(v - value) > 0.5) onSave(v); };
  return <input className="x-money" aria-label={label} inputMode="decimal" disabled={disabled} value={text} placeholder="0" onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

export function RaiseInvestorsTab({ ctx, raiseId, editable, onSaved, onSelect }: { ctx: Ctx; raiseId: string; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const r = ctx.raiseRow(raiseId);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = async (l: InvestorLine, patch: { stage?: string; ask?: number; amount?: number }) => {
    setBusy(l.inv.id); setError(null);
    const res = await setRaiseInvestor(host, { id: l.inv.id, ...patch, reason: 'Changed on the campaign in the CRM' });
    setBusy(null);
    if (res.error) { setError(`${l.company?.name ?? l.inv.name}: ${res.error}`); return; }
    onSaved();
  };
  const columns = useMemo<SurfaceGridColumn<InvestorLine>[]>(() => [
    {
      id: 'investor', header: 'Investor', value: (l) => l.company?.name ?? l.inv.name, minWidth: 200, flex: 2,
      cell: (l) => <span className="x-name">{l.company ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${l.company?.id}`)}>{l.company.name}</button> : l.inv.name}{l.inv.values.RAISE_INV_NOTE && <small><Val id={l.inv.id} domain="RAISE_INVESTOR" code="RAISE_INV_NOTE" name="Note" value={l.inv.values.RAISE_INV_NOTE} /></small>}</span>,
    },
    {
      id: 'stage', header: 'Stage', value: (l) => ctx.stages.findIndex((s) => s.code === l.stage), kind: 'number', minWidth: 150,
      cell: (l) => (editable
        ? <select className="x-setsel" aria-label={`Stage for ${l.company?.name ?? l.inv.name}`} disabled={busy === l.inv.id} value={l.stage ?? ''} onChange={(e) => void change(l, { stage: e.target.value })}>{ctx.stages.map((s) => <option key={s.code} value={s.code}>{ctx.listLabel('CRM_RAISE_STAGE', s.code)}</option>)}</select>
        : <Val id={l.inv.id} domain="RAISE_INVESTOR" code="RAISE_INV_STAGE" name="Stage" value={l.stage} shown={ctx.listLabel('CRM_RAISE_STAGE', l.stage)} />),
    },
    { id: 'ask', header: 'Our ask ($M)', kind: 'number', value: (l) => l.ask, minWidth: 120, cell: (l) => (editable ? <Bound target={{ entityId: l.inv.id, domainCode: 'RAISE_INVESTOR', code: 'RAISE_INV_ASK', name: 'Our Ask' }} value={l.inv.values.RAISE_INV_ASK}><MoneyEdit key={`${l.inv.id}-${l.ask}`} value={l.ask} label="Our ask in $M" disabled={busy === l.inv.id} onSave={(v) => void change(l, { ask: v })} /></Bound> : <Val id={l.inv.id} domain="RAISE_INVESTOR" code="RAISE_INV_ASK" name="Our Ask" value={l.inv.values.RAISE_INV_ASK} shown={fmtMoneyShort(l.ask)} />) },
    { id: 'amount', header: 'Indicated or committed ($M)', kind: 'number', value: (l) => l.amount, minWidth: 190, cell: (l) => (editable ? <Bound target={{ entityId: l.inv.id, domainCode: 'RAISE_INVESTOR', code: 'RAISE_INV_AMOUNT', name: 'Indicated or Committed' }} value={l.inv.values.RAISE_INV_AMOUNT}><MoneyEdit key={`${l.inv.id}-${l.amount}`} value={l.amount} label="Indicated or committed in $M" disabled={busy === l.inv.id} onSave={(v) => void change(l, { amount: v })} /></Bound> : <Val id={l.inv.id} domain="RAISE_INVESTOR" code="RAISE_INV_AMOUNT" name="Indicated or Committed" value={l.inv.values.RAISE_INV_AMOUNT} shown={fmtMoneyShort(l.amount)} />) },
    { id: 'weight', header: 'Weight', kind: 'number', value: (l) => l.probability, minWidth: 90, cell: (l) => <Derived name="Weight" how={() => ({ title: 'Stage probability', value: fmtPct(l.probability), formula: 'The probability set on the investor\'s stage in the campaign stage list.', rows: ctx.stages.map((s) => ({ label: ctx.listLabel('CRM_RAISE_STAGE', s.code), value: fmtPct(s.probability) })) })}>{fmtPct(l.probability)}</Derived> },
    { id: 'last', header: 'Last touch', kind: 'number', value: (l) => (l.company ? ctx.row(l.company.id).cadence.daysSince : null), minWidth: 110, cell: (l) => (l.company ? <Since days={ctx.row(l.company.id).cadence.daysSince} how={() => cadenceHow(ctx, ctx.row(l.company?.id as string))} /> : <Nil />) },
    { id: 'comms', header: 'Comms', kind: 'number', value: (l) => r.comms.filter((i) => ctx.companiesOf(i).includes(l.company?.id ?? '')).length, minWidth: 90, cell: (l) => { const c = r.comms.filter((i) => ctx.companiesOf(i).includes(l.company?.id ?? '')); return <Derived name="Communications" how={() => listHow(ctx, 'Communications tagged to the campaign with them', fmtCount(c.length), 'Interactions tagged to the campaign that are with this investor or its people.', c)}>{fmtCount(c.length)}</Derived>; } },
    { id: 'owner', header: 'Owner', value: (l) => (l.company ? ctx.row(l.company.id).owner?.name ?? null : null), minWidth: 120, cell: (l) => (l.company && ctx.row(l.company.id).owner ? <Val id={l.company.id} domain="COMPANY" code="COMPANY_COVERAGE_OWNER" name="Coverage Owner" value={l.company.values.COMPANY_COVERAGE_OWNER} shown={ctx.row(l.company.id).owner?.name} entityName={l.company.name} /> : <Nil why="No owner" />) },
  ], [ctx, r, editable, busy, onSelect]);
  return (
    <>
      {error && <div className="x-error" role="alert">{error}</div>}
      <Section title="Investors" aside="Stage, ask and amount save as you change them">
        <host.Grid<InvestorLine> rows={r.lines} columns={columns} rowId={(l) => l.inv.id} search={{ placeholder: 'Find an investor', noun: ['investor', 'investors'] }} height={gridHeight(r.lines.length + 1, 46)} rowHeight={46} emptyMessage="No investor in this campaign yet. Add one below." />
      </Section>
      <NotInRaise ctx={ctx} raiseId={raiseId} editable={editable} onSaved={onSaved} onSelect={onSelect} />
    </>
  );
}

function NotInRaise({ ctx, raiseId, editable, onSaved, onSelect }: { ctx: Ctx; raiseId: string; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const rows = ctx.notInRaise(raiseId);
  const shown = rows.slice(0, 12);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = async (c: CompanyRow) => {
    setBusy(c.company.id); setError(null);
    const r = await addRaiseInvestor(host, { raiseId, companyId: c.company.id, stage: ctx.stages[0]?.code ?? null });
    setBusy(null);
    if (r.error) { setError(r.error); return; }
    onSaved();
  };
  type P = CompanyRow & { id: string };
  const columns = useMemo<SurfaceGridColumn<P>[]>(() => [
    { id: 'company', header: 'Investor', value: (c) => c.company.name, minWidth: 220, flex: 2, cell: (c) => <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${c.id}`)}>{c.company.name}</button> },
    { id: 'tier', header: 'Tier', value: (c) => c.tierRank, kind: 'number', minWidth: 110, cell: (c) => <Val id={c.id} domain="COMPANY" code="COMPANY_COVERAGE_TIER" name="Coverage Tier" value={c.tier} shown={ctx.listLabel('CRM_COVERAGE_TIER', c.tier)} entityName={c.company.name} /> },
    { id: 'last', header: 'Last touch', kind: 'number', value: (c) => c.cadence.daysSince, minWidth: 110, cell: (c) => <Since days={c.cadence.daysSince} how={() => cadenceHow(ctx, c)} /> },
    { id: 'add', header: '', value: () => null, minWidth: 150, cell: (c) => (editable ? <button className="btn btn-sm" disabled={busy === c.id} onClick={() => void add(c)}>{busy === c.id ? <Spinner /> : null}Add as prospect</button> : null) },
  ], [ctx, editable, busy, onSelect]);
  return (
    <Section title="Not in this campaign yet" aside={rows.length > shown.length ? `and ${fmtCount(rows.length - shown.length)} others` : undefined}>
      {error && <div className="x-error" role="alert">{error}</div>}
      <host.Grid<P> rows={shown.map((c) => ({ ...c, id: c.company.id }))} columns={columns} rowId={(c) => c.id} height={gridHeight(shown.length, 42, 400)} rowHeight={42} emptyMessage="Every investor in the CRM is in this campaign, or none may be asked." />
    </Section>
  );
}

export const lastTouchDays = (ctx: Ctx, at: string | null) => (at ? daysSinceTouch(dayOf(at), ctx.asOf) : null);
