'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Bound, Derived, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import { formatMoney } from '@/lib/accounting';
import type { PrincipalSchedule } from '@tapestrai/graphql/src/lib/accounting/principal-schedule';
import { Tile } from './OverviewViews';
import { Fig, Section, Text } from './PositionViews';
import { mRow, pRow, tRow, useWorkings, wRow } from './working';

/**
 * The Schedule tab of a facility and of a position: the principal to come on our par, the kind of
 * schedule the loan follows, and what a prepayment does to the payments to come. What it says is built in
 * packages/graphql/src/lib/accounting/principal-schedule.ts; this file only draws it.
 */

export type TriedPrepayment = { date: string; amount: number };
type Data = PrincipalSchedule;
type Compare = NonNullable<Data['compare']>;
type Treatment = Compare['treatments'][number]['code'];
type Column = 'before' | 'after' | Treatment;

const yearsText = (value: number | null | undefined) => (value == null ? '—' : `${value.toFixed(2)} years`);

export function ScheduleTab({ data, tried, onTry }: { data: Data; tried: TriedPrepayment | null; onTry: (next: TriedPrepayment | null) => void }) {
  const workings = useWorkings();
  const name = data.name;
  if (!data.available || !data.type || !data.prepaymentTerm) {
    return <div className="acct-tab"><p className="resp-note">{data.note || 'The schedule could not be worked out.'}</p></div>;
  }
  const type = data.type;
  const term = data.prepaymentTerm;
  const share = data.share;
  const m = data.measures;
  const parRow = wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, `Our par on ${data.asOf}`, data.par);
  const bind = (source: { entityId: string; domainCode: string; attributeCode: string; label: string } | null) => (source ? attrBind(source.entityId, source.domainCode, source.attributeCode, source.label, name) : null);
  // How a schedule amount is scaled from the facility's to ours.
  const scaled = (label: string, facilityAmount: number, ours: number): DerivationRow[] => (share ? [
    tRow(`${label}, ${share.unit}`, facilityAmount.toLocaleString('en-US', { maximumFractionDigits: 4 }), 'The cashflow engine, from the terms on file'),
    parRow,
    tRow(`The schedule's balance on ${data.asOf}`, share.facilityBalance.toLocaleString('en-US', { maximumFractionDigits: 4 }), 'After every payment and prepayment through the end day'),
    pRow('Our share = our par ÷ the schedule\'s balance', share.factor * 100, share.sizedOn === 'UNIT' ? 'The schedule is run per 100, so this is our par per 100 left' : undefined),
    mRow('= Ours', ours),
  ] : [mRow('= Ours', ours)]);
  const typeRows = [tRow('Schedule type', type.label), tRow('Read from', type.from || '—'), ...(type.ratePctAYear != null ? [tRow('Rate', `${type.ratePctAYear}% a year`)] : [])];
  const termRows = [tRow('Prepayments', term.label), tRow('Stated on the contract', term.stated ? 'Yes' : 'No: inverse order is used')];

  return (
    <div className="acct-tab">
      <Section title={`Principal schedule · at ${data.asOf}`} aside={data.maturity ? `Matures ${data.maturity}` : undefined}>
        <div className="acct-tiles">
          <Tile label="Schedule type" sub={type.detail}>
            {type.source ? <Bound bind={bind(type.source)} value={type.source.raw || type.label}>{type.label}</Bound> : <Text name={`Schedule type, ${name}`} value={type.label} formula={`${type.detail} The contract's Principal method comes first, then the security's dated principal rows, then a bullet.`} rows={typeRows} />}
          </Tile>
          <Tile label="Par outstanding" sub={data.unfunded ? <>Undrawn <Fig name={`Undrawn commitment, ${name}`} value={data.unfunded} formula="The holders' Unfunded Commitment Amount on file at the end day." rows={[mRow('Unfunded Commitment Amount on file', data.unfunded)]} /></> : 'Ours, on the end day'}>
            <Fig name={`Par outstanding, ${name}`} value={data.par} formula="Our par on the end day: every repayment to come adds up to it, with any draws and PIK to come." work={{ kind: 'balance', balance: 'par', at: 'closing' }} />
          </Tile>
          <Tile label="Next installment" sub={m?.nextInstallment ? `Due ${m.nextInstallment.date}` : 'None before the final payment'}>
            {m?.nextInstallment
              ? <Fig name={`Next installment, ${name}`} value={m.nextInstallment.amount} formula="The first scheduled installment after the end day, on our par." rows={[tRow('Due', m.nextInstallment.date), mRow('Installment', m.nextInstallment.amount), tRow('Installments to come', m.installments)]} />
              : <Text name={`Next installment, ${name}`} value="None" formula="No scheduled installment falls between the end day and maturity." rows={typeRows} />}
          </Tile>
          <Tile label="Final payment" sub={m?.repaidInFullOn ? `Repaid in full ${m.repaidInFullOn}` : 'At maturity'}>
            <Fig name={`Final payment, ${name}`} value={m?.finalPayment ?? null} formula="What is left at maturity after the installments, draws and PIK to come." rows={[parRow, mRow('Plus draws and PIK to come', data.totals.added), mRow('Less scheduled installments', -(m?.scheduledBeforeMaturity ?? 0)), mRow('Less prepayments to come', -data.rows.filter((row) => row.kind === 'PREPAY').reduce((sum, row) => sum + row.repaid, 0)), mRow('= Final payment', m?.finalPayment ?? null)]} />
          </Tile>
          <Tile label="Prepayments go" sub={term.matters ? (term.stated ? term.effect : `Not stated on a contract, so inverse order is used. ${term.effect}`) : 'Makes no difference on this kind of schedule'}>
            {term.source ? <Bound bind={bind(term.source)} value={term.source.raw || term.label}>{term.label}</Bound> : <Text name={`Prepayments, ${name}`} value={term.label} formula="The contract's Prepayments term says where a prepayment goes against the installments to come. None is stated, so inverse order of maturity is used. Set it on the contract (Accruals, Change terms)." rows={termRows} />}
          </Tile>
        </div>
        {data.note ? <p className="resp-note">{data.note}</p> : null}
        {data.assumptions.length > 0 && <ul className="acct-muted acct-sched-notes">{data.assumptions.map((text) => <li key={text}>{text}</li>)}</ul>}
      </Section>

      <Section title="Principal to come" aside={m?.averageLifeYears != null ? <>Average life <Text name={`Average life, ${name}`} value={yearsText(m.averageLifeYears)} formula="The years from the end day to each repayment to come, weighted by its amount." rows={data.rows.filter((row) => row.repaid > 0).slice(0, 40).map((row) => mRow(row.date, row.repaid, row.what))} /></> : undefined}>
        {data.rows.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Date</th><th>What</th><th className="num">Drawn or added</th><th className="num">Repaid</th><th className="num">Par after</th><th className="num">Of par today</th></tr></thead>
              <tbody>
                {data.rows.map((row, index) => {
                  const before = index ? data.rows[index - 1].balance : data.par;
                  const amount = row.added || row.repaid;
                  const how = row.kind === 'PREPAY' ? 'A prepayment dated after the end day: on the security\'s schedule, or tried here.' : row.kind === 'PIK' ? 'PIK to come at the rate in force, capitalized on the payment date.' : row.kind === 'DRAW' ? 'A dated draw on the security\'s schedule.' : row.kind === 'BALLOON' ? 'What is left at maturity.' : `The installment due under the schedule type (${type.label}).`;
                  return (
                    <tr key={`${row.date}|${row.kind}`}>
                      <td className="acct-nowrap">{row.date}</td>
                      <td><Text name={`${row.what}, ${row.date}`} value={row.what} formula={how} rows={scaled(row.what, row.facilityAmount, amount)} /></td>
                      <td className="num">{row.added ? <Fig name={`${row.what}, ${row.date}`} value={row.added} formula={`${how} The facility's amount times our share.`} rows={scaled(row.what, row.facilityAmount, row.added)} /> : null}</td>
                      <td className="num">{row.repaid ? <Fig name={`${row.what}, ${row.date}`} value={row.repaid} formula={`${how} The facility's amount times our share.`} rows={scaled(row.what, row.facilityAmount, row.repaid)} /> : null}</td>
                      <td className="num"><Fig name={`Par after ${row.date}`} value={row.balance} formula="Our par before the row, plus what is drawn or added, less what is repaid." rows={[mRow('Par before', before), mRow('Plus drawn or added', row.added), mRow('Less repaid', -row.repaid), mRow('= Par after', row.balance)]} /></td>
                      <td className="num"><Text name={`Of par today, ${row.date}`} value={data.par ? `${((amount / data.par) * 100).toFixed(2)}%` : '—'} formula="The row's amount over our par on the end day." rows={[mRow(row.what, amount), parRow]} /></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total</th><th>{data.rowsLeftOut ? `${data.rowsLeftOut} later rows not listed` : ''}</th>
                  <th className="num"><Fig name={`Drawn or added to come, ${name}`} value={data.totals.added} formula="Draws and PIK to come, added up." rows={data.rows.filter((row) => row.added > 0).slice(0, 40).map((row) => mRow(row.date, row.added, row.what))} /></th>
                  <th className="num"><Fig name={`Repaid to come, ${name}`} value={data.totals.repaid} formula="Every repayment to come: our par on the end day plus draws and PIK to come." rows={[parRow, mRow('Plus drawn or added', data.totals.added), mRow('= Repaid to come', data.totals.repaid)]} /></th>
                  <th /><th />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : <p className="resp-note">{data.note || 'No principal is scheduled after the end day.'}</p>}
      </Section>

      <Section title="Prepayments and what they change" aside={data.compare ? `Before is ${data.compare.beforeLabel.toLowerCase()}` : undefined}>
        <TryPrepayment tried={tried} onTry={onTry} asOf={data.asOf} maturity={data.maturity} canTry={data.rows.length > 0} />
        {data.prepayments.length ? (
          <>
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>Date</th><th>Prepayment</th><th className="num">Amount</th><th className="num">Of par without it</th></tr></thead>
                <tbody>
                  {data.prepayments.map((item) => {
                    const rowBind = item.rowId ? attrBind(item.rowId, 'AMORTIZATION', 'AMORT_PRINCIPAL_AMOUNT', 'Principal Amount', name) : null;
                    const formula = item.source === 'BOOKED' ? 'The share of our par the booked paydown took off, less the share the schedule had due within 15 days of it, times our par before it.' : item.source === 'TRIED' ? 'The amount tried here, in our par. Nothing is booked.' : 'A prepayment row on the security\'s schedule, scaled to our share.';
                    return (
                      <tr key={`${item.date}|${item.source}`}>
                        <td className="acct-nowrap">{item.date}</td>
                        <td><Text name={`Prepayment, ${item.date}`} value={item.what} formula={formula} rows={[tRow('Found as', item.what), mRow('Amount', item.amount)]} /></td>
                        <td className="num">{rowBind ? <Bound bind={rowBind} value={String(item.amount)}>{formatMoney(item.amount)}</Bound> : <Fig name={`Prepayment, ${item.date}`} value={item.amount} formula={formula} rows={[tRow('Found as', item.what), mRow('= Prepayment, ours', item.amount)]} />}</td>
                        <td className="num"><Text name={`Prepayment share, ${item.date}`} value={data.compare && data.compare.measures.before.par ? `${((item.amount / (item.source === 'TRIED' ? data.par : data.compare.measures.before.par)) * 100).toFixed(2)}%` : '—'} formula={item.source === 'TRIED' ? 'The amount over our par on the end day.' : 'The amount over what our par would be on the end day without the prepayments.'} rows={[mRow('Prepayment', item.amount), mRow(item.source === 'TRIED' ? 'Our par on the end day' : 'Par without the prepayments', item.source === 'TRIED' ? data.par : data.compare?.measures.before.par)]} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {data.compare ? <CompareTables data={data} compare={data.compare} /> : null}
          </>
        ) : (
          <p className="resp-note">No prepayment is booked or on the security&apos;s schedule: every paydown booked through {data.asOf} matches what the schedule had due. Try one above to see what it would do to the payments to come.</p>
        )}
      </Section>
    </div>
  );
}

/** Amount and date of a prepayment to try. Nothing is booked: it only redraws the schedule. */
function TryPrepayment({ tried, onTry, asOf, maturity, canTry }: { tried: TriedPrepayment | null; onTry: (next: TriedPrepayment | null) => void; asOf: string; maturity: string | null; canTry: boolean }) {
  const [amount, setAmount] = useState(tried ? String(tried.amount) : '');
  const [date, setDate] = useState(tried?.date || '');
  useEffect(() => { setAmount(tried ? String(tried.amount) : ''); setDate(tried?.date || ''); }, [tried]);
  const value = Number(amount.replace(/[,\s]/g, ''));
  const ok = canTry && Number.isFinite(value) && value > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date) && date > asOf && (!maturity || date < maturity);
  const submit = (event: FormEvent) => { event.preventDefault(); if (ok) onTry({ date, amount: value }); };
  return (
    <form className="acct-form acct-sched-try" onSubmit={submit}>
      <label className="sup-field"><span>Prepayment amount</span><Derived name="Prepayment amount to try" how={() => ({ title: 'Prepayment amount to try', value: amount || '—', formula: 'An amount you enter, in our par, to see what a prepayment would do to the payments to come. It is not on file and nothing is booked.', rows: [tRow('Entered', amount || '—'), tRow('Paid on', date || '—')] })}><input className="sup-input" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="In our par" disabled={!canTry} /></Derived></label>
      <label className="sup-field"><span>Paid on</span><Derived name="Prepayment date to try" how={() => ({ title: 'Prepayment date to try', value: date || '—', formula: 'A date you enter, after the end day and before maturity. It is not on file and nothing is booked.', rows: [tRow('Entered', date || '—'), tRow('End day', asOf), tRow('Maturity', maturity || '—')] })}><input className="sup-input" type="date" min={asOf} max={maturity || undefined} value={date} onChange={(event) => setDate(event.target.value)} disabled={!canTry} /></Derived></label>
      <button type="submit" className="btn btn-secondary" disabled={!ok}>Try a prepayment</button>
      {tried ? <button type="button" className="btn btn-ghost" onClick={() => onTry(null)}>Clear</button> : null}
      <span className="acct-muted">{tried ? 'Tried only: nothing is booked. Book it from Workflows, Global activity.' : 'Shows what a prepayment after the end day would do. Nothing is booked.'}</span>
    </form>
  );
}

function CompareTables({ data, compare }: { data: Data; compare: Compare }) {
  const name = data.name;
  const columns: Array<{ key: Column; label: string; note: string; inForce: boolean }> = compare.differ
    ? [{ key: 'before', label: compare.beforeLabel, note: 'The schedule with no prepayment applied.', inForce: false }, ...compare.treatments.map((item) => ({ key: item.code as Column, label: item.label, note: item.effect, inForce: item.inForce }))]
    : [{ key: 'before', label: compare.beforeLabel, note: 'The schedule with no prepayment applied.', inForce: false }, { key: 'after', label: 'With the prepayment', note: 'Every treatment gives the same schedule here.', inForce: true }];
  const measure = (key: Column) => (key === 'after' ? compare.measures[compare.inForce] : compare.measures[key]);
  const head = (column: typeof columns[number]) => <th key={column.key} className={`num${column.inForce ? ' acct-sched-inforce' : ''}`}>{column.label}{column.inForce && compare.differ ? <span className="acct-muted"> · in force</span> : null}</th>;
  const cell = (column: typeof columns[number]) => `num${column.inForce ? ' acct-sched-inforce' : ''}`;
  const beforeM = compare.measures.before;
  const lines: Array<{ label: string; formula: string; money?: (m: typeof beforeM) => number | null; text?: (m: typeof beforeM) => string }> = [
    { label: `Par on ${data.asOf}`, formula: 'Our par on the end day under the column. For a prepayment already made, another treatment would have changed the installments since, so its par differs.', money: (m) => m.par },
    { label: 'Next installment', formula: 'The first scheduled installment after the end day.', money: (m) => m.nextInstallment?.amount ?? null },
    { label: 'Next installment due', formula: 'The date of the first scheduled installment after the end day.', text: (m) => m.nextInstallment?.date || 'None' },
    { label: 'Installments to come', formula: 'Scheduled installments after the end day, added up.', money: (m) => m.scheduledBeforeMaturity },
    { label: 'Final payment', formula: 'What is left to repay at maturity.', money: (m) => m.finalPayment },
    { label: 'Repaid in full', formula: 'The date of the last repayment.', text: (m) => m.repaidInFullOn || '—' },
    { label: 'Average life', formula: 'The years from the end day to each repayment, weighted by its amount.', text: (m) => yearsText(m.averageLifeYears) },
  ];
  return (
    <>
      <p className="acct-callout acct-sched-effect">{compare.effect}</p>
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Measure</th>{columns.map(head)}</tr></thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.label}>
                <td>{line.label}</td>
                {columns.map((column) => {
                  const m = measure(column.key);
                  const rows = [tRow('Column', column.label, column.note), ...(line.money ? [mRow(compare.beforeLabel, line.money(beforeM)), mRow(column.label, line.money(m)), mRow('= Change', (line.money(m) ?? 0) - (line.money(beforeM) ?? 0))] : [tRow(compare.beforeLabel, line.text!(beforeM)), tRow(column.label, line.text!(m))])];
                  return (
                    <td key={column.key} className={cell(column)}>
                      {line.money
                        ? <Fig name={`${line.label}, ${column.label}`} value={line.money(m)} formula={`${line.formula} ${column.note}`} rows={rows} />
                        : <Text name={`${line.label}, ${column.label}`} value={line.text!(m)} formula={`${line.formula} ${column.note}`} rows={rows} />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="acct-tablewrap acct-scroll acct-sched-dates">
        <table className="acct-table">
          <thead><tr><th>Repaid on</th>{columns.map(head)}<th className="num">Change</th></tr></thead>
          <tbody>
            {compare.rows.map((row) => (
              <tr key={row.date}>
                <td className="acct-nowrap">{row.date}</td>
                {columns.map((column) => (
                  <td key={column.key} className={cell(column)}>
                    <Fig name={`Repaid ${row.date}, ${column.label}`} value={row[column.key]} formula={`Principal repaid to us on the day under the column. ${column.note}`} rows={[mRow(compare.beforeLabel, row.before), mRow(column.label, row[column.key]), mRow('= Change', row[column.key] - row.before)]} />
                  </td>
                ))}
                <td className="num"><Fig name={`Change ${row.date}, ${name}`} value={row.change} formula="The treatment in force less before." rows={[mRow('In force', row.after), mRow(`Less ${compare.beforeLabel.toLowerCase()}`, -row.before), mRow('= Change', row.change)]} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Total{compare.rowsLeftOut ? ` · ${compare.rowsLeftOut} later dates not listed` : ''}</th>
              {columns.map((column) => (
                <th key={column.key} className={cell(column)}><Fig name={`Repaid to come, ${column.label}`} value={compare.totals[column.key]} formula="Every repayment to come under the column: its par on the end day plus draws and PIK to come." rows={[mRow(`Par on ${data.asOf}`, measure(column.key).par), mRow('= Repaid to come', compare.totals[column.key])]} /></th>
              ))}
              <th className="num"><Fig name={`Change in repayments to come, ${name}`} value={compare.totals.change} formula="The treatment in force less before, over every date to come: what the prepayment has already repaid (or, tried, zero, because it only moves when the par is repaid)." rows={[mRow('In force', compare.totals.after), mRow(`Less ${compare.beforeLabel.toLowerCase()}`, -compare.totals.before), mRow('= Change', compare.totals.change)]} /></th>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}
