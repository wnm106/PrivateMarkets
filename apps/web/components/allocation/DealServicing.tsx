'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { recordedKind, TRUE_UP_LABELS, type DealCashflowRecords, type RecordedFlow, type ScheduleMonth, type SchedulePayment, type TrueUpStatus } from '@tapestrai/graphql/src/lib/cashflow-engine';
import { trancheKey } from '@/lib/deal-tabs/cashflow';
import { useLatestRequest } from '@/lib/use-latest-request';
import { loadCovenantReadings, loadServicing, rateWords, servicingTab, servicingView, DRAW_STATUS, RATING, SERVICING_TAB, covenantStatus, cushion, formatDay, millions, multiple, percent, plainMillions, thousands, type BookRow, type Covenant, type CovenantReading, type Report, type Terms, type Tranche } from '@/lib/deal-tabs/servicing';

export { SERVICING_TAB };

export function DealServicing({
  dealId,
  stage,
  closeDate,
  tranches,
  rows,
}: {
  dealId: string;
  stage?: string | null;
  closeDate?: string | null;
  tranches: Tranche[];
  rows: BookRow[];
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [records, setRecords] = useState<DealCashflowRecords | null>(null);
  const [recorded, setRecorded] = useState<RecordedFlow[] | null>(null);
  const [covenants, setCovenants] = useState<Covenant[]>([]);
  const [readings, setReadings] = useState<Record<string, CovenantReading>>({});
  const [reports, setReports] = useState<Report[]>([]);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trancheId, setTrancheId] = useState('ALL');

  // Reload when the tranches or their securities change, not on every allocation edit.
  const trancheIds = trancheKey(tranches);
  const trancheList = useMemo(() => tranches.map((tranche) => ({ id: tranche.id, securityId: tranche.securityId })), [trancheIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await loadServicing(pageRun(request.signal), { dealId, tranches: trancheList, asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      setLoading(false);
      return;
    }
    setTerms(result.value.terms);
    setRecords(result.value.records);
    setRecorded(result.value.recorded);
    setCovenants(result.value.covenants);
    setReports(result.value.reports);
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate, trancheList]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let live = true;
    void loadCovenantReadings(pageRun(), { dealId, asOfDate }).then((next) => {
      if (live) setReadings(next);
    });
    return () => { live = false; };
  }, [asOfDate, dealId]);
  const view = useMemo(
    () => servicingView({ records, recorded, terms, tranches, rows, closeDate, asOfDate, stage, trancheId }),
    [records, recorded, terms, tranches, rows, closeDate, asOfDate, stage, trancheId],
  );
  const { debt, fundedTranches, unfundedTranches, initialFunded, initialUnfunded, spread, indexRate, fundedRates, rateDate, sizedDraws, schedule, live, fundCount, drawnToDate, nextPayment, coupon, usage, assumptions, failedChecks, showPik } = view;

  usePublishTab('servicing', useMemo(
    () => servicingTab({ view, terms, covenants, readings, reports }),
    [view, terms, covenants, readings, reports],
  ));

  const trancheRows = (list: typeof debt) => list.map((tranche) => ({
    label: tranche.name,
    value: millions(rows.filter((row) => row.level === 'PORTFOLIO').reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0)),
  }));
  const paymentHow = (payment: NonNullable<typeof nextPayment>, what: string, value: string): Derivation => ({
    title: `${what}, ${formatDay(payment.date, true)}`,
    value,
    formula: `Our share of each projected flow due on this date. Interest is the balance times the period's rate times its day-count fraction; the undrawn fee is the undrawn commitment times the fee rate for the period; amortization is the principal due. Total receipts is all three; PIK is added to principal, not paid. ${payment.projected ? 'Projected.' : 'Due on or before As Of: what was received for it is in Received.'}`,
    rows: [
      ...payment.lines.map((line) => ({
        label: `${line.part}: ${line.label}`,
        sub: [
          line.rate ? rateWords(line.rate) : null,
          line.yearFraction != null ? `${line.yearFraction.toFixed(4)} of a year` : null,
          line.accrualStart ? `${formatDay(line.accrualStart)} to ${formatDay(line.accrualEnd || line.accrualStart)}` : null,
        ].filter(Boolean).join(', ') || undefined,
        value: plainMillions(line.amount),
      })),
      { label: 'Total receipts', value: plainMillions(payment.total) },
    ],
  });
  const receivedHow = (payment: SchedulePayment, what: string, value: string): Derivation => ({
    title: `${what}, ${formatDay(payment.date, true)}`,
    value,
    formula: `Interest and fees due on this date at our share, by tranche, against what our positions received for them, from the cash flows on file as of As Of and Known. A receipt pays the payment period that ended before it came in; an excess first pays an earlier payment still short. Difference is received less due: below zero is still owed.`,
    rows: (payment.dues || []).flatMap((due) => {
      const part = debt.find((tranche) => tranche.id === due.part)?.name || 'Tranche';
      return [
        { label: `${part}: due`, value: plainMillions(due.expected) },
        { label: `${part}: received`, sub: [due.receivedOn.length ? `On ${due.receivedOn.map((day) => formatDay(day, true)).join(', ')}` : 'Nothing received', due.note].filter(Boolean).join('. '), value: plainMillions(due.received) },
        { label: `${part}: ${due.label}`, value: plainMillions(due.difference) },
      ];
    }),
  });
  const usageHow = (row: (typeof usage)[number], what: string, value: string): Derivation => ({
    title: `${row.name}, ${what}`,
    value,
    formula: `Funded is the fund's allocation in the funded tranches; unfunded its allocation in the delayed draw and revolving tranches. Draws in 12 months are the scheduled draws in the first year after close, times the fund's share of the unfunded commitment. Undrawn after is unfunded less those draws.`,
    rows: [
      { label: 'Funded at close', value: plainMillions(row.funded) },
      { label: 'Unfunded commitment', value: plainMillions(row.unfunded) },
      { label: 'Draws in 12 months', value: plainMillions(row.upcoming) },
    ],
  });

  return (
    <div className="da">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Servicing</h2>
          <p>{live ? 'Funded' : 'Pro forma until funded'}</p>
        </div>
        <div className="da-ribbon" style={{ marginTop: 12 }}>
          <div className="da-facts five">
            <div className="da-fact">
              <span>Funded at close</span>
              <strong><Derived name="Funded at close" how={() => ({ title: 'Funded at close', value: millions(initialFunded), formula: `Our funds' allocation in every funded debt tranche, added up.`, rows: trancheRows(fundedTranches) })}>{millions(initialFunded)}</Derived></strong>
              <small>{fundCount ? `Across ${fundCount} fund${fundCount === 1 ? '' : 's'}` : '—'}</small>
            </div>
            <div className="da-fact">
              <span>Unfunded commitments</span>
              <strong><Derived name="Unfunded commitments" how={() => ({ title: 'Unfunded commitments', value: millions(initialUnfunded), formula: `Our funds' allocation in every delayed draw and revolving tranche, added up.`, rows: trancheRows(unfundedTranches) })}>{millions(initialUnfunded)}</Derived></strong>
              <small><Derived name="Drawn to date" how={() => ({ title: 'Drawn to date', value: millions(drawnToDate), formula: `Our share of every draw dated on or before ${formatDay(asOfDate, true)}.`, rows: sizedDraws.filter((draw) => draw.date && draw.date <= asOfDate).map((draw) => ({ label: draw.purpose, sub: draw.date ? formatDay(draw.date, true) : undefined, value: plainMillions(draw.our) })) })}>{millions(drawnToDate)}</Derived> drawn to date</small>
            </div>
            <div className="da-fact">
              <span>Next payment</span>
              <strong>{nextPayment ? formatDay(nextPayment.date) : '—'}</strong>
              <small>{nextPayment ? <><Derived name="Next payment" how={() => paymentHow(nextPayment, 'Next payment', millions(nextPayment.total))}>{millions(nextPayment.total)}</Derived> receipts</> : '—'}</small>
            </div>
            <div className="da-fact">
              <span>Cash coupon</span>
              <strong>{fundedRates.length ? <Derived name="Cash coupon" how={() => ({ title: 'Cash coupon', value: percent(coupon), formula: `Each funded debt tranche's cash rate on ${formatDay(rateDate, true)}, weighted by our allocation: the index after any floor or cap, plus the spread. A fixed coupon counts as spread over a zero index.`, rows: [{ label: 'Index rate', value: percent(indexRate) }, { label: 'Spread', value: percent(spread) }, ...fundedRates.map((row) => ({ label: row.name, sub: rateWords(row.build), value: percent(row.build.allIn) }))] })}>{percent(coupon)}</Derived> : '—'}</strong>
              <small>Weighted, funded debt</small>
            </div>
            <div className="da-fact">
              <span>Internal rating</span>
              <strong><InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_RATING', 'Internal Rating')} value={terms?.rating}>{terms?.rating ? (RATING[terms.rating] || terms.rating) : '—'}</InspectValue></strong>
              <small>{terms?.mark ? `Mark ${terms.mark.toFixed(1)}${terms.markDate ? `, valued ${formatDay(terms.markDate)}` : ''}` : '—'}</small>
            </div>
          </div>
        </div>
      </section>

      {error && <div className="xp-error">{error}</div>}
      {loading && <div className="xp-empty">Loading servicing…</div>}
      {!loading && !closeDate && <div className="xp-empty">This deal has no target close date, so there is no servicing schedule.</div>}

      {schedule && (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>Cash flow roll-forward</h2>
            <p>{schedule.fromRecords
              ? 'The last year of actual months, then two years of forecast. Actual months are shaded and read the cash flows on file for our positions; forecast starts after the dashed line. Negative cash flow is cash out to the borrower.'
              : 'Monthly from close, all forecast until the deal funds. Negative cash flow is cash out to the borrower.'}</p>
          </div>
          {schedule.fromRecords && schedule.recordedCount === 0 && <p className="da-note">No cash flows are on file for our positions in {trancheId === 'ALL' ? 'these tranches' : 'this tranche'} through {formatDay(asOfDate, true)}, so the actual months show nothing received.</p>}
          {assumptions.length > 0 && <p className="da-note">Projection assumes: {assumptions.join(' ')}</p>}
          {failedChecks.length > 0 && <p className="da-note">Check failed: {failedChecks.join(' ')}</p>}
          <div className="da-tabs" role="tablist" aria-label="Tranche" style={{ marginTop: 8 }}>
            <button type="button" className={trancheId === 'ALL' ? 'on' : ''} onClick={() => setTrancheId('ALL')}>All tranches</button>
            {debt.map((tranche) => (
              <button key={tranche.id} type="button" className={trancheId === tranche.id ? 'on' : ''} onClick={() => setTrancheId(tranche.id)}>
                {tranche.name}
              </button>
            ))}
          </div>
          <RollForward months={schedule.months} showPik={showPik} fromRecords={schedule.fromRecords} />
        </section>
      )}

      {schedule && schedule.payments.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Quarterly payment schedule</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Payment date</th>
                  <th className="num">Interest</th>
                  <th className="num">Fees</th>
                  <th className="num">Amortization</th>
                  <th className="num">Total receipts</th>
                  <th className="num">PIK accrued</th>
                  {schedule.fromRecords && <th className="num">Received</th>}
                  {schedule.fromRecords && <th className="num">Difference</th>}
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {schedule.payments.map((payment) => (
                  <tr key={payment.date}>
                    <td>{formatDay(payment.date, true)}</td>
                    <td className="num"><Derived name="Interest" how={() => paymentHow(payment, 'Interest', plainMillions(payment.interest))}>{plainMillions(payment.interest)}</Derived></td>
                    <td className="num"><Derived name="Fees" how={() => paymentHow(payment, 'Fees', plainMillions(payment.fees))}>{plainMillions(payment.fees)}</Derived></td>
                    <td className="num"><Derived name="Amortization" how={() => paymentHow(payment, 'Amortization', plainMillions(payment.amortization))}>{plainMillions(payment.amortization)}</Derived></td>
                    <td className="num"><b><Derived name="Total receipts" how={() => paymentHow(payment, 'Total receipts', plainMillions(payment.total))}>{plainMillions(payment.total)}</Derived></b></td>
                    <td className="num">{payment.pik ? <Derived name="PIK accrued" how={() => paymentHow(payment, 'PIK accrued', plainMillions(payment.pik))}>{plainMillions(payment.pik)}</Derived> : '—'}</td>
                    {schedule.fromRecords && <td className="num">{payment.status ? <Derived name="Received" how={() => receivedHow(payment, 'Received', plainMillions(payment.received || 0))}>{plainMillions(payment.received || 0)}</Derived> : '—'}</td>}
                    {schedule.fromRecords && <td className="num">{payment.status ? <Derived name="Difference" how={() => receivedHow(payment, 'Difference', plainMillions(payment.difference || 0))}>{plainMillions(payment.difference || 0)}</Derived> : '—'}</td>}
                    <td><span className={`da-st ${payment.status ? STATUS_CLASS[payment.status] : 'na'}`}>{payment.status ? TRUE_UP_LABELS[payment.status] : payment.projected ? 'Projected' : 'Due'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {sizedDraws.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>Expected draws</h2>
            <p>Our hold of each facility draw on the security.</p>
          </div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Tranche</th>
                  <th>Purpose</th>
                  <th className="num">Our share ($M)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sizedDraws.map((draw) => (
                  <tr key={draw.id}>
                    <td><InspectValue bind={attrBind(draw.id, 'AMORTIZATION', 'AMORT_DATE', 'Draw Date', draw.purpose)} value={draw.date}>{draw.date ? formatDay(draw.date, true) : '—'}</InspectValue></td>
                    <td>{draw.trancheId ? <Link href={`${domainHref('DEAL_TRANCHE')}/${draw.trancheId}`}>{draw.trancheName}</Link> : draw.trancheName}</td>
                    <td><Link href={`${domainHref('AMORTIZATION')}/${draw.id}`}>{draw.purpose}</Link></td>
                    <td className="num"><Derived name="Our share" how={() => ({
                      title: `${draw.purpose}, our share`, value: plainMillions(draw.our),
                      formula: 'The draw amount times our hold of the tranche it draws on.',
                      rows: [
                        { label: 'Draw amount', value: plainMillions(draw.amount), bind: attrBind(draw.id, 'AMORTIZATION', 'AMORT_PRINCIPAL_AMOUNT', 'Principal Amount', draw.purpose) },
                        { label: 'Our share', value: plainMillions(draw.our) },
                      ],
                    })}>{plainMillions(draw.our)}</Derived></td>
                    <td><span className={draw.status === 'PAID' ? 'da-st ok' : 'da-st na'}><InspectValue bind={attrBind(draw.id, 'AMORTIZATION', 'AMORT_STATUS', 'Draw Status', draw.purpose)} value={draw.status}>{DRAW_STATUS[draw.status] || draw.status}</InspectValue></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {usage.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Commitment usage by fund</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Portfolio</th>
                  <th className="num">Funded at close</th>
                  <th className="num">Unfunded commitment</th>
                  <th className="num">Draws in 12 months</th>
                  <th className="num">Undrawn after</th>
                </tr>
              </thead>
              <tbody>
                {usage.map((row) => (
                  <tr key={row.id}>
                    <td><Link href={`${domainHref('FUND')}/${row.id}`}>{row.name}</Link></td>
                    <td className="num"><Derived name="Funded at close" how={() => usageHow(row, 'funded at close', plainMillions(row.funded))}>{plainMillions(row.funded)}</Derived></td>
                    <td className="num"><Derived name="Unfunded commitment" how={() => usageHow(row, 'unfunded commitment', plainMillions(row.unfunded))}>{plainMillions(row.unfunded)}</Derived></td>
                    <td className="num"><Derived name="Draws in 12 months" how={() => usageHow(row, 'draws in 12 months', plainMillions(row.upcoming))}>{plainMillions(row.upcoming)}</Derived></td>
                    <td className="num"><Derived name="Undrawn after" how={() => usageHow(row, 'undrawn after', plainMillions(row.remaining))}>{plainMillions(row.remaining)}</Derived></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(covenants.length > 0 || reports.length > 0) && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Covenants and reporting</h2></div>
          <div className="cv-stack">
            {covenants.length > 0 && (
              <div className="da-gridwrap">
                <table className="da-grid" style={{ minWidth: 0 }}>
                  <thead>
                    <tr>
                      <th>Covenant</th>
                      <th className="num">Level</th>
                      <th className="num">Calculated</th>
                      <th className="num">Certificate</th>
                      <th className="num">House</th>
                      <th className="num">Cushion</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {covenants.map((row) => {
                      const status = covenantStatus(row.direction, row.level, row.current);
                      const format = row.unit === 'CURRENCY' ? (value: number) => millions(value) : multiple;
                      const reading = readings[row.id];
                      const certificate = reading?.reported.find((item) => item.sourceCode !== 'MANUAL');
                      return (
                        <tr key={row.id}>
                          <td>
                            <Link href={`/experiences/COVENANT_WORKSPACE/${row.id}`}>{row.name}</Link>
                            {row.firstTest && <small>First test {formatDay(row.firstTest, true)}</small>}
                          </td>
                          <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_LEVEL', 'Covenant Level', row.name)} value={row.level}>{format(row.level)}</InspectValue></td>
                          <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name)} value={row.current}>{format(row.current)}</InspectValue>{reading?.stale && <small>Needs recalculating</small>}{reading?.manualOverride && <small>Manual override</small>}</td>
                          <td className="num">{certificate?.value != null ? <Derived name="Certificate" how={() => ({ title: `${row.name}, certificate`, value: format(certificate.value as number), formula: 'The figure the borrower reported on its compliance certificate.', rows: [{ label: 'Calculated', value: format(row.current), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name) }] })}>{format(certificate.value)}</Derived> : '—'}{certificate?.value != null && reading?.value != null && Math.abs(certificate.value - reading.value) >= (row.unit === 'CURRENCY' ? 1000 : 0.005) && <small className="cv-capped">Differs</small>}</td>
                          <td className="num" title={reading?.houseName || undefined}>{reading?.house != null ? <Derived name="House" how={() => ({ title: `${row.name}, house standard`, value: format(reading.house as number), formula: `The same borrower measured under the house definition${reading.houseName ? `, ${reading.houseName}` : ''}.` })}>{format(reading.house)}</Derived> : '—'}</td>
                          <td className="num"><Derived name="Cushion" how={() => ({
                            title: `${row.name}, cushion`, value: `${Math.round(cushion(row.direction, row.level, row.current) * 100)}%`,
                            formula: 'How far the calculated figure is from the covenant level, as a share of the level. Under 10% is Watch.',
                            rows: [
                              { label: 'Level', value: format(row.level), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_LEVEL', 'Covenant Level', row.name) },
                              { label: 'Calculated', value: format(row.current), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name) },
                            ],
                          })}>{Math.round(cushion(row.direction, row.level, row.current) * 100)}%</Derived></td>
                          <td><span className={status === 'Pass' ? 'da-st ok' : status === 'Watch' ? 'da-st near' : 'da-st breach'}>{status}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {reports.length > 0 && (
              <div className="da-gridwrap">
                <table className="da-grid" style={{ minWidth: 0 }}>
                  <thead>
                    <tr>
                      <th>Reporting due</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports.map((row) => (
                      <tr key={row.id}>
                        <td><Link href={`${domainHref('REPORTING_OBLIGATION')}/${row.id}`}>{row.name}</Link></td>
                        <td><InspectValue bind={attrBind(row.id, 'REPORTING_OBLIGATION', 'REPORT_DUE_DATE', 'Due Date', row.name)} value={row.due}>{row.due ? formatDay(row.due, true) : '—'}</InspectValue></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

const STATUS_CLASS: Record<TrueUpStatus, string> = {
  SETTLED: 'ok', OWED_BACK: 'near', SHORT: 'near', UNPAID: 'breach', NOT_DUE: 'na', PART_PERIOD: 'na', NO_RATE: 'na', WRITTEN_OFF: 'near', REVERSED: 'near',
};

/** A dollar amount in full, for the cash flow records behind an actual figure. */
function dollars(amount: number): string {
  const body = Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return amount < 0 ? `(${body})` : body;
}

type Line = {
  label: string;
  band?: string;
  pick: (month: ScheduleMonth) => string;
  strong?: boolean;
  how?: string;
  /** In an actual month, the line adds up these cash flows on file. */
  onFile?: (flow: RecordedFlow) => boolean;
  /** In an actual month, how the line is worked out instead. */
  actualHow?: string;
  /** Shown only when the past months read the records. */
  recordsOnly?: boolean;
};

const KIND = (kinds: string[]) => (flow: RecordedFlow) => kinds.includes(recordedKind(flow.type));

function RollForward({ months, showPik, fromRecords }: { months: ScheduleMonth[]; showPik: boolean; fromRecords: boolean }) {
  const all: Line[] = [
    { label: 'Commitment amount', how: `Our hold of the facility: funded plus unfunded commitments, less what has been repaid.`, pick: (month) => thousands(month.commitment) },
    { label: 'Opening balance', how: `Last month's closing balance.`, pick: (month) => thousands(month.opening), strong: true },
    { label: 'Undrawn commitment', how: `The commitment less the drawn balance.`, actualHow: `Our hold of the commitment less what our positions have drawn, from the cash flows on file.`, pick: (month) => thousands(month.undrawn) },
    { label: 'Principal drawdown', how: `Our share of draws dated in the month.`, actualHow: `Purchases, fundings and draws on file for our positions in the month, at face where the cash flow gives one.`, onFile: KIND(['DRAW']), pick: (month) => thousands(month.drawdown, true) },
    { label: 'Principal repayment', how: `Scheduled amortization paid in the month.`, actualHow: `Repayments, paydowns, prepayments and sales on file for our positions in the month, at face where the cash flow gives one.`, onFile: KIND(['REPAY']), pick: (month) => thousands(month.repayment, true) },
    { label: 'Cash', band: 'Cash', pick: () => '' },
    { label: 'Index rate', how: `The index for the accrual period, after any floor or cap: from the forward curve, a contract fixing, or the deal's flat index rate. Weighted by balance across tranches.`, pick: (month) => percent(month.indexRate) },
    { label: 'Cash spread', how: `The tranche's cash spread over the index. A fixed coupon shows here in full.`, pick: (month) => percent(month.spread) },
    { label: 'Total cash coupon', how: `Index rate plus cash spread.`, pick: (month) => percent(month.coupon) },
    { label: 'Cash interest', how: `The balance times the cash coupon times the day-count fraction of the days in the month.`, actualHow: `What the terms accrued in the month at our share: the contract balance times the cash coupon times the day-count fraction. What was received is Paid cash.`, pick: (month) => thousands(month.cashInterest, true) },
    { label: 'Undrawn fee', how: `The undrawn commitment times the undrawn fee rate times the day-count fraction of the days in the month.`, pick: (month) => thousands(month.undrawnFee, true) },
    { label: 'Accrued cash', how: `Cash interest and fees accrued since the last payment.`, actualHow: `Cash interest and fees accrued and not yet received: anything short or unpaid stays here.`, pick: (month) => thousands(month.accruedCash, true) },
    { label: 'Paid cash', how: `Accrued cash paid on a payment month.`, actualHow: `Interest and fees received in the month, from the cash flows on file for our positions.`, onFile: KIND(['INTEREST', 'FEE']), pick: (month) => thousands(month.paidCash, true), strong: true },
    { label: 'Against expected', band: 'Against expected', pick: () => '', recordsOnly: true },
    { label: 'Payment due', how: `Interest and fees due on payments dated in the month, at our share, from the terms.`, pick: (month) => (month.actual ? thousands(month.expected, true) : ''), recordsOnly: true },
    { label: 'Received for it', how: `What our positions received for the payments due in the month. A receipt pays the payment period that ended before it came in; an excess first pays an earlier payment still short.`, pick: (month) => (month.actual ? thousands(month.received, true) : ''), recordsOnly: true },
    { label: 'Difference', how: `Received less due. Below zero is still owed; above zero is owed back or nets against the next payment.`, pick: (month) => (month.actual && month.difference != null ? thousands(month.difference, true) : ''), strong: true, recordsOnly: true },
    { label: 'Payment status', how: `Settled, Short, Unpaid or Owed back, by the accounting true-up.`, pick: (month) => (month.status ? TRUE_UP_LABELS[month.status] : ''), recordsOnly: true },
    { label: 'PIK', band: 'PIK', pick: () => '' },
    { label: 'PIK coupon', how: `The tranche's PIK rate.`, pick: (month) => (showPik ? percent(month.pikRate) : '—') },
    { label: 'PIK interest', how: `The balance times the PIK rate times the day-count fraction of the days in the month.`, pick: (month) => thousands(showPik ? month.pikInterest : 0, true) },
    { label: 'Accrued PIK interest', how: `PIK interest accrued since the last payment.`, pick: (month) => thousands(showPik ? month.accruedPik : null, true) },
    { label: 'Capitalised PIK', how: `Accrued PIK added to principal on a payment month.`, actualHow: `PIK capitalised on file for our positions in the month.`, onFile: KIND(['PIK']), pick: (month) => thousands(month.capitalisedPik, true) },
    { label: 'PIK payment', how: `PIK paid in cash rather than capitalised.`, pick: (month) => thousands(showPik ? month.pikPayment : 0, true) },
    { label: 'Closing balance', how: `Opening balance plus drawdowns and capitalised PIK, less repayments.`, pick: (month) => thousands(month.closing), strong: true },
    { label: 'Cash flow', how: `Cash received less cash drawn by the borrower in the month. Negative is cash out to the borrower.`, actualHow: `Every cash flow on file for our positions in the month that moves money: cash paid out on a purchase or draw is negative, cash received positive.`, onFile: () => true, pick: (month) => thousands(month.cashFlow, true), strong: true },
    { label: 'Cumulative cash flow', how: `Every month's cash flow through this one, added up.`, pick: (month) => thousands(month.cumulative), strong: true },
  ];
  const showDue = fromRecords && months.some((month) => month.actual);
  const lines = all.filter((line) => showDue || !line.recordsOnly);
  const cls = (month: ScheduleMonth) => `num${month.forecastStart ? ' cut' : ''}${month.actual ? ' actual' : ''}`;
  const how = (line: Line, month: ScheduleMonth): Derivation => {
    const value = line.pick(month);
    const title = `${line.label}, ${month.label}`;
    if (month.actual && fromRecords && line.onFile) {
      const flows = month.recorded.filter(line.onFile);
      return {
        title,
        value,
        formula: `${line.actualHow || line.how || line.label} Actual. In $ thousands.${flows.length ? '' : ' Nothing on file in the month.'}`,
        rows: flows.map((flow) => ({
          label: flow.name,
          sub: `${flow.type}, ${formatDay(flow.date, true)}`,
          value: dollars(flow.amount),
          bind: attrBind(flow.id, 'CASH_FLOW', 'AMOUNT', 'Amount', flow.name),
        })),
      };
    }
    if (month.actual && fromRecords && line.recordsOnly) {
      return {
        title,
        value,
        formula: `${line.how} In $ thousands.${month.dues.length ? '' : ' No payment was due in the month.'}`,
        rows: month.dues.flatMap((due) => [
          { label: `Due ${formatDay(due.payDate, true)}`, value: dollars(due.expected) },
          { label: 'Received for it', sub: [due.receivedOn.length ? `On ${due.receivedOn.map((day) => formatDay(day, true)).join(', ')}` : 'Nothing received', due.note].filter(Boolean).join('. '), value: dollars(due.received) },
          { label: due.label, value: dollars(due.difference) },
        ]),
      };
    }
    return {
      title,
      value,
      formula: `${(month.actual && fromRecords && line.actualHow) || line.how || line.label} ${month.actual ? 'Actual.' : 'Forecast.'} In $ thousands.`,
      rows: [
        { label: 'Opening balance', value: thousands(month.opening) },
        { label: 'Drawdown', value: thousands(month.drawdown, true) },
        { label: 'Repayment', value: thousands(month.repayment, true) },
        { label: 'Cash coupon', value: percent(month.coupon) },
        ...month.rates.map((rate) => ({ label: rate.label, sub: rateWords(rate.build), value: percent(rate.build.allIn) })),
        { label: 'Closing balance', value: thousands(month.closing) },
      ],
    };
  };

  return (
    <div className="da-gridwrap">
      <table className="da-grid da-roll">
        <thead>
          <tr>
            <th>$ thousands</th>
            {months.map((month) => (
              <th key={month.key} className={cls(month)}>{month.label}</th>
            ))}
          </tr>
          <tr>
            <th>Actual or forecast</th>
            {months.map((month) => (
              <th key={month.key} className={cls(month)}>{month.actual ? 'Actual' : 'Forecast'}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            line.band ? (
              <tr key={line.band} className="band">
                <td colSpan={months.length + 1}>{line.band}</td>
              </tr>
            ) : (
              <tr key={line.label}>
                <td>{line.strong ? <b>{line.label}</b> : line.label}</td>
                {months.map((month) => {
                  const shown = line.pick(month);
                  if (!shown) return <td key={month.key} className={cls(month)} />;
                  const tone = line.label === 'Payment status' && month.status ? <span className={`da-st ${STATUS_CLASS[month.status]}`}>{shown}</span> : line.strong ? <b>{shown}</b> : shown;
                  return (
                    <td key={month.key} className={cls(month)}>
                      <Derived name={line.label} how={() => how(line, month)}>{tone}</Derived>
                    </td>
                  );
                })}
              </tr>
            )
          ))}
        </tbody>
      </table>
    </div>
  );
}
