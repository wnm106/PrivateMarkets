'use client';

import type { Book } from '../lib/data';
import { onFund, onQuarter } from '../lib/binds';
import { coverageHow, distributionsHow, dividendTotalHow, perShareHow, priceToNavHow, taxYearHow, yieldHow } from '../lib/how';
import { fmtPct, fmtPs, fmtUsd, fmtX, words } from '../lib/format';
import { BoundOr, DerivedOr, Section } from './common';
import { QuarterChart } from './Chart';
import { Flags } from './parts';

export function DividendsTab({ book }: { book: Book }) {
  const qs = book.quarters;
  const fund = book.fund!;
  const flags = book.flags.filter((f) => f.tab === 'dividends');
  const year = book.taxYears.length ? book.taxYears[book.taxYears.length - 1] : null;
  return (
    <>
      {flags.length > 0 && <Section title="Flags"><div className="x-body"><Flags flags={flags} /></div></Section>}

      <Section title="NII per share against dividends" note={<>Bars are dividends declared per share; the line is NII per share. Where the line runs under the base dividend, the BDC paid more than it earned. Paid <BoundOr bind={onFund(fund, 'dividendFrequency', 'Dividend frequency')} value={fund.dividendFrequency} shown={words(fund.dividendFrequency).toLowerCase()} />.</>}>
        <div className="x-body">
          <QuarterChart
            label="Base, supplemental and special dividends per share with NII per share, by quarter"
            categories={qs.map((x) => x.label)}
            bars={[
              { name: 'Base dividend', tone: 't1', values: qs.map((x) => x.perShare.dividendBase) },
              { name: 'Supplemental', tone: 't2', values: qs.map((x) => x.perShare.dividendSupplemental) },
              { name: 'Special', tone: 't3', values: qs.map((x) => x.perShare.dividendSpecial) },
            ]}
            lines={[{ name: 'NII per share', tone: 'l1', values: qs.map((x) => x.perShare.nii) }]}
            fmt={(n) => `$${n.toFixed(2)}`}
          />
        </div>
      </Section>

      <Section title="Dividends by quarter" note="Coverage is NII per share over the dividend. Yield is the base dividend times four, over NAV per share and over the closing price.">
        <div className="x-body">
          <div className="x-frame">
            <table className="x-table">
              <thead>
                <tr>
                  <th>Quarter</th><th>NII per share</th><th>Base</th><th>Supplemental</th><th>Special</th><th>Total</th>
                  <th>Base coverage</th><th>Total coverage</th><th>Yield on NAV</th><th>Yield on price</th><th>Price to NAV</th><th>Declared</th>
                </tr>
              </thead>
              <tbody>
                {[...qs].reverse().map((x) => (
                  <tr key={x.id}>
                    <td>{x.label}</td>
                    <td><DerivedOr name="NII per share" value={x.perShare.nii} shown={fmtPs(x.perShare.nii, 3)} how={() => perShareHow(x, 'NII per share', x.nii, x.perShare.nii, 'Net investment income')} /></td>
                    <td><BoundOr bind={onQuarter(x, 'divBasePs')} value={x.divBasePs} shown={fmtPs(x.divBasePs)} /></td>
                    <td><BoundOr bind={onQuarter(x, 'divSupplementalPs')} value={x.divSupplementalPs} shown={fmtPs(x.divSupplementalPs)} /></td>
                    <td><BoundOr bind={onQuarter(x, 'divSpecialPs')} value={x.divSpecialPs} shown={fmtPs(x.divSpecialPs)} /></td>
                    <td><DerivedOr name="Dividends per share" value={x.perShare.dividendTotal} shown={fmtPs(x.perShare.dividendTotal)} how={() => dividendTotalHow(x)} /></td>
                    <td className={(x.coverage.base ?? 100) < 100 ? 'x-dn' : undefined}><DerivedOr name="Base coverage" value={x.coverage.base} shown={fmtPct(x.coverage.base, 0)} how={() => coverageHow(x, 'base')} /></td>
                    <td className={(x.coverage.total ?? 100) < 100 ? 'x-dn' : undefined}><DerivedOr name="Total coverage" value={x.coverage.total} shown={fmtPct(x.coverage.total, 0)} how={() => coverageHow(x, 'total')} /></td>
                    <td><DerivedOr name="Dividend yield on NAV" value={x.yields.dividendOnNav} shown={fmtPct(x.yields.dividendOnNav)} how={() => yieldHow(book, x, 'dividendOnNav')} /></td>
                    <td><DerivedOr name="Dividend yield on price" value={x.yields.dividendOnPrice} shown={fmtPct(x.yields.dividendOnPrice)} how={() => yieldHow(book, x, 'dividendOnPrice')} /></td>
                    <td><DerivedOr name="Price to NAV" value={x.priceToNav} shown={fmtX(x.priceToNav)} how={() => priceToNavHow(x)} /></td>
                    <td><DerivedOr name="Dividends declared" value={x.distributions} shown={fmtUsd(x.distributions)} how={() => distributionsHow(x)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title="Spillover income behind the dividend" note="Taxable income earned and not yet paid out. A BDC can carry it into the next tax year and use it to keep the dividend steady when NII falls short.">
        <div className="x-body">
          {year ? (
            <dl className="x-facts">
              <div><dt>Spillover at {qs[qs.length - 1].label}</dt><dd><DerivedOr name="Spillover" value={year.spilloverEnd} shown={fmtUsd(year.spilloverEnd)} how={() => taxYearHow(year, qs, 'spilloverEnd')} /></dd></div>
              <div><dt>Per share</dt><dd><DerivedOr name="Spillover per share" value={year.spilloverPerShare} shown={fmtPs(year.spilloverPerShare)} how={() => taxYearHow(year, qs, 'spilloverPerShare')} /></dd></div>
              <div><dt>Quarters of base dividend</dt><dd><DerivedOr name="Spillover in quarters of dividend" value={year.spilloverQuarters} shown={(year.spilloverQuarters ?? 0).toFixed(1)} how={() => taxYearHow(year, qs, 'spilloverQuarters')} /></dd></div>
              <div><dt>Paid out of taxable income, {year.year}{year.complete ? '' : ' so far'}</dt><dd><DerivedOr name="Paid out" value={year.distributedPct} shown={fmtPct(year.distributedPct, 0)} how={() => taxYearHow(year, qs, 'distributedPct')} /></dd></div>
            </dl>
          ) : <p className="x-note">No tax year on file.</p>}
        </div>
      </Section>
    </>
  );
}
