'use client';

import type { ReactNode } from 'react';
import type { Book, Quarter, QuarterField } from '../lib/data';
import { onQuarter, recordPath } from '../lib/binds';
import { bridgeHow, coverageHow, deploymentHow, dividendTotalHow, fmtField, leverageHow, navPsHow, netIncreaseHow, niiHow, nonAccrualHow, perShareHow, priceToNavHow, tiiHow, yieldHow } from '../lib/how';
import { fmtDay, fmtPct, fmtPs, fmtUsd, fmtX } from '../lib/format';
import type { TabKey } from '../lib/publish';
import { BoundOr, DerivedOr, RecordLink, Section, type Derivation } from './common';
import { Flags, Steps } from './parts';

type Cell = (q: Quarter, book: Book) => ReactNode;
const filed = (field: QuarterField): Cell => (q) => <BoundOr bind={onQuarter(q, field)} value={q[field]} shown={fmtField(q, field)} />;
const worked = (name: string, value: (q: Quarter) => number | null, shown: (n: number) => string, how: (q: Quarter, book: Book) => Derivation): Cell =>
  (q, book) => { const v = value(q); return <DerivedOr name={name} value={v} shown={v == null ? '' : shown(v)} how={() => how(q, book)} />; };

/** The earnings release, line by line, as the street reads it. */
const RELEASE: Array<{ group?: string; label: string; cell: Cell }> = [
  { group: 'Per share', label: 'NII per share', cell: worked('NII per share', (q) => q.perShare.nii, (n) => fmtPs(n, 3), (q) => perShareHow(q, 'NII per share', q.nii, q.perShare.nii, 'Net investment income')) },
  { label: 'Net increase per share (EPS)', cell: worked('Net increase per share', (q) => q.perShare.netIncrease, (n) => fmtPs(n, 3), (q) => perShareHow(q, 'Net increase per share', q.netIncrease, q.perShare.netIncrease, 'Net increase in net assets from operations')) },
  { label: 'NAV per share', cell: worked('NAV per share', (q) => q.perShare.nav, (n) => fmtPs(n), navPsHow) },
  { label: 'Dividends declared per share', cell: worked('Dividends declared per share', (q) => q.perShare.dividendTotal, (n) => fmtPs(n), dividendTotalHow) },
  { label: 'Base dividend coverage', cell: worked('Base dividend coverage', (q) => q.coverage.base, (n) => fmtPct(n, 0), (q) => coverageHow(q, 'base')) },
  { group: 'Earnings', label: 'Total investment income', cell: worked('Total investment income', (q) => q.tii, fmtUsd, tiiHow) },
  { label: 'Net investment income', cell: worked('Net investment income', (q) => q.nii, fmtUsd, niiHow) },
  { label: 'Net increase in net assets', cell: worked('Net increase in net assets', (q) => q.netIncrease, fmtUsd, netIncreaseHow) },
  { label: 'NII return on equity', cell: worked('NII return on equity', (q) => q.yields.niiOnNav, (n) => fmtPct(n), (q, b) => yieldHow(b, q, 'niiOnNav')) },
  { group: 'Portfolio', label: 'Investments at fair value', cell: filed('investmentsFv') },
  { label: 'Portfolio companies', cell: filed('portfolioCompanies') },
  { label: 'Yield on debt at cost', cell: filed('debtYieldCostPct') },
  { label: 'First lien', cell: filed('firstLienPct') },
  { label: 'Non-accruals at cost', cell: worked('Non-accruals at cost', (q) => q.nonAccrual.costPct, (n) => fmtPct(n), (q) => nonAccrualHow(q, 'cost')) },
  { label: 'Non-accruals at fair value', cell: worked('Non-accruals at fair value', (q) => q.nonAccrual.fvPct, (n) => fmtPct(n), (q) => nonAccrualHow(q, 'fv')) },
  { label: 'Fundings', cell: filed('fundings') },
  { label: 'Sales and repayments', cell: filed('repayments') },
  { label: 'Net deployment', cell: worked('Net deployment', (q) => q.netDeployment, fmtUsd, deploymentHow) },
  { group: 'Balance sheet and stock', label: 'Debt to equity', cell: worked('Debt to equity', (q) => q.leverage.debtToEquity, (n) => fmtX(n), (q) => leverageHow(q, 'debtToEquity')) },
  { label: 'Share price', cell: filed('sharePrice') },
  { label: 'Price to NAV', cell: worked('Price to NAV', (q) => q.priceToNav, (n) => fmtX(n), priceToNavHow) },
];

export function QuarterTab({ book, onTab }: { book: Book; onTab: (tab: TabKey) => void }) {
  const q = book.latest!;
  const shown = book.quarters.slice(-5).reverse();
  return (
    <>
      <Section title="What to look at first" note={`Worked out from ${q.label} and the quarters before it. Each opens the tab that explains it.`}>
        <div className="x-body"><Flags flags={book.flags} onTab={onTab} /></div>
      </Section>

      <Section title="Earnings release" note="The figures a BDC leads its quarterly release with, latest quarter first. Right-click any figure for its source or how it is worked out.">
        <div className="x-body">
          <div className="x-frame">
            <table className="x-table">
              <thead>
                <tr>
                  <th>Quarter</th>
                  {shown.map((x) => (
                    <th key={x.id}>
                      <RecordLink path={recordPath.quarter(x.id)}>{x.label}</RecordLink>
                      <br /><span className="x-mut">{x.form === 'FORM_10K' ? '10-K' : '10-Q'}, filed <BoundOr bind={onQuarter(x, 'filed')} value={x.filed} shown={fmtDay(x.filed)} /></span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RELEASE.flatMap((row) => [
                  ...(row.group ? [<tr key={`g-${row.group}`} className="x-sub"><td colSpan={shown.length + 1}>{row.group}</td></tr>] : []),
                  <tr key={row.label}>
                    <td className="x-ind">{row.label}</td>
                    {shown.map((x) => <td key={x.id}>{row.cell(x, book)}</td>)}
                  </tr>,
                ])}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title={`NAV per share bridge, ${q.label}`} note="How NAV per share moved over the quarter: earned, paid out, marked, and the effect of shares issued or bought back.">
        <div className="x-body">
          {q.navBridge.length ? (
            <Steps steps={q.navBridge.map((s) => ({
              key: s.key, label: s.label, value: s.perShare, shown: s.key === 'start' || s.key === 'end' ? fmtPs(s.perShare) : `${(s.perShare ?? 0) >= 0 ? '+' : '-'}${fmtPs(Math.abs(s.perShare ?? 0), 3)}`,
              kind: s.key === 'start' || s.key === 'end' ? 'total' : 'move', how: () => bridgeHow(q, s.key),
            }))} />
          ) : <p className="x-note">No quarter before {q.label} is on file, so the bridge has no starting point.</p>}
        </div>
      </Section>
    </>
  );
}
