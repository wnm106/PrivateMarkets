'use client';

import type { Fund, Group } from '../lib/data';
import { ATTR } from '../lib/data';
import { fmtBps, fmtDay, fmtRange, fmtRate, fmtShare } from '../lib/format';
import { countHow } from '../lib/how';
import { STANDARD_PERIODS } from '../lib/adhoc';
import type { OverviewStory } from '../lib/stories';
import type { TabKey } from '../lib/tab-info';
import { grossForNet, type Ctx } from '../lib/view';
import { BoundOr, Derived } from './common';
import { Counted, Metric, ShareOf, Sum } from './cells';
import { GrossNetChart } from './charts';
import { Badge, Col, IssueList, Section, ShareBar, Tile } from './ui';

const PERIOD_SHORT: Record<string, string> = { ITD: 'Inception', LTM: 'LTM', YTD: 'YTD', QTD: 'QTD' };

/** The firm at a glance: what could mislead, the headline figures, and the four stories under them. */
export function OverviewTab({ ctx, netCtx, story, onTab, onDeal }: { ctx: Ctx; netCtx: Ctx | null; story: OverviewStory; onTab: (tab: TabKey) => void; onDeal: (dealId: string) => void }) {
  const t = story.total;
  const s = story;
  const net = s.net;
  const netShown = net.heldOut.length ? (netCtx && net.group ? <Metric ctx={netCtx} group={net.group} basis="net" k="irr" /> : <span className="x-nil" title="Withheld while a family is held out">—</span>) : (net.group ? <Metric ctx={ctx} group={net.group} basis="net" k="irr" /> : null);
  const cov = s.coverage;
  return (
    <div className="acct-tab">
      <IssueList issues={s.issues} onTab={onTab} />
      <div className="acct-tiles">
        <Tile label="Gross IRR → net IRR" sub={net.heldOut.length
          ? <>{netCtx ? `Net leaves out ${net.heldOut.join(', ')}. ` : 'Pooled net withheld. '}Fund families range <Counted name="Family net IRR range" value={fmtRange(net.range)} formula="The lowest and highest net IRR of the fund families, held-out families left out. Each is pooled from that family's capital accounts." rows={s.families.filter((f) => !f.view.heldOut && f.view.family.net?.irr != null).map((f) => ({ label: f.view.family.label, value: fmtRate(f.view.family.net?.irr) }))} /> net.</>
          : <>Net from LP statements{net.statementEnd ? ` to ${fmtDay(net.statementEnd)}` : ''}.</>}>
          <span className="x-hero"><Metric ctx={ctx} group={t} basis="gross" k="irr" /></span> <span className="x-arrow">→</span> {netShown}
        </Tile>
        <Tile label="Gross MOIC" sub={<><Metric ctx={ctx} group={t} basis="gross" k="gain" /> gain on <Metric ctx={ctx} group={t} basis="gross" k="paidIn" /> paid in</>}>
          <Metric ctx={ctx} group={t} basis="gross" k="moic" />
        </Tile>
        <Tile label="Value" sub={`Market value, ${fmtDay(ctx.window.endDate)}`}>
          <Metric ctx={ctx} group={t} basis="gross" k="closing" />
        </Tile>
        <Tile label="Distributed · DPI" sub="Cash returned in the period">
          <Metric ctx={ctx} group={t} basis="gross" k="distributed" /> <small className="x-tile-small"><Metric ctx={ctx} group={t} basis="gross" k="dpi" /></small>
        </Tile>
        <Tile label="Coverage" sub={<>Positions measured · <button type="button" className="acct-linkbtn" onClick={() => onTab('portfolio')}>see why {(cov.total - cov.measured).toLocaleString('en-US')} left out</button></>}>
          <Derived name="Positions measured" how={() => countHow('Positions measured', `Positions with a cash flow or a deal tranche that had money put in during the period, of every position of these funds.`, `${cov.measured} of ${cov.total}`, [
            { label: 'Pooled', value: String(cov.measured) },
            { label: 'Left out: value but nothing put in', value: String(cov.excluded) },
            { label: 'No cash flow or deal tranche', value: String(cov.unmeasured) },
          ])}>{cov.measured.toLocaleString('en-US')}</Derived> <small className="x-tile-small">of {cov.total.toLocaleString('en-US')}</small>
          <ShareBar share={cov.total ? cov.measured / cov.total : null} />
        </Tile>
      </div>

      <Section title={`Gross to net and where the gain came from · ${ctx.window.label}`}>
        <div className="acct-split-2">
          <Col title="Gross to net by fund family">
            <GrossNetChart
              label="Gross and net IRR by fund family"
              rows={s.families.map((f) => ({
                label: f.view.family.label,
                // Gross over the same dates as net, so the line between the dots is the drag.
                gross: (f.view.heldOut ? f.view.family.gross : grossForNet(f.view.family) ?? f.view.family.gross)?.irr ?? null,
                net: f.view.heldOut ? null : f.view.family.net?.irr ?? null,
                reported: f.view.family.net?.legs && !f.view.heldOut ? null : f.reportedNet,
                right: f.view.heldOut ? (f.reportedNet != null ? 'Reported only' : 'Held out') : f.spread != null ? `${fmtBps(f.spread)}${f.spread > 0 ? ' ⚑' : ''}` : f.view.family.net?.legs ? '—' : f.reportedNet != null ? 'Reported only' : 'No net yet',
                warn: (f.spread ?? 0) > 0,
              }))}
            />
            {s.families.some((f) => !f.view.heldOut && f.view.family.netEndDate) && <p className="acct-muted">Where a family's net stops at an LP statement before {fmtDay(ctx.window.endDate)}, its gross here is measured to that statement, so both cover the same months.</p>}
            {s.families.some((f) => (f.spread ?? 0) > 0) && <p className="acct-muted">⚑ Net above gross over the same dates: fees, expenses and carry cannot explain it. Check the LP statements against the positions.</p>}
          </Col>
          <Col title="Where the gain came from" aside={<>Share of <Metric ctx={ctx} group={t} basis="gross" k="gain" /> total gain</>}>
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
                    <td className="num"><ShareOf name={`Share of gain, ${d.group.label}`} part={d.group.gross?.gain} whole={s.gain.total} partLabel={`Gain, ${d.group.label}`} wholeLabel="Firm gain" /></td>
                    <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="irr" /></td>
                    <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="moic" /></td>
                    <td className="num"><Metric ctx={ctx} group={d.group} basis="gross" k="dpi" /></td>
                  </tr>
                ))}
                {s.gain.others.count > 0 && (
                  <tr>
                    <td><span className="x-key is-other" aria-hidden="true" />{s.gain.others.count} other deal{s.gain.others.count === 1 ? '' : 's'}{' '}<button type="button" className="acct-linkbtn" onClick={() => onTab('portfolio')}>Portfolio</button></td>
                    <td className="num"><Sum name="Gain, other deals" value={s.gain.others.gain} formula="Firm gain less the gain of the deals listed above. Positions on no deal are in it too." /></td>
                    <td className="num"><ShareOf name="Share of gain, other deals" part={s.gain.others.gain} whole={s.gain.total} partLabel="Gain, other deals" wholeLabel="Firm gain" /></td>
                    <td className="num"><span className="x-nil" title="Not pooled: open Portfolio for each deal">—</span></td>
                    <td className="num"><span className="x-nil">—</span></td>
                    <td className="num"><span className="x-nil">—</span></td>
                  </tr>
                )}
              </tbody>
            </table>
            {s.gain.note && <p className="acct-muted">{s.gain.note}</p>}
          </Col>
        </div>
      </Section>

      <Section title="Fund families across periods" aside="Gross IRR · QTD not annualized">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Family</th>{STANDARD_PERIODS.map((p) => <th key={p.key} className="num">{PERIOD_SHORT[p.key]}</th>)}<th className="num">Net ITD</th></tr></thead>
            <tbody>
              {s.periods.rows.map((row) => (
                <tr key={row.view.family.key} className={row.view.heldOut ? 'x-flagged' : undefined}>
                  <td>{row.view.family.label}{row.view.heldOut && <> <Badge tone="warn">Held out of net</Badge></>}</td>
                  {row.cells.map((c) => <td key={c.key} className="num">{c.group && c.ctx ? <Metric ctx={c.ctx} group={c.group} basis="gross" k="irr" toned /> : <span className="x-nil" title="Not measured in this period">—</span>}</td>)}
                  <td className="num"><NetItd ctx={row.cells.find((c) => c.key === 'ITD')?.ctx ?? null} group={row.netItd} fund={row.view.fund} heldOut={row.view.heldOut} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.periods.note && <p className="acct-muted">{s.periods.note}</p>}
      </Section>

      <Section title="Concentration and credit signals">
        <div className="acct-split-2">
          <Col title={<>Three deals hold <ShareOf name="Top deals' share of firm value" part={s.concentration.top.reduce((a, d) => a + (d.group.gross?.closing ?? 0), 0)} whole={t.gross?.closing} partLabel="Value of the top three deals" wholeLabel="Firm value" /> of firm value</>}
            aside={s.concentration.widest ? `${s.concentration.widest.name} sits in ${s.concentration.widest.vehicles} vehicles` : undefined}>
            {s.concentration.top.map((d) => (
              <div key={d.group.key} className="x-barrow">
                <button type="button" className="acct-linkbtn" onClick={() => onDeal(d.group.key)}>{d.group.label}</button>
                <ShareBar share={d.valueShare} />
                <span className="x-barval"><Metric ctx={ctx} group={d.group} basis="gross" k="closing" /> · <ShareOf name={`Share of firm value, ${d.group.label}`} part={d.group.gross?.closing} whole={t.gross?.closing} partLabel={`Value, ${d.group.label}`} wholeLabel="Firm value" /></span>
              </div>
            ))}
            {s.concentration.others.count > 0 && (
              <div className="x-barrow is-muted">
                <span>{s.concentration.others.count} other deal{s.concentration.others.count === 1 ? '' : 's'}</span>
                <ShareBar share={s.concentration.others.valueShare} tone="muted" />
                <span className="x-barval"><Sum name="Value, other deals" value={s.concentration.others.value} formula="Firm value less the value of the three largest deals. Positions on no deal are in it too." /> · <ShareOf name="Share of firm value, other deals" part={s.concentration.others.value} whole={t.gross?.closing} partLabel="Value, other deals" wholeLabel="Firm value" /></span>
              </div>
            )}
          </Col>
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

/** A family's net ITD: measured from capital accounts, else the fund's reported figure marked "rep.". */
function NetItd({ ctx, group, fund, heldOut }: { ctx: Ctx | null; group: Group | undefined; fund: Fund | undefined; heldOut: boolean }) {
  if (ctx && group?.net?.legs && !(heldOut && fund?.reportedNetIrr != null)) return <Metric ctx={ctx} group={group} basis="net" k="irr" />;
  if (fund?.reportedNetIrr != null) return <span className="x-mut"><BoundOr bind={{ entityId: fund.id, entityName: fund.name, domainCode: 'FUND', code: ATTR.netIrr, name: 'Net IRR (reported)' }} value={fund.reportedNetIrr} shown={`${fund.reportedNetIrr.toFixed(1)}%`} /> rep.</span>;
  return <span className="x-nil" title="No capital accounts">—</span>;
}
