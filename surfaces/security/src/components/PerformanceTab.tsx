'use client';

import type { Flag, SecurityBook } from '../lib/data';
import { onFlow, recordPath } from '../lib/binds';
import { quarterHow, returnHow } from '../lib/how';
import { fmtDay, fmtMoney, fmtRate, fmtUsd, fmtX, words } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink } from './common';
import { Badge, Flags, Section, Tile, Tiles } from './ui';
import { BarChart } from './charts';

const FLOW_ROWS = 60;

/** What the security has returned: pooled across funds, by fund, by quarter and flow by flow. */
export function PerformanceTab({ book, flags, fund }: { book: SecurityBook; flags: Flag[]; fund: boolean }) {
  const m = book.returns.total;
  const qs = book.quarters.slice(-12);
  const backLabel = fund ? 'Distributions' : 'Income and principal';
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Performance" />
      <Section title="Returns across every fund" aside={`inception to ${fmtDay(book.asOfDate)}`}>
        <Tiles>
          <Tile label="IRR"><DerivedOr name="IRR across funds" value={m.irr} shown={fmtRate(m.irr)} how={() => returnHow(book, m, 'irr', null, 'every fund')} className={(m.irr ?? 0) < 0 ? 'x-dn' : undefined} /></Tile>
          <Tile label="MOIC"><DerivedOr name="MOIC across funds" value={m.moic} shown={fmtX(m.moic)} how={() => returnHow(book, m, 'moic', null, 'every fund')} /></Tile>
          <Tile label="DPI"><DerivedOr name="DPI across funds" value={m.dpi} shown={fmtX(m.dpi)} how={() => returnHow(book, m, 'dpi', null, 'every fund')} /></Tile>
          <Tile label="Money put in"><DerivedOr name="Money put in" value={m.paidIn || null} shown={fmtUsd(m.paidIn)} how={() => returnHow(book, m, 'gain', null, 'every fund')} /></Tile>
          <Tile label="Money back"><DerivedOr name="Money back" value={m.paidIn ? m.distributed : null} shown={fmtUsd(m.distributed)} how={() => returnHow(book, m, 'gain', null, 'every fund')} /></Tile>
          <Tile label="Gain" sub="money back + value now − money in"><DerivedOr name="Gain across funds" value={m.paidIn ? m.gain : null} shown={fmtUsd(m.gain)} how={() => returnHow(book, m, 'gain', null, 'every fund')} className={m.gain < 0 ? 'x-dn' : undefined} /></Tile>
        </Tiles>
        {!m.paidIn && <p className="x-note">No settled cash flow is on file for the positions, so there is nothing to work a return from. Positions shows fair value against cost.</p>}
      </Section>
      <Section title="Returns by fund">
        {book.returns.positions.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Fund</th><th className="num">Money put in</th><th className="num">Money back</th><th className="num">Value now</th><th className="num">IRR</th><th className="num">MOIC</th><th className="num">Gain</th></tr></thead>
              <tbody>
                {book.returns.positions.map(({ positionId, fundName, metrics: x }) => {
                  const p = book.positions.find((y) => y.id === positionId);
                  return (
                    <tr key={positionId}>
                      <td>{p?.fundId ? <RecordLink path={recordPath.fund(p.fundId)}>{fundName}</RecordLink> : fundName}</td>
                      <td className="num"><DerivedOr name="Money put in" value={x.paidIn || null} shown={fmtMoney(x.paidIn)} how={() => returnHow(book, x, 'gain', [positionId], fundName)} /></td>
                      <td className="num"><DerivedOr name="Money back" value={x.paidIn ? x.distributed : null} shown={fmtMoney(x.distributed)} how={() => returnHow(book, x, 'gain', [positionId], fundName)} /></td>
                      <td className="num"><DerivedOr name="Value now" value={x.closing || null} shown={fmtMoney(x.closing)} how={() => returnHow(book, x, 'gain', [positionId], fundName)} /></td>
                      <td className="num"><DerivedOr name="IRR" value={x.irr} shown={fmtRate(x.irr)} how={() => returnHow(book, x, 'irr', [positionId], fundName)} /></td>
                      <td className="num"><DerivedOr name="MOIC" value={x.moic} shown={fmtX(x.moic)} how={() => returnHow(book, x, 'moic', [positionId], fundName)} /></td>
                      <td className={`num${x.gain < 0 ? ' x-dn' : ''}`}><DerivedOr name="Gain" value={x.paidIn ? x.gain : null} shown={fmtMoney(x.gain)} how={() => returnHow(book, x, 'gain', [positionId], fundName)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="acct-muted">No live position to measure.</p>}
      </Section>
      <Section title="Cash flows by quarter" aside="money put in below zero, money back above">
        <BarChart
          label="Cash flows by quarter"
          labels={qs.map((q) => q.quarter)}
          series={[
            { name: 'Put in', color: 4, values: qs.map((q) => -q.invested) },
            { name: backLabel, color: 3, values: qs.map((q) => q.income + q.principal + q.distributions) },
            { name: 'Fees', color: 5, values: qs.map((q) => q.fees) },
          ]}
          fmt={fmtUsd}
        />
        {qs.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Quarter</th><th className="num">Put in</th><th className="num">Income</th><th className="num">Principal</th><th className="num">Distributions</th><th className="num">Fees</th><th className="num">Net</th></tr></thead>
              <tbody>
                {[...qs].reverse().map((q) => (
                  <tr key={q.quarter}>
                    <td>{q.quarter}</td>
                    {(['invested', 'income', 'principal', 'distributions', 'fees', 'net'] as const).map((k) => (
                      <td key={k} className={`num${k === 'net' && q.net < 0 ? ' x-dn' : ''}`}><DerivedOr name={`${words(k.toUpperCase())}, ${q.quarter}`} value={q[k] || null} shown={fmtMoney(q[k])} how={() => quarterHow(book, q.quarter, k, q[k])} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title="Cash flows" aside={book.cashFlows.length > FLOW_ROWS ? `latest ${FLOW_ROWS} of ${book.cashFlows.length}` : `${book.cashFlows.length} on file`}>
        {book.cashFlows.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Date</th><th>Fund</th><th>Type</th><th>Counted as</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {book.cashFlows.slice(0, FLOW_ROWS).map((f) => (
                  <tr key={f.id} className={f.signed === 0 ? 'x-muted' : undefined}>
                    <td><BoundOr bind={onFlow(f, 'date', 'Date')} value={f.date} shown={fmtDay(f.date)} /></td>
                    <td><RecordLink path={recordPath.flow(f.id)}>{f.fundName}</RecordLink></td>
                    <td><BoundOr bind={onFlow(f, 'type', 'Type')} value={f.type} shown={words(f.type)} />{f.status ? <> <Badge>{words(f.status)}</Badge></> : null}</td>
                    <td>{f.signed === 0 ? 'Not counted' : words(f.bucket)}</td>
                    <td className={`num${f.signed < 0 ? ' x-dn' : ''}`}><BoundOr bind={onFlow(f, f.holderAmount != null ? 'holder' : 'amount', 'Amount')} value={f.holderAmount ?? f.amount} shown={fmtMoney(f.signed || (f.amount ?? 0))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="acct-muted">No cash flows are on file for the positions in this security.</p>}
      </Section>
    </div>
  );
}
