'use client';

import type { AssetClass, SecurityBook } from '../lib/data';
import { ATTR } from '../lib/data';
import { onStatement } from '../lib/binds';
import { adjustedNavHow, commitmentHow, countHow, distributedHow, fundIrrHow, multipleHow, navAgeHow, ownershipHow, priceHow, returnOnCostHow, totalUnrealizedHow, unfundedHow, yearsHow } from '../lib/how';
import { fmtBps, fmtDay, fmtPct, fmtPrice, fmtRate, fmtSignedPct, fmtUsd, fmtX, fmtYears } from '../lib/format';
import { BoundOr, DerivedOr } from './common';
import { MeasureValue, SecValue, Total, basisWord } from './parts';

function Fact({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="da-fact">
      <span>{label}</span>
      <strong>{children}</strong>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

/** The open security's headline figures: what a holder reads first. */
export function Ribbon({ book, assetClass }: { book: SecurityBook; assetClass: AssetClass }) {
  const t = book.totals;
  const funds = (
    <DerivedOr name="Funds holding it" value={t.funds} shown={String(t.funds)} how={() => countHow('Funds holding it', 'Funds with a position in this security at the As Of date, scenarios left out.', String(t.funds), [...new Set(book.positions.filter((p) => !p.hypothetical).map((p) => p.fundName))].map((n) => ({ label: n, value: '1' })))} />
  );
  const unrealized = <DerivedOr name="Unrealized gain" value={t.cost ? t.unrealized : null} shown={fmtUsd(t.unrealized)} how={() => totalUnrealizedHow(book)} className={t.unrealized < 0 ? 'x-dn' : undefined} />;
  if (assetClass === 'FUND' && book.fund) {
    const f = book.fund;
    return (
      <div className="da-ribbon x-ribbon">
        <Fact label="NAV to today" sub={f.navDate ? <>from {fmtDay(f.navDate)}</> : 'no statement'}>
          <DerivedOr name="NAV carried to the As Of date" value={f.adjustedNav} shown={fmtUsd(f.adjustedNav)} how={() => adjustedNavHow(book, f)} />
        </Fact>
        <Fact label="Latest NAV" sub={f.navAgeDays != null ? <><DerivedOr name="Age of the latest NAV" value={f.navAgeDays} shown={`${f.navAgeDays} days`} how={() => navAgeHow(f, book.asOfDate)} /> old</> : undefined}>
          <BoundOr bind={f.latest ? onStatement(f.latest, 'ending') : null} value={f.latest?.ending} shown={fmtUsd(f.latest?.ending)} />
        </Fact>
        <Fact label="Commitment"><DerivedOr name="Commitment" value={f.commitment} shown={fmtUsd(f.commitment)} how={() => commitmentHow(book, f)} /></Fact>
        <Fact label="Unfunded" sub={f.commitment && f.unfunded != null ? `${fmtPct((f.unfunded / f.commitment) * 100, 0)} of commitment` : undefined}>
          <DerivedOr name="Unfunded commitment" value={f.unfunded} shown={fmtUsd(f.unfunded)} how={() => unfundedHow(book, f)} />
        </Fact>
        <Fact label="Distributed"><DerivedOr name="Distributions received" value={f.distributed} shown={fmtUsd(f.distributed)} how={() => distributedHow(book, f)} /></Fact>
        <Fact label="TVPI" sub={<>DPI <DerivedOr name="DPI" value={f.dpi} shown={fmtX(f.dpi)} how={() => multipleHow(book, f, 'dpi')} /></>}>
          <DerivedOr name="TVPI" value={f.tvpi} shown={fmtX(f.tvpi)} how={() => multipleHow(book, f, 'tvpi')} />
        </Fact>
        <Fact label="Net IRR" sub={f.latest?.gpIrr != null ? <>manager <BoundOr bind={onStatement(f.latest, 'gpIrr')} value={f.latest.gpIrr} shown={fmtPct(f.latest.gpIrr, 1)} /></> : undefined}>
          <DerivedOr name="Net IRR" value={f.irr} shown={fmtRate(f.irr)} how={() => fundIrrHow(book, f)} />
        </Fact>
        <Fact label="Funds holding it">{funds}</Fact>
      </div>
    );
  }
  if (assetClass === 'EQUITY' && book.equity) {
    const e = book.equity;
    return (
      <div className="da-ribbon x-ribbon">
        <Fact label="Price"><DerivedOr name="Price" value={e.price} shown={fmtPrice(e.price)} how={() => priceHow(book, e.price)} /></Fact>
        <Fact label="Shares held"><Total book={book} field="shares" /></Fact>
        <Fact label="Fair value held"><Total book={book} field="fairValue" compact /></Fact>
        <Fact label="Cost"><Total book={book} field="cost" compact /></Fact>
        <Fact label="Return on cost"><DerivedOr name="Return on cost" value={e.returnOnCost} shown={fmtSignedPct(e.returnOnCost)} how={() => returnOnCostHow(book)} className={(e.returnOnCost ?? 0) < 0 ? 'x-dn' : undefined} /></Fact>
        <Fact label="Ownership"><DerivedOr name="Ownership of the company" value={e.ownershipPct} shown={fmtPct(e.ownershipPct, 2)} how={() => ownershipHow(book)} /></Fact>
        <Fact label="Volatility" sub={basisWord(e.volatility)}><MeasureValue book={book} m={e.volatility} k="volatility" name="Volatility" shown={fmtPct(e.volatility.value, 1)} /></Fact>
        <Fact label="Funds holding it">{funds}</Fact>
      </div>
    );
  }
  const d = book.debt;
  if (!d) return null;
  const floating = d.couponType === 'FLOATING';
  return (
    <div className="da-ribbon x-ribbon">
      <Fact label="Price" sub={d.priceDate ? fmtDay(d.priceDate) : 'per 100 of par'}><DerivedOr name="Price" value={d.price} shown={fmtPrice(d.price)} how={() => priceHow(book, d.price)} /></Fact>
      {floating
        ? <Fact label="Spread" sub="floating rate"><SecValue book={book} code={ATTR.security.spread} name="Spread" shown={fmtBps(d.spreadBps)} /></Fact>
        : <Fact label="Coupon" sub={d.couponType === 'FIXED' ? 'fixed rate' : undefined}><SecValue book={book} code={ATTR.security.coupon} name="Coupon" shown={fmtPct(d.couponPct, 3)} /></Fact>}
      {floating
        ? <Fact label="Spread to maturity" sub={basisWord(d.spreadToMaturityBps)}><MeasureValue book={book} m={d.spreadToMaturityBps} k="spreadToMaturityBps" name="Spread to maturity" shown={fmtBps(d.spreadToMaturityBps.value)} /></Fact>
        : <Fact label="Yield to maturity" sub={basisWord(d.yieldToMaturity)}><MeasureValue book={book} m={d.yieldToMaturity} k="yieldToMaturity" name="Yield to maturity" shown={fmtPct(d.yieldToMaturity.value, 2)} /></Fact>}
      <Fact label="Maturity" sub={d.yearsToMaturity != null ? <><DerivedOr name="Years to maturity" value={d.yearsToMaturity} shown={fmtYears(d.yearsToMaturity)} how={() => yearsHow(book)} /> left</> : undefined}>
        <SecValue book={book} code={ATTR.security.maturity} name="Maturity" shown={fmtDay(d.maturity)} />
      </Fact>
      <Fact label="Funded par"><Total book={book} field="par" compact /></Fact>
      <Fact label="Fair value held"><Total book={book} field="fairValue" compact /></Fact>
      <Fact label="Unrealized gain">{unrealized}</Fact>
      <Fact label="Funds holding it">{funds}</Fact>
    </div>
  );
}
