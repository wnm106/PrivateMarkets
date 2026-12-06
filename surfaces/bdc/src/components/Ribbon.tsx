'use client';

import type { Book } from '../lib/data';
import { onFund, onQuarter } from '../lib/binds';
import { bridgeHow, capitalHow, coverageHow, dividendTotalHow, navPsHow, perShareHow, priceToNavHow, taxYearHow, yieldHow } from '../lib/how';
import { fmtPct, fmtPs, fmtSigned, fmtX } from '../lib/format';
import { BoundOr, DerivedOr } from './common';

/** The open BDC's headline figures: what the street reads first in an earnings release. */
export function Ribbon({ book }: { book: Book }) {
  const q = book.latest!;
  const c = book.capital;
  const prev = book.quarters.length > 1 ? book.quarters[book.quarters.length - 2] : null;
  const year = book.taxYears.length ? book.taxYears[book.taxYears.length - 1] : null;
  const navMove = q.perShare.nav != null && q.perShare.priorNav ? ((q.perShare.nav - q.perShare.priorNav) / q.perShare.priorNav) * 100 : null;
  return (
    <div className="da-ribbon x-ribbon">
      <div className="da-fact">
        <span>NAV per share</span>
        <strong><DerivedOr name="NAV per share" value={q.perShare.nav} shown={fmtPs(q.perShare.nav)} how={() => navPsHow(q)} /></strong>
        <small>{navMove == null ? q.label : <><DerivedOr name="NAV per share change on the quarter" value={navMove} shown={fmtSigned(navMove, 1, '%')} how={() => ({ ...bridgeHow(q, 'end'), title: `NAV per share change, ${q.label}`, value: fmtSigned(navMove, 1, '%'), formula: 'NAV per share at quarter end over NAV per share at the end of the quarter before, less one.', rows: [{ label: 'NAV per share, start', value: fmtPs(q.perShare.priorNav) }, { label: 'NAV per share, end', value: fmtPs(q.perShare.nav) }] })} /> on the quarter</>}</small>
      </div>
      <div className="da-fact">
        <span>NII per share</span>
        <strong><DerivedOr name="NII per share" value={q.perShare.nii} shown={fmtPs(q.perShare.nii, 3)} how={() => perShareHow(q, 'NII per share', q.nii, q.perShare.nii, 'Net investment income')} /></strong>
        <small>{prev ? <>was <DerivedOr name="NII per share, prior quarter" value={prev.perShare.nii} shown={fmtPs(prev.perShare.nii, 3)} how={() => perShareHow(prev, 'NII per share', prev.nii, prev.perShare.nii, 'Net investment income')} /></> : q.label}</small>
      </div>
      <div className="da-fact">
        <span>Dividend per share</span>
        <strong><DerivedOr name="Dividends declared per share" value={q.perShare.dividendTotal} shown={fmtPs(q.perShare.dividendTotal)} how={() => dividendTotalHow(q)} /></strong>
        <small>base <BoundOr bind={onQuarter(q, 'divBasePs')} value={q.divBasePs} shown={fmtPs(q.divBasePs)} /></small>
      </div>
      <div className="da-fact">
        <span>Base dividend coverage</span>
        <strong><DerivedOr name="Base dividend coverage" value={q.coverage.base} shown={fmtPct(q.coverage.base, 0)} how={() => coverageHow(q, 'base')} /></strong>
        <small>NII over base dividend</small>
      </div>
      <div className="da-fact">
        <span>NII return on equity</span>
        <strong><DerivedOr name="NII return on equity" value={q.yields.niiOnNav} shown={fmtPct(q.yields.niiOnNav)} how={() => yieldHow(book, q, 'niiOnNav')} /></strong>
        <small>before fees <DerivedOr name="NII yield before adviser fees" value={q.yields.preFeeNiiOnNav} shown={fmtPct(q.yields.preFeeNiiOnNav)} how={() => yieldHow(book, q, 'preFeeNiiOnNav')} /></small>
      </div>
      <div className="da-fact">
        <span>Dividend yield</span>
        <strong><DerivedOr name="Dividend yield on NAV" value={q.yields.dividendOnNav} shown={fmtPct(q.yields.dividendOnNav)} how={() => yieldHow(book, q, 'dividendOnNav')} /></strong>
        <small>on price <DerivedOr name="Dividend yield on price" value={q.yields.dividendOnPrice} shown={fmtPct(q.yields.dividendOnPrice)} how={() => yieldHow(book, q, 'dividendOnPrice')} /></small>
      </div>
      <div className="da-fact">
        <span>Price to NAV</span>
        <strong><DerivedOr name="Price to NAV" value={q.priceToNav} shown={fmtX(q.priceToNav)} how={() => priceToNavHow(q)} /></strong>
        <small>price <BoundOr bind={onQuarter(q, 'sharePrice')} value={q.sharePrice} shown={fmtPs(q.sharePrice)} /></small>
      </div>
      <div className="da-fact">
        <span>Debt to equity</span>
        <strong>{c ? <DerivedOr name="Debt to equity" value={c.debtToEquity} shown={fmtX(c.debtToEquity)} how={() => capitalHow(c, 'debtToEquity', q)} /> : <span className="x-nil">—</span>}</strong>
        <small>{c?.targetDeLow != null && c.targetDeHigh != null ? <>target <BoundOr bind={onFund(book.fund!, 'targetDeLow', 'Target debt to equity, low')} value={c.targetDeLow} shown={fmtX(c.targetDeLow)} /> to <BoundOr bind={onFund(book.fund!, 'targetDeHigh', 'Target debt to equity, high')} value={c.targetDeHigh} shown={fmtX(c.targetDeHigh)} /></> : 'no target on file'}</small>
      </div>
      <div className="da-fact">
        <span>Asset coverage</span>
        <strong>{c ? <DerivedOr name="Asset coverage" value={c.assetCoverage} shown={fmtPct(c.assetCoverage, 0)} how={() => capitalHow(c, 'assetCoverage', q)} /> : <span className="x-nil">—</span>}</strong>
        <small>minimum <BoundOr bind={book.fund ? onFund(book.fund, 'minAssetCoveragePct', 'Minimum asset coverage') : null} value={c?.minAssetCoverage} shown={fmtPct(c?.minAssetCoverage, 0)} /></small>
      </div>
      <div className="da-fact">
        <span>Spillover income</span>
        <strong>{year ? <DerivedOr name="Spillover per share" value={year.spilloverPerShare} shown={fmtPs(year.spilloverPerShare)} how={() => taxYearHow(year, book.quarters, 'spilloverPerShare')} /> : <span className="x-nil">—</span>}</strong>
        <small>{year?.spilloverQuarters != null ? <><DerivedOr name="Spillover in quarters of dividend" value={year.spilloverQuarters} shown={year.spilloverQuarters.toFixed(1)} how={() => taxYearHow(year, book.quarters, 'spilloverQuarters')} /> quarters of dividend</> : 'per share'}</small>
      </div>
    </div>
  );
}
