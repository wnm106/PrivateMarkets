'use client';

import type { Book, Portfolio } from '../lib/data';
import { onFund, onInstrument, onQuarter, recordPath } from '../lib/binds';
import { facilityHow, forecastHow, liquidityHow } from '../lib/how';
import { fmtDay, fmtPct, fmtUsd, fmtX } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink, Section, StatusPill } from './common';

export function LiquidityTab({ book, portfolio }: { book: Book; portfolio: Portfolio | null }) {
  const l = book.liquidity;
  const fund = book.fund!;
  const q = book.latest!;
  if (!l) return <p className="x-note">No liquidity figures for this BDC.</p>;
  const forecast = portfolio && portfolio.forecastRows.length ? portfolio : null;
  const tone = l.coverage == null ? 'NO_DATA' : l.coverage >= 1.5 ? 'PASS' : l.coverage >= 1 ? 'NEAR' : 'FAIL';
  return (
    <>
      <Section
        title="Sources and uses over the next year"
        note="What the BDC can draw on, against what it must pay within a year. Cash is from the latest quarter filed; the facilities are at the As Of date."
        aside={<StatusPill status={tone} text={l.coverage == null ? 'No coverage' : `Coverage ${fmtX(l.coverage)}`} />}
      >
        <div className="x-body x-cols">
          <table className="x-table">
            <thead><tr><th>Sources</th><th>Amount</th></tr></thead>
            <tbody>
              <tr><td className="x-ind">Cash, {q.label}</td><td><BoundOr bind={onQuarter(q, 'cash')} value={l.cash} shown={fmtUsd(l.cash)} /></td></tr>
              <tr><td className="x-ind">Undrawn on the credit facilities</td><td><DerivedOr name="Undrawn" value={l.undrawn} shown={fmtUsd(l.undrawn)} how={() => liquidityHow(book, l, 'undrawn')} /></td></tr>
              <tr className="x-total"><td>Total sources</td><td><DerivedOr name="Liquidity sources" value={l.sources} shown={fmtUsd(l.sources)} how={() => liquidityHow(book, l, 'sources')} /></td></tr>
            </tbody>
          </table>
          <table className="x-table">
            <thead><tr><th>Uses</th><th>Amount</th></tr></thead>
            <tbody>
              <tr><td className="x-ind">Unfunded commitments to portfolio companies</td><td><BoundOr bind={onFund(fund, 'unfundedCommitments', 'Unfunded borrower commitments')} value={l.unfundedCommitments} shown={fmtUsd(l.unfundedCommitments)} /></td></tr>
              <tr><td className="x-ind">Borrowings due within a year</td><td><DerivedOr name="Due within a year" value={l.dueWithinYear} shown={fmtUsd(l.dueWithinYear)} how={() => liquidityHow(book, l, 'dueWithinYear')} /></td></tr>
              <tr><td className="x-ind">One quarter's dividend at the latest rate</td><td><DerivedOr name="Next dividend" value={l.nextDividend} shown={fmtUsd(l.nextDividend)} how={() => liquidityHow(book, l, 'nextDividend')} /></td></tr>
              <tr className="x-total"><td>Total uses</td><td><DerivedOr name="Calls on liquidity" value={l.uses} shown={fmtUsd(l.uses)} how={() => liquidityHow(book, l, 'uses')} /></td></tr>
            </tbody>
          </table>
        </div>
        <p className="x-secnote" style={{ marginBottom: 12 }}>
          Sources cover uses <b><DerivedOr name="Liquidity coverage" value={l.coverage} shown={fmtX(l.coverage)} how={() => liquidityHow(book, l, 'coverage')} /></b>.
        </p>
      </Section>

      <Section title="Credit facilities" note="Each facility's commitment, what is drawn and what is left. A name opens its record.">
        <div className="x-body">
          {!l.facilities.length ? <p className="x-note">No credit facility is linked to this BDC.</p> : (
            <table className="x-table">
              <thead><tr><th>Facility</th><th>Commitment</th><th>Borrowing base</th><th>Drawn</th><th>Undrawn</th><th>Utilization</th><th>Maturity</th></tr></thead>
              <tbody>
                {l.facilities.map((f) => {
                  const inst = { id: f.id, name: f.name, domain: 'CREDIT_FACILITY' as const };
                  return (
                    <tr key={f.id}>
                      <td><RecordLink path={recordPath.instrument(inst)}>{f.name}</RecordLink></td>
                      <td><BoundOr bind={onInstrument(inst, 'commitment', 'Commitment')} value={f.commitment} shown={fmtUsd(f.commitment)} /></td>
                      <td><BoundOr bind={onInstrument(inst, 'borrowingBase', 'Borrowing base')} value={f.borrowingBase} shown={fmtUsd(f.borrowingBase)} /></td>
                      <td><BoundOr bind={onInstrument(inst, 'outstanding', 'Drawn')} value={f.drawn} shown={fmtUsd(f.drawn)} /></td>
                      <td><DerivedOr name="Undrawn" value={f.undrawn} shown={fmtUsd(f.undrawn)} how={() => facilityHow(f, 'undrawn')} /></td>
                      <td><DerivedOr name="Utilization" value={f.utilizationPct} shown={fmtPct(f.utilizationPct, 0)} how={() => facilityHow(f, 'utilization')} /></td>
                      <td><BoundOr bind={onInstrument(inst, 'maturity', 'Maturity')} value={f.maturity} shown={fmtDay(f.maturity)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Section>

      {forecast && (
        <Section title="Cash forecast" note="The fund's four-quarter cash forecast, as on the fund page, where the figures are edited.">
          <div className="x-body">
            <div className="x-frame">
              <table className="x-table">
                <thead><tr><th>Line</th>{forecast.forecastLabels.map((label) => <th key={label}>{label}</th>)}</tr></thead>
                <tbody>
                  {forecast.forecastRows.map((row) => (
                    <tr key={row.label} className={row.emphasize ? 'x-sub' : undefined}>
                      <td>{row.label}</td>
                      {row.cells.map((cell, i) => (
                        <td key={i} className={cell.amount != null && cell.amount < 0 ? 'x-dn' : undefined}>
                          {cell.entityId && cell.attributeCode
                            ? <BoundOr bind={{ entityId: cell.entityId, domainCode: 'CASH_FORECAST', code: cell.attributeCode, name: `${row.label}, ${forecast.forecastLabels[i]}` }} value={cell.amount} shown={fmtUsd(cell.amount)} />
                            : <DerivedOr name={`${row.label}, ${forecast.forecastLabels[i]}`} value={cell.amount} shown={fmtUsd(cell.amount)} how={() => forecastHow(forecast, row.label, i)} />}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Section>
      )}
    </>
  );
}
