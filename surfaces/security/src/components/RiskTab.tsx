'use client';

import type { Flag, SecurityBook } from '../lib/data';
import { ATTR } from '../lib/data';
import { recordPath } from '../lib/binds';
import { countHow, dv01HoldingsHow, leverageHow, ownershipHow, priceHow, returnOnCostHow, yearsHow } from '../lib/how';
import { fmtBps, fmtDay, fmtMoney, fmtNum, fmtPct, fmtPrice, fmtQuarter, fmtShares, fmtSignedPct, fmtUsd, fmtX, fmtYears, words } from '../lib/format';
import { Bound, DerivedOr, RecordLink } from './common';
import { Col, Flags, Line, Section, Tile, Tiles } from './ui';
import { LineChart } from './charts';
import { MeasureValue, SecValue, basisWord, secBind } from './parts';

/** A yes-or-no mark on the record, bound to its sources when the record carries it. */
function Mark({ book, code, name, on }: { book: SecurityBook; code: string; name: string; on: boolean | null }) {
  const bind = secBind(book, code, name);
  const text = on == null ? 'Not on file' : on ? 'Yes' : 'No';
  if (!bind) return <span className="x-nil">{on ? 'Yes' : 'Not on file'}</span>;
  return <Bound {...bind} value={text} className={on ? 'acct-warn' : undefined}>{text}</Bound>;
}

function IssuerExposure({ book }: { book: SecurityBook }) {
  const rows = book.issuerExposure;
  const total = rows.reduce((s, r) => s + r.fairValue, 0);
  return (
    <Section title="Issuer exposure" aside={book.issuer ? book.issuer.name : undefined}>
      {rows.length > 1 ? (
        <div className="acct-tablewrap">
          <table className="acct-table x-table">
            <thead><tr><th>Security</th><th className="num">Positions</th><th className="num">Fair value</th><th className="num">Share of issuer</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.securityId} className={r.isThis ? 'x-this' : undefined}>
                  <td><RecordLink path={recordPath.surface(r.securityId)}>{r.name}</RecordLink>{r.isThis ? ' (this one)' : ''}</td>
                  <td className="num"><DerivedOr name="Positions in it" value={r.positions} shown={String(r.positions)} how={() => countHow(`Positions in ${r.name}`, 'Live positions in the security at the As Of date.', String(r.positions), [])} /></td>
                  <td className="num"><DerivedOr name="Fair value held" value={r.fairValue} shown={fmtMoney(r.fairValue)} how={() => ({ title: `Fair value held, ${r.name}`, value: fmtMoney(r.fairValue), formula: 'Every fund\'s live position in the security at the As Of date, added up. Open the security for each one.' })} /></td>
                  <td className="num"><DerivedOr name="Share of issuer exposure" value={total ? (r.fairValue / total) * 100 : null} shown={fmtPct(total ? (r.fairValue / total) * 100 : null, 1)} how={() => ({ title: `Share of issuer exposure, ${r.name}`, value: fmtPct(total ? (r.fairValue / total) * 100 : null, 1), formula: 'Fair value held in this security over fair value held in every security of the issuer listed here.', rows: [{ label: r.name, value: fmtMoney(r.fairValue) }, { label: 'Every security listed', value: fmtMoney(total) }] })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="acct-muted">{book.issuer ? 'The funds hold nothing else of this issuer.' : 'No issuer is linked to this security.'}</p>}
    </Section>
  );
}

/** How much the security could lose, and why. */
export function RiskTab({ book, flags }: { book: SecurityBook; flags: Flag[] }) {
  const d = book.debt;
  const e = book.equity;
  if (e) {
    const hist = book.history;
    return (
      <div className="x-panel">
        <Flags flags={flags} title="Risk" />
        <Section title="Price risk" aside="from the price history on this tab">
          <Tiles>
            <Tile label="Price"><DerivedOr name="Price" value={e.price} shown={fmtPrice(e.price)} how={() => priceHow(book, e.price)} /></Tile>
            <Tile label="Volatility" sub={`annualized · ${basisWord(e.volatility)}`}><MeasureValue book={book} m={e.volatility} k="volatility" name="Volatility" shown={fmtPct(e.volatility.value, 1)} /></Tile>
            <Tile label="Largest drawdown" sub={basisWord(e.maxDrawdown)}><MeasureValue book={book} m={e.maxDrawdown} k="maxDrawdown" name="Largest drawdown" shown={fmtPct(e.maxDrawdown.value, 1)} /></Tile>
            <Tile label="Return on cost"><DerivedOr name="Return on cost" value={e.returnOnCost} shown={fmtSignedPct(e.returnOnCost)} how={() => returnOnCostHow(book)} className={(e.returnOnCost ?? 0) < 0 ? 'x-dn' : 'x-up'} /></Tile>
          </Tiles>
          <LineChart label="Price at each quarter end and the As Of date" labels={hist.map((h) => (h.date === book.asOfDate ? 'As Of' : fmtQuarter(h.date)))} series={[{ name: 'Price', color: 1, values: hist.map((h) => h.price) }]} fmt={(v) => v.toFixed(2)} />
        </Section>
        <Section title="Ownership and measures on file">
          <div className="acct-split-2">
            <Col title="Ownership of the company">
              <Line label="Shares held, every fund"><DerivedOr name="Shares held" value={e.sharesHeld} shown={fmtShares(e.sharesHeld)} how={() => ownershipHow(book)} /></Line>
              <Line label="Voting shares outstanding"><SecValue book={book} code={ATTR.security.sharesOutstanding} name="Voting shares outstanding" shown={fmtShares(e.sharesOutstanding)} /></Line>
              <Line label="Ownership" tone="strong"><DerivedOr name="Ownership of the company" value={e.ownershipPct} shown={fmtPct(e.ownershipPct, 2)} how={() => ownershipHow(book)} /></Line>
            </Col>
            <Col title="Kept on the record">
              {e.onFile.length ? e.onFile.map((x) => (
                <Line key={x.code} label={x.name}><SecValue book={book} code={x.code} name={x.name} shown={fmtNum(x.value, 2)} /></Line>
              )) : <p className="acct-muted">No beta, multiples or other equity measures are on the record.</p>}
            </Col>
          </div>
        </Section>
        <IssuerExposure book={book} />
      </div>
    );
  }
  if (!d) return <div className="x-panel"><p className="x-empty">No risk measures for this security.</p></div>;
  const floating = d.couponType === 'FLOATING';
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Risk" />
      <Section title="Yield and spread" aside={`at ${fmtPrice(d.price)} · settling ${fmtDay(book.asOfDate)}`}>
        <Tiles>
          <Tile label="Price" sub="per 100 of par"><DerivedOr name="Price" value={d.price} shown={fmtPrice(d.price)} how={() => priceHow(book, d.price)} /></Tile>
          <Tile label={floating ? 'Spread' : 'Coupon'} sub={floating ? 'over the base rate' : 'fixed'}>
            {floating ? <SecValue book={book} code={ATTR.security.spread} name="Spread" shown={fmtBps(d.spreadBps)} /> : <SecValue book={book} code={ATTR.security.coupon} name="Coupon" shown={fmtPct(d.couponPct, 3)} />}
          </Tile>
          <Tile label="Yield to maturity" sub={basisWord(d.yieldToMaturity)}><MeasureValue book={book} m={d.yieldToMaturity} k="yieldToMaturity" name="Yield to maturity" shown={fmtPct(d.yieldToMaturity.value, 2)} /></Tile>
          <Tile label="Current yield" sub={basisWord(d.currentYield)}><MeasureValue book={book} m={d.currentYield} k="currentYield" name="Current yield" shown={fmtPct(d.currentYield.value, 2)} /></Tile>
          <Tile label="Spread to maturity" sub={basisWord(d.spreadToMaturityBps)}><MeasureValue book={book} m={d.spreadToMaturityBps} k="spreadToMaturityBps" name="Spread to maturity" shown={fmtBps(d.spreadToMaturityBps.value)} /></Tile>
          <Tile label="Years to maturity" sub={fmtDay(d.maturity)}><DerivedOr name="Years to maturity" value={d.yearsToMaturity} shown={fmtYears(d.yearsToMaturity)} how={() => yearsHow(book)} /></Tile>
        </Tiles>
        {floating && d.yieldToMaturity.basis === 'NONE' && <p className="x-note">A floating coupon has no fixed cash flows to discount until the base rate is known, so yield to maturity is shown only when the record carries one. Spread to maturity takes its place.</p>}
      </Section>
      <Section title="Rate sensitivity">
        <Tiles>
          {floating ? (
            <Tile label="Time to rate reset" sub="rate duration of a floating coupon">
              <DerivedOr name="Time to rate reset" value={d.rateResetYears} shown={fmtYears(d.rateResetYears)} how={() => ({ title: 'Time to rate reset', value: fmtYears(d.rateResetYears), formula: 'One coupon period: the coupon resets to the base rate each period, so the price barely moves with rates beyond it.', rows: [{ label: 'Payments a year', value: String(d.paymentsPerYear) }] })} />
            </Tile>
          ) : null}
          <Tile label="Macaulay duration" sub={basisWord(d.macaulayDuration)}><MeasureValue book={book} m={d.macaulayDuration} k="macaulayDuration" name="Macaulay duration" shown={fmtYears(d.macaulayDuration.value)} /></Tile>
          <Tile label="Modified duration" sub={basisWord(d.modifiedDuration)}><MeasureValue book={book} m={d.modifiedDuration} k="modifiedDuration" name="Modified duration" shown={fmtNum(d.modifiedDuration.value, 2)} /></Tile>
          <Tile label="Convexity" sub={basisWord(d.convexity)}><MeasureValue book={book} m={d.convexity} k="convexity" name="Convexity" shown={fmtNum(d.convexity.value, 2)} /></Tile>
          <Tile label="DV01 per 100" sub={basisWord(d.dv01Per100)}><MeasureValue book={book} m={d.dv01Per100} k="dv01Per100" name="DV01 per 100" shown={fmtNum(d.dv01Per100.value, 4)} /></Tile>
          <Tile label="DV01 of the holdings" sub="dollars per basis point"><DerivedOr name="DV01 of the holdings" value={d.dv01Holdings} shown={fmtUsd(d.dv01Holdings)} how={() => dv01HoldingsHow(book)} /></Tile>
        </Tiles>
      </Section>
      <Section title="Credit">
        <div className="acct-split-3">
          <Col title="Ratings and recovery">
            {d.ratings.length ? d.ratings.map((r) => (
              <Line key={r.code} label={r.agency}><SecValue book={book} code={r.code} name={`${r.agency} rating`} shown={r.value} /></Line>
            )) : <p className="acct-muted">No ratings on the record.</p>}
            <Line label="Recovery rate"><SecValue book={book} code={ATTR.security.recovery} name="Recovery rate" shown={fmtPct(d.recoveryPct, 1)} /></Line>
          </Col>
          <Col title="Structure">
            <Line label="Lien"><SecValue book={book} code={ATTR.security.lien} name="Lien priority" shown={words(d.lien)} /></Line>
            <Line label="PIK"><Mark book={book} code={ATTR.security.pik} name="PIK toggle" on={d.pik} /></Line>
            <Line label="Covenant-lite"><Mark book={book} code={ATTR.security.covLite} name="Covenant-lite" on={d.covLite} /></Line>
            <Line label="Revolver"><Mark book={book} code={ATTR.security.revolver} name="Revolver" on={d.revolver} /></Line>
            <Line label="Delayed draw"><Mark book={book} code={ATTR.security.delayedDraw} name="Delayed draw" on={d.delayedDraw} /></Line>
            {d.unfunded > 0 && <Line label="Unfunded" tone="warn"><DerivedOr name="Unfunded" value={d.unfunded} shown={fmtMoney(d.unfunded)} how={() => ({ title: 'Unfunded commitment', value: fmtMoney(d.unfunded), formula: 'Each position\'s unfunded commitment, added up. Positions lists each one.' })} /></Line>}
          </Col>
          <Col title="Distress">
            <Line label="Defaulted"><Mark book={book} code={ATTR.security.defaulted} name="Defaulted" on={d.defaulted} /></Line>
            <Line label="Deferring interest"><Mark book={book} code={ATTR.security.deferring} name="Deferring interest" on={d.deferring} /></Line>
            <Line label="CCC or below"><Mark book={book} code={ATTR.security.ccc} name="CCC" on={d.ccc} /></Line>
            <Line label="Positions on non-accrual" tone={d.nonAccrualPositions ? 'warn' : undefined}>
              <DerivedOr name="Positions on non-accrual" value={d.nonAccrualPositions} shown={String(d.nonAccrualPositions)} how={() => countHow('Positions on non-accrual', 'Live positions marked non-accrual at the As Of date.', String(d.nonAccrualPositions), book.positions.filter((p) => p.nonAccrual && !p.hypothetical).map((p) => ({ label: p.fundName, value: p.name })))} />
            </Line>
            <Line label="Issuer leverage"><DerivedOr name="Issuer leverage" value={d.leverage} shown={fmtX(d.leverage)} how={() => leverageHow(book)} /></Line>
          </Col>
        </div>
      </Section>
      <IssuerExposure book={book} />
    </div>
  );
}
