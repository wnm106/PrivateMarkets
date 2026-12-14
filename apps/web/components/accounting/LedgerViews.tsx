'use client';

import { useState } from 'react';
import { formatMoney, type AccountingParts } from '@/lib/accounting';
import { Fig, FlowDate, flowRows, fromFlow, MethodsInForce, Pct, Section, Text } from './PositionViews';
import type { FlowSource } from '@tapestrai/graphql/src/lib/accounting/lineage';
import { diffRows, mRow, pRow, sumRows, toDerivation, tRow, useWorkings, wRow } from './working';

/**
 * A book's ledger views on the Accounting page (docs/INVESTMENT_ACCOUNTING.md, "The ledger views"): the
 * trial balance in the chart's order with each account's ledger, the fair value roll-forward of every
 * position, the transaction listing with accruals and amortization by month, and the tax lots. What
 * each says is built in packages/graphql/src/lib/accounting/tabs.ts.
 */

const indent = (level: number) => ({ paddingLeft: `${8 + level * 16}px` });

/**
 * A ledger tab as a book, a position or a facility publishes it: the same builder's data (tabs.ts), so
 * one component draws it wherever it is shown.
 */
type TabsWith<K extends 'pnl' | 'trialBalance' | 'journal' | 'rollforward' | 'transactions' | 'lots'> = {
  [P in K]: { howToRead: string; data: AccountingParts[P]['data'] | null };
};

export function TrialBalanceTab({ tabs, account, onAccount }: { tabs: TabsWith<'trialBalance'>; account: string | null; onAccount: (code: string | null) => void }) {
  const data = tabs.trialBalance.data;
  const workings = useWorkings();
  if (!data) return <p className="resp-note">The trial balance is not read yet.</p>;
  const ledger = data.ledger;
  const tops = data.accounts.filter((row) => row.heading && row.level === 0);
  const byTop = (pick: 'opening' | 'debit' | 'credit' | 'closing', at: 'opening' | 'debit' | 'credit' | 'closing') => tops.map((row) => (row.account === '~' ? mRow(row.name, row[pick]) : wRow(workings, { kind: 'account', account: row.account, at }, `${row.account} ${row.name}`, row[pick])));
  return (
    <div className="acct-tab">
      <Section title={`Trial balance, ${data.period.from} to ${data.period.to}`} aside={data.balances ? 'In balance' : 'Out of balance'}>
        <div className="acct-tablewrap">
          <table className="acct-table acct-tb">
            <thead><tr><th>Account</th><th className="num">Opening</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Closing</th></tr></thead>
            <tbody>
              {data.accounts.length === 0 && <tr><td colSpan={5} className="resp-note">No chart of accounts yet.</td></tr>}
              {data.accounts.map((row) => {
                const label = `${row.account} ${row.name}`;
                const chosen = row.account === account;
                if (row.heading) {
                  return (
                    <tr key={row.account} className={`acct-tb-heading acct-tb-level-${Math.min(row.level, 2)}`}>
                      <td style={indent(row.level)}>{row.account === '~' ? row.name : label}</td>
                      <td className="num"><Fig name={`${label}, opening`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'opening' }} value={row.opening} formula="The opening balances of the accounts under this heading added up." /></td>
                      <td className="num"><Fig name={`${label}, debits`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'debit' }} value={row.debit} formula="The period's debits to the accounts under this heading added up." /></td>
                      <td className="num"><Fig name={`${label}, credits`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'credit' }} value={row.credit} formula="The period's credits to the accounts under this heading added up." /></td>
                      <td className="num"><Fig strong name={`${label}, closing`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'closing' }} value={row.closing} formula="The closing balances of the accounts under this heading added up." /></td>
                    </tr>
                  );
                }
                return [
                  <tr key={row.account} className={`acct-link${chosen ? ' is-chosen' : ''}`} aria-expanded={chosen} onClick={() => onAccount(chosen ? null : row.account)}>
                    <td style={indent(row.level)}>
                      <button type="button" className="acct-linkbtn" aria-pressed={chosen} onClick={(event) => { event.stopPropagation(); onAccount(chosen ? null : row.account); }}>{label}</button>
                      {row.lines ? <small className="acct-sub">{row.lines} {row.lines === 1 ? 'line' : 'lines'} in the period</small> : null}
                    </td>
                    <td className="num"><Fig name={`${label}, opening`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'opening' }} value={row.opening} formula={`Every line posted to ${row.account} before ${data.period.from}: the balance brought forward.`} /></td>
                    <td className="num"><Fig name={`${label}, debits`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'debit' }} value={row.debit} formula={`The debit lines posted to ${row.account} from ${data.period.from} to ${data.period.to}.`} /></td>
                    <td className="num"><Fig name={`${label}, credits`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'credit' }} value={row.credit} formula={`The credit lines posted to ${row.account} from ${data.period.from} to ${data.period.to}.`} /></td>
                    <td className="num"><Fig strong name={`${label}, closing`} work={row.account === '~' ? undefined : { kind: 'account', account: row.account, at: 'closing' }} value={row.closing} formula="Opening plus debits less credits." /></td>
                  </tr>,
                  chosen && ledger && ledger.account === row.account ? (
                    <tr key={`${row.account}:ledger`} className="acct-tb-child">
                      <td colSpan={5}><AccountLedger ledger={ledger} from={data.period.from} onClose={() => onAccount(null)} /></td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <th className="num"><Fig name="Opening, all accounts" value={data.totals.opening} rows={sumRows([...byTop('opening', 'opening')], data.totals.opening)} formula="Every account's opening balance added up: zero when the books brought forward balance." /></th>
                <th className="num"><Fig name="Debits, all accounts" value={data.totals.debit} rows={sumRows([...byTop('debit', 'debit')], data.totals.debit)} formula="Every debit in the period added up." /></th>
                <th className="num"><Fig name="Credits, all accounts" value={data.totals.credit} rows={sumRows([...byTop('credit', 'credit')], data.totals.credit)} formula="Every credit in the period added up: equal to the debits when the ledger balances." /></th>
                <th className="num"><Fig name="Closing, all accounts" value={data.totals.closing} rows={sumRows([...byTop('closing', 'closing')], data.totals.closing)} formula="Every account's closing balance added up: zero when the ledger balances." /></th>
              </tr>
            </tfoot>
          </table>
        </div>
        <dl className="sup-facts">
          {data.statements.map((row) => (
            <div key={row.statement} className="acct-fact">
              <dt>{row.statement}</dt>
              <dd><Fig name={row.statement} value={row.closing} rows={sumRows(row.accounts.map((item) => wRow(workings, { kind: 'account', account: item.account, at: 'closing' }, `${item.account} ${item.name}`, item.closing)), row.closing)} formula={row.statement.includes('operations') ? 'Income and expense accounts at the end day added up: the period to date income shows as a credit (in brackets).' : 'Asset, liability and net asset accounts at the end day added up: the net assets the books hold, before the income for the period.'} /></dd>
            </div>
          ))}
          <div className="acct-fact">
            <dt>Closing debits and credits</dt>
            <dd><Fig name="Closing debit balances" value={data.totals.closingDebit} rows={sumRows(data.accounts.filter((row) => !row.heading && row.closing > 0).map((row) => wRow(workings, { kind: 'account', account: row.account, at: 'closing' }, `${row.account} ${row.name}`, row.closing)), data.totals.closingDebit)} formula="The accounts with a debit balance at the end day added up." /> and <Fig name="Closing credit balances" value={data.totals.closingCredit} rows={sumRows(data.accounts.filter((row) => !row.heading && row.closing < 0).map((row) => wRow(workings, { kind: 'account', account: row.account, at: 'closing' }, `${row.account} ${row.name}`, row.closing)), data.totals.closingCredit)} formula="The accounts with a credit balance at the end day added up." /></dd>
          </div>
        </dl>
        {data.notInChart.length > 0 && <p className="resp-note resp-error">Posted to accounts the chart does not hold: {data.notInChart.join(', ')}. Add them to the chart or change the account map.</p>}
      </Section>
      {!ledger && data.accounts.length > 0 && <p className="resp-note">Choose an account for its ledger: every line posted to it in the period and the running balance, opened under the account's row.</p>}
    </div>
  );
}

type AccountLedgerData = NonNullable<NonNullable<AccountingParts['trialBalance']['data']>['ledger']>;

/**
 * One account's ledger, opened in a row directly under the account's own row in the trial balance:
 * the balance brought forward, each line posted in the period with its running balance, and the
 * closing balance.
 */
function AccountLedger({ ledger, from, onClose }: { ledger: AccountLedgerData; from: string; onClose: () => void }) {
  return (
    <section className="acct-tb-ledger" aria-label={`Ledger: ${ledger.account} ${ledger.name}`}>
      <div className="acct-tb-ledger-head">
        <h4>Ledger: {ledger.account} {ledger.name}</h4>
        <button type="button" className="acct-linkbtn" onClick={onClose}>Close the ledger</button>
      </div>
      <table className="acct-table">
        <thead><tr><th>Date</th><th>Entry</th><th>Position</th><th>Cause</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
        <tbody>
          <tr className="acct-accrual">
            <td>{from}</td><td>Brought forward</td><td></td><td></td><td className="num"></td><td className="num"></td>
            <td className="num"><Fig name="Brought forward" work={{ kind: 'account', account: ledger.account, at: 'opening' }} value={ledger.opening} formula={`Every line posted to ${ledger.account} before ${from}.`} /></td>
          </tr>
          {ledger.lines.length === 0 && <tr><td colSpan={7} className="resp-note">Nothing was posted to this account in the period.</td></tr>}
          {ledger.lines.map((line, index) => (
            <tr key={index}>
              <td>{line.date}</td>
              <td>{line.description}<small className="acct-sub">{line.status}</small></td>
              <td>{line.position || '—'}</td>
              <td>{line.cause}</td>
              <td className="num">{line.debit ? <Fig name="Debit" work={{ kind: 'entry', entryId: line.entryId }} value={line.debit} formula="The line's amount when it is a debit." /> : null}</td>
              <td className="num">{line.credit ? <Fig name="Credit" work={{ kind: 'entry', entryId: line.entryId }} value={line.credit} formula="The line's amount when it is a credit." /> : null}</td>
              <td className="num"><Fig name="Running balance" work={{ kind: 'entry', entryId: line.entryId }} value={line.balance} formula="The balance before this line plus its debit less its credit." /></td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th colSpan={6}>Closing</th><th className="num"><Fig name="Closing balance" work={{ kind: 'account', account: ledger.account, at: 'closing' }} value={ledger.closing} formula="Brought forward plus every line in the period." /></th></tr></tfoot>
      </table>
      {ledger.linesLeftOut > 0 && <p className="resp-note">The first {ledger.lines.length} lines are shown; narrow the period for the rest.</p>}
    </section>
  );
}

export function RollforwardTab({ tabs, onOpen }: { tabs: TabsWith<'rollforward'>; onOpen: (positionId: string) => void }) {
  const data = tabs.rollforward.data;
  const workings = useWorkings();
  if (!data) return <p className="resp-note">The roll-forward is not available for this book yet. Run the books.</p>;
  const rows = data.positions;
  const any = (pick: (row: (typeof rows)[number]) => number) => rows.some((row) => pick(row) !== 0);
  const showBroughtIn = any((row) => row.broughtIn);
  const showOther = any((row) => row.other);
  const total = data.total;
  const cols = 13 + Number(showBroughtIn) + Number(showOther);
  return (
    <div className="acct-tab">
      <Section title={`Investment roll-forward, ${data.period.from} to ${data.period.to}`} aside={data.holds ? 'Rolls' : 'Does not roll'}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th>Position</th><th className="num">Opening fair value</th>{showBroughtIn && <th className="num">Brought in</th>}<th className="num">Purchases and PIK</th><th className="num">Proceeds</th>
                <th className="num">Realized gain</th><th className="num">Amortized</th><th className="num">Change in unrealized</th>{showOther && <th className="num">Other</th>}
                <th className="num">Closing fair value</th><th className="num">Par</th><th className="num">Interest</th><th className="num">PIK</th><th className="num">Fees</th><th className="num">Total P&amp;L</th><th className="num">Check</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={cols} className="resp-note">No position has balances in this period. Run the books.</td></tr>}
              {rows.map((row) => {
                const name = row.position || 'Not on a position';
                const open = () => row.positionId && onOpen(row.positionId);
                return (
                  <tr key={row.positionId || 'none'} className={row.positionId ? 'acct-link' : undefined} onClick={open}>
                    <td>{row.positionId ? <button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); open(); }}>{name}</button> : name}</td>
                    <td className="num"><Fig name={`Opening fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'opening', positionId: row.positionId || undefined }} value={row.opening} formula={`Cost, amortization and unrealized the day before ${data.period.from}.`} /></td>
                    {showBroughtIn && <td className="num"><Fig name={`Brought in, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'broughtIn', positionId: row.positionId || undefined }} value={row.broughtIn} formula="The opening balance taken on when accounting started." /></td>}
                    <td className="num"><Fig name={`Purchases and PIK, ${name}`} work={{ kind: 'balance', balance: 'cost', at: 'added', positionId: row.positionId || undefined }} value={row.purchases} formula="Cost paid for purchases and PIK capitalized into cost." /></td>
                    <td className="num"><Fig name={`Proceeds, ${name}`} value={-row.proceeds} rows={[wRow(workings, { kind: 'balance', balance: 'amortizedCost', at: 'relieved', positionId: row.positionId || undefined }, 'Amortized cost relieved', row.relievedAtAmortizedCost), wRow(workings, { kind: 'pnl', group: 'realized', positionId: row.positionId || undefined, negate: true }, 'Less realized gain', -row.realized), mRow('= Proceeds, out of fair value', -row.proceeds)]} formula={`Amortized cost relieved (${formatMoney(-row.relievedAtAmortizedCost)}) plus the realized gain: the cash the sales and paydowns brought in, taken out of fair value.`} /></td>
                    <td className="num"><Fig name={`Realized gain, ${name}`} work={{ kind: 'pnl', group: 'realized', positionId: row.positionId || undefined }} value={row.realized} formula="Proceeds less the amortized cost of the lots relieved." /></td>
                    <td className="num"><Fig name={`Amortized, ${name}`} work={{ kind: 'balance', balance: 'amortization', at: 'amortized', positionId: row.positionId || undefined }} value={row.amortized} formula="Discount accreted less premium amortized on the lots in the period." /></td>
                    <td className="num"><Fig name={`Change in unrealized, ${name}`} work={{ kind: 'pnl', group: 'unrealized', positionId: row.positionId || undefined }} value={row.unrealizedChange} formula="Marks less amortized cost, less the unrealized already held, plus the unrealized reversed on what was relieved." /></td>
                    {showOther && <td className="num"><Fig name={`Other, ${name}`} value={row.other} work={{ kind: 'balance', balance: 'fairValue', at: 'other', positionId: row.positionId || undefined }} formula="Lines with any other cause, such as manual journals." /></td>}
                    <td className="num"><Fig strong name={`Closing fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing', positionId: row.positionId || undefined }} value={row.closing} formula={`Cost, amortization and unrealized at ${data.period.to}.`} /></td>
                    <td className="num"><Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing', positionId: row.positionId || undefined }} value={row.parClosing} formula={`Face at ${data.period.to} from the tax lots; ${formatMoney(row.parOpening)} at the opening.`} /></td>
                    <td className="num"><Fig name={`Interest, ${name}`} work={{ kind: 'pnl', group: 'interest', positionId: row.positionId || undefined }} value={row.income.interest} formula="Interest income accrued in the period." /></td>
                    <td className="num"><Fig name={`PIK, ${name}`} work={{ kind: 'pnl', group: 'pik', positionId: row.positionId || undefined }} value={row.income.pik} formula="PIK income accrued in the period." /></td>
                    <td className="num"><Fig name={`Fees, ${name}`} work={{ kind: 'pnl', group: 'fees', positionId: row.positionId || undefined }} value={row.income.fees} formula="Fee and dividend income in the period." /></td>
                    <td className="num"><Fig strong name={`Total P&L, ${name}`} work={{ kind: 'pnl', group: 'total', positionId: row.positionId || undefined }} value={row.pnlTotal} formula="Every income and gain line of the position for the period." /></td>
                    <td className="num"><Fig name={`Check, ${name}`} value={row.check} rows={[mRow('Closing fair value', row.closing), mRow('Less opening', -row.opening), mRow('Less brought in', -row.broughtIn), mRow('Less purchases and PIK', -row.purchases), mRow('Add back proceeds', row.proceeds), mRow('Less realized gain', -row.realized), mRow('Less amortized', -row.amortized), mRow('Less change in unrealized', -row.unrealizedChange), mRow('Less other', -row.other), mRow('= Check', row.check)]} formula="Closing less opening, purchases, realized gain, amortized and change in unrealized, plus proceeds. Zero when the roll holds." /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data.positionsThatDoNotRoll.length > 0 && <p className="resp-note resp-error">These positions do not roll: {data.positionsThatDoNotRoll.join(', ')}.</p>}
      </Section>
      <Section title="The book's roll">
        <table className="acct-table acct-narrow">
          <tbody>
            <tr><td>Opening fair value</td><td className="num"><Fig name="Opening fair value, book" work={{ kind: 'balance', balance: 'fairValue', at: 'opening' }} value={total.opening} formula="Every position's opening fair value added up." /></td></tr>
            {total.broughtIn !== 0 && <tr><td>Brought in</td><td className="num"><Fig name="Brought in, book" work={{ kind: 'balance', balance: 'fairValue', at: 'broughtIn' }} value={total.broughtIn} formula="Every position's opening balance taken on in the period." /></td></tr>}
            <tr><td>Purchases and PIK</td><td className="num"><Fig name="Purchases and PIK, book" work={{ kind: 'balance', balance: 'cost', at: 'added' }} value={total.purchases} formula="Every position's purchases and PIK added up." /></td></tr>
            <tr><td>Proceeds of sales and paydowns</td><td className="num"><Fig name="Proceeds, book" value={-total.proceeds} rows={sumRows(rows.map((row) => [row.position || 'Not on a position', -row.proceeds] as [string, number]), -total.proceeds)} formula="Every position's proceeds added up, taken out of fair value." /></td></tr>
            <tr><td>Realized gain</td><td className="num"><Fig name="Realized gain, book" work={{ kind: 'pnl', group: 'realized' }} value={total.realized} formula="Every position's realized gain added up." /></td></tr>
            <tr><td>Discount accreted and premium amortized</td><td className="num"><Fig name="Amortized, book" work={{ kind: 'balance', balance: 'amortization', at: 'amortized' }} value={total.amortized} formula="Every position's amortization added up." /></td></tr>
            <tr><td>Change in unrealized</td><td className="num"><Fig name="Change in unrealized, book" work={{ kind: 'pnl', group: 'unrealized' }} value={total.unrealizedChange} formula="Every position's change in unrealized added up." /></td></tr>
            {total.other !== 0 && <tr><td>Other</td><td className="num"><Fig name="Other, book" work={{ kind: 'balance', balance: 'fairValue', at: 'other' }} value={total.other} formula="Every position's other lines added up." /></td></tr>}
          </tbody>
          <tfoot>
            <tr><th>Closing fair value</th><th className="num"><Fig name="Closing fair value, book" work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={total.closing} formula="Every position's closing fair value added up." /></th></tr>
            <tr><td>Check</td><td className="num"><Fig strong name="Check, book" value={total.check} rows={sumRows(rows.map((row) => [row.position || 'Not on a position', row.check] as [string, number]), total.check)} formula="Closing less the roll above. Zero when the roll holds." /></td></tr>
          </tfoot>
        </table>
      </Section>
    </div>
  );
}

export function TransactionsTab({ tabs, onOpen, onRollBack }: { tabs: TabsWith<'transactions'>; onOpen: (positionId: string) => void; onRollBack?: (flow: FlowSource) => void }) {
  const data = tabs.transactions.data;
  const [type, setType] = useState('');
  const workings = useWorkings();
  if (!data) return <p className="resp-note">The transaction listing is not available for this book yet. Run the books.</p>;
  const types = Object.keys(data.byType).sort();
  const rows = type ? data.transactions.filter((row) => row.type === type) : data.transactions;
  const entryRow = (row: (typeof data.transactions)[number], value: number) => {
    const working = workings ? workings.entry(row.entryId) : null;
    return mRow(`${row.date} · ${row.type}`, value, row.position || undefined, working ? () => toDerivation(working) : undefined);
  };
  const position = (id: string | null, name: string | null) => (id ? <button type="button" className="acct-linkbtn" onClick={() => onOpen(id)}>{name || id}</button> : name || '—');
  return (
    <div className="acct-tab">
      <Section title={`Transactions, ${data.period.from} to ${data.period.to}`}>
        <dl className="sup-facts">
          <dt>Cash in</dt><dd><Fig name="Cash in" value={data.totals.cashIn} rows={[...data.transactions.filter((row) => row.cash > 0).map((row) => entryRow(row, row.cash)), mRow('= Cash in', data.totals.cashIn)]} formula="Every transaction's cash received added up." /></dd>
          <dt>Cash out</dt><dd><Fig name="Cash out" value={data.totals.cashOut} rows={[...data.transactions.filter((row) => row.cash < 0).map((row) => entryRow(row, row.cash)), mRow('= Cash out', data.totals.cashOut)]} formula="Every transaction's cash paid added up." /></dd>
          <dt>Realized gain</dt><dd><Fig name="Realized gain" work={{ kind: 'pnl', group: 'realized' }} value={data.totals.realizedGain} formula="Every sale and paydown's gain added up." /></dd>
          <dt>Interest and PIK accrued</dt><dd><Fig name="Interest and PIK accrued" work={{ kind: 'balance', balance: 'interestAndPik', at: 'accrued' }} value={data.totals.interestAccrued + data.totals.pikAccrued} formula={`Interest ${formatMoney(data.totals.interestAccrued)} and PIK ${formatMoney(data.totals.pikAccrued)} from the daily accrual entries, below.`} /></dd>
          <dt>Discount accreted</dt><dd><Fig name="Discount accreted" work={{ kind: 'pnl', group: 'amortization' }} value={data.totals.amortized} formula="The daily amortization entries added up, below." /></dd>
          {data.totals.fxGain ? <><dt>FX gain (loss)</dt><dd><Fig name="FX gain (loss)" value={data.totals.fxGain} work={{ kind: 'pnl', group: 'fx' }} formula="Every transaction's FX realized plus every month-end revaluation of what positions in other currencies still hold, below." /></dd></> : null}
        </dl>
        <div className="acct-controls">
          <label className="sup-field">
            <span>Type</span>
            <select className="text-input" value={type} onChange={(event) => setType(event.target.value)}>
              <option value="">Every type ({data.transactions.length})</option>
              {types.map((item) => <option key={item} value={item}>{item} ({data.byType[item]})</option>)}
            </select>
          </label>
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Type</th><th>Position</th><th className="num">Face</th><th className="num">Cash</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Interest receivable</th><th className="num">Unrealized</th><th className="num">Realized gain</th><th className="num">P&amp;L</th><th>Status</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={12} className="resp-note">No transactions in this period.</td></tr>}
              {rows.map((row, index) => (
                <tr key={index}>
                  <td className="acct-nowrap"><FlowDate flow={row.flow} date={row.date} />{row.settles && row.settles !== row.date ? <small className="acct-sub">settles {row.settles}</small> : null}</td>
                  <td>{row.type}{row.source ? <small className="acct-sub">{row.source}</small> : null}</td>
                  <td>{position(row.positionId, row.position)}</td>
                  <td className="num">{row.face == null ? '—' : <Fig name={`Face, ${row.type} ${row.date}`} value={row.face} rows={flowRows(row.flow, true)} formula={fromFlow('The face the event moved, as its source gives it.', row.flow)} />}</td>
                  <td className="num"><Fig name={`Cash, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cash} rows={flowRows(row.flow)} formula={fromFlow("The entry's cash lines in the book currency: in positive, out negative.", row.flow)} />{row.cashLocal != null ? <small className="acct-sub"><Fig name={`Local cash, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cashLocal} formula={`The entry's cash in ${row.currency}, the currency it arose in, before translation at the day's rate.`} /> {row.currency}</small> : null}</td>
                  <td className="num"><Fig name={`Cost, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cost} formula="The entry's lines in the investment cost account." /></td>
                  <td className="num"><Fig name={`Amortization, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.amortization} formula="The entry's lines in the accumulated amortization account: relieved with face on a sale or paydown." /></td>
                  <td className="num"><Fig name={`Interest receivable, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.interestReceivable} formula="The entry's lines in the interest receivable account." /></td>
                  <td className="num"><Fig name={`Unrealized, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.unrealized} formula="The entry's lines in the unrealized appreciation account." /></td>
                  <td className="num"><Fig name={`Realized gain, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.realizedGain} formula="The entry's realized gain lines: proceeds less amortized cost relieved." /></td>
                  <td className="num"><Fig strong name={`P&L, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.pnl} formula="The entry's income and expense lines." />{row.fxGain ? <small className="acct-sub">FX <Fig name={`FX, ${row.type} ${row.date}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.fxGain} formula="The entry's FX gain and loss lines, part of its P&L: the difference between the rate its amounts were booked at and the rate they settled or were relieved at." /></small> : null}</td>
                  <td>{row.status}{row.adjustsDay ? <small className="acct-sub">for {row.adjustsDay}</small> : null}{onRollBack && row.flow ? <button type="button" className="btn btn-sm acct-rollback" onClick={() => onRollBack(row.flow!)}>Roll back</button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.transactionsLeftOut > 0 && <p className="resp-note">The first {data.transactions.length} transactions are shown; narrow the period for the rest.</p>}
      </Section>
      <Section title="Accrual and amortization by month">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Month</th><th>Position</th><th>Days</th><th className="num">Interest accrued</th><th className="num">PIK accrued</th><th className="num">Discount accreted</th><th className="num">Total</th><th>Status</th></tr></thead>
            <tbody>
              {data.accruals.length === 0 && <tr><td colSpan={8} className="resp-note">Nothing accrued or amortized in this period.</td></tr>}
              {data.accruals.map((row, index) => (
                <tr key={index} className="acct-accrual">
                  <td>{row.month}</td>
                  <td>{position(row.positionId, row.position)}</td>
                  <td className="acct-nowrap">{row.from} to {row.to}</td>
                  <td className="num"><Fig name={`Interest accrued, ${row.month}`} work={{ kind: 'lines', label: `Interest income, ${row.month}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.from, to: row.to, positionId: row.positionId || undefined }} value={row.interest} formula="The position's daily interest accrual lines for the month added up." /></td>
                  <td className="num"><Fig name={`PIK accrued, ${row.month}`} work={{ kind: 'lines', label: `PIK income, ${row.month}`, causes: ['PIK_INCOME'], pnl: true, from: row.from, to: row.to, positionId: row.positionId || undefined }} value={row.pik} formula="The position's daily PIK accrual lines for the month added up." /></td>
                  <td className="num"><Fig name={`Discount accreted, ${row.month}`} work={{ kind: 'lines', label: `Accretion, ${row.month}`, causes: ['AMORTIZATION'], pnl: true, from: row.from, to: row.to, positionId: row.positionId || undefined }} value={row.amortization} formula="The position's daily amortization lines for the month added up." /></td>
                  <td className="num"><Fig strong name={`Accrual income, ${row.month}`} work={{ kind: 'lines', label: `Accrual, ${row.month}`, causes: ['INTEREST_INCOME', 'PIK_INCOME', 'AMORTIZATION'], pnl: true, from: row.from, to: row.to, positionId: row.positionId || undefined }} value={row.interest + row.pik + row.amortization} formula="Interest, PIK and accretion for the month." />{row.fx ? <small className="acct-sub">FX revalued <Fig name={`FX revalued, ${row.month}`} work={{ kind: 'lines', label: `FX revalued, ${row.month}`, causes: ['FX_REVALUATION', 'FX_UNREALIZED_REVERSED'], pnl: true, from: row.from, to: row.to, positionId: row.positionId || undefined }} value={row.fx} formula="The month-end revaluation of what the position holds in its own currency at the new exchange rate, and its reversal on what was relieved." /></small> : null}</td>
                  <td>{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Lots relieved (${data.reliefs.length})`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Position</th><th>Method</th><th className="num">Face</th><th className="num">Amortized cost</th><th className="num">Proceeds</th><th className="num">Gain</th><th>Term</th></tr></thead>
            <tbody>
              {data.reliefs.length === 0 && <tr><td colSpan={8} className="resp-note">No lot was relieved in this period.</td></tr>}
              {data.reliefs.map((row, index) => (
                <tr key={index}>
                  <td>{row.date}</td>
                  <td>{position(row.positionId, row.position)}</td>
                  <td>{row.method}</td>
                  <td className="num"><Fig name="Face relieved" value={row.face} formula="Face the event took from the lot." rows={[tRow('Method', row.method), mRow('Face relieved', row.face, row.date)]} /></td>
                  <td className="num"><Fig name="Amortized cost relieved" value={row.amortizedCost} formula={`Cost ${formatMoney(row.cost)} plus amortization ${formatMoney(row.amortization)} relieved with the face.`} rows={sumRows([['Cost relieved', row.cost], ['Amortization relieved', row.amortization]], row.amortizedCost, '= Amortized cost relieved')} /></td>
                  <td className="num"><Fig name="Proceeds" value={row.proceeds} formula="The lot's share of the cash, by face." rows={[mRow('Face relieved', row.face), mRow("= The lot's share of the cash", row.proceeds)]} /></td>
                  <td className="num"><Fig strong name="Gain" value={row.gain} formula="Proceeds less the amortized cost relieved, in the lot's currency." rows={diffRows('Proceeds', row.proceeds, 'amortized cost relieved', row.amortizedCost)} />{row.fxGain ? <small className="acct-sub">FX <Fig name="Realized FX" value={row.fxGain} formula="The exchange gain or loss on what was relieved, in the book currency." rows={[mRow('Realized FX', row.fxGain, row.date)]} /></small> : null}</td>
                  <td>{row.term ? `${row.term}, ${row.holdingDays} days` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

export function TaxLotsTab({ tabs, onLot }: { tabs: TabsWith<'lots'>; onLot: (positionId: string, lotId: string) => void }) {
  const data = tabs.lots.data;
  const workings = useWorkings();
  if (!data) return <p className="resp-note">The tax lots are not read yet.</p>;
  const lots = data.lots;
  const lotsOf = (positionId: string) => lots.filter((lot) => lot.positionId === positionId);
  const lotSum = (positionId: string, pick: (lot: (typeof lots)[number]) => number, total: number) => sumRows(lotsOf(positionId).map((lot) => [lot.label, pick(lot)] as [string, number]), total);
  const positions = data.positions;
  const posSum = (pick: (row: (typeof positions)[number]) => number, total: number | null) => sumRows(positions.map((row) => [row.position, pick(row)] as [string, number]), total);
  return (
    <div className="acct-tab">
      <Section title={`Relief and amortization in force at ${data.asOf}`}>
        <MethodsInForce methods={data.methods} />
      </Section>
      <Section title="By position">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Position</th><th className="num">Open lots</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortized</th><th className="num">Amortized cost</th><th className="num">Proceeds</th><th className="num">Realized gain</th></tr></thead>
            <tbody>
              {data.positions.length === 0 && <tr><td colSpan={8} className="resp-note">No lots yet. Run the books.</td></tr>}
              {data.currencies.length > 1 && <tr><td colSpan={8} className="resp-note">Positions are held in {data.currencies.join(', ')}: each position&apos;s figures are in its own currency, so face, cost and gain are not totalled.</td></tr>}
              {data.positions.map((row) => (
                <tr key={row.positionId}>
                  <td>{row.position}{row.currency && data.currencies.length > 1 ? <small className="acct-sub"><Text name="Currency" value={row.currency} formula="The currency the position's lots are held in: its face, cost and gain here are in it." /></small> : null}</td>
                  <td className="num"><Text name="Open lots" value={`${row.openLots} of ${row.lots}`} formula="Lots with face still held, of every lot the position has had." rows={lotsOf(row.positionId).map((lot) => tRow(lot.label, lot.open ? 'Open' : 'Closed', `Traded ${lot.opened}`))} /></td>
                  <td className="num"><Fig name={`Face, ${row.position}`} value={row.face} rows={lotSum(row.positionId, (lot) => lot.face, row.face)} formula="The position's open lots' face added up." /></td>
                  <td className="num"><Fig name={`Cost, ${row.position}`} value={row.cost} rows={lotSum(row.positionId, (lot) => lot.cost, row.cost)} formula="The position's open lots' cost added up." /></td>
                  <td className="num"><Fig name={`Amortized, ${row.position}`} value={row.amortized} rows={lotSum(row.positionId, (lot) => lot.amortized, row.amortized)} formula="The position's lots' amortization still held added up." /></td>
                  <td className="num"><Fig strong name={`Amortized cost, ${row.position}`} value={row.amortizedCost} formula="Cost plus amortized." rows={sumRows([['Cost', row.cost], ['Amortized', row.amortized]], row.amortizedCost, '= Amortized cost')} /></td>
                  <td className="num"><Fig name={`Proceeds, ${row.position}`} value={row.proceeds} rows={sumRows(data.reliefs.filter((relief) => relief.positionId === row.positionId).map((relief) => [`${relief.date} · ${relief.method}`, relief.proceeds] as [string, number]), row.proceeds, '= Proceeds since the lots opened')} formula="Every relief's proceeds added up, since the lots opened." /></td>
                  <td className="num"><Fig name={`Realized gain, ${row.position}`} value={row.realizedGain} rows={lotSum(row.positionId, (lot) => lot.realizedGain, row.realizedGain)} formula="Every relief's gain added up, since the lots opened." /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>Total</th>
                <th className="num"><Fig name="Face, book" value={data.totals.face} rows={posSum((row) => row.face, data.totals.face)} formula="Every position's face added up." /></th>
                <th className="num"><Fig name="Cost, book" value={data.totals.cost} rows={posSum((row) => row.cost, data.totals.cost)} formula="Every position's cost added up." /></th>
                <th className="num"><Fig name="Amortized, book" work={{ kind: 'balance', balance: 'amortization', at: 'amortized' }} value={data.totals.amortized} formula="Every position's amortization added up." /></th>
                <th className="num"><Fig name="Amortized cost, book" value={data.totals.amortizedCost} rows={posSum((row) => row.amortizedCost, data.totals.amortizedCost)} formula="Every position's amortized cost added up." /></th>
                <th></th>
                <th className="num"><Fig name="Realized gain, book" work={{ kind: 'pnl', group: 'realized' }} value={data.totals.realizedGain} formula="Every position's realized gain added up." /></th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
      <Section title={`Lots (${data.openLots} open, ${data.longTerm} long-term)`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Position</th><th>Lot</th><th className="num">Held</th><th>Term</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortized</th><th className="num">Amortized cost</th><th className="num">Yield</th><th>Maturity</th><th className="num">Realized gain</th></tr></thead>
            <tbody>
              {data.lots.length === 0 && <tr><td colSpan={11} className="resp-note">No lots yet.</td></tr>}
              {data.lots.map((lot) => (
                <tr key={`${lot.positionId}:${lot.lot}`} className={`acct-link${lot.open ? '' : ' acct-closed'}`} onClick={() => onLot(lot.positionId, lot.lot)}>
                  <td>{lot.position}</td>
                  <td><button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onLot(lot.positionId, lot.lot); }}>{lot.label}</button>{lot.open ? null : <small className="acct-sub">Closed</small>}</td>
                  <td className="num"><Text name="Days held" value={`${lot.holdingDays} days`} formula={`Days from ${lot.opened} to ${data.asOf}.`} rows={[tRow('Trade date', lot.opened), tRow('End day', data.asOf), tRow('= Days held', lot.holdingDays)]} /></td>
                  <td><Text name="Term" value={lot.term} formula="Long-term once held more than 365 days." rows={[tRow('Days held', lot.holdingDays), tRow('Long-term after', '365 days'), tRow('= Term', lot.term)]} /></td>
                  <td className="num"><Fig name="Face" value={lot.face} formula={`Original face ${formatMoney(lot.originalFace)}, less face relieved, plus PIK.`} rows={[mRow('Original face', lot.originalFace), mRow('Relieved, PIK and other', lot.face - lot.originalFace), mRow('= Face', lot.face)]} /></td>
                  <td className="num"><Fig name="Cost" value={lot.cost} formula={`Original cost ${formatMoney(lot.originalCost)}, less cost relieved, plus PIK.`} rows={[mRow('Original cost', lot.originalCost), mRow('Relieved, PIK and fees', lot.cost - lot.originalCost), mRow('= Cost', lot.cost)]} /></td>
                  <td className="num"><Fig name="Amortized" value={lot.amortized} formula="Discount accreted (premium amortized) and still held." rows={[tRow('Method', lot.amortizationMethod), tRow('Yield', lot.yieldPct == null ? '—' : `${lot.yieldPct.toFixed(4)}%`), mRow('= Held at the end day', lot.amortized)]} /></td>
                  <td className="num"><Fig strong name="Amortized cost" value={lot.amortizedCost} formula="Cost plus amortized." rows={sumRows([['Cost', lot.cost], ['Amortized', lot.amortized]], lot.amortizedCost, '= Amortized cost')} /></td>
                  <td className="num">{lot.yieldPct == null ? '—' : <Text name="Yield" value={`${lot.yieldPct.toFixed(4)}%`} formula={`${lot.amortizationMethod}: the yield that takes amortized cost to face at maturity.`} rows={[tRow('Method', lot.amortizationMethod), mRow('Amortized cost', lot.amortizedCost), mRow('Face', lot.face), tRow('Maturity', lot.maturity)]} />}</td>
                  <td>{lot.maturity || '—'}</td>
                  <td className="num"><Fig name="Realized gain" value={lot.realizedGain} formula="Every relief from the lot's gain added up." rows={sumRows(data.reliefs.filter((relief) => relief.positionId === lot.positionId && relief.lot === lot.lot).map((relief) => [relief.date, relief.gain] as [string, number]), lot.realizedGain, '= Realized gain')} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.lotsLeftOut > 0 && <p className="resp-note">The first {data.lots.length} lots are shown.</p>}
      </Section>
      <Section title={`Relieved in the period (${data.reliefsInPeriod})`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Position</th><th>Method</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Proceeds</th><th className="num">Gain</th><th>Term</th></tr></thead>
            <tbody>
              {data.reliefs.length === 0 && <tr><td colSpan={9} className="resp-note">No lot was relieved in this period.</td></tr>}
              {data.reliefs.map((row, index) => (
                <tr key={index} className="acct-link" onClick={() => onLot(row.positionId, row.lot)}>
                  <td>{row.date}</td><td>{row.position}</td><td>{row.method}</td>
                  <td className="num"><Fig name="Face relieved" value={row.face} formula="Face the event took from the lot." rows={[tRow('Method', row.method), mRow('Face relieved', row.face, row.date)]} /></td>
                  <td className="num"><Fig name="Cost relieved" value={row.cost} formula="The lot's cost in proportion with the face." rows={[mRow('Face relieved', row.face), mRow('= Cost relieved', row.cost, "The lot's cost × face relieved ÷ face held")]} /></td>
                  <td className="num"><Fig name="Amortization relieved" value={row.amortization} formula="The lot's amortization in proportion with the face." rows={[mRow('Face relieved', row.face), mRow('= Amortization relieved', row.amortization, "The lot's amortization × face relieved ÷ face held")]} /></td>
                  <td className="num"><Fig name="Proceeds" value={row.proceeds} formula="The lot's share of the cash, by face." rows={[mRow('Face relieved', row.face), mRow("= The lot's share of the cash", row.proceeds)]} /></td>
                  <td className="num"><Fig strong name="Gain" value={row.gain} formula="Proceeds less cost and amortization relieved." rows={[mRow('Proceeds', row.proceeds), mRow('Less cost relieved', -row.cost), mRow('Less amortization relieved', -row.amortization), mRow('= Gain', row.gain)]} /></td>
                  <td>{row.term ? `${row.term}, ${row.holdingDays} days` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

const pctOf = (rate: number | null | undefined) => (rate == null ? null : Number(rate) * 100);

/** What the book owes on the credit facilities it borrows on: balances, rate, interest and fees, the tie and each stretch. */
export function BorrowingsTab({ tabs }: { tabs: AccountingParts }) {
  const data = tabs.borrowings.data;
  if (!data) return <p className="resp-note">Borrowings are not available for this book yet. Run the books.</p>;
  if (data.facilities.length === 0) {
    return <p className="resp-note">No borrowings in the period.</p>;
  }
  const t = data.totals;
  const segments = data.segments;
  const facilities = data.facilities;
  const segs = (facilityId: string) => segments.filter((row) => row.facilityId === facilityId);
  const facSum = (pick: (row: (typeof facilities)[number]) => number | null, total: number | null | undefined) => sumRows(facilities.map((row) => [row.facility || row.facilityId, pick(row) ?? 0] as [string, number]), total ?? null);
  const period = `${data.period.from} to ${data.period.to}`;
  return (
    <div className="acct-tab">
      <Section title={`What is owed and the tie to the trial balance, ${period}`}>
        <div className="acct-col">
          <div className="acct-col-title">Each facility</div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th>Facility</th><th className="num">Opening</th><th className="num">Drawn</th><th className="num">Repaid</th><th className="num">Closing</th>
                <th className="num">Commitment</th><th className="num">Undrawn</th><th className="num">Charged on</th><th className="num">Rate</th><th>Terms</th>
              </tr>
            </thead>
            <tbody>
              {data.facilities.map((row) => {
                const name = row.facility || row.facilityId;
                return (
                  <tr key={row.facilityId}>
                    <td>{name}</td>
                    <td className="num"><Fig name={`Opening borrowings, ${name}`} value={row.opening} rows={row.openedWith ? [mRow('Opening on file', row.openedWith.amount, `${row.openedWith.date} · ${row.openedWith.basis || 'Opening'}`)] : [mRow('Owed the day before the period', row.opening)]} formula={row.openedWith && row.openedWith.date >= data.period.from ? `Drawn when the books start, ${row.openedWith.date}: ${row.openedWith.basis || 'the opening on file'}.` : `Owed on the facility the day before ${data.period.from}.`} /></td>
                    <td className="num"><Fig name={`Drawn, ${name}`} value={row.drawn} rows={segs(row.facilityId).map((seg) => mRow(`From ${seg.startsOn}`, Number(seg.drawn), 'Owed through the stretch'))} formula="Settled draws on the facility in the period (Facility movements of kind Draw)." /></td>
                    <td className="num"><Fig name={`Repaid, ${name}`} value={row.repaid} rows={[mRow('Opening', row.opening), mRow('Plus drawn', row.drawn), mRow('Less closing', -row.closing), mRow('= Repaid', row.repaid)]} formula="Settled repayments of principal on the facility in the period." /></td>
                    <td className="num"><Fig strong name={`Closing borrowings, ${name}`} value={row.closing} rows={[mRow('Opening', row.opening), mRow('Plus drawn', row.drawn), mRow('Less repaid', -row.repaid), mRow('= Closing', row.closing)]} formula={`Opening plus drawn less repaid: owed at ${data.period.to}.`} /></td>
                    <td className="num"><Fig name={`Commitment, ${name}`} value={row.commitment} rows={segs(row.facilityId).map((seg) => mRow(`From ${seg.startsOn}`, seg.commitment == null ? null : Number(seg.commitment), seg.termLabel || undefined))} formula="The facility's commitment on file, as of the last stretch in the period." /></td>
                    <td className="num"><Fig name={`Undrawn, ${name}`} value={row.undrawn} formula="Commitment less drawn, at the end of the last stretch: what the unused fee is charged on." rows={diffRows('Commitment', row.commitment, 'drawn', row.closing)} /></td>
                    <td className="num"><Fig name={`Charged on, ${name}`} value={row.chargedOn} rows={[mRow('Drawn', row.closing), mRow('Commitment', row.commitment), mRow('= Charged on, the larger of drawn and the minimum use', row.chargedOn)]} formula="What interest is charged on: drawn, or the minimum use times the commitment once the ramp ends, whichever is more." /></td>
                    <td className="num"><Pct name={`Rate, ${name}`} value={pctOf(row.rate?.allIn)} rows={row.rate ? [tRow('Index', row.rate.index || 'Fixed'), pRow('Index rate', pctOf(row.rate.indexRate)), pRow('Spread', pctOf(row.rate.spread)), pRow('= All-in rate', pctOf(row.rate.allIn)), tRow('Day count', row.rate.dayCount), tRow('Terms', row.rate.terms)] : undefined} formula={row.rate ? `${row.rate.index || 'Fixed'}${row.rate.indexRate != null ? ` at ${(Number(row.rate.indexRate) * 100).toFixed(4)}%` : ''} plus a spread of ${row.rate.spread != null ? `${(Number(row.rate.spread) * 10000).toFixed(0)} bps` : 'none'}, ${row.rate.dayCount}.` : 'No rate: the facility has no contract or pricing on file.'} /></td>
                    <td><Text name={`Terms, ${name}`} value={row.rate?.terms || null} rows={segs(row.facilityId).map((seg) => tRow(`From ${seg.startsOn}`, seg.termLabel || '—'))} formula="Where the rate came from: the facility's own contract, or its pricing on file." /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <th className="num"><Fig name="Opening borrowings, book" value={t.opening} rows={facSum((row) => row.opening, t.opening)} formula="Every facility's opening added up." /></th>
                <th className="num"><Fig name="Drawn, book" value={t.drawn} rows={facSum((row) => row.drawn, t.drawn)} formula="Every facility's draws added up." /></th>
                <th className="num"><Fig name="Repaid, book" value={t.repaid} rows={facSum((row) => row.repaid, t.repaid)} formula="Every facility's repayments added up." /></th>
                <th className="num"><Fig strong name="Closing borrowings, book" work={{ kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }} value={t.closing} formula="Every facility's closing added up." /></th>
                <th colSpan={5} />
              </tr>
            </tfoot>
          </table>
        </div>
        </div>
        <div className="acct-col">
          <div className="acct-col-title">Tied to the trial balance<span className="acct-aside">{data.tie.every((row) => Math.round(row.difference * 100) === 0) && data.facilitiesThatDoNotTie.length === 0 ? 'Ties' : 'Does not tie'}</span></div>
        <table className="acct-table acct-narrow">
          <thead><tr><th>Balance</th><th>Account</th><th className="num">Facilities</th><th className="num">Trial balance</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {data.tie.map((row) => (
              <tr key={row.account}>
                <td>{row.balance}</td><td><Text name={`${row.balance}, account`} value={row.account} work={{ kind: 'account', account: row.account, at: 'closing' }} formula="The account the balance is kept in, from the account map for this book and basis." /></td>
                <td className="num"><Fig name={`${row.balance}, facilities`} value={row.facilities} rows={facSum((item) => (row.balance.toLowerCase().includes('payable') ? item.payable : item.closing), row.facilities)} formula="Every facility's closing balance added up." /></td>
                <td className="num"><Fig name={`${row.balance}, trial balance`} work={{ kind: 'account', account: row.account, at: 'closing', negate: true }} value={row.trialBalance} formula={`Account ${row.account}'s closing balance, shown as owed.`} /></td>
                <td className="num"><Fig strong name={`${row.balance}, difference`} value={row.difference} rows={diffRows('Trial balance', row.trialBalance, 'the facilities', row.facilities)} formula="Trial balance less the facilities. A manual journal to the account makes up any difference." /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.facilitiesThatDoNotTie.length > 0 && <p className="resp-note resp-error">These facilities do not tie on their own: {data.facilitiesThatDoNotTie.join(', ')}.</p>}
        </div>
      </Section>
      <Section title="Interest, fees and the sweep">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th>Facility</th><th className="num">Interest accrued</th><th className="num">Unused fee accrued</th><th className="num">Interest paid</th><th className="num">Fees paid</th>
                <th className="num">Payable</th><th className="num">Expense</th><th className="num">Collected</th><th className="num">Sweep repaid</th><th className="num">Sweep due</th>
              </tr>
            </thead>
            <tbody>
              {data.facilities.map((row) => {
                const name = row.facility || row.facilityId;
                const sweep = row.sweep;
                return (
                  <tr key={row.facilityId}>
                    <td>{name}</td>
                    <td className="num"><Fig name={`Interest accrued, ${name}`} value={row.interest} rows={sumRows(segs(row.facilityId).map((seg) => [`${seg.startsOn}, ${seg.days} days`, Number(seg.interest)] as [string, number]), row.interest, '= Interest accrued')} formula="Each stretch's charged-on amount times its all-in rate and year fraction, added up over the period." /></td>
                    <td className="num"><Fig name={`Unused fee accrued, ${name}`} value={row.fees} rows={sumRows(segs(row.facilityId).map((seg) => [`${seg.startsOn}, ${seg.days} days`, Number(seg.fee)] as [string, number]), row.fees, '= Unused fee accrued')} formula="Each stretch's undrawn times its unused fee rate and year fraction, added up over the period." /></td>
                    <td className="num"><Fig name={`Interest paid, ${name}`} value={row.interestPaid} rows={[mRow('Payable at the opening', row.payableOpening), mRow('Plus interest accrued', row.interest), mRow('Plus fees accrued', row.fees), mRow('Less fees paid', -row.feesPaid), mRow('Less payable at the end', -row.payable), mRow('= Interest paid', row.interestPaid)]} formula="Settled interest payments on the facility in the period." /></td>
                    <td className="num"><Fig name={`Fees paid, ${name}`} value={row.feesPaid} rows={[mRow('Fees accrued', row.fees), mRow('= Fees paid', row.feesPaid)]} formula="Settled fee payments on the facility in the period." /></td>
                    <td className="num"><Fig name={`Payable, ${name}`} value={row.payable} rows={[mRow('Payable at the opening', row.payableOpening), mRow('Plus interest accrued', row.interest), mRow('Plus fees accrued', row.fees), mRow('Less interest paid', -row.interestPaid), mRow('Less fees paid', -row.feesPaid), mRow('= Payable', row.payable)]} formula={`Interest and fees accrued and not yet paid at ${data.period.to}; ${row.payableOpening.toFixed(2)} at the opening.`} /></td>
                    <td className="num"><Fig strong name={`Expense, ${name}`} work={{ kind: 'pnl', group: 'borrowing', positionId: row.facilityId, negate: true }} value={row.expense} formula="Interest expense and unused fees in the period's P&L for this facility." /></td>
                    <td className="num">{sweep ? <Fig name={`Collected, ${name}`} value={sweep.collected} rows={[tRow('Since', sweep.from), tRow('Pool', sweep.pool), mRow('= Principal collected', sweep.collected)]} formula={`Principal collected since ${sweep.from} on ${sweep.pool.toLowerCase()}.`} /> : <Text name={`Collected, ${name}`} value="Reinvesting" formula="The facility is still in its reinvestment period: principal collected may be reinvested." />}</td>
                    <td className="num">{sweep ? <Fig name={`Sweep repaid, ${name}`} value={sweep.repaid} rows={[tRow('Since', sweep.from), mRow('= Repaid on the facility', sweep.repaid)]} formula={`Repaid on the facility since ${sweep.from}.`} /> : null}</td>
                    <td className="num">{sweep ? <Fig strong name={`Sweep due, ${name}`} value={sweep.due} rows={diffRows('Collected', sweep.collected, 'repaid', sweep.repaid)} formula="Collected less repaid: principal the waterfall still owes the lender." /> : null}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <th className="num"><Fig name="Interest accrued, book" value={t.interest} rows={facSum((row) => row.interest, t.interest)} formula="Every facility's interest accrued added up." /></th>
                <th className="num"><Fig name="Unused fee accrued, book" value={t.fees} rows={facSum((row) => row.fees, t.fees)} formula="Every facility's unused fee accrued added up." /></th>
                <th className="num" colSpan={2}><Fig name="Paid, book" value={t.paid} rows={facSum((row) => row.interestPaid + row.feesPaid, t.paid)} formula="Every facility's interest and fees paid added up." /></th>
                <th className="num"><Fig name="Payable, book" value={t.payable} rows={facSum((row) => row.payable, t.payable)} formula="Every facility's payable added up." /></th>
                <th className="num"><Fig strong name="Expense, book" work={{ kind: 'pnl', group: 'borrowing', negate: true }} value={t.expense} formula="Every facility's expense added up: the book's cost of borrowing in the period." /></th>
                <th colSpan={2} />
                <th className="num"><Fig name="Sweep due, book" value={t.sweepDue} rows={facSum((row) => row.sweep?.due ?? 0, t.sweepDue)} formula="Every facility's sweep due added up." /></th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
      <Section title="Stretches">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr><th>Facility</th><th>From</th><th>To</th><th className="num">Days</th><th className="num">Drawn</th><th className="num">Charged on</th><th className="num">Rate</th><th className="num">Interest</th><th className="num">Undrawn</th><th className="num">Fee rate</th><th className="num">Fee</th><th>Note</th></tr>
            </thead>
            <tbody>
              {data.segments.length === 0 && <tr><td colSpan={12} className="resp-note">No stretch in the period. Run the books.</td></tr>}
              {data.segments.map((row) => {
                const name = `${row.facility || row.facilityId}, ${row.startsOn}`;
                return (
                  <tr key={`${row.facilityId}:${row.startsOn}`}>
                    <td>{row.facility || row.facilityId}</td><td>{row.startsOn}</td><td>{row.endsOn}</td>
                    <td className="num"><Text name={`Days, ${name}`} value={row.days} rows={[tRow('Starts', row.startsOn), tRow('Ends, not counted', row.endsOn), tRow('= Days', row.days)]} formula="Days from the start up to, not including, the end." /></td>
                    <td className="num"><Fig name={`Drawn, ${name}`} value={row.drawn} formula="Owed on the facility through the stretch." rows={[mRow('Owed through the stretch', Number(row.drawn), `${row.startsOn} to ${row.endsOn}`)]} /></td>
                    <td className="num"><Fig name={`Charged on, ${name}`} value={row.charged} rows={[mRow('Drawn', Number(row.drawn)), mRow('Commitment', row.commitment == null ? null : Number(row.commitment)), mRow('= Charged on', Number(row.charged), 'The larger of drawn and the minimum use')]} formula="Drawn, or the minimum use once the ramp ends, whichever is more." /></td>
                    <td className="num"><Pct name={`Rate, ${name}`} value={pctOf(row.allInRate)} rows={[tRow('Index', row.index || 'Fixed'), pRow('Index rate', pctOf(row.indexRate)), pRow('Spread', pctOf(row.spread)), pRow('= All-in rate', pctOf(row.allInRate)), tRow('Terms', row.termLabel)]} formula={`${row.index || 'Fixed'} plus the spread: ${row.termLabel || 'the facility terms'}.`} /></td>
                    <td className="num"><Fig name={`Interest, ${name}`} rows={[{ label: 'Charged on', value: formatMoney(row.charged) }, { label: 'All-in rate', sub: row.index ? `${row.index} ${pctOf(row.indexRate)?.toFixed(4) ?? '?'}% + spread ${pctOf(row.spread)?.toFixed(4) ?? '?'}%` : row.termLabel || undefined, value: row.allInRate == null ? 'No rate' : `${pctOf(row.allInRate)!.toFixed(4)}%` }, { label: 'Day-count fraction', sub: `${row.days} days, ${row.dayCount}`, value: Number(row.yearFraction).toFixed(8) }, { label: '= Interest', value: formatMoney(row.interest) }]} value={row.interest} formula={`Charged on times the rate times ${Number(row.yearFraction).toFixed(6)} (${row.dayCount}).`} /></td>
                    <td className="num"><Fig name={`Undrawn, ${name}`} value={row.undrawn} formula="Commitment less drawn." rows={diffRows('Commitment', row.commitment == null ? null : Number(row.commitment), 'drawn', Number(row.drawn))} /></td>
                    <td className="num"><Pct name={`Fee rate, ${name}`} value={pctOf(row.feeRate)} rows={[tRow('Terms', row.termLabel), pRow('Unused fee rate', pctOf(row.feeRate))]} formula="The unused fee rate, stepped down when use is above the step." /></td>
                    <td className="num"><Fig name={`Fee, ${name}`} rows={[{ label: 'Undrawn', value: formatMoney(row.undrawn) }, { label: 'Unused fee rate', value: row.feeRate == null ? 'None on file' : `${pctOf(row.feeRate)!.toFixed(4)}%` }, { label: 'Day-count fraction', sub: `${row.days} days, ${row.dayCount}`, value: Number(row.yearFraction).toFixed(8) }, { label: '= Fee', value: formatMoney(row.fee) }]} value={row.fee} formula="Undrawn times the fee rate times the year fraction." /></td>
                    <td><Text name={`Note, ${name}`} value={row.note} rows={[tRow('Note', row.note)]} formula="What the engine noted on the stretch." /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data.segmentsLeftOut > 0 && <p className="resp-note">{data.segmentsLeftOut} more stretches are left out. Narrow the period to see them.</p>}
      </Section>
    </div>
  );
}

export function PnlTab({ tabs }: { tabs: TabsWith<'pnl'> }) {
  const data = tabs.pnl.data;
  if (!data) return <p className="resp-note">The daily P&amp;L is not read yet.</p>;
  const causes = Object.keys(data.byCause);
  return (
    <div className="acct-tab">
      {data.days.length === 0 ? (
        <p className="resp-note">No P&amp;L from {data.period.from} to {data.period.to}.</p>
      ) : (
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr><th>Day</th>{causes.map((cause) => <th key={cause} className="num">{cause}</th>)}<th className="num">Own P&amp;L</th><th>Prior-day adjustments</th><th className="num">Reported</th></tr>
            </thead>
            <tbody>
              {data.days.map((day) => (
                <tr key={day.date}>
                  <td>{day.date}</td>
                  {causes.map((cause) => <td key={cause} className="num"><Fig name={`${cause}, ${day.date}`} work={{ kind: 'lines', label: `${cause}, ${day.date}`, pnlLabel: cause, from: day.date, to: day.date, byEntry: true }} value={day.byCause[cause] ?? 0} formula={`Every income and gain line with cause ${cause} posted for ${day.date}.`} /></td>)}
                  <td className="num"><Fig name={`Own P&L, ${day.date}`} work={{ kind: 'lines', label: `P&L, ${day.date}`, pnl: true, from: day.date, to: day.date, byEntry: true }} value={day.ownPnl} formula="The day's causes added up: what this day earned, before adjustments to locked days." /></td>
                  <td>{day.priorDayAdjustments.length ? day.priorDayAdjustments.map((item) => <span key={item.bookedOn} className="acct-adjust"><Fig name={`Adjustment for ${day.date} booked ${item.bookedOn}`} value={item.amount} formula={`P&L for ${day.date} booked on ${item.bookedOn}, after ${day.date} was locked: a prior-day adjustment counts on the day it adjusts.`} /> booked {item.bookedOn}</span>) : '—'}</td>
                  <td className="num"><Fig strong name={`Reported, ${day.date}`} work={{ kind: 'lines', label: `P&L, ${day.date}`, pnl: true, from: day.date, to: day.date, byEntry: true }} value={day.reported} formula="Own P&L plus the adjustments for this day booked after it was locked." /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th>Total</th>{causes.map((cause) => <th key={cause} className="num"><Fig name={`${cause}, period`} work={{ kind: 'lines', label: cause, pnlLabel: cause }} value={data.byCause[cause]} formula={`Every day's ${cause} in the period added up.`} /></th>)}<th></th><th></th><th className="num"><Fig name="Reported, period" work={{ kind: 'lines', label: 'P&L', pnl: true }} value={data.total} formula="Every day's reported P&L in the period added up." /></th></tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

export function JournalTab({ tabs }: { tabs: TabsWith<'journal'> }) {
  const data = tabs.journal.data;
  if (!data) return <p className="resp-note">The journal is not read yet.</p>;
  return (
    <div className="acct-tab">
      <p className="resp-note">{data.entryCount} entries from {data.period.from} to {data.period.to}: {data.posted} posted, {data.computed} computed.{data.entriesLeftOut ? ` The first ${data.entryCount - data.entriesLeftOut} are shown; narrow the period for the rest.` : ''}</p>
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Day</th><th>Entry</th><th>Account</th><th>Position</th><th>Cause</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>
            {data.entries.length === 0 && <tr><td colSpan={7} className="resp-note">No entries in this period.</td></tr>}
            {data.entries.flatMap((entry, index) => entry.lines.map((line, lineIndex) => (
              <tr key={`${index}:${lineIndex}`} className={lineIndex === 0 ? 'acct-entry-start' : undefined}>
                <td>{lineIndex === 0 ? <FlowDate flow={entry.flow} date={entry.date} /> : ''}</td>
                <td>{lineIndex === 0 ? <>{entry.description}<small className="acct-sub">{entry.status} · {entry.kind}{entry.adjustsDay ? ` for ${entry.adjustsDay}` : ''}</small></> : ''}</td>
                <td>{line.account} {line.accountName}</td>
                <td>{line.position || '—'}</td>
                <td>{line.cause}</td>
                <td className="num">{line.amount > 0 ? <Fig name={`Debit to ${line.account}`} work={{ kind: 'entry', entryId: entry.entryId }} value={line.amount} formula={`The journal line's amount, a debit to ${line.account} ${line.accountName}${entry.kind.startsWith('Daily accrual, all') ? ', summed over the positions accruing that day' : ''}.`} /> : ''}</td>
                <td className="num">{line.amount < 0 ? <Fig name={`Credit to ${line.account}`} work={{ kind: 'entry', entryId: entry.entryId }} value={-line.amount} formula={`The journal line's amount, a credit to ${line.account} ${line.accountName}${entry.kind.startsWith('Daily accrual, all') ? ', summed over the positions accruing that day' : ''}.`} /> : ''}</td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
