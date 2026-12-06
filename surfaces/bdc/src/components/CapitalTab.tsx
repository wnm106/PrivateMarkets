'use client';

import type { Book, CapitalStructure, Instrument } from '../lib/data';
import { onInstrument, recordPath } from '../lib/binds';
import { capitalHow, instrumentShareHow, ladderHow, layerHow, leverageHow, undrawnHow, yearsHow, yieldHow } from '../lib/how';
import { fmtBps, fmtDay, fmtPct, fmtUsd, fmtX, fmtYears } from '../lib/format';
import { BoundOr, Derived, DerivedOr, RecordLink, Section } from './common';
import { QuarterChart } from './Chart';
import { Flags } from './parts';

function Fact({ c, which, label, shown, value, book }: { c: CapitalStructure; which: string; label: string; shown: string; value: number | null; book: Book }) {
  return <div><dt>{label}</dt><dd><DerivedOr name={label} value={value} shown={shown} how={() => capitalHow(c, which, book.latest)} /></dd></div>;
}

function rate(i: Instrument) {
  if (i.floating) {
    return (
      <>
        <BoundOr bind={onInstrument(i, 'benchmark', 'Benchmark')} value={i.benchmark} shown={i.benchmark ?? 'Floating'} /> +{' '}
        <BoundOr bind={onInstrument(i, 'spreadBps', 'Spread')} value={i.spreadBps} shown={fmtBps(i.spreadBps)} />
      </>
    );
  }
  return <><BoundOr bind={onInstrument(i, 'couponPct', 'Coupon')} value={i.couponPct} shown={fmtPct(i.couponPct, 3)} /> fixed</>;
}

export function CapitalTab({ book }: { book: Book }) {
  const c = book.capital;
  const qs = book.quarters;
  const flags = book.flags.filter((f) => f.tab === 'capital');
  if (!c) return <p className="x-note">No financing on file for this BDC.</p>;
  const total = c.stack.reduce((a, s) => a + s.amount, 0) || 1;
  return (
    <>
      {flags.length > 0 && <Section title="Flags"><div className="x-body"><Flags flags={flags} /></div></Section>}

      <Section title="Capital stack and leverage" note={`Instruments at the As Of date; net assets and cash from ${c.asOfQuarter ?? 'the latest quarter'}. SBA debentures count in debt to equity but not in 1940 Act asset coverage.`}>
        <div className="x-body">
          <div className="x-stack" role="img" aria-label={c.stack.map((s) => `${s.label} ${fmtUsd(s.amount)}`).join(', ')}>
            {c.stack.filter((s) => s.amount > 0).map((s) => (
              <span key={s.layer} className={`x-layer ${s.layer}`} style={{ width: `${(s.amount / total) * 100}%` }} title={`${s.label}: ${fmtUsd(s.amount)}`}>
                {s.amount / total > 0.09 ? <Derived name={`${s.label} share`} how={() => layerHow(c, s.layer, book.latest)}>{fmtPct(s.sharePct, 0)}</Derived> : ''}
              </span>
            ))}
          </div>
          <div className="x-stacklist">
            {c.stack.filter((s) => s.amount > 0).map((s) => (
              <div key={s.layer}>
                <i className={`x-layer ${s.layer}`} />
                <span>{s.label}</span>
                <b><Derived name={s.label} how={() => layerHow(c, s.layer, book.latest)}>{fmtUsd(s.amount)}</Derived></b>
              </div>
            ))}
          </div>
          <dl className="x-facts" style={{ marginTop: 12 }}>
            <Fact book={book} c={c} which="debt" label="Debt outstanding" value={c.debt} shown={fmtUsd(c.debt)} />
            <Fact book={book} c={c} which="preferred" label="Preferred stock" value={c.preferred} shown={fmtUsd(c.preferred)} />
            <Fact book={book} c={c} which="debtToEquity" label="Debt to equity" value={c.debtToEquity} shown={fmtX(c.debtToEquity)} />
            <Fact book={book} c={c} which="netDebtToEquity" label="Net debt to equity" value={c.netDebtToEquity} shown={fmtX(c.netDebtToEquity)} />
            <Fact book={book} c={c} which="assetCoverage" label="Asset coverage" value={c.assetCoverage} shown={fmtPct(c.assetCoverage, 0)} />
            <Fact book={book} c={c} which="assetCoverageWithPreferred" label="Asset coverage with preferred" value={c.assetCoverageWithPreferred} shown={fmtPct(c.assetCoverageWithPreferred, 0)} />
            <Fact book={book} c={c} which="debtCapacity" label="Debt capacity to the minimum" value={c.debtCapacity} shown={fmtUsd(c.debtCapacity)} />
            <Fact book={book} c={c} which="navCushionPct" label="NAV could fall before the minimum" value={c.navCushionPct} shown={fmtPct(c.navCushionPct, 0)} />
            <Fact book={book} c={c} which="liquidity" label="Liquidity (cash and undrawn)" value={c.liquidity} shown={fmtUsd(c.liquidity)} />
            <Fact book={book} c={c} which="reportedDifference" label="Instruments less the latest filing" value={c.reportedDifference} shown={fmtUsd(c.reportedDifference)} />
          </dl>
        </div>
      </Section>

      <Section title="Financing instruments" note="Every borrowing and preferred issue outstanding. A name opens its record.">
        <div className="x-body">
          <div className="x-frame">
            <table className="x-table">
              <thead>
                <tr>
                  <th>Instrument</th><th className="x-left">Type</th><th>Outstanding</th><th>Commitment</th><th>Undrawn</th>
                  <th>Rate</th><th>Maturity</th><th>Rating</th><th>Share of debt and preferred</th>
                </tr>
              </thead>
              <tbody>
                {c.instruments.map((i) => (
                  <tr key={i.id} className={i.dueWithinYear ? 'x-on' : undefined}>
                    <td>
                      <div className="x-namebox">
                        <RecordLink path={recordPath.instrument(i)}>{i.name}</RecordLink>
                        {i.holder && <small><BoundOr bind={onInstrument(i, 'holder', i.domain === 'CREDIT_FACILITY' ? 'Lender' : 'Holder')} value={i.holder} shown={i.holder} /></small>}
                      </div>
                    </td>
                    <td className="x-left">
                      <div className="x-namebox">
                        <BoundOr bind={onInstrument(i, 'type', 'Type')} value={i.type} shown={i.typeLabel} />
                        <small>
                          {i.domain === 'CREDIT_FACILITY'
                            ? <Derived name="Secured" how={() => ({ title: `Secured, ${i.name}`, value: 'Secured', formula: 'A credit facility is secured by the assets it lends against, and its borrowings count in asset coverage.' })}>Secured</Derived>
                            : <BoundOr bind={onInstrument(i, 'secured', 'Secured')} value={i.secured == null ? null : String(i.secured)} shown={i.secured ? 'Secured' : 'Unsecured'} />}
                          {' · '}
                          {i.domain === 'CREDIT_FACILITY'
                            ? 'in asset coverage'
                            : <BoundOr bind={onInstrument(i, 'inAssetCoverage', 'Counts in asset coverage')} value={i.inAssetCoverage == null ? null : String(i.inAssetCoverage)} shown={i.inAssetCoverage === false ? 'not in asset coverage' : 'in asset coverage'} />}
                        </small>
                      </div>
                    </td>
                    <td><BoundOr bind={onInstrument(i, 'outstanding', i.domain === 'CREDIT_FACILITY' ? 'Drawn' : 'Outstanding')} value={i.outstanding} shown={fmtUsd(i.outstanding)} /></td>
                    <td><BoundOr bind={onInstrument(i, 'commitment', 'Commitment')} value={i.commitment} shown={fmtUsd(i.commitment)} /></td>
                    <td><DerivedOr name="Undrawn" value={i.undrawn} shown={fmtUsd(i.undrawn)} how={() => undrawnHow(i)} /></td>
                    <td className="x-wrap">{rate(i)}</td>
                    <td>
                      <div className="x-namebox x-right">
                        <span><BoundOr bind={onInstrument(i, 'maturity', 'Maturity')} value={i.maturity} shown={fmtDay(i.maturity)} /></span>
                        <small>{i.dueWithinYear && <span className="x-tag bad">within a year</span>} <DerivedOr name="Years to maturity" value={i.yearsToMaturity} shown={fmtYears(i.yearsToMaturity)} how={() => yearsHow(i, book.asOfDate)} /></small>
                      </div>
                    </td>
                    <td><BoundOr bind={onInstrument(i, 'rating', 'Rating')} value={i.rating} shown={i.rating ?? '—'} /></td>
                    <td><DerivedOr name="Share of debt and preferred" value={i.sharePct} shown={fmtPct(i.sharePct)} how={() => instrumentShareHow(c, i)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title="Maturities, cost and leverage over time" note="When the borrowings fall due, what they cost, and how leverage and asset coverage have moved quarter by quarter.">
        <div className="x-body x-cols">
          <div>
            <QuarterChart label="Debt and preferred maturing by year" categories={c.ladder.map((l) => l.year)} bars={[{ name: 'Maturing', tone: 't1', values: c.ladder.map((l) => l.amount) }]} fmt={fmtUsd} />
            <dl className="x-facts" style={{ marginTop: 10 }}>
              {c.ladder.map((l) => <div key={l.year}><dt>Maturing in {l.year}</dt><dd><Derived name={`Maturing in ${l.year}`} how={() => ladderHow(c, l.year)}>{fmtUsd(l.amount)}</Derived></dd></div>)}
              <Fact book={book} c={c} which="unsecuredPct" label="Unsecured share" value={c.unsecuredPct} shown={fmtPct(c.unsecuredPct, 0)} />
              <Fact book={book} c={c} which="fixedPct" label="Fixed-rate share" value={c.fixedPct} shown={fmtPct(c.fixedPct, 0)} />
              <Fact book={book} c={c} which="weightedFixedCouponPct" label="Weighted fixed coupon" value={c.weightedFixedCouponPct} shown={fmtPct(c.weightedFixedCouponPct, 2)} />
              <Fact book={book} c={c} which="weightedFloatingSpreadBps" label="Weighted floating spread" value={c.weightedFloatingSpreadBps} shown={fmtBps(Math.round(c.weightedFloatingSpreadBps ?? 0))} />
              <Fact book={book} c={c} which="weightedYearsToMaturity" label="Weighted years to maturity" value={c.weightedYearsToMaturity} shown={fmtYears(c.weightedYearsToMaturity)} />
              <Fact book={book} c={c} which="dueWithinYear" label="Due within a year" value={c.dueWithinYear} shown={fmtUsd(c.dueWithinYear)} />
            </dl>
          </div>
          <div>
            <QuarterChart
              label="Debt to equity by quarter"
              fromZero
              categories={qs.map((x) => x.label)}
              lines={[{ name: 'Debt to equity', tone: 'l2', values: qs.map((x) => x.leverage.debtToEquity) }]}
              fmt={(n) => `${n.toFixed(2)}x`}
            />
            <div className="x-frame" style={{ marginTop: 10 }}>
              <table className="x-table">
                <thead><tr><th>Quarter</th><th>Debt to equity</th><th>Asset coverage</th><th>Cost of debt</th></tr></thead>
                <tbody>
                  {[...qs].reverse().map((x) => (
                    <tr key={x.id}>
                      <td>{x.label}</td>
                      <td><DerivedOr name="Debt to equity" value={x.leverage.debtToEquity} shown={fmtX(x.leverage.debtToEquity)} how={() => leverageHow(x, 'debtToEquity')} /></td>
                      <td><DerivedOr name="Asset coverage" value={x.leverage.assetCoverage} shown={fmtPct(x.leverage.assetCoverage, 0)} how={() => leverageHow(x, 'assetCoverage')} /></td>
                      <td><DerivedOr name="Cost of debt" value={x.yields.costOfDebt} shown={fmtPct(x.yields.costOfDebt, 2)} how={() => yieldHow(book, x, 'costOfDebt')} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}
