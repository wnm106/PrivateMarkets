'use client';

import { Fragment, useMemo, useState } from 'react';
import type { Fund, Group } from '../lib/data';
import { ATTR } from '../lib/data';
import { fmtDay, fmtPctValue, fmtRate, words } from '../lib/format';
import { FLAG_INFO, FLAG_ORDER, type FamilyView, type FlagKey } from '../lib/signals';
import { vehicleStory, type FundsStory } from '../lib/stories';
import { atNetEnd, spread, type Ctx } from '../lib/view';
import { BoundOr, Empty, RecordLink, type BindTarget } from './common';
import { Caret, Counted, Metric, ShareOf, Spread, Sum } from './cells';
import { DotStrip } from './charts';
import { Badge, Col, Section, Seg, Tile } from './ui';

const onFund = (f: Fund, code: string, name: string): BindTarget => ({ entityId: f.id, entityName: f.name, domainCode: 'FUND', code, name });

export type FundsFilter = 'all' | 'attention' | FlagKey;

function Vintage({ fund }: { fund: Fund | undefined }) {
  if (!fund) return <span className="x-nil">—</span>;
  if (!fund.vintage && !fund.strategy) return <span className="acct-warn">Vintage missing</span>;
  return (
    <>
      {fund.vintage ? <BoundOr bind={onFund(fund, ATTR.vintage, 'Vintage')} value={fund.vintage} shown={fund.vintage} /> : <span className="acct-warn">Vintage missing</span>}
      {fund.strategy && <> · <BoundOr bind={onFund(fund, ATTR.strategy, 'Strategy')} value={fund.strategy} shown={words(fund.strategy)} /></>}
    </>
  );
}

function NetIrr({ ctx, group, fund, heldOut }: { ctx: Ctx; group: Group; fund: Fund | undefined; heldOut?: boolean }) {
  if (group.net?.legs && !(heldOut && fund?.reportedNetIrr != null)) return <Metric ctx={ctx} group={group} basis="net" k="irr" />;
  if (fund?.reportedNetIrr != null) return <span className="x-mut"><BoundOr bind={onFund(fund, ATTR.netIrr, 'Net IRR (reported)')} value={fund.reportedNetIrr} shown={fmtPctValue(fund.reportedNetIrr)} /> rep.</span>;
  return <span className="x-nil" title="No capital accounts">—</span>;
}

function Cells({ ctx, group, fund, flags, basis }: { ctx: Ctx; group: Group; fund: Fund | undefined; flags: FlagKey[]; basis: { text: string; tone: 'ok' | 'warn' | 'plain' } | undefined }) {
  const above = flags.includes('netAboveGross');
  const tvpiOdd = flags.includes('implausibleTvpi');
  return (
    <>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="paidIn" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="closing" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="irr" /></td>
      <td className="num"><NetIrr ctx={ctx} group={group} fund={fund} heldOut={tvpiOdd} /></td>
      <td className={`num${above ? ' acct-warn' : ''}`}><Spread ctx={ctx} group={group} />{above && <span title={FLAG_INFO.netAboveGross.detail}> ⚑</span>}</td>
      <td className={`num${tvpiOdd ? ' acct-warn' : ''}`}><Metric ctx={ctx} group={group} basis="net" k="moic" />{tvpiOdd && <span title={FLAG_INFO.implausibleTvpi.detail}> ⚠</span>}</td>
      <td className="num"><Metric ctx={ctx} group={group} basis="net" k="dpi" /></td>
      <td>{basis ? <Badge tone={basis.tone}>{basis.text}</Badge> : null}</td>
    </>
  );
}

/** Every fund family and vehicle, gross and net, with what needs attention first. */
export function FundsTab({ ctx, netCtx, story, filter, onFilter, onFund }: { ctx: Ctx; netCtx: Ctx | null; story: FundsStory; filter: FundsFilter; onFilter: (f: FundsFilter) => void; onFund: (id: string) => void }) {
  const [find, setFind] = useState('');
  const [vintage, setVintage] = useState('');
  const [strategy, setStrategy] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setClosed((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const vintages = [...new Set(story.views.map((v) => v.fund?.vintage).filter((x): x is string => Boolean(x)))].sort();
  const strategies = [...new Set(story.views.map((v) => v.fund?.strategy).filter((x): x is string => Boolean(x)))].sort();
  const needle = find.trim().toLowerCase();
  const flagsOf = (view: FamilyView, row: Group) => (row === view.rows[0] ? [...new Set([...view.flags, ...(view.vehicleFlags.get(row.key) ?? [])])] : view.vehicleFlags.get(row.key) ?? []);
  const keepRow = (view: FamilyView, row: Group) => {
    const flags = flagsOf(view, row);
    if (filter === 'attention' && !flags.length) return false;
    if (filter !== 'all' && filter !== 'attention' && !flags.includes(filter)) return false;
    return !needle || view.family.label.toLowerCase().includes(needle) || row.label.toLowerCase().includes(needle);
  };
  const views = story.views.filter((v) => (!vintage || v.fund?.vintage === vintage) && (!strategy || v.fund?.strategy === strategy) && v.rows.some((r) => keepRow(v, r)));
  const a = story.attention;
  const total = story.total;

  return (
    <div className="acct-tab">
      <Section title={`Across funds · ${ctx.window.label}`}>
        <div className="acct-split-3">
          <Col title="Gross IRR spread across vehicles" aside={story.irrMedian != null ? <>median <Counted name="Median vehicle gross IRR" value={fmtRate(story.irrMedian)} formula="The middle gross IRR of the measured vehicles." rows={story.irrDots.map((d) => ({ label: d.label, value: fmtRate(d.group.gross?.irr) }))} /></> : undefined}>
            <DotStrip label="Gross IRR by vehicle" kind="rate" dots={story.irrDots.map((d) => ({ label: d.label, value: d.group.gross!.irr! }))} marker={story.irrMedian} />
            <p className="acct-muted">One dot per vehicle ({story.irrDots.length} measured). The line is the median.</p>
          </Col>
          <Col title="Gross → net spread" aside={`${story.spreadDots.length} with both`}>
            <DotStrip label="Net less gross IRR by vehicle" kind="bps" zero dots={story.spreadDots.map((d) => ({ label: d.label, value: d.spread }))} />
            <p className="acct-muted">Anything right of zero is a data question before it is a performance story.</p>
          </Col>
          <Col title={<>Needs attention · <Counted name="Vehicles needing attention" value={`${a.flagged} of ${a.vehicles}`} formula="Vehicles carrying at least one flag." /> vehicles</>}>
            {FLAG_ORDER.filter((k) => a.counts[k] > 0).map((k) => (
              <div key={k} className="acct-line">
                <span><button type="button" className={`acct-linkbtn${filter === k ? ' x-strong' : ''}`} title={FLAG_INFO[k].detail} onClick={() => onFilter(filter === k ? 'all' : k)}>{FLAG_INFO[k].label}</button></span>
                <span className="acct-line-value"><Counted name={FLAG_INFO[k].label} value={String(a.counts[k])} formula={FLAG_INFO[k].detail} /> →</span>
              </div>
            ))}
            {!a.flagged && <p className="acct-muted">No vehicle carries a flag.</p>}
          </Col>
        </div>
      </Section>

      <Section title="Fund families and vehicles" aside={`${story.views.length} families · ${a.vehicles} vehicles · gross to ${fmtDay(ctx.window.endDate)}, net from LP statements`}>
        <div className="x-toolbar">
          <label>Find <input className="x-search" type="search" value={find} placeholder="Fund, vehicle or manager" onChange={(e) => setFind(e.target.value)} /></label>
          <label>Vintage <select value={vintage} onChange={(e) => setVintage(e.target.value)}><option value="">All vintages</option>{vintages.map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
          <label>Strategy <select value={strategy} onChange={(e) => setStrategy(e.target.value)}><option value="">All strategies</option>{strategies.map((v) => <option key={v} value={v}>{words(v)}</option>)}</select></label>
          <Seg label="Show" value={filter === 'all' ? 'all' : 'attention'} onChange={(k) => onFilter(k as FundsFilter)} options={[{ key: 'all', label: `All ${a.vehicles}` }, { key: 'attention', label: `Needs attention ${a.flagged}` }]} />
          {filter !== 'all' && filter !== 'attention' && <Badge tone="warn">{FLAG_INFO[filter].label} <button type="button" className="x-chipx" aria-label="Clear the flag filter" onClick={() => onFilter('all')}>×</button></Badge>}
        </div>
        {!views.length ? <Empty>No family matches. Clear Find or a filter.</Empty> : (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Fund family and vehicles</th><th>Vintage · strategy</th><th className="num">Paid in</th><th className="num">Value</th><th className="num">Gross IRR</th><th className="num">Net IRR</th><th className="num">Gross → net</th><th className="num">TVPI</th><th className="num">DPI</th><th>Net basis</th></tr></thead>
              <tbody>
                {views.map((view) => {
                  const multi = view.rows.length > 1 || view.rows[0] !== view.family;
                  const isOpen = !closed.has(view.family.key);
                  const own = !multi;
                  return (
                    <Fragment key={view.family.key}>
                      <tr className={`x-parent${view.heldOut ? ' x-flagged' : ''}`}>
                        <td>
                          <div className="x-namerow">
                            {multi ? <Caret open={isOpen} onToggle={() => toggle(view.family.key)} label={`the vehicles of ${view.family.label}`} /> : <span className="x-sp" />}
                            <button type="button" className="acct-linkbtn x-strong" onClick={() => onFund(view.family.key)}>{view.family.label}</button>
                          </div>
                        </td>
                        <td><Vintage fund={view.fund} /></td>
                        <Cells ctx={ctx} group={view.family} fund={view.fund} flags={own ? flagsOf(view, view.family) : view.flags} basis={story.bases.get(`FAMILY|${view.family.key}`)} />
                      </tr>
                      {multi && isOpen && view.rows.filter((r) => keepRow(view, r)).map((r) => (
                        <tr key={r.key} className="x-child">
                          <td className="x-indent-1"><button type="button" className="acct-linkbtn" onClick={() => onFund(r.key)}>{r.label}</button></td>
                          <td />
                          <Cells ctx={ctx} group={r} fund={ctx.fund.get(r.key)} flags={view.vehicleFlags.get(r.key) ?? []} basis={story.bases.get(`FUND|${r.key}`)} />
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th>Firm total</th>
                  <th className="acct-muted">{story.heldOut.length ? `Net excludes ${story.heldOut.join(', ')}` : ''}</th>
                  <th className="num"><Metric ctx={ctx} group={total} basis="gross" k="paidIn" /></th>
                  <th className="num"><Metric ctx={ctx} group={total} basis="gross" k="closing" /></th>
                  <th className="num"><Metric ctx={ctx} group={total} basis="gross" k="irr" /></th>
                  <th className="num">{story.netTotal && (netCtx || !story.heldOut.length) ? <Metric ctx={netCtx ?? ctx} group={story.netTotal} basis="net" k="irr" /> : <span className="x-nil" title="Measuring without the held-out families">—</span>}</th>
                  <th className="num" />
                  <th className="num">{story.netTotal && (netCtx || !story.heldOut.length) ? <Metric ctx={netCtx ?? ctx} group={story.netTotal} basis="net" k="moic" /> : <span className="x-nil">—</span>}</th>
                  <th className="num">{story.netTotal && (netCtx || !story.heldOut.length) ? <Metric ctx={netCtx ?? ctx} group={story.netTotal} basis="net" k="dpi" /> : <span className="x-nil">—</span>}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="acct-muted">⚑ Net above gross over the same dates (gross measured to the last LP statement where net stops earlier). ⚠ {FLAG_INFO.implausibleTvpi.detail}</p>
      </Section>
    </div>
  );
}

// ---------- one vehicle ----------

/** One vehicle: what it paid, what it is worth, and which deals and tranches drove it. */
export function VehicleView({ ctx, fundId, onDeal }: { ctx: Ctx; fundId: string; onDeal: (id: string) => void }) {
  const story = useMemo(() => vehicleStory(ctx, fundId), [ctx, fundId]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  if (!story) return <Empty>This vehicle has nothing measured in this period.</Empty>;
  const g = story.group;
  const fund = ctx.fund.get(fundId);
  const family = fund && fund.familyId !== fund.id ? ctx.fund.get(fund.familyId) : undefined;
  // Net above gross over the same dates: gross is measured to the last LP statement where net stops earlier.
  const aboveGross = (spread(g) ?? 0) > 0;
  const matched = atNetEnd(ctx, g);
  const gain = g.gross?.gain;
  const value = g.gross?.closing;
  const toggle = (key: string) => setClosed((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const row = (key: string, name: React.ReactNode, sector: string | null, group: Group, cls: string, label: string) => (
    <tr key={key} className={cls}>
      <td>{name}</td>
      <td>{sector || <span className="x-nil">—</span>}</td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="paidIn" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="distributed" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="closing" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="gain" /></td>
      <td className="num"><ShareOf name={`Share of fund gain, ${label}`} part={group.gross?.gain} whole={gain} partLabel={`Gain, ${label}`} wholeLabel="Fund gain" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="irr" toned /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="moic" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="dpi" /></td>
      <td className="num"><ShareOf name={`Weight, ${label}`} part={group.gross?.closing} whole={value} partLabel={`Value, ${label}`} wholeLabel="Fund value" /></td>
    </tr>
  );
  return (
    <div className="acct-tab">
      <div className="x-subject">
        <h2 className="x-subject-title"><RecordLink path={`/funds/${fundId}/overview?view=fund`}>{family ? `${family.name}: ` : ''}{g.label}</RecordLink></h2>
        <span className="acct-muted"><Vintage fund={family ?? fund} /> · positions to {fmtDay(ctx.window.endDate)}</span>
      </div>
      <div className="acct-tiles">
        <Tile label="Paid in" sub={ctx.window.startDate ? 'opening value + calls' : 'calls since inception'}><Metric ctx={ctx} group={g} basis="gross" k="paidIn" /></Tile>
        <Tile label="Distributed" sub={<>DPI <Metric ctx={ctx} group={g} basis="gross" k="dpi" /></>}><Metric ctx={ctx} group={g} basis="gross" k="distributed" /></Tile>
        <Tile label="Value" sub={fmtDay(ctx.window.endDate)}><Metric ctx={ctx} group={g} basis="gross" k="closing" /></Tile>
        <Tile label="Gain" sub="value + dist − paid in"><Metric ctx={ctx} group={g} basis="gross" k="gain" /></Tile>
        <Tile label="Gross IRR" sub={<>MOIC <Metric ctx={ctx} group={g} basis="gross" k="moic" />{matched ? <> · <Metric ctx={matched.ctx} group={matched.group} basis="gross" k="irr" /> to {fmtDay(g.netEndDate)}</> : null}</>}><Metric ctx={ctx} group={g} basis="gross" k="irr" toned /></Tile>
        <Tile label="Net IRR" sub={g.net?.legs ? <>{story.statementEnd ? fmtDay(story.statementEnd) : 'LP statements'}{aboveGross ? ' · above gross ⚑' : ''}</> : 'No capital accounts'}><NetIrr ctx={ctx} group={g} fund={fund} /></Tile>
      </div>

      <Section title="Deal → tranche" aside={`${story.deals.length} deals${story.loose.count ? ` · ${story.loose.count} positions on no deal` : ''}`}>
        <div className="acct-tablewrap">
          <table className="acct-table x-table">
            <thead><tr><th>Deal / tranche</th><th>Sector</th><th className="num">Paid in</th><th className="num">Distributed</th><th className="num">Value</th><th className="num">Gain</th><th className="num">Share of fund gain</th><th className="num">Gross IRR</th><th className="num">MOIC</th><th className="num">DPI</th><th className="num">Weight</th></tr></thead>
            <tbody>
              {story.deals.map((d) => {
                const isOpen = !closed.has(d.dealId);
                return (
                  <Fragment key={d.dealId}>
                    {row(d.dealId, <div className="x-namerow">{d.tranches.length ? <Caret open={isOpen} onToggle={() => toggle(d.dealId)} label={`tranches of ${d.name}`} /> : <span className="x-sp" />}<button type="button" className="acct-linkbtn x-strong" onClick={() => onDeal(d.dealId)}>{d.name}</button></div>, d.sector, d.share, 'x-parent', d.name)}
                    {isOpen && d.tranches.map((t) => row(t.share.key, <span className="x-indent-1-inline">{t.name}</span>, null, t.share, 'x-child', `${d.name} ${t.name}`))}
                  </Fragment>
                );
              })}
              {story.loose.count > 0 && (
                <tr className="x-child">
                  <td>{story.loose.count === 1 ? '1 position' : `${story.loose.count} positions`} on no deal</td>
                  <td><span className="x-nil">—</span></td>
                  <td className="num"><Sum name="Paid in, positions on no deal" value={story.loose.paidIn} formula="Paid in of each position of the vehicle that sits on no deal tranche, added up." /></td>
                  <td className="num"><Sum name="Distributed, positions on no deal" value={story.loose.distributed} formula="Distributions of each position on no deal, added up." /></td>
                  <td className="num"><Sum name="Value, positions on no deal" value={story.loose.value} formula="Market value of each position on no deal, added up." /></td>
                  <td className="num"><Sum name="Gain, positions on no deal" value={story.loose.gain} formula="Gain of each position on no deal, added up." /></td>
                  <td className="num"><ShareOf name="Share of fund gain, positions on no deal" part={story.loose.gain} whole={gain} partLabel="Gain, positions on no deal" wholeLabel="Fund gain" /></td>
                  <td className="num"><span className="x-nil" title="Not pooled as one group">—</span></td>
                  <td className="num"><span className="x-nil">—</span></td>
                  <td className="num"><span className="x-nil">—</span></td>
                  <td className="num"><ShareOf name="Weight, positions on no deal" part={story.loose.value} whole={value} partLabel="Value, positions on no deal" wholeLabel="Fund value" /></td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <th>Fund total</th><th />
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="paidIn" /></th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="distributed" /></th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="closing" /></th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="gain" /></th>
                <th className="num">100%</th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="irr" /></th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="moic" /></th>
                <th className="num"><Metric ctx={ctx} group={g} basis="gross" k="dpi" /></th>
                <th className="num">100%</th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>

      <Section title="What this tells the PM">
        <div className="acct-split-2">
          <Col title="Reading">
            {story.notes.length ? story.notes.map((n) => <p key={n} className="x-prose">{n}</p>) : <p className="acct-muted">Nothing stands out.</p>}
          </Col>
          <Col title="Gross to net for this fund">
            <div className="x-bridge">
              <div><span className="acct-tile-label">{matched ? `Gross to ${fmtDay(g.netEndDate)}` : 'Gross'}</span><strong><Metric ctx={matched?.ctx ?? ctx} group={matched?.group ?? g} basis="gross" k="irr" /></strong></div>
              <div><span className="acct-tile-label">Fees and expenses</span><span className="acct-muted">Not recorded</span></div>
              <div><span className="acct-tile-label">Net</span><strong><NetIrr ctx={ctx} group={g} fund={fund} /></strong></div>
              <div><span className="acct-tile-label">Gross → net</span><strong><Spread ctx={ctx} group={g} /></strong></div>
            </div>
            <p className="acct-muted">{aboveGross ? 'Net is above gross over the same dates: fees, expenses and carry cannot explain it. Check the LP statements against the positions.' : `${matched ? `Net runs to the last LP statement, ${fmtDay(g.netEndDate)}, so gross is measured to the same date. ` : ''}Management fees, expenses and carry are not split out here, so the bridge shows the total drag only.`}</p>
          </Col>
        </div>
      </Section>
    </div>
  );
}
