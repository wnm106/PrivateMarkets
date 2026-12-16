'use client';

import type { Fund, Group } from '../lib/data';
import { ATTR } from '../lib/data';
import { fmtBps, fmtDay, fmtRange, fmtRate, fmtShare } from '../lib/format';
import { countHow } from '../lib/how';
import { STANDARD_PERIODS } from '../lib/adhoc';
import type { OverviewStory } from '../lib/stories';
import type { TabKey } from '../lib/tab-info';
import { grossForNet, type Ctx } from '../lib/view';
import { BoundOr, Derived, Empty, Loading } from './common';
import { ScopeTree } from './ScopeTree';
import type { ScopeNode } from '../lib/scope';
import { Counted, Metric, ShareOf, Sum } from './cells';
import { GrossNetChart } from './charts';
import { Badge, Col, IssueList, Section, ShareBar, Tile } from './ui';

const PERIOD_SHORT: Record<string, string> = { ITD: 'Inception', LTM: 'LTM', YTD: 'YTD', QTD: 'QTD' };

/** The firm, a family or a fund at a glance: what could mislead, the headline figures, and the four stories under them. */
export function OverviewTab({ tree, selected, onScope, loading, ctx, netCtx, story, onTab, onDeal }: {
  tree: ScopeNode[];
  selected: string | null;
  onScope: (key: string | null) => void;
  /** The chosen scope is being measured: its figures are not in yet. */
  loading: boolean;
  ctx: Ctx | null;
  netCtx: Ctx | null;
  story: OverviewStory | null;
  onTab: (tab: TabKey) => void;
  onDeal: (dealId: string) => void;
}) {
  return (
    <div className="x-scope-layout">
      <ScopeTree tree={tree} selected={selected} onSelect={onScope} />
      {ctx && story
        ? <ScopePanel ctx={ctx} netCtx={netCtx} story={story} onTab={onTab} onDeal={onDeal} onScope={onScope} />
        : <div className="acct-tab">{loading ? <Loading text="Measuring the funds you picked…" /> : <Empty>Nothing came back for this pick.</Empty>}</div>}
    </div>
  );
}

function ScopePanel({ ctx, netCtx, story, onTab, onDeal, onScope }: { ctx: Ctx; netCtx: Ctx | null; story: OverviewStory; onTab: (tab: TabKey) => void; onDeal: (dealId: string) => void; onScope: (key: string | null) => void }) {
  const t = story.total;
  const s = story;
  const net = s.net;
  const firm = s.scope.level === 'firm';
  const noun = s.scope.noun;
  const rowNoun = firm ? 'fund family' : 'vehicle';
  const netShown = net.heldOut.length ? (netCtx && net.group ? <Metric ctx={netCtx} group={net.group} basis="net" k="irr" /> : <span className="x-nil" title="Held out: net TVPI reads above 3x">—</span>) : (net.group ? <Metric ctx={ctx} group={net.group} basis="net" k="irr" /> : null);
  const cov = s.coverage;
  const familyRange = (name: string, basis: 'gross' | 'net', range: [number, number] | null) => (
    <Counted name={name} value={fmtRange(range)} formula={`The lowest and highest ${basis} IRR of the fund families${basis === 'net' ? ', held-out families left out. Each is pooled from that family\'s capital accounts' : '. Each is pooled from that family\'s positions'}. Not averaged: no figure here is a return any investor earned.`}
      rows={s.rows.filter((f) => (basis === 'gross' ? f.row.group.gross?.legs : !f.row.heldOut && f.row.group.net?.irr != null) && f.row.group[basis]?.irr != null).map((f) => ({ label: f.row.label, value: fmtRate(f.row.group[basis]?.irr) }))} />
  );
  const coverageTile = (
    <Tile label="Coverage" sub={<>Positions measured · <button type="button" className="acct-linkbtn" onClick={() => onTab('portfolio')}>see why {(cov.total - cov.measured).toLocaleString('en-US')} left out</button></>}>
      <Derived name="Positions measured" how={() => countHow('Positions measured', `Positions with a cash flow or a deal tranche that had money put in during the period, of every position of ${firm ? 'these funds' : `this ${noun}`}.`, `${cov.measured} of ${cov.total}`, [
        { label: 'Pooled', value: String(cov.measured) },
        { label: 'Left out: value but nothing put in', value: String(cov.excluded) },
        { label: 'No cash flow or value in the period', value: String(cov.unmeasured) },
      ])}>{cov.measured.toLocaleString('en-US')}</Derived> <small className="x-tile-small">of {cov.total.toLocaleString('en-US')}</small>
      <ShareBar share={cov.total ? cov.measured / cov.total : null} />
    </Tile>
  );
  return (
    <div className="acct-tab">
      <div className="x-scope-head">
        <h2 className="x-scope-name">{firm ? 'All funds' : s.scope.name}</h2>
        {firm
          ? <span className="acct-badge is-warn" title="Every fund pooled as one book. No investor earned its returns.">Firm aggregate: no investor earned these returns</span>
          : <span className="acct-muted">{s.scope.level === 'family' ? `Fund family · ${s.rows.length} vehicle${s.rows.length === 1 ? '' : 's'} pooled` : 'One fund'} · <button type="button" className="acct-linkbtn" onClick={() => onScope(null)}>All funds</button></span>}
      </div>
      <IssueList issues={s.issues} onTab={onTab} />
      {firm ? (
        <div className="acct-tiles">
          <Tile label="Gross IRR · range across families" sub={<>Firm aggregate <Metric ctx={ctx} group={t} basis="gross" k="irr" /> pools every fund: a size of the money at work, not a return.</>}>
            <span className="x-hero">{familyRange('Family gross IRR range', 'gross', s.grossRange)}</span>
          </Tile>
          <Tile label="Net IRR · range across families" sub={<>{net.heldOut.length ? `Leaves out ${net.heldOut.join(', ')}. ` : ''}No firm net: each family has its own fees, timing and leverage{net.statementEnd ? `. LP statements to ${fmtDay(net.statementEnd)}` : ''}.</>}>
            {familyRange('Family net IRR range', 'net', net.range)}
          </Tile>
          <Tile label="Value · all funds" sub={<><Metric ctx={ctx} group={t} basis="gross" k="gain" /> gain on <Metric ctx={ctx} group={t} basis="gross" k="paidIn" /> paid in. <Metric ctx={ctx} group={t} basis="gross" k="distributed" /> distributed, <Metric ctx={ctx} group={t} basis="gross" k="dpi" /> DPI.</>}>
            <Metric ctx={ctx} group={t} basis="gross" k="closing" />
          </Tile>
          {coverageTile}
        </div>
      ) : (
        <div className="acct-tiles">
          <Tile label="Gross IRR → net IRR" sub={net.heldOut.length
            ? <>Net held out: TVPI reads above 3x, so it waits until contributions are checked.</>
            : <>Net from LP statements{net.statementEnd ? ` to ${fmtDay(net.statementEnd)}` : ''}.</>}>
            <span className="x-hero"><Metric ctx={ctx} group={t} basis="gross" k="irr" /></span> <span className="x-arrow">→</span> {netShown}
          </Tile>
          <Tile label="Gross MOIC" sub={<><Metric ctx={ctx} group={t} basis="gross" k="gain" /> gain on <Metric ctx={ctx} group={t} basis="gross" k="paidIn" /> paid in</>}>
            <Metric ctx={ctx} group={t} basis="gross" k="moic" />
          </Tile>
          <Tile label="Value" sub={<>Market value, {fmtDay(ctx.window.endDate)}. <Metric ctx={ctx} group={t} basis="gross" k="distributed" /> distributed, <Metric ctx={ctx} group={t} basis="gross" k="dpi" /> DPI.</>}>
            <Metric ctx={ctx} group={t} basis="gross" k="closing" />
          </Tile>
          {coverageTile}
        </div>
      )}

      <Section title={`Gross to net and where the gain came from · ${ctx.window.label}`}>
        <div className="acct-split-2">
          <Col title={`Gross to net by ${rowNoun}`}>
            <GrossNetChart
              label={`Gross and net IRR by ${rowNoun}`}
              rows={s.rows.map((f) => ({
                label: f.row.label,
                // Gross over the same dates as net, so the line between the dots is the drag.
                gross: (f.row.heldOut ? f.row.group.gross : grossForNet(f.row.group) ?? f.row.group.gross)?.irr ?? null,
                net: f.row.heldOut ? null : f.row.group.net?.irr ?? null,
                reported: f.row.group.net?.legs && !f.row.heldOut ? null : f.reportedNet,
                right: f.row.heldOut ? (f.reportedNet != null ? 'Reported only' : 'Held out') : f.spread != null ? `${fmtBps(f.spread)}${f.spread > 0 ? ' ⚑' : ''}` : f.row.group.net?.legs ? '—' : f.reportedNet != null ? 'Reported only' : 'No net yet',
                warn: (f.spread ?? 0) > 0,
              }))}
            />
            {s.rows.some((f) => !f.row.heldOut && f.row.group.netEndDate) && <p className="acct-muted">Where a {rowNoun}'s net stops at an LP statement before {fmtDay(ctx.window.endDate)}, its gross here is measured to that statement, so both cover the same months.</p>}
            {s.rows.some((f) => (f.spread ?? 0) > 0) && <p className="acct-muted">⚑ Net above gross over the same dates: fees, expenses and carry cannot explain it. Check the LP statements against the positions.</p>}
          </Col>
          {firm ? <GainByFamily ctx={ctx} story={s} onScope={onScope} onDeal={onDeal} /> : <GainByDeal ctx={ctx} story={s} onTab={onTab} onDeal={onDeal} />}
        </div>
      </Section>

      <Section title={firm ? 'Fund families across periods' : s.rows.length > 1 ? 'Vehicles across periods' : 'Across periods'} aside="Gross IRR · QTD not annualized">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>{firm ? 'Family' : 'Vehicle'}</th>{STANDARD_PERIODS.map((p) => <th key={p.key} className="num">{PERIOD_SHORT[p.key]}</th>)}<th className="num">Net ITD</th></tr></thead>
            <tbody>
              {s.periods.rows.map((row) => (
                <tr key={row.row.group.key} className={row.row.heldOut ? 'x-flagged' : undefined}>
                  <td>{firm ? <button type="button" className="acct-linkbtn" onClick={() => onScope(row.row.group.key)}>{row.row.label}</button> : row.row.label}{row.row.heldOut && <> <Badge tone="warn">Held out of net</Badge></>}</td>
                  {row.cells.map((c) => <td key={c.key} className="num">{c.group && c.ctx ? <Metric ctx={c.ctx} group={c.group} basis="gross" k="irr" toned /> : <span className="x-nil" title="Not measured in this period">—</span>}</td>)}
                  <td className="num"><NetItd ctx={row.cells.find((c) => c.key === 'ITD')?.ctx ?? null} group={row.netItd} fund={row.row.fund} heldOut={row.row.heldOut} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.periods.note && <p className="acct-muted">{s.periods.note}</p>}
      </Section>

      <Section title="Concentration and credit signals">
        <div className="acct-split-2">
          {!s.concentration.top.length || !t.gross?.legs ? <Col title="Concentration"><Empty>No deal of this {noun} has a measured value over {ctx.window.label.toLowerCase()}.</Empty></Col> : <Col title={<>Three deals hold <ShareOf name={`Top deals' share of ${noun} value`} part={s.concentration.top.reduce((a, d) => a + (d.group.gross?.closing ?? 0), 0)} whole={t.gross?.closing} partLabel="Value of the top three deals" wholeLabel={`${cap(noun)} value`} /> of {noun} value</>}
            aside={s.concentration.widest && s.concentration.widest.vehicles > 1 ? `${s.concentration.widest.name} sits in ${s.concentration.widest.vehicles} vehicles` : undefined}>
            {s.concentration.top.map((d) => (
              <div key={d.group.key} className="x-barrow">
                <button type="button" className="acct-linkbtn" onClick={() => onDeal(d.group.key)}>{d.group.label}</button>
                <ShareBar share={d.valueShare} />
                <span className="x-barval"><Metric ctx={ctx} group={d.group} basis="gross" k="closing" /> · <ShareOf name={`Share of ${noun} value, ${d.group.label}`} part={d.group.gross?.closing} whole={t.gross?.closing} partLabel={`Value, ${d.group.label}`} wholeLabel={`${cap(noun)} value`} /></span>
              </div>
            ))}
            {s.concentration.others.count > 0 && (
              <div className="x-barrow is-muted">
                <span>{s.concentration.others.count} other deal{s.concentration.others.count === 1 ? '' : 's'}</span>
                <ShareBar share={s.concentration.others.valueShare} tone="muted" />
                <span className="x-barval"><Sum name="Value, other deals" value={s.concentration.others.value} formula={`${cap(noun)} value less the value of the three largest deals. Positions on no deal are in it too.`} /> · <ShareOf name={`Share of ${noun} value, other deals`} part={s.concentration.others.value} whole={t.gross?.closing} partLabel="Value, other deals" wholeLabel={`${cap(noun)} value`} /></span>
              </div>
            )}
          </Col>}
          <Col title="Credit signals">
            <div className="x-signals">
              <div className="x-signal">
                <span className="acct-tile-label">Marks down QTD</span>
                {s.marksDown ? <Counted name="Marks down QTD" value={String(s.marksDown.count)} formula={`Positions whose market value on ${fmtDay(s.marksDown.to)} is below their market value on ${fmtDay(s.marksDown.from)}, of the ${s.marksDown.of} positions with a mark on both days. A paydown lowers a mark too.`} /> : <span className="x-nil">—</span>}
                {s.marksDown && <small className="acct-muted">of {s.marksDown.of} with both marks</small>}
              </div>
              <div className="x-signal is-gap">
                <span className="acct-tile-label">Non-accruals · covenant headroom under 10%</span>
                <span className="acct-muted">Not recorded on the platform yet.</span>
              </div>
            </div>
          </Col>
        </div>
      </Section>
    </div>
  );
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** The firm's gain by fund family: each family's share, and the deal that gave that family the most. */
function GainByFamily({ ctx, story: s, onScope, onDeal }: { ctx: Ctx; story: OverviewStory; onScope: (key: string | null) => void; onDeal: (dealId: string) => void }) {
  const fams = s.gain.byFamily;
  const top = fams.slice(0, 3);
  const otherShare = fams.slice(3).reduce((a, f) => a + Math.max(0, f.share ?? 0), 0);
  const sumRows = fams.map((f) => ({ label: f.row.label, value: f.gain }));
  return (
    <Col title="Where the gain came from · by fund family" aside={<>Share of <Metric ctx={ctx} group={s.total} basis="gross" k="gain" /> firm gain</>}>
      <div className="x-stack" aria-hidden="true">
        {top.map((f, i) => <span key={f.row.group.key} className={`x-stack-part is-${i}`} style={{ width: `${Math.max(0, (f.share ?? 0) * 100)}%` }} title={`${f.row.label}: ${fmtShare(f.share)}`} />)}
        {otherShare > 0 && <span className="x-stack-part is-other" style={{ width: `${otherShare * 100}%` }} title={`Other families: ${fmtShare(otherShare)}`} />}
      </div>
      <table className="acct-table x-compact">
        <thead><tr><th>Family</th><th className="num">Gain</th><th className="num">Share</th><th>Largest deal · its share of the family's gain</th></tr></thead>
        <tbody>
          {fams.map((f, i) => (
            <tr key={f.row.group.key}>
              <td><span className="x-keyed"><span className={`x-key is-${i < 3 ? i : 'other'}`} aria-hidden="true" /><button type="button" className="acct-linkbtn" onClick={() => onScope(f.row.group.key)}>{f.row.label}</button></span></td>
              <td className="num"><Metric ctx={ctx} group={f.row.group} basis="gross" k="gain" toned /></td>
              <td className="num"><ShareOf name={`Share of firm gain, ${f.row.label}`} part={f.gain} whole={s.gain.total} partLabel={`Gain, ${f.row.label}`} wholeLabel="Firm gain" /></td>
              <td>{f.topDeal ? <><button type="button" className="acct-linkbtn" onClick={() => onDeal(f.topDeal!.dealId)}>{f.topDeal.name}</button> · <ShareOf name={`${f.topDeal.name}'s share of ${f.row.label} gain`} part={f.topDeal.gain} whole={f.gain} partLabel={`Gain on ${f.topDeal.name}, every vehicle of ${f.row.label}`} wholeLabel={`Gain, ${f.row.label}`} formula={`The gain on ${f.topDeal.name} in this family's vehicles, added up, over the family's gain. Gains add; returns are not added.`} /></> : <span className="x-nil" title="No position of this family is on a deal">—</span>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>Families added up</td>
            <td className="num"><Sum name="Gain, families added up" value={fams.reduce((a, f) => a + f.gain, 0)} formula="Each family's gain added up. Every position sits in one vehicle and every vehicle in one family, so nothing is counted twice." rows={sumRows} /></td>
            <td className="num"><ShareOf name="Families' share of firm gain" part={s.gain.total - s.gain.gap} whole={s.gain.total} partLabel="Families added up" wholeLabel="Firm gain" formula="The families' gains added up, over the firm's gain. 100% means every position is counted once." /></td>
            <td>{s.gain.gap === 0 ? <span className="acct-muted">Adds up to the firm: no position is counted twice.</span> : <span className="acct-warn">Off by <Sum name="Firm gain not on a family" value={s.gain.gap} formula="Firm gain less the families' gains added up. A position counted in two families, or in none, makes it non-zero." /></span>}</td>
          </tr>
        </tfoot>
      </table>
      {s.gain.note && <p className="acct-muted">{s.gain.note} Pick a family in the tree for its deals.</p>}
    </Col>
  );
}

/** A family's or a fund's gain by deal: each deal's share of that scope's own gain. */
function GainByDeal({ ctx, story: s, onTab, onDeal }: { ctx: Ctx; story: OverviewStory; onTab: (tab: TabKey) => void; onDeal: (dealId: string) => void }) {
  const noun = s.scope.noun;
  if (!s.gain.deals.length || !s.total.gross?.legs) {
    return <Col title="Where the gain came from · by deal"><Empty>No position of this {noun} was measured over {ctx.window.label.toLowerCase()}, so there is no gain to share out. Try another period, or see <button type="button" className="acct-linkbtn" onClick={() => onTab('portfolio')}>Portfolio</button>.</Empty></Col>;
  }
  return (
    <Col title="Where the gain came from · by deal" aside={<>Share of <Metric ctx={ctx} group={s.total} basis="gross" k="gain" /> {noun} gain</>}>
      <div className="x-stack" aria-hidden="true">
        {s.gain.deals.map((d, i) => <span key={d.group.key} className={`x-stack-part is-${i}`} style={{ width: `${Math.max(0, (d.gainShare ?? 0) * 100)}%` }} title={`${d.group.label}: ${fmtShare(d.gainShare)}`} />)}
        <span className="x-stack-part is-other" style={{ width: `${Math.max(0, (s.gain.others.gainShare ?? 0) * 100)}%` }} title={`Other: ${fmtShare(s.gain.others.gainShare)}`} />
      </div>
      <table className="acct-table x-compact">
        <thead><tr><th>Deal</th><th className="num">Gain</th><th className="num">Share</th><th className="num">Gross IRR</th><th className="num">MOIC</th><th className="num">DPI</th></tr></thead>
        <tbody>
          {s.gain.deals.map((d, i) => (
            <tr key={d.group.key}>
              <td><span className={`x-key is-${i}`} aria-hidden="true" /><button type="button" className="acct-linkbtn" onClick={() => onDeal(d.group.key)}>{d.group.label}</button></td>
              <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="gain" /></td>
              <td className="num"><ShareOf name={`Share of ${noun} gain, ${d.group.label}`} part={d.group.gross?.gain} whole={s.gain.total} partLabel={`Gain, ${d.group.label}`} wholeLabel={`${cap(noun)} gain`} /></td>
              <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="irr" /></td>
              <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="moic" /></td>
              <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="dpi" /></td>
            </tr>
          ))}
          {s.gain.others.count > 0 && (
            <tr>
              <td><span className="x-key is-other" aria-hidden="true" />{s.gain.others.count} other deal{s.gain.others.count === 1 ? '' : 's'}{' '}<button type="button" className="acct-linkbtn" onClick={() => onTab('portfolio')}>Portfolio</button></td>
              <td className="num"><Sum name="Gain, other deals" value={s.gain.others.gain} formula={`${cap(noun)} gain less the gain of the deals listed above. Positions on no deal are in it too.`} /></td>
              <td className="num"><ShareOf name="Share of gain, other deals" part={s.gain.others.gain} whole={s.gain.total} partLabel="Gain, other deals" wholeLabel={`${cap(noun)} gain`} /></td>
              <td className="num"><span className="x-nil" title="Not pooled: open Portfolio for each deal">—</span></td>
              <td className="num"><span className="x-nil">—</span></td>
              <td className="num"><span className="x-nil">—</span></td>
            </tr>
          )}
        </tbody>
      </table>
      {s.gain.note && <p className="acct-muted">{s.gain.note}</p>}
    </Col>
  );
}

/** A family's net ITD: measured from capital accounts, else the fund's reported figure marked "rep.". */
function NetItd({ ctx, group, fund, heldOut }: { ctx: Ctx | null; group: Group | undefined; fund: Fund | undefined; heldOut: boolean }) {
  if (ctx && group?.net?.legs && !(heldOut && fund?.reportedNetIrr != null)) return <Metric ctx={ctx} group={group} basis="net" k="irr" />;
  if (fund?.reportedNetIrr != null) return <span className="x-mut"><BoundOr bind={{ entityId: fund.id, entityName: fund.name, domainCode: 'FUND', code: ATTR.netIrr, name: 'Net IRR (reported)' }} value={fund.reportedNetIrr} shown={`${fund.reportedNetIrr.toFixed(1)}%`} /> rep.</span>;
  return <span className="x-nil" title="No capital accounts">—</span>;
}
