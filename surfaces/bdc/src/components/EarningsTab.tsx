'use client';

import type { Book, Quarter } from '../lib/data';
import { onFund, onQuarter } from '../lib/binds';
import { catchUpHow, expensesHow, feeCheckHow, feeLoadHow, niiHow, perShareHow, preFeeHow, preIncentiveHow, rows, tiiHow, yieldHow } from '../lib/how';
import { basisWords, fmtPct, fmtPs, fmtUsd } from '../lib/format';
import { BoundOr, DerivedOr, Section, StatusPill, type Derivation } from './common';
import { QuarterChart } from './Chart';
import { Flags, Steps, type Step } from './parts';

const ZONE: Record<string, string> = { BELOW_HURDLE: 'Below the hurdle: no income incentive fee', CATCH_UP: 'In the catch-up: the adviser takes all of the return above the hurdle', ABOVE_CATCH_UP: 'Past the catch-up: the adviser takes its full share' };

function lessHow(q: Quarter, title: string, fields: Parameters<typeof rows>[1], formula: string, value: number): Derivation {
  return { title: `${title}, ${q.label}`, value: fmtUsd(value), formula, rows: rows(q, fields) };
}

/** Income down to NII: each expense and each fee as a step. */
function waterfall(q: Quarter): Step[] {
  const other = (q.adminExpense ?? 0) + (q.otherExpense ?? 0) + (q.taxExpense ?? 0);
  const step = (key: string, label: string, value: number | null, how: () => Derivation, kind: Step['kind'] = 'move'): Step =>
    ({ key, label, value, kind, how, shown: kind === 'total' ? fmtUsd(value) : `${(value ?? 0) < 0 ? '-' : '+'}${fmtUsd(Math.abs(value ?? 0))}` });
  return [
    step('tii', 'Total investment income', q.tii, () => tiiHow(q), 'total'),
    step('interest', 'Interest expense', -(q.interestExpense ?? 0), () => lessHow(q, 'Interest expense', ['interestExpense'], 'As filed.', q.interestExpense ?? 0)),
    step('other', 'Administration, other expenses and taxes', -other, () => lessHow(q, 'Administration, other expenses and taxes', ['adminExpense', 'otherExpense', 'taxExpense'], 'Added up.', other)),
    step('preFee', 'NII before adviser fees', q.preFeeNii, () => preFeeHow(q), 'total'),
    step('base', 'Base management fee', -(q.baseFee ?? 0), () => lessHow(q, 'Base management fee', ['baseFee'], 'As filed.', q.baseFee ?? 0)),
    step('preIncentive', 'Pre-incentive fee NII', q.preIncentiveNii, () => preIncentiveHow(q), 'total'),
    step('incentive', 'Income incentive fee', -(q.incentiveFee ?? 0), () => lessHow(q, 'Income incentive fee', ['incentiveFee'], 'As filed.', q.incentiveFee ?? 0)),
    ...(q.feeWaiver ? [step('waiver', 'Fees waived by the adviser', q.feeWaiver, () => lessHow(q, 'Fees waived', ['feeWaiver'], 'As filed.', q.feeWaiver ?? 0))] : []),
    step('nii', 'Net investment income', q.nii, () => niiHow(q), 'total'),
  ];
}

export function EarningsTab({ book }: { book: Book }) {
  const q = book.latest!;
  const fund = book.fund!;
  const t = fund.terms;
  const qs = book.quarters;
  const inc = q.feeChecks.incentive;
  const flags = book.flags.filter((f) => f.tab === 'earnings');
  const top = Math.max((inc.catchUpPct ?? 0) * 1.4, (inc.returnPct ?? 0) * 1.15, 0.5);
  const at = (n: number | null | undefined) => `${Math.min(100, Math.max(0, ((n ?? 0) / top) * 100))}%`;
  const ps = (value: number | null, title: string, amount: number) => <DerivedOr name={title} value={value} shown={fmtPs(value, 3)} how={() => perShareHow(q, title, amount, value, title.replace(' per share', ''))} />;

  return (
    <>
      {flags.length > 0 && <Section title="Flags"><div className="x-body"><Flags flags={flags} /></div></Section>}

      <Section title={`From income to NII, ${q.label}`} note={<>Per share: <b>{ps(q.perShare.preFeeNii, 'NII before adviser fees per share', q.preFeeNii)}</b> before fees, <b>{ps(q.perShare.nii, 'NII per share', q.nii)}</b> after. Expenses net of waivers <DerivedOr name="Expenses" value={q.netExpenses} shown={fmtUsd(q.netExpenses)} how={() => expensesHow(q)} />.</>}>
        <div className="x-body"><Steps steps={waterfall(q)} oneScale /></div>
      </Section>

      <Section title="NII yield before and after fees" note="Each quarter annualized over average net assets. The gap between the top two lines is the base fee; between the next two, the incentive fee.">
        <div className="x-body x-cols x-wide-left">
          <div>
            <QuarterChart
              label="NII yield on net assets before fees, after the base fee and after both fees, by quarter"
              categories={qs.map((x) => x.label)}
              lines={[
                { name: 'Before adviser fees', tone: 'l2', values: qs.map((x) => x.yields.preFeeNiiOnNav) },
                { name: 'After the base fee', tone: 'l3', values: qs.map((x) => x.yields.preIncentiveNiiOnNav) },
                { name: 'NII return on equity', tone: 'l4', values: qs.map((x) => x.yields.niiOnNav) },
                { name: 'Dividend yield on NAV', tone: 'l1', values: qs.map((x) => x.yields.dividendOnNav) },
              ]}
              fmt={(n) => `${n.toFixed(1)}%`}
            />
          </div>
          <div className="x-frame">
            <table className="x-table">
              <thead><tr><th>Quarter</th><th>Before fees</th><th>After base</th><th>NII ROE</th><th>Base fee drag</th><th>Incentive drag</th></tr></thead>
              <tbody>
                {[...qs].reverse().map((x) => (
                  <tr key={x.id}>
                    <td>{x.label}</td>
                    {(['preFeeNiiOnNav', 'preIncentiveNiiOnNav', 'niiOnNav', 'baseFeeDrag', 'incentiveFeeDrag'] as const).map((k) => (
                      <td key={k}><DerivedOr name={k} value={x.yields[k]} shown={fmtPct(x.yields[k], 2)} how={() => yieldHow(book, x, k)} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section title="Fees against the adviser's terms" note={<>Base fee <BoundOr bind={onFund(fund, 'baseFeePct', 'Base management fee')} value={t.baseFeePct} shown={fmtPct(t.baseFeePct, 2)} /> a year on <BoundOr bind={onFund(fund, 'baseFeeBasis', 'Base fee basis')} value={t.baseFeeBasis} shown={basisWords(t.baseFeeBasis)} />. Income incentive fee <BoundOr bind={onFund(fund, 'incentiveIncomePct', 'Income incentive fee rate')} value={t.incentiveIncomePct} shown={fmtPct(t.incentiveIncomePct, 1)} /> over a <BoundOr bind={onFund(fund, 'hurdleQtrPct', 'Incentive fee hurdle (quarterly)')} value={t.hurdleQtrPct} shown={fmtPct(t.hurdleQtrPct, 2)} /> quarterly hurdle with a full catch-up; capital gains fee <BoundOr bind={onFund(fund, 'incentiveCgPct', 'Capital gains incentive fee rate')} value={t.incentiveCgPct} shown={fmtPct(t.incentiveCgPct, 1)} />.</>}>
        <div className="x-body">
          <table className="x-table">
            <thead><tr><th>{q.label}</th><th>From the terms</th><th>Reported</th><th>Difference</th><th>Check</th></tr></thead>
            <tbody>
              {(['base', 'incentive'] as const).map((which) => {
                const c = q.feeChecks[which];
                return (
                  <tr key={which}>
                    <td>{which === 'base' ? 'Base management fee' : 'Income incentive fee'}</td>
                    <td><DerivedOr name={`${which} fee from the terms`} value={c.expected} shown={fmtUsd(c.expected)} how={() => feeCheckHow(fund, q, which)} /></td>
                    <td><BoundOr bind={onQuarter(q, which === 'base' ? 'baseFee' : 'incentiveFee')} value={c.reported} shown={fmtUsd(c.reported)} /></td>
                    <td><DerivedOr name="Difference" value={c.difference} shown={fmtUsd(c.difference)} how={() => ({ ...feeCheckHow(fund, q, which), title: 'Reported less the terms', value: fmtUsd(c.difference) })} /></td>
                    <td><StatusPill status={c.status} /></td>
                  </tr>
                );
              })}
              <tr>
                <td>Adviser fees as a share of income</td>
                <td colSpan={3}><DerivedOr name="Adviser fees as a share of income" value={q.feeLoadPct} shown={fmtPct(q.feeLoadPct)} how={() => feeLoadHow(q)} /></td>
                <td />
              </tr>
            </tbody>
          </table>
          {inc.returnPct != null && inc.hurdlePct != null && inc.catchUpPct != null && (
            <>
              <p className="x-note">
                Pre-incentive fee NII returned <b><DerivedOr name="Return on opening net assets" value={inc.returnPct} shown={fmtPct(inc.returnPct, 2)} how={() => feeCheckHow(fund, q, 'incentive')} /></b> on net assets at the start of {q.label}. {inc.zone ? ZONE[inc.zone] : ''}.
              </p>
              <div className="x-scale" role="img" aria-label={`Quarterly return ${fmtPct(inc.returnPct, 2)} against a ${fmtPct(inc.hurdlePct, 2)} hurdle and a catch-up ending at ${fmtPct(inc.catchUpPct, 3)}`}>
                <span className="x-band below" style={{ left: 0, width: at(inc.hurdlePct) }} />
                <span className="x-band catch" style={{ left: at(inc.hurdlePct), width: `calc(${at(inc.catchUpPct)} - ${at(inc.hurdlePct)})` }} />
                <span className="x-band above" style={{ left: at(inc.catchUpPct), right: 0 }} />
                <span className="x-mark" style={{ left: `calc(${at(inc.returnPct)} - 1px)` }} title={`This quarter: ${fmtPct(inc.returnPct, 2)}`} />
              </div>
              <div className="x-scalekeys">
                <span>No return</span>
                <span>Hurdle <BoundOr bind={onFund(fund, 'hurdleQtrPct', 'Incentive fee hurdle (quarterly)')} value={inc.hurdlePct} shown={fmtPct(inc.hurdlePct, 2)} /></span>
                <span>Catch-up ends <DerivedOr name="Catch-up ends at" value={inc.catchUpPct} shown={fmtPct(inc.catchUpPct, 3)} how={() => catchUpHow(fund)} /></span>
                <span>{fmtPct(top, 2)} a quarter</span>
              </div>
            </>
          )}
        </div>
      </Section>
    </>
  );
}
