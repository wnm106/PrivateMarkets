'use client';

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { Group } from '../lib/data';
import { fmtDay, fmtUsd, words } from '../lib/format';
import { dealStory, portfolioStory, type DealStory, type PortfolioGroupBy, type PortfolioStory, type UnmeasuredDeal } from '../lib/stories';
import type { OverviewScope, ScopeNode } from '../lib/scope';
import { ScopeTree } from './ScopeTree';
import { dealSecurities, fundLabel, fundVehicles, fundOfShare, sectorDealSecurities, vehicleDealSecurities, vehiclesOf, type Ctx, type DealSecurities } from '../lib/view';
import { Empty, Loading, RecordLink } from './common';
import { Caret, Counted, Metric, ShareOf } from './cells';
import { Badge, Col, Section, Seg, Tile } from './ui';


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

/** What the share column divides by: the firm's value, or the family's or fund's being measured. */
const wholeOf = (scope: OverviewScope) => (scope.level === 'firm' ? 'firm' : scope.noun);

function FirmShare({ group, total, scope }: { group: Group; total: number; scope: OverviewScope }) {
  const whole = wholeOf(scope);
  return <ShareOf name={`Share of ${whole} value, ${group.label}`} part={group.gross?.closing} whole={total} partLabel={`Value, ${group.label}`} wholeLabel={scope.level === 'firm' ? 'Firm value' : `Value, ${scope.name}`} />;
}

function useOpen(initial: string[] = []) {
  const [open, setOpen] = useState<Set<string>>(new Set(initial));
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  return { open, toggle };
}

const matches = (needle: string, ...hay: Array<string | null | undefined>) => !needle || hay.some((h) => (h || '').toLowerCase().includes(needle));
const nil = <span className="x-nil">—</span>;
const LEVEL_CLASS = ['x-parent', 'x-child', 'x-child x-grandchild'];
const INDENT_CLASS = ['', 'x-indent-1', 'x-indent-2'];

/** One row of the portfolio tree: a caret when it has rows under it, its name, two text columns and the figures. */
function TreeRow({ ctx, scope, group, total, level, name, second, count, caret }: { ctx: Ctx; scope: OverviewScope; group: Group; total: number; level: 0 | 1 | 2; name: ReactNode; second: ReactNode; count: ReactNode; caret?: { open: boolean; onToggle: () => void; label: string } | null }) {
  return (
    <tr className={LEVEL_CLASS[level]}>
      <td className={INDENT_CLASS[level] || undefined}><div className="x-namerow">{caret ? <Caret {...caret} /> : level < 2 && <span className="x-sp" />}{name}</div></td>
      <td>{second}</td>
      <td className="num">{count}</td>
      <FigureCells ctx={ctx} group={group} />
      <td className="num"><FirmShare group={group} total={total} scope={scope} /></td>
    </tr>
  );
}

/** Which vehicles a deal or security row's positions sit in. Right-click lists them. */
function HeldIn({ ctx, group, name }: { ctx: Ctx; group: Group; name: string }) {
  const vehicles = vehiclesOf(ctx, group);
  if (!vehicles.length) return nil;
  return <Counted name={`Vehicles holding ${name}`} value={vehicles.length === 1 ? vehicles[0] : `${vehicles.length} vehicles`} formula="The vehicles whose measured positions make up this row." rows={vehicles.map((v) => ({ label: v, value: '' }))} />;
}

/** A deal under a vehicle or a sector, then each of its securities. */
function DealBranch({ ctx, scope, d, total, open, toggle, keyPrefix, second, onDeal }: { ctx: Ctx; scope: OverviewScope; d: DealSecurities; total: number; open: Set<string>; toggle: (k: string) => void; keyPrefix: string; second: (row: Group, name: string) => ReactNode; onDeal: (id: string) => void }) {
  const key = `${keyPrefix}|${d.dealId}`;
  const isOpen = open.has(key);
  return (
    <>
      <TreeRow ctx={ctx} scope={scope} group={d.group} total={total} level={1}
        caret={d.securities.length ? { open: isOpen, onToggle: () => toggle(key), label: `securities of ${d.name}` } : null}
        name={<button type="button" className="acct-linkbtn" onClick={() => onDeal(d.dealId)}>{d.name}</button>}
        second={second(d.group, d.name)}
        count={<Counted name={`Securities, ${d.name}`} value={String(d.securities.length)} formula="Securities of this deal held in this row, each measured on its own." rows={d.securities.map((s) => ({ label: s.name, value: fmtUsd(s.group.gross?.closing) }))} />}
      />
      {isOpen && d.securities.map((s) => (
        <TreeRow key={s.group.key} ctx={ctx} scope={scope} group={s.group} total={total} level={2}
          name={s.trancheId ? <span>{s.name}</span> : <RecordLink path={`/positions/${s.group.key}`}>{s.name}</RecordLink>}
          second={second(s.group, s.name)} count={nil} />
      ))}
    </>
  );
}

/** A position on no deal, under its vehicle or sector. */
function LooseRow({ ctx, scope, p, total, second }: { ctx: Ctx; scope: OverviewScope; p: Group; total: number; second: ReactNode }) {
  return <TreeRow ctx={ctx} scope={scope} group={p} total={total} level={1} name={<RecordLink path={`/positions/${p.key}`}>{ctx.position.get(p.key)?.name || p.label}</RecordLink>} second={second} count={nil} />;
}

const TITLES: Record<PortfolioGroupBy, { title: string; name: string; second: string; count: string; find: string }> = {
  deal: { title: 'deal → security', name: 'Deal / security', second: 'Sector', count: 'Securities', find: 'Deal or security' },
  fund: { title: 'vehicle → deal → security', name: 'Vehicle / deal / security', second: 'Strategy / sector', count: 'Deals / securities', find: 'Vehicle, deal or security' },
  sector: { title: 'sector → deal → security', name: 'Sector / deal / security', second: 'Held in', count: 'Deals / securities', find: 'Sector, deal or security' },
};

/** Deals on file in the funds measured with nothing put in during the period: one collapsed group under the measured rows. */
function NotMeasuredRows({ list, scope, needle }: { list: UnmeasuredDeal[]; scope: OverviewScope; needle: string }) {
  const [isOpen, setOpen] = useState(false);
  const shown = list.filter((d) => matches(needle, d.name));
  if (!shown.length) return null;
  const where = scope.level === 'firm' ? 'these funds' : scope.name;
  const reason = (d: UnmeasuredDeal) => [d.valueOnly ? `${d.valueOnly} with a value but nothing put in` : '', d.empty ? `${d.empty} with no cash flow or value` : ''].filter(Boolean).join(', ');
  return (
    <>
      <tr className="x-parent x-unmeasured">
        <td><div className="x-namerow"><Caret open={isOpen} onToggle={() => setOpen(!isOpen)} label="deals not measured in this period" /><span>Not measured in this period</span></div></td>
        <td className="acct-muted">On file in {where}, no money put in</td>
        <td className="num"><Counted name="Deals not measured in this period" value={String(shown.length)} formula={`Deals with positions in ${where} whose positions had no money put in during the period, so no return can be measured. They are in no figure on this tab.`} rows={shown.map((d) => ({ label: d.name, value: reason(d) }))} /></td>
        <td colSpan={FIGURE_HEADS.length + 1} className="acct-muted">Left out of every figure</td>
      </tr>
      {isOpen && shown.map((d) => (
        <tr key={d.dealId} className="x-child x-unmeasured">
          <td className="x-indent-1"><RecordLink path={`/deals/${d.dealId}`}>{d.name}</RecordLink></td>
          <td className="acct-muted">Positions: {reason(d)}</td>
          <td className="num"><Counted name={`Positions, ${d.name}`} value={String(d.valueOnly + d.empty)} formula="Positions on this deal in the funds measured, none with money put in during the period." rows={[{ label: 'Value but nothing put in', value: String(d.valueOnly) }, { label: 'No cash flow or value', value: String(d.empty) }]} /></td>
          <td colSpan={FIGURE_HEADS.length + 1} />
        </tr>
      ))}
    </>
  );
}

/** Every deal down to each security; or by vehicle, then deal, then security; or by sector, then deal, then security; measured over the funds picked in the tree. */
export function PortfolioTab({ tree, selected, onScope, scope, loading, ctx, groupBy, onGroupBy, onDeal, onFund }: {
  tree: ScopeNode[];
  selected: string | null;
  onScope: (key: string | null) => void;
  scope: OverviewScope;
  /** The chosen scope is being measured: its figures are not in yet. */
  loading: boolean;
  ctx: Ctx | null;
  groupBy: PortfolioGroupBy;
  onGroupBy: (g: PortfolioGroupBy) => void;
  onDeal: (id: string) => void;
  onFund: (id: string) => void;
}) {
  const story = useMemo(() => (ctx ? portfolioStory(ctx) : null), [ctx]);
  return (
    <div className="x-scope-layout">
      <ScopeTree tree={tree} selected={selected} onSelect={onScope} />
      {ctx && story
        ? <PortfolioPanel ctx={ctx} story={story} scope={scope} groupBy={groupBy} onGroupBy={onGroupBy} onDeal={onDeal} onFund={onFund} />
        : <div className="acct-tab">{loading ? <Loading text="Measuring the funds you picked…" /> : <Empty>Nothing came back for this pick.</Empty>}</div>}
    </div>
  );
}

function PortfolioPanel({ ctx, story, scope, groupBy, onGroupBy, onDeal, onFund }: { ctx: Ctx; story: PortfolioStory; scope: OverviewScope; groupBy: PortfolioGroupBy; onGroupBy: (g: PortfolioGroupBy) => void; onDeal: (id: string) => void; onFund: (id: string) => void }) {
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const deals = story.deals;
  const { open, toggle } = useOpen(deals[0] ? [deals[0].deal.key] : []);
  const total = story.valueTotal;
  const unmapped = story.unmapped;
  const measuredPositions = ctx.window.total.gross?.legs ?? 0;
  const dealHit = (d: DealSecurities) => matches(needle, d.name, ...d.securities.map((s) => s.name));

  let body: ReactNode;
  if (groupBy === 'deal') {
    body = deals.map((node) => ({ node, securities: dealSecurities(ctx, node), name: ctx.deal.get(node.deal.key)?.name || node.deal.label }))
      .filter((x) => matches(needle, x.name, x.node.sector, ...x.securities.map((s) => s.name)))
      .map(({ node, securities, name }) => {
        const d = node.deal;
        const isOpen = open.has(d.key);
        // The issuer is shown under the deal only where it says something the deal's name does not.
        const issuers = [...new Set(d.positionIds.map((id) => ctx.position.get(id)?.issuerName).filter((n): n is string => Boolean(n) && n!.trim().toLowerCase() !== name.trim().toLowerCase()))];
        return (
          <Fragment key={d.key}>
            <TreeRow ctx={ctx} scope={scope} group={d} total={total} level={0}
              caret={securities.length ? { open: isOpen, onToggle: () => toggle(d.key), label: `securities of ${name}` } : null}
              name={<div className="x-namebox"><button type="button" className="acct-linkbtn x-strong" onClick={() => onDeal(d.key)}>{name}</button>{issuers.length > 0 && <small>{issuers.slice(0, 2).join(', ')}{issuers.length > 2 ? ` +${issuers.length - 2}` : ''}</small>}</div>}
              second={node.sector || nil}
              count={<Counted name={`Securities, ${name}`} value={String(securities.length)} formula={`Securities of this deal with a measured position in ${scope.level === 'firm' ? 'any vehicle' : scope.name}, each pooled across every vehicle that holds it.`} rows={securities.map((s) => ({ label: s.name, value: fmtUsd(s.group.gross?.closing) }))} />}
            />
            {isOpen && securities.map((s) => (
              <TreeRow key={s.group.key} ctx={ctx} scope={scope} group={s.group} total={total} level={1}
                name={s.trancheId ? <span>{s.name}</span> : <RecordLink path={`/positions/${s.group.key}`}>{s.name}</RecordLink>}
                second={nil} count={nil} />
            ))}
          </Fragment>
        );
      });
  } else if (groupBy === 'fund') {
    body = fundVehicles(ctx).map((v) => ({ v, tree: vehicleDealSecurities(ctx, v.key), name: fundLabel(ctx, v.key, v.label) }))
      .filter(({ tree, name }) => matches(needle, name) || tree.deals.some(dealHit))
      .map(({ v, tree, name }) => {
        const key = `F|${v.key}`;
        const isOpen = open.has(key);
        const shownDeals = needle && !matches(needle, name) ? tree.deals.filter(dealHit) : tree.deals;
        return (
          <Fragment key={v.key}>
            <TreeRow ctx={ctx} scope={scope} group={v} total={total} level={0}
              caret={{ open: isOpen, onToggle: () => toggle(key), label: `deals in ${name}` }}
              name={<button type="button" className="acct-linkbtn" onClick={() => onFund(v.key)}>{name}</button>}
              second={words(ctx.fund.get(v.key)?.strategy) || nil}
              count={<Counted name={`Deals, ${name}`} value={String(tree.deals.length)} formula="Deals with a measured position in this vehicle." rows={tree.deals.map((d) => ({ label: d.name, value: fmtUsd(d.group.gross?.closing) }))} />}
            />
            {isOpen && shownDeals.map((d) => <DealBranch key={d.group.key} ctx={ctx} scope={scope} d={d} total={total} open={open} toggle={toggle} keyPrefix={`F|${v.key}`} second={(row) => (row === d.group ? d.sector || nil : nil)} onDeal={onDeal} />)}
            {isOpen && !needle && tree.loose.map((p) => <LooseRow key={p.key} ctx={ctx} scope={scope} p={p} total={total} second={<span className="acct-muted">No deal</span>} />)}
          </Fragment>
        );
      });
  } else {
    body = story.sectors.map((s) => ({ s, tree: sectorDealSecurities(ctx, s.key) }))
      .filter(({ s, tree }) => matches(needle, s.label) || tree.deals.some(dealHit))
      .map(({ s, tree }) => {
        const key = `S|${s.key}`;
        const isOpen = open.has(key);
        const shownDeals = needle && !matches(needle, s.label) ? tree.deals.filter(dealHit) : tree.deals;
        return (
          <Fragment key={s.key}>
            <TreeRow ctx={ctx} scope={scope} group={s} total={total} level={0}
              caret={{ open: isOpen, onToggle: () => toggle(key), label: `deals in ${s.label}` }}
              name={<b>{s.label}</b>}
              second={<HeldIn ctx={ctx} group={s} name={s.label} />}
              count={<Counted name={`Deals, ${s.label}`} value={String(tree.deals.length)} formula="Deals with a measured position whose issuer has this industry." rows={tree.deals.map((d) => ({ label: d.name, value: fmtUsd(d.group.gross?.closing) }))} />}
            />
            {isOpen && shownDeals.map((d) => <DealBranch key={d.group.key} ctx={ctx} scope={scope} d={d} total={total} open={open} toggle={toggle} keyPrefix={`S|${s.key}`} second={(row, name) => <HeldIn ctx={ctx} group={row} name={name} />} onDeal={onDeal} />)}
            {isOpen && !needle && tree.loose.map((p) => <LooseRow key={p.key} ctx={ctx} scope={scope} p={p} total={total} second={<HeldIn ctx={ctx} group={p} name={p.label} />} />)}
          </Fragment>
        );
      });
  }

  const t = TITLES[groupBy];
  return (
    <div className="acct-tab">
      <div className="x-scope-head">
        <h2 className="x-scope-name">{scope.level === 'firm' ? 'All funds' : scope.name}</h2>
        <span className="acct-muted">
          <Counted name={`Deals measured, ${scope.name}`} value={`${deals.length} deal${deals.length === 1 ? '' : 's'}`} formula="Deals with at least one position that had money put in during the period." rows={deals.map((d) => ({ label: ctx.deal.get(d.deal.key)?.name || d.deal.label, value: fmtUsd(d.deal.gross?.closing) }))} />
          {' · '}
          <Counted name={`Positions measured, ${scope.name}`} value={`${measuredPositions.toLocaleString('en-US')} position${measuredPositions === 1 ? '' : 's'} measured`} formula="Positions pooled into the figures: money put in during the period. The same count as Coverage on Overview." />
          {' · '}gross, {ctx.window.startDate ? `${fmtDay(ctx.window.startDate)} to` : 'inception to'} {fmtDay(ctx.window.endDate)}
        </span>
      </div>
      <Section title={`Portfolio: ${t.title}`}>
        <div className="x-toolbar">
          <Seg label="Group by" value={groupBy} onChange={onGroupBy} options={[{ key: 'deal', label: 'Deal' }, { key: 'fund', label: 'Fund' }, { key: 'sector', label: 'Sector' }]} />
          <label>Find <input className="x-search" type="search" value={find} placeholder={t.find} onChange={(e) => setFind(e.target.value)} /></label>
          {unmapped > 0 && <Badge tone="warn" title="Measured positions whose issuer has no MOODYS_INDUSTRY_CODE; they sit under Unclassified">Industry not mapped on {unmapped} measured position{unmapped === 1 ? '' : 's'}</Badge>}
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table x-table">
            <thead><tr><th>{t.name}</th><th>{t.second}</th><th className="num">{t.count}</th>{FIGURE_HEADS.map((h) => <th key={h} className="num">{h}</th>)}<th className="num">% of {wholeOf(scope)}</th></tr></thead>
            <tbody>{body}<NotMeasuredRows list={story.notMeasured} scope={scope} needle={needle} /></tbody>
            <tfoot>
              <tr><th>{scope.level === 'firm' ? 'Total, all funds' : `Total, ${scope.name}`}</th><th /><th className="num" />
                <FigureCells ctx={ctx} group={story.total} />
                <th className="num">100%</th>
              </tr>
            </tfoot>
          </table>
        </div>
        {!deals.length && <Empty>No deal has a measured position in this period.</Empty>}
        {story.noDeal.count > 0 && <p className="acct-muted">{story.noDeal.count} measured position{story.noDeal.count === 1 ? '' : 's'} ({fmtUsd(story.noDeal.value)} of value) {story.noDeal.count === 1 ? 'sits' : 'sit'} on no deal: they are in the total and listed under their vehicle (Fund) and sector (Sector), not under a deal.</p>}
      </Section>
    </div>
  );
}

// ---------- one deal ----------

export type DealLayout = 'tranche' | 'fund' | 'matrix';

/** One deal consolidated: its tranches and the funds that hold them, checked against each other. */
export function DealView({ ctx, scope, dealId, layout, onLayout, onFund }: { ctx: Ctx; scope: OverviewScope; dealId: string; layout: DealLayout; onLayout: (l: DealLayout) => void; onFund: (id: string) => void }) {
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
        <Tile label="Deal paid in" sub={scope.level === 'firm' ? 'all funds, all tranches' : `${scope.name}, all tranches`}><Metric ctx={ctx} group={d} basis="gross" k="paidIn" /></Tile>
        <Tile label="Distributed" sub={<>DPI <Metric ctx={ctx} group={d} basis="gross" k="dpi" /></>}><Metric ctx={ctx} group={d} basis="gross" k="distributed" /></Tile>
        <Tile label="Value" sub={fmtDay(ctx.window.endDate)}><Metric ctx={ctx} group={d} basis="gross" k="closing" /></Tile>
        <Tile label="Gain" sub={<><FirmShare group={d} total={ctx.window.total.gross?.closing ?? 0} scope={scope} /> of {wholeOf(scope)} value</>}><Metric ctx={ctx} group={d} basis="gross" k="gain" /></Tile>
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
