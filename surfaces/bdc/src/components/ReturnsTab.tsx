'use client';

import type { Book, Portfolio } from '../lib/data';
import { onQuarter, recordPath } from '../lib/binds';
import { dividendTotalHow, navPsHow, onPosition, periodHow, positionGainHow, positionMoicHow, positionTotalHow, totalReturnHow } from '../lib/how';
import { fmtPct, fmtPs, fmtUsd, fmtX } from '../lib/format';
import { BoundOr, DerivedOr, ErrorPanel, Loading, RecordLink, Section } from './common';
import { QuarterChart } from './Chart';

export function ReturnsTab({ book, portfolio, loading, error, onRetry }: { book: Book; portfolio: Portfolio | null; loading: boolean; error: string | null; onRetry: () => void }) {
  const qs = book.quarters;
  const shown = qs.filter((q) => q.totalReturn.nav != null || q.totalReturn.market != null);
  const positions = portfolio?.positions ?? [];
  return (
    <>
      <Section title="Total return" note="NAV total return is the change in NAV per share plus dividends, over NAV per share at the start: what the street calls economic return. Market total return does the same with the share price. Longer periods compound each quarter.">
        <div className="x-body">
          <table className="x-table">
            <thead><tr><th>Period</th><th>Quarters</th><th>NAV total return</th><th>a year</th><th>Market total return</th><th>a year</th></tr></thead>
            <tbody>
              {book.returns.map((p) => (
                <tr key={p.key}>
                  <td>{p.label}</td>
                  <td><DerivedOr name="Quarters in the period" value={p.quarters} shown={String(p.quarters)} how={() => periodHow(book, p, 'nav')} /></td>
                  <td><DerivedOr name="NAV total return" value={p.nav} shown={fmtPct(p.nav, 2)} how={() => periodHow(book, p, 'nav')} /></td>
                  <td><DerivedOr name="NAV total return a year" value={p.navAnnualized} shown={fmtPct(p.navAnnualized, 2)} how={() => periodHow(book, p, 'nav', true)} /></td>
                  <td><DerivedOr name="Market total return" value={p.market} shown={fmtPct(p.market, 2)} how={() => periodHow(book, p, 'market')} /></td>
                  <td><DerivedOr name="Market total return a year" value={p.marketAnnualized} shown={fmtPct(p.marketAnnualized, 2)} how={() => periodHow(book, p, 'market', true)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!book.returns.length && <p className="x-note">Fewer than two quarters are on file, so no return can be worked out yet.</p>}
        </div>
      </Section>

      <Section title="Return by quarter" note="Each quarter's NAV and market total return, with what goes into them.">
        <div className="x-body x-cols">
          <div>
            <QuarterChart
              label="NAV total return and market total return by quarter"
              categories={shown.map((q) => q.label)}
              lines={[
                { name: 'NAV total return', tone: 'l2', values: shown.map((q) => q.totalReturn.nav) },
                { name: 'Market total return', tone: 'l1', values: shown.map((q) => q.totalReturn.market) },
              ]}
              fmt={(n) => `${n.toFixed(1)}%`}
            />
          </div>
          <div className="x-frame">
            <table className="x-table">
              <thead><tr><th>Quarter</th><th>NAV per share</th><th>Dividends</th><th>NAV return</th><th>Share price</th><th>Market return</th></tr></thead>
              <tbody>
                {[...shown].reverse().map((q) => (
                  <tr key={q.id}>
                    <td>{q.label}</td>
                    <td><DerivedOr name="NAV per share" value={q.perShare.nav} shown={fmtPs(q.perShare.nav)} how={() => navPsHow(q)} /></td>
                    <td><DerivedOr name="Dividends per share" value={q.perShare.dividendTotal} shown={fmtPs(q.perShare.dividendTotal)} how={() => dividendTotalHow(q)} /></td>
                    <td className={(q.totalReturn.nav ?? 0) < 0 ? 'x-dn' : undefined}><DerivedOr name="NAV total return" value={q.totalReturn.nav} shown={fmtPct(q.totalReturn.nav, 2)} how={() => totalReturnHow(book, q, 'nav')} /></td>
                    <td><BoundOr bind={onQuarter(q, 'sharePrice')} value={q.sharePrice} shown={fmtPs(q.sharePrice)} /></td>
                    <td className={(q.totalReturn.market ?? 0) < 0 ? 'x-dn' : undefined}><DerivedOr name="Market total return" value={q.totalReturn.market} shown={fmtPct(q.totalReturn.market, 2)} how={() => totalReturnHow(book, q, 'market')} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title="Position returns" note="Each position's fair value, income and realized proceeds against its cost, as the fund page shows them. Edit them on the fund page.">
        <div className="x-body">
          {loading && !portfolio ? <Loading text="Reading the fund's positions…" />
            : error && !portfolio ? <ErrorPanel message={`Could not read the positions: ${error}`} onRetry={onRetry} />
            : !positions.length ? <p className="x-note">No positions are linked to this fund.</p>
            : !positions.some((p) => p.cost || p.fairValue) ? <p className="x-note">{positions.length} positions are linked to this fund, but none has a cost or fair value on file yet.</p>
            : (
              <div className="x-frame">
                <table className="x-table">
                  <thead><tr><th>Position</th><th className="x-left">Strategy</th><th>Cost</th><th>Fair value</th><th>Income</th><th>Realized</th><th>Gain</th><th>MOIC</th><th>Gross IRR</th></tr></thead>
                  <tbody>
                    {positions.map((p) => (
                      <tr key={p.id}>
                        <td><RecordLink path={recordPath.position(p.id)}>{p.name}</RecordLink></td>
                        <td className="x-left"><BoundOr bind={onPosition(p, 'strategy', 'Strategy')} value={p.strategy} shown={p.strategy} /></td>
                        <td><BoundOr bind={onPosition(p, 'cost', 'Cost')} value={p.cost} shown={fmtUsd(p.cost)} /></td>
                        <td><BoundOr bind={onPosition(p, 'fairValue', 'Fair value')} value={p.fairValue} shown={fmtUsd(p.fairValue)} /></td>
                        <td><BoundOr bind={onPosition(p, 'income', 'Income')} value={p.income} shown={fmtUsd(p.income)} /></td>
                        <td>{p.realized ? <BoundOr bind={onPosition(p, 'realized', 'Realized gain')} value={p.realized} shown={fmtUsd(p.realized)} /> : <span className="x-nil">—</span>}</td>
                        <td className={p.gain < 0 ? 'x-dn' : undefined}><DerivedOr name="Gain" value={p.gain} shown={fmtUsd(p.gain)} how={() => positionGainHow(p)} /></td>
                        <td><DerivedOr name="MOIC" value={p.moic} shown={fmtX(p.moic)} how={() => positionMoicHow(p)} /></td>
                        <td><BoundOr bind={onPosition(p, 'grossIrr', 'Gross IRR')} value={p.grossIrr} shown={fmtPct(p.grossIrr)} /></td>
                      </tr>
                    ))}
                    <tr className="x-total">
                      <td>Total</td><td />
                      {(['cost', 'fairValue', 'income', 'realized', 'gain'] as const).map((f) => (
                        <td key={f}><DerivedOr name={`Total ${f}`} value={positions.reduce((a, p) => a + p[f], 0)} shown={fmtUsd(positions.reduce((a, p) => a + p[f], 0))} how={() => positionTotalHow(positions, f)} /></td>
                      ))}
                      <td /><td />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </Section>
    </>
  );
}
