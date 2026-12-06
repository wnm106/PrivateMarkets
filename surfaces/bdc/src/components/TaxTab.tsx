'use client';

import type { Book, Quarter, TaxYear } from '../lib/data';
import { onFund, onQuarter } from '../lib/binds';
import { taxYearHow, testHow } from '../lib/how';
import { fmtDay, fmtPct, fmtSigned, fmtUsd } from '../lib/format';
import { BoundOr, DerivedOr, Section, StatusPill } from './common';
import { Flags } from './parts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The last quarter on file in a tax year: its filing carries the year's tax character. */
const lastIn = (y: TaxYear, quarters: Quarter[]) => [...quarters].reverse().find((q) => q.periodEnd.startsWith(y.year)) ?? null;

export function TaxTab({ book }: { book: Book }) {
  const q = book.latest!;
  const fund = book.fund!;
  const qs = book.quarters;
  const flags = book.flags.filter((f) => f.tab === 'tax');
  const years = [...book.taxYears].reverse();
  const money = (y: TaxYear, field: keyof TaxYear, name: string) => {
    const v = y[field] as number | null;
    return <DerivedOr name={name} value={v} shown={fmtUsd(v)} how={() => taxYearHow(y, qs, field)} />;
  };
  return (
    <>
      {flags.length > 0 && <Section title="Flags"><div className="x-body"><Flags flags={flags} /></div></Section>}

      <Section
        title={`RIC and BDC tests at ${q.label}`}
        note={<>Elected BDC status <BoundOr bind={onFund(fund, 'bdcElection', 'BDC election date')} value={fund.bdcElection} shown={fmtDay(fund.bdcElection)} /> and RIC tax treatment <BoundOr bind={onFund(fund, 'ricElection', 'RIC election date')} value={fund.ricElection} shown={fmtDay(fund.ricElection)} />. Tax year ends in <BoundOr bind={onFund(fund, 'taxYearEndMonth', 'Tax year end month')} value={fund.terms.taxYearEndMonth} shown={fund.terms.taxYearEndMonth ? MONTHS[fund.terms.taxYearEndMonth - 1] : '—'} />. A RIC that fails a test loses pass-through treatment and pays corporate tax on all its income.</>}
      >
        <div className="x-body">
          <table className="x-table">
            <thead><tr><th>Test</th><th className="x-left">Rule</th><th>Value</th><th>Limit</th><th>Cushion</th><th>Result</th></tr></thead>
            <tbody>
              {book.tests.map((t) => (
                <tr key={t.key}>
                  <td>{t.label}</td>
                  <td className="x-left x-mut">{t.rule}</td>
                  <td><DerivedOr name={t.label} value={t.value} shown={fmtPct(t.value, 1)} how={() => testHow(t, q, book.capital)} /></td>
                  <td>
                    {t.key === 'assetCoverage'
                      ? <BoundOr bind={onFund(fund, 'minAssetCoveragePct', 'Minimum asset coverage')} value={t.limit} shown={`${t.direction === 'MIN' ? 'at least' : 'at most'} ${fmtPct(t.limit, 0)}`} />
                      : <DerivedOr name={`${t.label} limit`} value={t.limit} shown={`${t.direction === 'MIN' ? 'at least' : 'at most'} ${fmtPct(t.limit, 0)}`} how={() => ({ title: `${t.label} limit`, value: fmtPct(t.limit, 0), formula: `Set by statute: ${t.rule}.` })} />}
                  </td>
                  <td><DerivedOr name={`${t.label} cushion`} value={t.cushion} shown={fmtSigned(t.cushion, 1, ' pts')} how={() => testHow(t, q, book.capital)} /></td>
                  <td><StatusPill status={t.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Distribution requirements by tax year" note="A RIC must pay out 90% of its taxable income, counting dividends declared in the next year before its return is due (spillback). To avoid the 4% excise tax it must pay 98% of ordinary income and 98.2% of capital gains within the calendar year.">
        <div className="x-body">
          <div className="x-frame">
            <table className="x-table">
              <thead>
                <tr>
                  <th>Tax year</th><th>Taxable income</th><th>Declared</th><th>Paid out</th><th>90% requirement</th><th>Spillback</th><th>90% test</th>
                  <th>Excise required</th><th>Excise shortfall</th><th>Excise tax, est.</th><th>Spillover at year end</th>
                </tr>
              </thead>
              <tbody>
                {years.map((y) => (
                  <tr key={y.year}>
                    <td>{y.year}{y.complete ? '' : <span className="x-tag">{y.quarters} of 4 quarters</span>}</td>
                    <td>{money(y, 'taxableIncome', 'Taxable income')}</td>
                    <td>{money(y, 'distributions', 'Declared')}</td>
                    <td><DerivedOr name="Paid out" value={y.distributedPct} shown={fmtPct(y.distributedPct, 0)} how={() => taxYearHow(y, qs, 'distributedPct')} /></td>
                    <td>{money(y, 'requirement90', '90% requirement')}</td>
                    <td>{money(y, 'spillback', 'Spillback')}</td>
                    <td><StatusPill status={y.meets90} /></td>
                    <td>{money(y, 'exciseRequired', 'Excise required')}</td>
                    <td>{money(y, 'exciseShortfall', 'Excise shortfall')}</td>
                    <td>{y.complete ? money(y, 'exciseTaxEstimate', 'Excise tax estimate') : <span className="x-nil" title="Shown once the year is complete">—</span>}</td>
                    <td>{money(y, 'spilloverEnd', 'Spillover')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title="Tax character of distributions" note="How each year's dividends are taxed in shareholders' hands, as the BDC estimates it in its latest filing for the year. Return of capital is paid from capital, not income.">
        <div className="x-body">
          <table className="x-table">
            <thead><tr><th>Tax year</th><th>Ordinary income</th><th>of which qualified</th><th>Capital gain</th><th>Return of capital</th><th className="x-left">From</th></tr></thead>
            <tbody>
              {years.map((y) => {
                const last = lastIn(y, qs);
                return (
                  <tr key={y.year}>
                    <td>{y.year}</td>
                    {(['charOrdinaryPct', 'charQualifiedPct', 'charCapGainPct', 'charRocPct'] as const).map((f) => (
                      <td key={f}>{last ? <BoundOr bind={onQuarter(last, f)} value={last[f]} shown={fmtPct(last[f], 0)} /> : <span className="x-nil">—</span>}</td>
                    ))}
                    <td className="x-left x-mut">{last ? `${last.label} filing` : 'No filing in the book'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}
