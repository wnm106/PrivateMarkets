'use client';

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { Group } from '../lib/data';
import { fmtDay, fmtUsd, words } from '../lib/format';
import { dealStory, type DealStory, type PortfolioGroupBy, type PortfolioStory } from '../lib/stories';
import { fundLabel, fundOfShare, vehicleDeals, type Ctx, type DealNode } from '../lib/view';
import { Empty, RecordLink } from './common';
import { Caret, Counted, Metric, ShareOf } from './cells';
import { Badge, Col, Section, Seg, Tile } from './ui';

const VEHICLES_SHOWN = 3;

/** Paid in through DPI, the columns every row of the portfolio shows. */
export function FigureCells({ ctx, group }: { ctx: Ctx; group: Group }) {
  return (
    <>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="paidIn" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="distributed" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="closing" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="gain" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="irr" toned /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="moic" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="dpi" /></td>
    </>
  );
}

const FIGURE_HEADS = ['Paid in', 'Distributed', 'Value', 'Gain', 'Gross IRR', 'MOIC', 'DPI'];

function FirmShare({ group, total }: { group: Group; total: number }) {
  return <ShareOf name={`Share of firm value, ${group.label}`} part={group.gross?.closing} whole={total} partLabel={`Value, ${group.label}`} wholeLabel="Firm value" />;
}

function useOpen(initial: string[] = []) {
  const [open, setOpen] = useState<Set<string>>(new Set(initial));
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  return { open, toggle };
}

const matches = (needle: string, ...hay: Array<string | null | undefined>) => !needle || hay.some((h) => (h || '').toLowerCase().includes(needle));

/** Every deal across the vehicles that hold it, down to each instrument; or by vehicle, or by sector. */
export function PortfolioTab({ ctx, story, groupBy, onGroupBy, onDeal, onFund }: { ctx: Ctx; story: PortfolioStory; groupBy: PortfolioGroupBy; onGroupBy: (g: PortfolioGroupBy) => void; onDeal: (id: string) => void; onFund: (id: string) => void }) {
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const deals = story.deals;
  const { open, toggle } = useOpen(deals[0] ? [deals[0].deal.key] : []);
  const [more, setMore] = useState<Set<string>>(new Set());
  const total = story.valueTotal;
  const unmapped = ctx.book.positions.filter((p) => !p.sector).length;

  let body: ReactNode;
  if (groupBy === 'deal') {
    const shown = deals.filter((d) => matches(needle, d.deal.label, d.sector, ...d.vehicles.map((v) => v.share.label), ...d.tranches.map((t) => t.name)));
    body = shown.map((d) => <DealRows key={d.deal.key} ctx={ctx} node={d} total={total} open={open} toggle={toggle} showAll={more.has(d.deal.key) || Boolean(needle)} onMore={() => setMore((s) => new Set([...s, d.deal.key]))} onDeal={onDeal} onFund={onFund} />);
  } else if (groupBy === 'fund') {
    const vehicles = ctx.window.groups.filter((g) => g.dimension === 'FUND' && g.gross?.legs).sort((a, b) => (b.gross?.closing ?? 0) - (a.gross?.closing ?? 0));
    body = vehicles.filter((v) => matches(needle, v.label)).map((v) => {
      const { deals: fd } = vehicleDeals(ctx, v.key);
      const isOpen = open.has(`F|${v.key}`);
      return (
        <Fragment key={v.key}>
          <tr className="x-parent">
            <td><div className="x-namerow"><Caret open={isOpen} onToggle={() => toggle(`F|${v.key}`)} label={`deals in ${v.label}`} /><button type="button" className="acct-linkbtn" onClick={() => onFund(v.key)}>{fundLabel(ctx, v.key, v.label)}</button></div></td>
            <td>{words(ctx.fund.get(v.key)?.strategy) || <span className="x-nil">—</span>}</td>
            <td className="num"><Counted name={`Deals, ${v.label}`} value={String(fd.length)} formula="Deals with a measured position in this vehicle." /></td>
            <FigureCells ctx={ctx} group={v} />
            <td className="num"><FirmShare group={v} total={total} /></td>
          </tr>
          {isOpen && fd.map((d) => (
            <tr key={d.share.key} className="x-child">
              <td className="x-indent"><button type="button" className="acct-linkbtn" onClick={() => onDeal(d.dealId)}>{d.name}</button>{d.tranches.length > 0 && <small className="acct-sub">{d.tranches.map((t) => t.name).join(' · ')}</small>}</td>
              <td>{d.sector || <span className="x-nil">—</span>}</td>
              <td className="num"><span className="x-nil">—</span></td>
              <FigureCells ctx={ctx} group={d.share} />
              <td className="num"><FirmShare group={d.share} total={total} /></td>
            </tr>
          ))}
        </Fragment>
      );
    });
  } else {
    body = story.sectors.filter((s) => matches(needle, s.label)).map((s) => {
      const isOpen = open.has(`S|${s.key}`);
      const positions = s.positionIds.map((id) => ctx.group('POSITION', id)).filter((g): g is Group => Boolean(g)).sort((a, b) => (b.gross?.closing ?? 0) - (a.gross?.closing ?? 0));
      return (
        <Fragment key={s.key}>
          <tr className="x-parent">
            <td><div className="x-namerow"><Caret open={isOpen} onToggle={() => toggle(`S|${s.key}`)} label={`positions in ${s.label}`} /><b>{s.label}</b></div></td>
            <td><span className="x-nil">—</span></td>
            <td className="num"><Counted name={`Positions, ${s.label}`} value={String(positions.length)} formula="Measured positions whose issuer has this industry." /></td>
            <FigureCells ctx={ctx} group={s} />
            <td className="num"><FirmShare group={s} total={total} /></td>
          </tr>
          {isOpen && positions.slice(0, 60).map((p) => {
            const pos = ctx.position.get(p.key);
            return (
              <tr key={p.key} className="x-child">
                <td className="x-indent"><RecordLink path={`/positions/${p.key}`}>{p.label}</RecordLink><small className="acct-sub">{[ctx.fund.get(pos?.fundId ?? '')?.name, pos?.issuerName].filter(Boolean).join(' · ')}</small></td>
                <td>{pos?.dealId ? <button type="button" className="acct-linkbtn" onClick={() => onDeal(pos.dealId!)}>{ctx.deal.get(pos.dealId)?.name}</button> : <span className="x-nil">—</span>}</td>
                <td className="num"><span className="x-nil">—</span></td>
                <FigureCells ctx={ctx} group={p} />
                <td className="num"><FirmShare group={p} total={total} /></td>
              </tr>
            );
          })}
          {isOpen && positions.length > 60 && <tr className="x-child"><td className="x-indent acct-muted" colSpan={11}>{positions.length - 60} more positions: narrow with Find.</td></tr>}
        </Fragment>
      );
    });
  }

  const second = groupBy === 'deal' ? 'Sector' : groupBy === 'fund' ? 'Strategy' : 'Deal';
  const count = groupBy === 'deal' ? 'Vehicles' : groupBy === 'fund' ? 'Deals' : 'Positions';
  return (
    <div className="acct-tab">
      <Section
        title={`Portfolio: ${groupBy === 'deal' ? 'deal → vehicle → instrument' : groupBy === 'fund' ? 'vehicle → deal' : 'sector → position'}`}
        aside={`${deals.length} deals · ${ctx.window.groups.filter((g) => g.dimension === 'POSITION').length} positions · gross, ${ctx.window.startDate ? `${fmtDay(ctx.window.startDate)} to` : 'inception to'} ${fmtDay(ctx.window.endDate)}`}
      >
        <div className="x-toolbar">
          <Seg label="Group by" value={groupBy} onChange={onGroupBy} options={[{ key: 'deal', label: 'Deal' }, { key: 'fund', label: 'Fund' }, { key: 'sector', label: 'Sector' }]} />
          <label>Find <input className="x-search" type="search" value={find} placeholder="Deal, vehicle or instrument" onChange={(e) => setFind(e.target.value)} /></label>
          {unmapped > 0 && <Badge tone="warn" title="Positions whose issuer has no MOODYS_INDUSTRY_CODE">Industry not mapped on {unmapped} positions</Badge>}
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table x-table">
            <thead><tr><th>{groupBy === 'deal' ? 'Deal / vehicle / instrument' : groupBy === 'fund' ? 'Vehicle / deal' : 'Sector / position'}</th><th>{second}</th><th className="num">{count}</th>{FIGURE_HEADS.map((h) => <th key={h} className="num">{h}</th>)}<th className="num">% of firm</th></tr></thead>
            <tbody>{body}</tbody>
            <tfoot>
              <tr><th>Firm total</th><th /><th className="num" />
                <FigureCells ctx={ctx} group={story.total} />
                <th className="num">100%</th>
              </tr>
            </tfoot>
          </table>
        </div>
        {!deals.length && <Empty>No deal has a measured position in this period.</Empty>}
        {story.noDeal.count > 0 && <p className="acct-muted">{story.noDeal.count} measured positions ({fmtUsd(story.noDeal.value)} of value) sit on no deal tranche: they are in the firm total and under Fund and Sector, not under a deal.</p>}
      </Section>
    </div>
  );
}

function DealRows({ ctx, node, total, open, toggle, showAll, onMore, onDeal, onFund }: { ctx: Ctx; node: DealNode; total: number; open: Set<string>; toggle: (k: string) => void; showAll: boolean; onMore: () => void; onDeal: (id: string) => void; onFund: (id: string) => void }) {
  const d = node.deal;
  const isOpen = open.has(d.key);
  const vehicles = showAll ? node.vehicles : node.vehicles.slice(0, VEHICLES_SHOWN);
  const hidden = node.vehicles.slice(vehicles.length);
  const issuers = [...new Set(d.positionIds.map((id) => ctx.position.get(id)?.issuerName).filter(Boolean))];
  return (
    <>
      <tr className="x-parent">
        <td>
          <div className="x-namerow">
            <Caret open={isOpen} onToggle={() => toggle(d.key)} label={`vehicles holding ${d.label}`} />
            <div className="x-namebox"><button type="button" className="acct-linkbtn x-strong" onClick={() => onDeal(d.key)}>{d.label}</button>{issuers.length > 0 && <small>{issuers.slice(0, 2).join(', ')}{issuers.length > 2 ? ` +${issuers.length - 2}` : ''}</small>}</div>
          </div>
        </td>
        <td>{node.sector || <span className="x-nil">—</span>}</td>
        <td className="num"><Counted name={`Vehicles, ${d.label}`} value={String(node.vehicles.length)} formula="Vehicles with a measured position on one of the deal's tranches." rows={node.vehicles.map((v) => ({ label: v.share.label, value: fmtUsd(v.share.gross?.closing) }))} /></td>
        <FigureCells ctx={ctx} group={d} />
        <td className="num"><FirmShare group={d} total={total} /></td>
      </tr>
      {isOpen && vehicles.map((v) => {
        const key = `V|${v.share.key}`;
        const vOpen = open.has(key);
        return (
          <Fragment key={v.share.key}>
            <tr className="x-child">
              <td className="x-indent-1"><div className="x-namerow">{v.instruments.length ? <Caret open={vOpen} onToggle={() => toggle(key)} label={`instruments of ${d.label} in ${v.share.label}`} /> : <span className="x-sp" />}<button type="button" className="acct-linkbtn" onClick={() => onFund(fundOfShare(v.share))}>{v.share.label}</button></div></td>
              <td><span className="x-nil">—</span></td>
              <td className="num"><span className="x-nil">—</span></td>
              <FigureCells ctx={ctx} group={v.share} />
              <td className="num"><FirmShare group={v.share} total={total} /></td>
            </tr>
            {vOpen && v.instruments.map((i) => (
              <tr key={i.share.key} className="x-child x-grandchild">
                <td className="x-indent-2">{i.name}</td>
                <td><span className="x-nil">—</span></td>
                <td className="num"><span className="x-nil">—</span></td>
                <FigureCells ctx={ctx} group={i.share} />
                <td className="num"><FirmShare group={i.share} total={total} /></td>
              </tr>
            ))}
          </Fragment>
        );
      })}
      {isOpen && hidden.length > 0 && (
        <tr className="x-child"><td className="x-indent-1" colSpan={11}><button type="button" className="acct-linkbtn" onClick={onMore}>Show {hidden.length} more vehicle{hidden.length === 1 ? '' : 's'}</button> <span className="acct-muted">({fmtUsd(hidden.reduce((s, v) => s + (v.share.gross?.closing ?? 0), 0))} of value)</span></td></tr>
      )}
    </>
  );
}

// ---------- one deal ----------

export type DealLayout = 'tranche' | 'fund' | 'matrix';

/** One deal consolidated: its tranches and the funds that hold them, checked against each other. */
export function DealView({ ctx, dealId, layout, onLayout, onFund }: { ctx: Ctx; dealId: string; layout: DealLayout; onLayout: (l: DealLayout) => void; onFund: (id: string) => void }) {
  const story = useMemo(() => dealStory(ctx, dealId), [ctx, dealId]);
  const { open, toggle } = useOpen((story?.node.tranches ?? []).map((t) => t.tranche.key).concat((story?.node.vehicles ?? []).map((v) => v.share.key)));
  if (!story) return <Empty>This deal has no measured position in this period.</Empty>;
  const { node } = story;
  const d = node.deal;
  const issuers = [...new Set(d.positionIds.map((id) => ctx.position.get(id)?.issuerName).filter(Boolean))];
  return (
    <div className="acct-tab">
      <div className="x-subject">
        <h2 className="x-subject-title"><RecordLink path={`/deals/${d.key}`}>{d.label}</RecordLink></h2>
        <span className="acct-muted">{[issuers.join(', '), node.sector].filter(Boolean).join(' · ')} · held in {node.vehicles.length} vehicle{node.vehicles.length === 1 ? '' : 's'} across {node.families} fund famil{node.families === 1 ? 'y' : 'ies'} · consolidated, gross</span>
      </div>
      <div className="acct-tiles">
        <Tile label="Deal paid in" sub="all funds, all tranches"><Metric ctx={ctx} group={d} basis="gross" k="paidIn" /></Tile>
        <Tile label="Distributed" sub={<>DPI <Metric ctx={ctx} group={d} basis="gross" k="dpi" /></>}><Metric ctx={ctx} group={d} basis="gross" k="distributed" /></Tile>
        <Tile label="Value" sub={fmtDay(ctx.window.endDate)}><Metric ctx={ctx} group={d} basis="gross" k="closing" /></Tile>
        <Tile label="Gain" sub={<><ShareOf name={`Share of firm value, ${d.label}`} part={d.gross?.closing} whole={ctx.window.total.gross?.closing} partLabel={`Value, ${d.label}`} wholeLabel="Firm value" /> of firm value</>}><Metric ctx={ctx} group={d} basis="gross" k="gain" /></Tile>
        <Tile label="Deal gross IRR" sub="pooled cash flows"><Metric ctx={ctx} group={d} basis="gross" k="irr" toned /></Tile>
        <Tile label="Deal MOIC" sub={`${node.tranches.length} tranche${node.tranches.length === 1 ? '' : 's'}`}><Metric ctx={ctx} group={d} basis="gross" k="moic" /></Tile>
      </div>

      <Section title={layout === 'tranche' ? 'Tranche → holding fund' : layout === 'fund' ? 'Holding fund → tranche' : 'Where each tranche sits'} aside={<Seg label="Layout" value={layout} onChange={onLayout} options={[{ key: 'tranche', label: 'Tranche → fund' }, { key: 'fund', label: 'Fund → tranche' }, { key: 'matrix', label: 'Matrix' }]} />}>
        {layout === 'matrix' ? <Matrix ctx={ctx} story={story} onFund={onFund} /> : (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>{layout === 'tranche' ? 'Tranche / holding fund' : 'Holding fund / tranche'}</th><th className="num">Paid in</th><th className="num">Distributed</th><th className="num">Value</th><th className="num">{layout === 'tranche' ? 'Share of tranche' : 'Share of deal'}</th><th className="num">Gross IRR</th><th className="num">MOIC</th><th className="num">DPI</th>{layout === 'tranche' && <th>Check</th>}</tr></thead>
              <tbody>
                <tr className="x-total-row"><td><b>{d.label} · deal total</b></td><Short ctx={ctx} group={d} /><td className="num" /><Rates ctx={ctx} group={d} />{layout === 'tranche' && <td />}</tr>
                {layout === 'tranche' ? node.tranches.map((t) => (
                  <Fragment key={t.tranche.key}>
                    <tr className="x-parent">
                      <td><div className="x-namerow"><Caret open={open.has(t.tranche.key)} onToggle={() => toggle(t.tranche.key)} label={`funds holding ${t.name}`} /><b>{t.name}</b> <span className="acct-muted">{t.funds.length} fund{t.funds.length === 1 ? '' : 's'}</span></div></td>
                      <Short ctx={ctx} group={t.tranche} />
                      <td className="num"><ShareOf name={`Share of deal paid in, ${t.name}`} part={t.tranche.gross?.paidIn} whole={d.gross?.paidIn} partLabel={`Paid in, ${t.name}`} wholeLabel="Deal paid in" /> of deal</td>
                      <Rates ctx={ctx} group={t.tranche} />
                      <td />
                    </tr>
                    {open.has(t.tranche.key) && t.funds.map((f) => {
                      const check = story.checks.get(f.key);
                      return (
                        <tr key={f.key} className="x-child">
                          <td className="x-indent-1"><button type="button" className="acct-linkbtn" onClick={() => onFund(fundOfShare(f))}>{f.label}</button></td>
                          <Short ctx={ctx} group={f} />
                          <td className="num"><ShareOf name={`Share of tranche paid in, ${f.label}`} part={f.gross?.paidIn} whole={t.tranche.gross?.paidIn} partLabel={`Paid in, ${f.label}`} wholeLabel={`Paid in, ${t.name}`} /></td>
                          <Rates ctx={ctx} group={f} />
                          <td>{check?.gap == null ? <span className="x-nil">—</span> : <Counted name={`Check against the tranche, ${f.label}`} value={check.matches ? 'matches tranche' : `${check.gap > 0 ? '+' : '−'}${Math.abs(Math.round(check.gap * 10000))}bps vs tranche`} formula="The fund's gross IRR on this tranche less the tranche's pooled gross IRR. Within 5bps reads as a match; more means the fund bought in later or at a different price." />}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                )) : node.vehicles.map((v) => (
                  <Fragment key={v.share.key}>
                    <tr className="x-parent">
                      <td><div className="x-namerow"><Caret open={open.has(v.share.key)} onToggle={() => toggle(v.share.key)} label={`tranches ${v.share.label} holds`} /><button type="button" className="acct-linkbtn" onClick={() => onFund(fundOfShare(v.share))}>{v.share.label}</button></div></td>
                      <Short ctx={ctx} group={v.share} />
                      <td className="num"><ShareOf name={`Share of deal paid in, ${v.share.label}`} part={v.share.gross?.paidIn} whole={d.gross?.paidIn} partLabel={`Paid in, ${v.share.label}`} wholeLabel="Deal paid in" /></td>
                      <Rates ctx={ctx} group={v.share} />
                    </tr>
                    {open.has(v.share.key) && v.instruments.map((i) => (
                      <tr key={i.share.key} className="x-child">
                        <td className="x-indent-1">{i.name}</td>
                        <Short ctx={ctx} group={i.share} />
                        <td className="num"><ShareOf name={`Share of deal paid in, ${v.share.label} ${i.name}`} part={i.share.gross?.paidIn} whole={d.gross?.paidIn} partLabel={`Paid in, ${i.name} in ${v.share.label}`} wholeLabel="Deal paid in" /></td>
                        <Rates ctx={ctx} group={i.share} />
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="How the consolidation works">
        <div className="acct-split-2">
          <Col title="Pooling">
            <p className="x-prose">Each tranche pools the cash flows of every fund that holds it, so its IRR is one number for the instrument. The deal IRR pools all tranches. Fund rows are checked against their tranche: a fund that bought in later or at a different price shows up as a mismatch.</p>
            {story.comparison && <p className="x-prose">{story.comparison}</p>}
          </Col>
          <Col title="Credit terms">
            <p className="acct-muted">Spread, net leverage, covenant headroom, undrawn delayed-draw commitment and the last mark date are not part of the performance book yet. Open the deal page for its terms.</p>
            <RecordLink path={`/deals/${d.key}`} className="acct-linkbtn">Open the deal page</RecordLink>
          </Col>
        </div>
      </Section>
    </div>
  );
}

function Short({ ctx, group }: { ctx: Ctx; group: Group }) {
  return (
    <>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="paidIn" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="distributed" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="closing" /></td>
    </>
  );
}

function Rates({ ctx, group }: { ctx: Ctx; group: Group }) {
  return (
    <>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="irr" toned /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="moic" /></td>
      <td className="num"><Metric ctx={ctx} group={group} basis="gross" k="dpi" /></td>
    </>
  );
}

/** Paid in by tranche and holding fund; a darker cell is a bigger holding. */
function Matrix({ ctx, story, onFund }: { ctx: Ctx; story: DealStory; onFund: (id: string) => void }) {
  const { funds, rows } = story.matrix;
  const peak = Math.max(1, ...rows.flatMap((r) => r.cells.map((c) => c?.gross?.paidIn ?? 0)));
  return (
    <>
      <p className="acct-muted">Paid in. Darker means a bigger holding.</p>
      <div className="acct-tablewrap">
        <table className="acct-table x-matrix">
          <thead><tr><th>Tranche</th>{funds.map((f) => <th key={f.fundId} className="num"><button type="button" className="acct-linkbtn" onClick={() => onFund(f.fundId)}>{f.name}</button></th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.trancheId}>
                <td><b>{r.name}</b></td>
                {r.cells.map((c, i) => {
                  const v = c?.gross?.paidIn ?? 0;
                  const alpha = c ? 0.08 + 0.5 * (v / peak) : 0;
                  return (
                    <td key={funds[i].fundId} className="num" style={c ? { background: `color-mix(in srgb, var(--accent) ${Math.round(alpha * 100)}%, var(--surface))` } : undefined}>
                      {c ? <Metric ctx={ctx} group={c} basis="gross" k="paidIn" /> : <span className="x-nil" title="Not held">·</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
