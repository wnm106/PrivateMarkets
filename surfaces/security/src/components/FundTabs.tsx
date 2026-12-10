'use client';

import type { ReactNode } from 'react';
import type { Flag, FundInterest, Holding, SecurityBook, Statement, StatementField } from '../lib/data';
import { onFlow, onHolding, onStatement, recordPath, statementName } from '../lib/binds';
import {
  adjustedNavHow, calledHow, commitmentHow, countHow, coveredHow, distributedHow, fundIrrHow, holdingLeverageHow, holdingMoicHow, holdingShareHow,
  multipleHow, netChangeHow, ourValueHow, quarterHow, rolledHow, sliceHow, stakeHow, unexplainedHow, unfundedHow,
} from '../lib/how';
import { fmtDay, fmtMoney, fmtPct, fmtQuarter, fmtRate, fmtUsd, fmtX, words } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink } from './common';
import { Badge, Flags, Line, Section, Seg, ShareBar, Tile, Tiles } from './ui';
import { BarChart } from './charts';

// ---------- the roll-forward ----------

interface Step { key: string; label: string; amount: number | null; sign: 1 | -1 | 0; value: ReactNode }

/** Steps from beginning to ending NAV, each bar placed where the running total stands. */
function Steps({ steps }: { steps: Step[] }) {
  let running = 0;
  const placed = steps.map((s) => {
    const amt = s.amount ?? 0;
    if (s.sign === 0) { running = amt; return { s, from: 0, to: amt }; }
    const from = running;
    running += s.sign * amt;
    return { s, from, to: running };
  });
  // The scale starts below the smallest running total, so a quarter's movements are wide enough to read.
  const ends = placed.flatMap((p) => (p.s.sign === 0 ? [p.to] : [p.from, p.to]));
  const hi = Math.max(1, ...ends);
  const low = Math.min(...ends);
  const lo = Math.max(0, low - Math.max((hi - low) * 1.5, hi * 0.02));
  const span = hi - lo || 1;
  return (
    <div className="x-steps">
      {placed.map(({ s, from, to }) => {
        const a = s.sign === 0 ? lo : from;
        const left = ((Math.min(a, to) - lo) / span) * 100;
        const width = Math.max(0.5, (Math.abs(to - a) / span) * 100);
        const cls = s.sign === 0 ? 'is-total' : s.sign * (s.amount ?? 0) >= 0 ? 'is-up' : 'is-down';
        return (
          <div key={s.key} style={{ display: 'contents' }}>
            <span className={`x-step-label${s.sign === 0 ? ' is-total' : ''}`}>{s.label}</span>
            <span className="x-step-track" aria-hidden="true"><i className={cls} style={{ left: `${Math.max(0, left)}%`, width: `${width}%` }} /></span>
            <span className="x-step-amt">{s.value}</span>
          </div>
        );
      })}
    </div>
  );
}

const field = (s: Statement, f: StatementField, sign: 1 | -1 | 0, prefix = ''): Step => ({
  key: f, label: `${prefix}${statementName(f)}`, amount: s[f] as number | null, sign,
  value: <BoundOr bind={onStatement(s, f)} value={s[f]} shown={fmtMoney(s[f] as number | null)} />,
});

// ---------- NAV statements ----------

export function StatementsTab({ book, f, flags }: { book: SecurityBook; f: FundInterest; flags: Flag[] }) {
  const s = f.latest;
  const ordered = [...f.statements].reverse();
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Statements" />
      <Section title="Latest statement, beginning to ending NAV" aside={s ? `${fmtDay(s.periodEnd)}${s.kind ? ` · ${words(s.kind)}` : ''}` : undefined}>
        {s ? (
          <div className="acct-split-2">
            <Steps steps={[
              field(s, 'beginning', 0), field(s, 'contributions', 1, '+ '), field(s, 'distributions', -1, '− '), field(s, 'managementFees', -1, '− '),
              field(s, 'expenses', -1, '− '), field(s, 'income', 1, '+ '), field(s, 'realized', 1, '+ '), field(s, 'unrealized', 1, '+ '), field(s, 'carry', -1, '− '),
              field(s, 'ending', 0),
            ]} />
            <div>
              <Line label="NAV rolled forward"><DerivedOr name="NAV rolled forward" value={s.rolled} shown={fmtMoney(s.rolled)} how={() => rolledHow(s)} /></Line>
              <Line label="Ending NAV on the statement"><BoundOr bind={onStatement(s, 'ending')} value={s.ending} shown={fmtMoney(s.ending)} /></Line>
              <Line label="Not explained" tone={s.unexplained ? 'warn' : 'strong'}><DerivedOr name="Not explained by the movements" value={s.unexplained} shown={fmtMoney(s.unexplained)} how={() => unexplainedHow(s)} /></Line>
              <Line label="Earned in the period"><DerivedOr name="What the period earned" value={s.netChange} shown={fmtMoney(s.netChange)} how={() => netChangeHow(s)} /></Line>
              <Line label="Our share of the fund"><DerivedOr name="Our share of the fund" value={s.ownershipPct} shown={fmtPct(s.ownershipPct, 2)} how={() => stakeHow(s)} /></Line>
              <Line label="Received"><BoundOr bind={onStatement(s, 'received')} value={s.received} shown={fmtDay(s.received)} /></Line>
              <Line label="Open the statement"><RecordLink path={recordPath.statement(s.id)}>{s.name}</RecordLink></Line>
            </div>
          </div>
        ) : <p className="acct-muted">No statement from the fund on or before the As Of date. Load each quarter's capital account statement as a fund interest statement linked to this security.</p>}
      </Section>
      <Section title="Statements" aside={`${f.statements.length} on or before the As Of date`}>
        {f.statements.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead>
                <tr>
                  <th>Period end</th><th className="num">Beginning</th><th className="num">Contributions</th><th className="num">Distributions</th>
                  <th className="num">Fees and expenses</th><th className="num">Income and gains</th><th className="num">Carry</th><th className="num">Ending NAV</th>
                  <th className="num">Not explained</th><th className="num">Share of fund</th>
                </tr>
              </thead>
              <tbody>
                {f.statements.map((x) => {
                  const costs = (x.managementFees ?? 0) + (x.expenses ?? 0);
                  const gains = (x.income ?? 0) + (x.realized ?? 0) + (x.unrealized ?? 0);
                  return (
                    <tr key={x.id} className={x.unexplained ? 'x-flagged' : undefined}>
                      <td><span className="x-namebox"><RecordLink path={recordPath.statement(x.id)}>{fmtDay(x.periodEnd)}</RecordLink>{x.kind && <small>{words(x.kind)}</small>}</span></td>
                      <td className="num"><BoundOr bind={onStatement(x, 'beginning')} value={x.beginning} shown={fmtMoney(x.beginning)} /></td>
                      <td className="num"><BoundOr bind={onStatement(x, 'contributions')} value={x.contributions} shown={fmtMoney(x.contributions)} /></td>
                      <td className="num"><BoundOr bind={onStatement(x, 'distributions')} value={x.distributions} shown={fmtMoney(x.distributions)} /></td>
                      <td className="num"><DerivedOr name="Fees and expenses" value={x.managementFees != null || x.expenses != null ? costs : null} shown={fmtMoney(costs)} how={() => ({ title: `Fees and expenses, ${fmtDay(x.periodEnd)}`, value: fmtMoney(costs), formula: 'Management fees plus fund expenses charged to our capital account.', rows: [{ label: statementName('managementFees'), value: fmtMoney(x.managementFees), bind: onStatement(x, 'managementFees') }, { label: statementName('expenses'), value: fmtMoney(x.expenses), bind: onStatement(x, 'expenses') }] })} /></td>
                      <td className="num"><DerivedOr name="Income and gains" value={x.income != null || x.realized != null || x.unrealized != null ? gains : null} shown={fmtMoney(gains)} how={() => ({ title: `Income and gains, ${fmtDay(x.periodEnd)}`, value: fmtMoney(gains), formula: 'Net investment income plus realized and unrealized gains allocated to our capital account.', rows: (['income', 'realized', 'unrealized'] as const).map((k) => ({ label: statementName(k), value: fmtMoney(x[k]), bind: onStatement(x, k) })) })} /></td>
                      <td className="num"><BoundOr bind={onStatement(x, 'carry')} value={x.carry} shown={fmtMoney(x.carry)} /></td>
                      <td className="num"><BoundOr bind={onStatement(x, 'ending')} value={x.ending} shown={fmtMoney(x.ending)} /></td>
                      <td className="num"><DerivedOr name="Not explained" value={x.unexplained} shown={fmtMoney(x.unexplained)} how={() => unexplainedHow(x)} /></td>
                      <td className="num"><DerivedOr name="Our share of the fund" value={x.ownershipPct} shown={fmtPct(x.ownershipPct, 2)} how={() => stakeHow(x)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="acct-muted">No statements yet.</p>}
      </Section>
      <Section title="What each period earned">
        <BarChart
          label="Earned, contributed and distributed by statement period"
          labels={ordered.map((x) => fmtQuarter(x.periodEnd))}
          series={[
            { name: 'Earned (after fees and carry)', color: 1, values: ordered.map((x) => x.netChange) },
            { name: 'Contributions', color: 4, values: ordered.map((x) => x.contributions) },
            { name: 'Distributions', color: 3, values: ordered.map((x) => (x.distributions == null ? null : -x.distributions)) },
          ]}
          fmt={fmtUsd}
        />
        <p className="x-note">Distributions are drawn below zero because they leave the capital account. Each figure is in the table above.</p>
      </Section>
    </div>
  );
}

// ---------- look-through ----------

type SliceKey = 'sector' | 'geography' | 'assetType';
const SLICES: Array<{ key: SliceKey; label: string }> = [{ key: 'sector', label: 'Sector' }, { key: 'geography', label: 'Geography' }, { key: 'assetType', label: 'Asset type' }];

export function LookThroughTab({ f, flags, by, onBy }: { f: FundInterest; flags: Flag[]; by: string | null; onBy: (k: string | null) => void }) {
  const key: SliceKey = SLICES.some((s) => s.key === by) ? (by as SliceKey) : 'sector';
  const list = key === 'sector' ? f.lookThrough.bySector : key === 'geography' ? f.lookThrough.byGeography : f.lookThrough.byAssetType;
  const pick = (h: Holding) => h[key];
  const what = SLICES.find((s) => s.key === key)!.label;
  const s = f.latest;
  const top = Math.max(1, ...list.map((x) => x.sharePct ?? 0));
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Look-through" />
      <Section title="What the latest statement covers" aside={f.holdingsDate ? fmtDay(f.holdingsDate) : undefined}>
        <Tiles>
          <Tile label="Holdings listed"><DerivedOr name="Holdings listed" value={f.holdings.length} shown={String(f.holdings.length)} how={() => countHow('Holdings listed', 'Underlying holdings the fund\'s latest statement lists.', String(f.holdings.length), f.holdings.map((h) => ({ label: h.name, value: fmtMoney(h.fundFairValue) })))} /></Tile>
          <Tile label="NAV covered" sub="holdings listed over the fund's NAV"><DerivedOr name="NAV covered by the holdings listed" value={f.lookThrough.covered} shown={fmtPct(f.lookThrough.covered, 1)} how={() => coveredHow(f)} /></Tile>
          <Tile label="Our share of the fund"><DerivedOr name="Our share of the fund" value={s?.ownershipPct} shown={fmtPct(s?.ownershipPct, 2)} how={() => stakeHow(s!)} /></Tile>
          <Tile label="Weighted net leverage"><DerivedOr name="Weighted net leverage" value={f.lookThrough.weightedLeverage} shown={fmtX(f.lookThrough.weightedLeverage)} how={() => holdingLeverageHow(f)} /></Tile>
        </Tiles>
      </Section>
      <Section title={`Exposure by ${what.toLowerCase()}`} aside={<Seg label="Exposure by" options={SLICES} value={key} onChange={(k) => onBy(k === 'sector' ? null : k)} />}>
        {list.length ? list.map((x) => (
          <div key={x.key} className="x-barrow">
            <span>{words(x.key)}</span>
            <ShareBar pct={x.sharePct != null ? (x.sharePct / top) * 100 : null} />
            <span className="x-barval"><DerivedOr name={`Our share, ${x.key}`} value={x.ourValue} shown={fmtUsd(x.ourValue)} how={() => sliceHow(x, f, pick, what)} /></span>
            <span className="x-barval"><DerivedOr name={`Share of holdings, ${x.key}`} value={x.sharePct} shown={fmtPct(x.sharePct, 1)} how={() => sliceHow(x, f, pick, what)} /></span>
          </div>
        )) : <p className="acct-muted">The latest statement lists no holdings.</p>}
      </Section>
      <Section title="Underlying holdings">
        {f.holdings.length && s ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead>
                <tr><th>Holding</th><th>Sector</th><th>Geography</th><th>Type</th><th className="num">Fair value in the fund</th><th className="num">Cost in the fund</th><th className="num">MOIC</th><th className="num">Net leverage</th><th className="num">Our share</th><th className="num">Share of holdings</th></tr>
              </thead>
              <tbody>
                {f.holdings.map((h) => (
                  <tr key={h.id}>
                    <td><span className="x-namebox"><RecordLink path={recordPath.holding(h.id)}>{h.name}</RecordLink>{h.invested && <small>since <BoundOr bind={onHolding(h, 'invested')} value={h.invested} shown={fmtDay(h.invested)} /></small>}</span></td>
                    <td><BoundOr bind={onHolding(h, 'sector')} value={h.sector} shown={words(h.sector)} /></td>
                    <td><BoundOr bind={onHolding(h, 'geography')} value={h.geography} shown={words(h.geography)} /></td>
                    <td><BoundOr bind={onHolding(h, 'assetType')} value={h.assetType} shown={words(h.assetType)} />{h.status && h.status.toUpperCase() !== 'ACTIVE' ? <> <Badge>{words(h.status)}</Badge></> : null}</td>
                    <td className="num"><BoundOr bind={onHolding(h, 'fundFairValue')} value={h.fundFairValue} shown={fmtMoney(h.fundFairValue)} /></td>
                    <td className="num"><BoundOr bind={onHolding(h, 'fundCost')} value={h.fundCost} shown={fmtMoney(h.fundCost)} /></td>
                    <td className="num"><DerivedOr name="Multiple of cost" value={h.moic} shown={fmtX(h.moic)} how={() => holdingMoicHow(h)} /></td>
                    <td className="num"><BoundOr bind={onHolding(h, 'netLeverage')} value={h.netLeverage} shown={fmtX(h.netLeverage)} /></td>
                    <td className="num"><DerivedOr name="Our share" value={h.ourValue} shown={fmtMoney(h.ourValue)} how={() => ourValueHow(h, s)} /></td>
                    <td className="num"><DerivedOr name="Share of holdings" value={h.sharePct} shown={fmtPct(h.sharePct, 1)} how={() => holdingShareHow(h, f)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="acct-muted">No underlying holdings on the latest statement. Load them as look-through holdings linked to the statement.</p>}
      </Section>
    </div>
  );
}

// ---------- commitment and flows ----------

export function CapitalTab({ book, f, flags }: { book: SecurityBook; f: FundInterest; flags: Flag[] }) {
  const flows = book.cashFlows.filter((x) => x.bucket !== 'NON_CASH' || x.signed !== 0);
  const qs = book.quarters.slice(-12);
  const s = f.latest;
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Commitment" />
      <Section title="Commitment, calls and distributions" aside={`to ${fmtDay(book.asOfDate)}`}>
        <Tiles>
          <Tile label="Commitment"><DerivedOr name="Commitment" value={f.commitment} shown={fmtUsd(f.commitment)} how={() => commitmentHow(book, f)} /></Tile>
          <Tile label="Called" sub={f.commitment ? `${fmtPct((f.called / f.commitment) * 100, 0)} of commitment` : undefined}><DerivedOr name="Capital called" value={f.called} shown={fmtUsd(f.called)} how={() => calledHow(book, f)} /></Tile>
          <Tile label="Unfunded"><DerivedOr name="Unfunded commitment" value={f.unfunded} shown={fmtUsd(f.unfunded)} how={() => unfundedHow(book, f)} /></Tile>
          <Tile label="Distributed"><DerivedOr name="Distributions received" value={f.distributed} shown={fmtUsd(f.distributed)} how={() => distributedHow(book, f)} /></Tile>
          <Tile label="DPI"><DerivedOr name="DPI" value={f.dpi} shown={fmtX(f.dpi)} how={() => multipleHow(book, f, 'dpi')} /></Tile>
          <Tile label="RVPI"><DerivedOr name="RVPI" value={f.rvpi} shown={fmtX(f.rvpi)} how={() => multipleHow(book, f, 'rvpi')} /></Tile>
          <Tile label="TVPI"><DerivedOr name="TVPI" value={f.tvpi} shown={fmtX(f.tvpi)} how={() => multipleHow(book, f, 'tvpi')} /></Tile>
          <Tile label="Net IRR"><DerivedOr name="Net IRR" value={f.irr} shown={fmtRate(f.irr)} how={() => fundIrrHow(book, f)} /></Tile>
        </Tiles>
      </Section>
      <Section title="NAV carried to today" aside={s ? `from the ${fmtDay(s.periodEnd)} statement` : undefined}>
        {s ? (
          <Steps steps={[
            { key: 'nav', label: 'Ending NAV on the latest statement', amount: s.ending, sign: 0, value: <BoundOr bind={onStatement(s, 'ending')} value={s.ending} shown={fmtMoney(s.ending)} /> },
            { key: 'calls', label: '+ Capital called since', amount: f.callsSinceNav, sign: 1, value: <DerivedOr name="Capital called since the statement" value={f.callsSinceNav} shown={fmtMoney(f.callsSinceNav)} how={() => adjustedNavHow(book, f)} /> },
            { key: 'dists', label: '− Distributions since', amount: f.distributionsSinceNav, sign: -1, value: <DerivedOr name="Distributions since the statement" value={f.distributionsSinceNav} shown={fmtMoney(f.distributionsSinceNav)} how={() => adjustedNavHow(book, f)} /> },
            { key: 'today', label: 'NAV carried to today', amount: f.adjustedNav, sign: 0, value: <DerivedOr name="NAV carried to the As Of date" value={f.adjustedNav} shown={fmtMoney(f.adjustedNav)} how={() => adjustedNavHow(book, f)} /> },
          ]} />
        ) : <p className="acct-muted">No statement on or before the As Of date, so NAV is the fair value the positions carry.</p>}
      </Section>
      <Section title="Calls and distributions by quarter">
        <BarChart
          label="Capital called and distributions by quarter"
          labels={qs.map((q) => q.quarter)}
          series={[
            { name: 'Called', color: 4, values: qs.map((q) => -q.invested) },
            { name: 'Distributed', color: 3, values: qs.map((q) => q.distributions + q.principal + q.income) },
          ]}
          fmt={fmtUsd}
        />
        {qs.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Quarter</th><th className="num">Called</th><th className="num">Distributed</th><th className="num">Net</th></tr></thead>
              <tbody>
                {[...qs].reverse().map((q) => (
                  <tr key={q.quarter}>
                    <td>{q.quarter}</td>
                    <td className="num"><DerivedOr name={`Called, ${q.quarter}`} value={q.invested || null} shown={fmtMoney(q.invested)} how={() => quarterHow(book, q.quarter, 'invested', q.invested)} /></td>
                    <td className="num"><DerivedOr name={`Distributed, ${q.quarter}`} value={q.distributions + q.principal + q.income || null} shown={fmtMoney(q.distributions + q.principal + q.income)} how={() => quarterHow(book, q.quarter, 'distributions', q.distributions)} /></td>
                    <td className={`num${q.net < 0 ? ' x-dn' : ''}`}><DerivedOr name={`Net, ${q.quarter}`} value={q.net || null} shown={fmtMoney(q.net)} how={() => quarterHow(book, q.quarter, 'net', q.net)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title="Every call and distribution" aside={`${flows.length} on file`}>
        {flows.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Date</th><th>Type</th><th>Fund</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {flows.slice(0, 80).map((x) => (
                  <tr key={x.id} className={x.signed === 0 ? 'x-muted' : undefined}>
                    <td><BoundOr bind={onFlow(x, 'date', 'Date')} value={x.date} shown={fmtDay(x.date)} /></td>
                    <td><BoundOr bind={onFlow(x, 'type', 'Type')} value={x.type} shown={words(x.type)} />{x.status ? <> <Badge>{words(x.status)}</Badge></> : null}{s && x.date > s.periodEnd ? <> <Badge tone="warn" title="After the latest statement: carried into NAV to today">After NAV</Badge></> : null}</td>
                    <td><RecordLink path={recordPath.flow(x.id)}>{x.fundName}</RecordLink></td>
                    <td className={`num${x.signed < 0 ? ' x-dn' : ''}`}><BoundOr bind={onFlow(x, x.holderAmount != null ? 'holder' : 'amount', 'Amount')} value={x.holderAmount ?? x.amount} shown={fmtMoney(x.signed || (x.amount ?? 0))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="acct-muted">No calls or distributions on file. Called and distributed come from the latest statement's to-date figures.</p>}
      </Section>
    </div>
  );
}
