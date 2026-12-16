'use client';

import { useState, type ReactNode } from 'react';
import { Bound, Derived, type Derivation, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import type { ScopedKey } from '@tapestrai/graphql/src/lib/accounting/working';
import { bRow, deriveWith, diffRows, mRow, pRow, ratioRows, sumRows, toDerivation, tRow, usePositionSource, useWorkings, WorkingProvider, wRow } from './working';
import { formatMoney, runAccounting, saveInterestContract, setAccountingPolicy, today, type AccountingParts, type FacilityTabs, type LotTabs, type PositionParts, type PositionTabs } from '@/lib/accounting';
import { LOT_TAB_INFO, LOT_TAB_KEYS, type LotTabKey } from '@tapestrai/graphql/src/lib/accounting/lot-tabs';
import { renameForRate } from '@tapestrai/graphql/src/lib/accounting/facility-stories';
import type { AccountingFacilityView, AccountingPositionView } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { ADJUSTMENT_ONLY_FIELDS, CONTRACT_FIELDS, NOT_ON_ADJUSTMENT_FIELDS, POSITION_LEDGER_PARTS, POSITION_TAB_INFO, POSITION_TAB_KEYS, positionParts, type PositionTabKey } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { PositionOverviewTab } from './OverviewViews';
import { JournalTab, PnlTab, TrialBalanceTab } from './LedgerViews';
import { ScheduleTab, type TriedPrepayment } from './ScheduleViews';
import type { FlowSource } from '@tapestrai/graphql/src/lib/accounting/lineage';
import { MOVE_LABELS, type BalanceKey, type MoveColumn } from '@tapestrai/graphql/src/lib/accounting/rollforward';

/**
 * The Accounting page built from the position up (docs/INVESTMENT_ACCOUNTING.md, "Built from the
 * position up"): a book's Positions tab, one position's P&L build, accrual terms, activity and lots,
 * and a facility's accruals, terms and assets and liabilities across the books that hold it. What each
 * tab says is built in packages/graphql/src/lib/accounting/position-tabs.ts and tabs.ts.
 */

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="acct-section">
      <h4>{title}{aside ? <span className="acct-aside">{aside}</span> : null}</h4>
      {children}
    </section>
  );
}

/** What keeps a story from tying, each with the tab that shows it in full. */
export function IssueList<K extends string>({ issues, title, labels, onTab }: { issues: ReadonlyArray<{ key: string; tab: K; title: string; detail: string }>; title: string; labels: Record<K, { label: string }>; onTab?: (key: K) => void }) {
  if (!issues.length) return null;
  return (
    <div className="acct-issues" role="status">
      <strong className="acct-issues-title">{title}</strong>
      <ul>
        {issues.map((issue) => (
          <li key={issue.key}>
            <strong><Text name={issue.title} value={issue.title} formula={issue.detail} rows={[tRow('Why it matters', issue.detail), tRow('Shown in full on', labels[issue.tab].label)]} /></strong> {issue.detail}
            {onTab ? <> <button type="button" className="acct-linkbtn" onClick={() => onTab(issue.tab)}>{labels[issue.tab].label}</button></> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One column of a headed section that sets two or three side by side: a small title, not a section of its own. */
export function Col({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="acct-col">
      <div className="acct-col-title">{title}{aside ? <span className="acct-aside">{aside}</span> : null}</div>
      {children}
    </div>
  );
}

/** A labelled figure in a two-column list. */
export function Line({ label, children, tone }: { label: ReactNode; children: ReactNode; tone?: 'warn' | 'strong' }) {
  return (
    <div className={`acct-line${tone ? ` is-${tone}` : ''}`}>
      <span>{label}</span>
      <span className="acct-line-value">{children}</span>
    </div>
  );
}

/** A ledger figure: right-click says how it is worked out. */
export function Fig({ name, value, formula, rows, strong, work }: { name: string; value: number | null | undefined; formula: string; rows?: Derivation['rows']; strong?: boolean; work?: ScopedKey }) {
  const workings = useWorkings();
  const text = formatMoney(value);
  const body = <span className={value != null && value < 0 ? 'acct-neg' : undefined}>{text}</span>;
  return <Derived name={name} how={() => deriveWith(workings, work, name, value ?? null, text, formula, rows)}>{strong ? <strong>{body}</strong> : body}</Derived>;
}

/**
 * An entry's day. When the entry came from a cash flow on that day, right-click opens the cash flow
 * date's sources; a day it was booked on instead (a prior-day adjustment, a settle date) stays as shown.
 */
export function FlowDate({ flow, date }: { flow?: FlowSource | null; date: string }) {
  if (!flow || flow.date !== date) return <>{date}</>;
  return <Bound bind={attrBind(flow.id, 'CASH_FLOW', 'CASHFLOW_DATE', 'Cash Flow Date', flow.label)} value={date}>{date}</Bound>;
}

/** The cash flow an entry came from, as rows of a figure's working, each opening that value's sources. */
export function flowRows(flow: FlowSource | null | undefined, face = false): DerivationRow[] | undefined {
  if (!flow) return undefined;
  const rows: DerivationRow[] = [{
    label: 'Cash flow amount', sub: flow.label || undefined, value: formatMoney(flow.amount),
    bind: attrBind(flow.id, 'CASH_FLOW', 'AMOUNT', 'Amount', flow.label),
  }];
  if (face) rows.push({
    label: 'Face on the cash flow', sub: flow.face == null ? 'blank: the amount is the face' : undefined, value: flow.face == null ? 'Not on file' : formatMoney(flow.face),
    bind: attrBind(flow.id, 'CASH_FLOW', 'CASHFLOW_FACE_AMOUNT', 'Face Amount', flow.label),
  });
  return rows;
}

/** A formula with the cash flow it came from named. */
export const fromFlow = (formula: string, flow?: FlowSource | null) => (flow ? `${formula} It came from the cash flow ${flow.label || flow.id} of ${flow.date}.` : formula);

/** A value on file for a position: right-click opens its sources. */
export function OnFile({ positionId, positionName, code, name, value }: { positionId: string; positionName: string; code: string; name: string; value: number | null }) {
  if (value == null) return <span className="acct-muted">Not on file</span>;
  return <Bound bind={attrBind(positionId, 'POSITION', code, name, positionName)} value={String(value)}>{formatMoney(value)}</Bound>;
}

export function Pct({ name, value, formula, rows, work }: { name: string; value: number | null; formula: string; rows?: Derivation['rows']; work?: ScopedKey }) {
  const workings = useWorkings();
  const text = value == null ? '—' : `${value.toFixed(2)}%`;
  return <Derived name={name} how={() => deriveWith(workings, work, name, text, text, formula, rows)}>{text}</Derived>;
}

export function Text({ name, value, formula, rows, work }: { name: string; value: string | number | null | undefined; formula: string; rows?: Derivation['rows']; work?: ScopedKey }) {
  const workings = useWorkings();
  const text = value == null || value === '' ? '—' : String(value);
  return <Derived name={name} how={() => deriveWith(workings, work, name, text, text, formula, rows)}>{text}</Derived>;
}

export function Tabs<K extends string>({ keys, labels, tab, onTab }: { keys: readonly K[]; labels: Record<K, { label: string }>; tab: K; onTab: (key: K) => void }) {
  return (
    <div className="da-tabs" role="tablist">
      {keys.map((key) => (
        <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
          {labels[key].label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The book's Positions tab: every position's balances and P&L, its share, and the tie to the trial balance.

export function PositionsTab({ tabs, onOpen }: { tabs: AccountingParts; onOpen: (positionId: string) => void }) {
  const data = tabs.positions.data;
  const workings = useWorkings();
  if (!data) return <p className="resp-note">The position roll-forward is not available for this book yet. Run the books.</p>;
  // Other, and FX gain (loss), show only when a position has some.
  const groups = data.pnlGroups.filter((group) => !['other', 'fx', 'borrowing'].includes(group.key) || data.positions.some((row) => row.pnl[group.key]));
  const widest = Math.max(1, ...data.positions.map((row) => Math.abs(row.total)));
  return (
    <div className="acct-tab">
      <Section title={`Positions and their P&L, ${data.period.from} to ${data.period.to}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th>Position</th><th className="num">Par</th><th className="num">Amortized cost</th><th className="num">Interest receivable</th><th className="num">Fair value</th>
                {groups.map((group) => <th key={group.key} className="num">{group.label}</th>)}
                <th className="num">Total P&amp;L</th><th>Share of P&amp;L</th><th>Ties</th>
              </tr>
            </thead>
            <tbody>
              {data.positions.length === 0 && <tr><td colSpan={8 + groups.length} className="resp-note">No position has balances or P&amp;L in this period. Run the books.</td></tr>}
              {data.positions.map((row) => {
                const name = row.position || 'Not on a position';
                const open = () => row.positionId && onOpen(row.positionId);
                return (
                  <tr key={row.positionId || 'none'} className={row.positionId ? 'acct-link' : undefined} onClick={open}>
                    <td>{row.positionId ? <button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); open(); }}>{name}</button> : name}</td>
                    <td className="num"><Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing', positionId: row.positionId || undefined }} value={row.par} formula="Face at the end day: face brought in, bought and capitalized, less face sold and repaid, from the tax lots." /></td>
                    <td className="num"><Fig name={`Amortized cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing', positionId: row.positionId || undefined }} value={row.amortizedCost} formula="The position's lines in the investment cost and accumulated amortization accounts up to the end day: cost plus the discount accreted, less the premium amortized." /></td>
                    <td className="num"><Fig name={`Interest receivable, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing', positionId: row.positionId || undefined }} value={row.interestReceivable} formula="Interest accrued day by day on each lot's face, less interest received, up to the end day." /></td>
                    <td className="num"><Fig name={`Fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing', positionId: row.positionId || undefined }} value={row.fairValue} formula="Amortized cost plus unrealized appreciation at the end day." /></td>
                    {groups.map((group) => <td key={group.key} className="num"><Fig name={`${group.label}, ${name}`} work={{ kind: 'pnl', group: group.key, positionId: row.positionId || undefined }} value={row.pnl[group.key] || 0} formula={`The position's ${group.label.toLowerCase()} lines from ${data.period.from} to ${data.period.to}.`} /></td>)}
                    <td className="num"><Fig strong name={`Total P&L, ${name}`} work={{ kind: 'pnl', group: 'total', positionId: row.positionId || undefined }} value={row.total} formula="The position's income and expense lines for the period, added up." /></td>
                    <td>
                      <span className="acct-share">
                        <span className={`acct-share-bar${row.total < 0 ? ' is-loss' : ''}`} style={{ width: `${Math.max(2, Math.round((Math.abs(row.total) / widest) * 80))}px` }} aria-hidden />
                        <Pct name={`Share of P&L, ${name}`} value={row.sharePct} formula="The position's total P&L over the book's total P&L for the period." rows={ratioRows(`P&L, ${name}`, row.total, 'Book P&L', data.totals.total, wRow(workings, { kind: 'pnl', group: 'total', positionId: row.positionId || undefined }, `P&L, ${name}`, row.total), wRow(workings, { kind: 'pnl', group: 'total' }, 'Book P&L', data.totals.total))} />
                      </span>
                    </td>
                    <td>{row.ties ? 'Yes' : <strong className="acct-neg">No</strong>}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <th className="num"><Fig name="Par, all positions" work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={data.totals.par} formula="Every position's par added up." /></th>
                <th className="num"><Fig name="Amortized cost, all positions" work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing' }} value={data.totals.amortizedCost} formula="Every position's amortized cost added up." /></th>
                <th className="num"><Fig name="Interest receivable, all positions" work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing' }} value={data.totals.interestReceivable} formula="Every position's interest receivable added up." /></th>
                <th className="num"><Fig name="Fair value, all positions" work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={data.totals.fairValue} formula="Every position's fair value added up." /></th>
                {groups.map((group) => <th key={group.key} className="num"><Fig name={`${group.label}, all positions`} work={{ kind: 'pnl', group: group.key }} value={data.totals.pnl[group.key] || 0} formula={`Every position's ${group.label.toLowerCase()} added up.`} /></th>)}
                <th className="num"><Fig name="Total P&L, all positions" work={{ kind: 'pnl', group: 'total' }} value={data.totals.total} formula="Every position's total P&L added up." /></th>
                <th></th><th></th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
      <Section title="Positions tie to the books">
        <table className="acct-table">
          <thead><tr><th>Balance</th><th>Account</th><th className="num">Positions</th><th className="num">Trial balance</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {data.tie.map((row) => (
              <tr key={row.account}>
                <td>{row.balance}</td><td><Text name={`${row.balance} account`} value={row.account} formula="The account this balance is kept in: the account map sends its role here on this basis." work={{ kind: 'account', account: row.account, at: 'closing' }} /></td>
                <td className="num"><Fig name={`${row.balance}, positions`} work={{ kind: 'balance', balance: row.key, at: 'closing' }} value={row.positions} formula="The positions' closing balances added up." /></td>
                <td className="num"><Fig name={`${row.balance}, trial balance`} work={{ kind: 'account', account: row.account, at: 'closing' }} value={row.trialBalance} formula={`Account ${row.account} on the trial balance at the end day.`} /></td>
                <td className="num"><Fig strong name={`${row.balance}, difference`} value={row.difference} formula="Trial balance less the positions. Zero when the positions build the book." rows={diffRows('Trial balance', row.trialBalance, 'the positions', row.positions, wRow(workings, { kind: 'account', account: row.account, at: 'closing' }, 'Trial balance', row.trialBalance))} /></td>
              </tr>
            ))}
            <tr>
              <td>P&amp;L</td><td>Income and expense</td>
              <td className="num"><Fig name="P&L, positions" work={{ kind: 'pnl', group: 'total' }} value={data.pnlTie.positions} formula="The positions' total P&L added up." /></td>
              <td className="num"><Fig name="P&L, daily P&L" work={{ kind: 'lines', label: 'P&L', pnl: true }} value={data.pnlTie.dailyPnl} formula="The Daily P&L tab's total for the period." /></td>
              <td className="num"><Fig strong name="P&L, difference" value={data.pnlTie.difference} rows={[mRow('Daily P&L', data.pnlTie.dailyPnl), mRow('Less the positions', -data.pnlTie.positions), mRow('Less the cost of borrowing', -data.pnlTie.borrowings), mRow('= Difference', data.pnlTie.difference)]} formula={`Daily P&L less the positions${data.pnlTie.borrowings ? ` and the cost of borrowing (${formatMoney(data.pnlTie.borrowings)}, on the Borrowings tab)` : ''}. Lines with no position make up any difference.`} /></td>
            </tr>
          </tbody>
        </table>
        {data.positionsThatDoNotTie.length > 0 && <p className="resp-note resp-error">These positions do not tie on their own: {data.positionsThatDoNotTie.join(', ')}.</p>}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One position.

/**
 * A position in a book, told in the facility's arc: Overview (with what changes the numbers), Accruals
 * (the terms it accrues on and any commitment), Schedule (the principal to come), Balances (the roll-forward build), Activity, P&L and
 * Ledger (Trial balance, Journal, Tax lots). The page receives the published tabs; the parts are read
 * back out of them for the views that draw each figure set.
 */
export function PositionPanel({ view, tabs: published, tab, onTab, part, onPart, onFacility, onLot, account, onAccount, tried, onTry }: { tried: TriedPrepayment | null; onTry: (next: TriedPrepayment | null) => void; view: AccountingPositionView; tabs: PositionTabs; tab: PositionTabKey; onTab: (key: PositionTabKey) => void; part: string | null; onPart: (part: string) => void; onFacility: (securityId: string) => void; onLot: (lotId: string) => void; account: string | null; onAccount: (code: string | null) => void }) {
  const tabs = positionParts(published);
  const issues = published.overview.data?.issues || [];
  const ledgerKeys = Object.keys(POSITION_LEDGER_PARTS) as Array<keyof typeof POSITION_LEDGER_PARTS>;
  const ledgerPart = (ledgerKeys as string[]).includes(part || '') ? (part as keyof typeof POSITION_LEDGER_PARTS) : 'trialBalance';
  const ledgerLabels = Object.fromEntries(ledgerKeys.map((key) => [key, { label: POSITION_LEDGER_PARTS[key] }])) as Record<keyof typeof POSITION_LEDGER_PARTS, { label: string }>;
  const source = usePositionSource(view);
  return (
    <WorkingProvider source={source}>
      <Tabs keys={POSITION_TAB_KEYS} labels={POSITION_TAB_INFO} tab={tab} onTab={onTab} />
      <div className="acct-position-tab" hidden={tab !== 'overview'}>
        {issues.length > 0 && <IssueList issues={issues} labels={POSITION_TAB_INFO} title={`${issues.length} ${issues.length === 1 ? 'thing changes' : 'things change'} the numbers`} onTab={onTab} />}
        <PositionOverviewTab tabs={tabs} onTab={onTab} onFacility={onFacility} securityId={view.security?.id || null} />
      </div>
      <div className="acct-position-tab" hidden={tab !== 'accruals'}>
        {tabs.terms.data ? <TermsTab view={view} tabs={tabs} onFacility={onFacility} /> : <p className="resp-note">Loading the terms…</p>}
        {tabs.commitment.data ? <CommitmentTab view={view} tabs={tabs} onFacility={onFacility} /> : null}
      </div>
      <div className="acct-position-tab" hidden={tab !== 'schedule'}>{published.schedule.data ? <ScheduleTab data={published.schedule.data} tried={tried} onTry={onTry} /> : <p className="resp-note">Loading the schedule…</p>}</div>
      <div className="acct-position-tab" hidden={tab !== 'balances'}>{tabs.build.data ? <BuildTab view={view} tabs={tabs} /> : <p className="resp-note">The roll-forward is not available yet. Run the books.</p>}</div>
      <div className="acct-position-tab" hidden={tab !== 'activity'}><ActivityTab view={view} tabs={tabs} /></div>
      <div className="acct-position-tab" hidden={tab !== 'pnl'}><PnlTab tabs={tabs} /></div>
      <div className="acct-position-tab" hidden={tab !== 'ledger'}>
        <Tabs keys={ledgerKeys} labels={ledgerLabels} tab={ledgerPart} onTab={onPart} />
        <div hidden={ledgerPart !== 'trialBalance'}><TrialBalanceTab tabs={tabs} account={account} onAccount={onAccount} /></div>
        <div hidden={ledgerPart !== 'journal'}><JournalTab tabs={tabs} /></div>
        <div hidden={ledgerPart !== 'lots'}><PositionLotsTab tabs={tabs} onLot={onLot} /></div>
      </div>
    </WorkingProvider>
  );
}

const COLUMN_FORMULAS: Record<MoveColumn, string> = {
  broughtIn: 'The opening balance taken on when accounting started.',
  added: 'Purchases, and PIK capitalized into cost and par; an up-front fee taken into cost shows here as a negative.',
  relieved: 'Sales and paydowns: cost, amortization and par relieved from the lots, and the unrealized on them reversed; deferred fee income released into cost when the loan funds.',
  amortized: 'Discount accreted (premium amortized) day by day on each lot, at its yield or straight line, towards face at maturity.',
  accrued: 'Interest and PIK accrued day by day on each lot face.',
  received: 'Interest received in cash, and PIK capitalized, settling the receivable; an up-front fee received before the loan funds.',
  revalued: 'The change in unrealized from marks: fair value less cost less the unrealized already held; for a position in another currency, the month-end revaluation at the new exchange rate.',
  other: 'Lines with any other cause, such as manual entries.',
};

function BuildTab({ view, tabs }: { view: AccountingPositionView; tabs: PositionParts }) {
  const data = tabs.build.data!;
  const columns = (Object.keys(MOVE_LABELS) as MoveColumn[]).filter((column) => data.balances.some((row) => row[column]));
  const name = view.position.name;
  const onFileName: Record<string, string> = { FUNDED_PAR_AMOUNT: 'Funded Par Amount', ACCRUED_CASH_INTEREST_AMOUNT: 'Accrued Cash Interest Amount', MARKET_VALUE: 'Market Value' };
  const onFileKey: Record<string, BalanceKey> = { FUNDED_PAR_AMOUNT: 'par', ACCRUED_CASH_INTEREST_AMOUNT: 'interestReceivable', MARKET_VALUE: 'fairValue' };
  const workings = useWorkings();
  return (
    <div className="acct-tab">
      <Section title={`Roll-forward, ${data.period.from} to ${data.period.to}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Balance</th><th className="num">Opening</th>{columns.map((column) => <th key={column} className="num">{MOVE_LABELS[column]}</th>)}<th className="num">Closing</th></tr></thead>
            <tbody>
              {data.balances.map((row) => {
                const account = data.accounts[row.key as BalanceKey];
                const where = row.key === 'par' ? 'the tax lots\' face' : row.key === 'fairValue' ? 'amortized cost plus unrealized' : `account ${account || '(none mapped)'}`;
                return (
                  <tr key={row.key} className={row.key === 'fairValue' ? 'acct-entry-start' : undefined}>
                    <td>{row.balance}{account && row.key !== 'fairValue' ? <small className="acct-sub"><Text name={`${row.balance} account`} value={account} formula="The account this balance is kept in: the account map sends its role here on this basis." work={{ kind: 'account', account, at: 'closing' }} /></small> : null}</td>
                    <td className="num"><Fig name={`${row.balance} opening, ${name}`} work={{ kind: 'balance', balance: row.key as BalanceKey, at: 'opening' }} value={row.opening} formula={`The position's balance in ${where} the day before ${data.period.from}.`} /></td>
                    {columns.map((column) => <td key={column} className="num"><Fig name={`${row.balance}, ${MOVE_LABELS[column]}, ${name}`} work={{ kind: 'balance', balance: row.key as BalanceKey, at: column }} value={row[column]} formula={COLUMN_FORMULAS[column]} /></td>)}
                    <td className="num"><Fig strong name={`${row.balance} closing, ${name}`} work={{ kind: 'balance', balance: row.key as BalanceKey, at: 'closing' }} value={row.closing} formula={`Opening plus every movement: the position's balance in ${where} at ${data.period.to}.`} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="P&L by cause" aside={data.ties ? 'Ties' : 'Does not tie'}>
        <table className="acct-table acct-narrow">
          <tbody>
            {data.pnl.filter((row) => row.amount || !['other', 'fx', 'borrowing'].includes(row.key)).map((row) => (
              <tr key={row.key}><td>{row.label}</td><td className="num"><Fig name={`${row.label}, ${name}`} work={{ kind: 'pnl', group: row.key }} value={row.amount} formula={`The position's ${row.label.toLowerCase()} lines for the period.`} /></td></tr>
            ))}
          </tbody>
          <tfoot>
            <tr><th>Total P&amp;L</th><th className="num"><Fig name={`Total P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.pnlTotal} formula="Every income and expense line of the position for the period." /></th></tr>
            <tr><td>Net cash in (out)</td><td className="num"><Fig name={`Net cash, ${name}`} work={{ kind: 'role', role: 'CASH', at: 'movement' }} value={data.netCash} formula="The position's cash lines for the period: interest and proceeds in, purchases out." /></td></tr>
            <tr>
              <td>Check: P&amp;L less (change held + net cash)</td>
              <td className="num"><Fig strong name={`Check, ${name}`} value={data.untied} formula="Total P&L less the change in cost, unrealized and receivables (not counting what was brought in) less net cash. Zero when the build ties." rows={[wRow(workings, { kind: 'pnl', group: 'total' }, 'Total P&L', data.pnlTotal), mRow('Less the change held', -(data.pnlTotal - data.netCash - data.untied), 'Cost, unrealized and receivables, not counting what was brought in'), wRow(workings, { kind: 'role', role: 'CASH', at: 'movement', negate: true }, 'Less net cash', -data.netCash), mRow('= Check', data.untied)]} /></td>
            </tr>
          </tfoot>
        </table>
      </Section>
      <Section title="Against what is on file">
        <table className="acct-table">
          <thead><tr><th>Balance</th><th className="num">Ours</th><th className="num">On file</th><th className="num">Difference</th></tr></thead>
          <tbody>
            {data.onFile.map((row) => (
              <tr key={row.attribute}>
                <td>{row.balance}</td>
                <td className="num"><Fig name={`${row.balance}, ours`} work={onFileKey[row.attribute] ? { kind: 'balance', balance: onFileKey[row.attribute], at: 'closing' } : undefined} value={row.ours} formula={`Our closing ${row.balance.toLowerCase()} at ${data.period.to}.`} /></td>
                <td className="num"><OnFile positionId={view.position.id} positionName={name} code={row.attribute} name={onFileName[row.attribute] || row.attribute} value={row.onFile} /></td>
                <td className="num">{row.difference == null ? '—' : <Fig strong name={`${row.balance}, difference`} value={row.difference} formula="Ours less on file." rows={diffRows('Ours', row.ours, 'on file', row.onFile, onFileKey[row.attribute] ? wRow(workings, { kind: 'balance', balance: onFileKey[row.attribute], at: 'closing' }, 'Ours', row.ours) : undefined, bRow('Less on file', formatMoney(row.onFile == null ? null : -row.onFile), view.position.id, 'POSITION', row.attribute, onFileName[row.attribute] || row.attribute, name))} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </div>
  );
}

function TermsTab({ view, tabs, onFacility }: { view: AccountingPositionView; tabs: PositionParts; onFacility: (securityId: string) => void }) {
  const data = tabs.terms.data!;
  const current = data.current;
  const latest = data.terms[data.terms.length - 1] || null;
  const onContract = (row: { contractId: string | null; term: string }, code: string, attr: string, value: string): DerivationRow[] => row.contractId ? [bRow(attr, value, row.contractId, 'INTEREST_CONTRACT', code, attr, row.term, `On ${row.term}`)] : [tRow(attr, value, 'No contract: from the position or security terms')];
  const pctOf = (value: number | null) => (value == null ? '—' : `${value.toFixed(4)}%`);
  const termRows = (row: (typeof data.terms)[number]): DerivationRow[] => [
    ...(row.indexFrom === 'FIXING' ? onContract(row, 'CONTRACT_BASE_RATE_FIXING', 'Base Rate Fixing', pctOf(row.indexRate)) : [tRow(`Index${row.index ? ` · ${row.index}` : ''}`, pctOf(row.indexRate), row.indexFrom === 'CURVE' ? 'From the forward curve' : 'Nothing on file')]),
    ...(row.floor != null ? onContract(row, 'CONTRACT_FLOOR_RATE', 'Floor', pctOf(row.floor)) : []),
    ...(row.spread != null ? onContract(row, 'CONTRACT_SPREAD_BPS', 'Spread', pctOf(row.spread)) : []),
    pRow('= All-in rate', row.allInRate, row.floor != null && row.indexRate != null && row.indexRate < row.floor ? 'The floor, plus spread' : 'Index plus spread, or the fixed rate'),
    ...(row.pikRate ? onContract(row, 'CONTRACT_PIK_RATE', 'PIK Rate', pctOf(row.pikRate)) : []),
    ...onContract(row, 'CONTRACT_DAY_COUNT', 'Day Count', row.dayCount),
  ];
  return (
    <div className="acct-tab">
      <Section title={`In force at ${view.to}`} aside={view.security ? <button type="button" className="acct-linkbtn" onClick={() => onFacility(view.security!.id)}>Manage on the facility</button> : undefined}>
        {!current ? (
          <p className="resp-note">Nothing accrues in this period: the position held no face.</p>
        ) : (
          <dl className="sup-facts">
            <dt>Rate</dt><dd><strong><Text name="Rate in force" value={current.rate} formula="Index fixing plus spread (floored), or the fixed rate, from the terms below." rows={latest ? termRows(latest) : undefined} /></strong></dd>
            <dt>Accruing</dt><dd>{current.accruing ? 'Yes' : <strong className="acct-neg">No: {current.note}</strong>}</dd>
            <dt>Day count</dt><dd><Text name="Day count" value={current.dayCount} formula="The day count of the terms in force." rows={latest ? onContract(latest, 'CONTRACT_DAY_COUNT', 'Day Count', current.dayCount) : undefined} /></dd>
            <dt>Terms</dt><dd><Text name="Terms" value={current.term} formula="The contract or term the rate comes from." rows={data.terms.map((row) => tRow(row.term, row.rate, `${row.from} to ${row.to}`))} /></dd>
            <dt>From</dt><dd>{current.source || 'No terms on file'}</dd>
            <dt>Facility</dt><dd>{data.facility || 'Not linked to a security'}</dd>
            <dt>Coupon on file</dt><dd>{data.coupon ? <Bound bind={attrBind(view.position.id, 'POSITION', 'POSITION_COUPON', 'Position Coupon', view.position.name)} value={String(data.coupon)}>{String(data.coupon)}</Bound> : 'None'}</dd>
          </dl>
        )}
        {data.accruingNothing > 0 && <p className="resp-note resp-error">For {data.accruingNothing} days in this period nothing accrued. Set a fixing or a contract on the facility.</p>}
      </Section>
      <Section title="Terms over the period">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Terms</th><th>From</th><th>Through</th><th className="num">Days</th><th>Rate</th><th className="num">Index</th><th className="num">Spread</th><th className="num">Floor</th><th className="num">All-in</th><th className="num">PIK</th><th>Day count</th><th>Source</th></tr></thead>
            <tbody>
              {data.terms.length === 0 && <tr><td colSpan={12} className="resp-note">No terms in this period.</td></tr>}
              {data.terms.map((row, index) => {
                const pct = (value: number | null) => (value == null ? '—' : `${value.toFixed(4)}%`);
                return (
                  <tr key={index}>
                    <td>{row.term}{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                    <td>{row.from}</td><td>{row.to}</td>
                    <td className="num"><Text name="Days" value={row.days} formula="Days from the From day up to the To day, inside the period." rows={[tRow('From', row.from), tRow('To', row.to), tRow('= Days', row.days)]} /></td>
                    <td><Text name="Rate" value={row.rate} formula="Index plus spread, floored, or the fixed rate." rows={termRows(row)} /></td>
                    <td className="num"><Text name="Index fixing" value={pct(row.indexRate)} formula={`The index rate: from ${row.indexFrom === 'FIXING' ? 'the fixing on the contract' : row.indexFrom === 'CURVE' ? 'the forward curve' : 'nothing on file'}.`} rows={termRows(row).slice(0, 1)} /></td>
                    <td className="num"><Text name="Spread" value={pct(row.spread)} formula="The margin over the index, from the terms." rows={onContract(row, 'CONTRACT_SPREAD_BPS', 'Spread', pct(row.spread))} /></td>
                    <td className="num"><Text name="Floor" value={pct(row.floor)} formula="The lowest index (or all-in rate) the terms allow." rows={onContract(row, 'CONTRACT_FLOOR_RATE', 'Floor', pct(row.floor))} /></td>
                    <td className="num"><Text name="All-in rate" value={pct(row.allInRate)} formula="Index (at least the floor) plus spread, or the fixed rate." rows={termRows(row)} /></td>
                    <td className="num"><Text name="PIK rate" value={pct(row.pikRate)} formula="The rate paid in kind, from the terms." rows={onContract(row, 'CONTRACT_PIK_RATE', 'PIK Rate', pct(row.pikRate))} /></td>
                    <td><Text name="Day count" value={row.dayCount} formula="The day count of these terms." rows={onContract(row, 'CONTRACT_DAY_COUNT', 'Day Count', row.dayCount)} /></td>
                    <td><Text name="Source" value={row.source || '—'} formula="Where these terms come from." rows={row.contractId ? [tRow('Contract', row.term)] : undefined} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

function CommitmentTab({ view, tabs, onFacility }: { view: AccountingPositionView; tabs: PositionParts; onFacility: (securityId: string) => void }) {
  const data = tabs.commitment.data!;
  const end = data.atEnd;
  const pct = (value: number | null) => (value == null ? 'None on file' : `${value.toFixed(4)}%`);
  const workings = useWorkings();
  const drawnRow = (value: number | null | undefined) => wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Drawn: the lots\' face', value);
  const onFileRow = bRow('Unfunded commitment on file', formatMoney(data.undrawnOnFile), view.position.id, 'POSITION', 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', view.position.name);
  const feeRows = (row: { undrawn: number; feeRatePct: number | null; dayCount: string | null; days: number; fee: number; term?: string | null }) => [mRow('Undrawn', row.undrawn), tRow('Unfunded rate', pct(row.feeRatePct), row.term ? `On ${row.term}` : undefined), tRow('Day count', row.dayCount || 'Actual/360'), tRow('Days', row.days), mRow('= Fee', row.fee, 'Undrawn × rate × day-count fraction, from the daily entries')];
  return (
    <div className="acct-tab">
      <Section title={`Commitment at ${data.period.to}`} aside={view.security ? <button type="button" className="acct-linkbtn" onClick={() => onFacility(view.security!.id)}>Set the unfunded rate on the facility</button> : undefined}>
        {!data.kept ? (
          <>
            <p className="resp-note">Nothing undrawn on this position in the books: the commitment is the face drawn.</p>
            <dl className="sup-facts">
              <dt>Unfunded commitment on file</dt><dd><OnFile positionId={view.position.id} positionName={view.position.name} code="UNFUNDED_COMMITMENT_AMOUNT" name="Unfunded commitment" value={data.undrawnOnFile} /></dd>
            </dl>
          </>
        ) : (
          <dl className="sup-facts">
            <dt>Commitment</dt><dd><Fig name="Commitment" value={end?.commitment} rows={end ? sumRows([drawnRow(end.drawn), ['Undrawn', end.undrawn]], end.commitment, '= Commitment') : undefined} formula="The face drawn plus the undrawn: the unfunded commitment on file at the opening plus the face held, moved by draws, repayments (a term loan's), sales, PIK and commitment changes." /></dd>
            <dt>Drawn</dt><dd><Fig name="Drawn" value={end?.drawn} work={{ kind: 'balance', balance: 'par', at: 'closing' }} formula="The face of the position's lots: what the borrower has drawn and not repaid, with PIK added." /></dd>
            <dt>Undrawn</dt><dd><strong><Fig name="Undrawn" value={end?.undrawn} formula="The commitment less the face drawn." rows={end ? diffRows('Commitment', end.commitment, 'drawn', end.drawn) : undefined} /></strong></dd>
            <dt>Undrawn on file</dt><dd><OnFile positionId={view.position.id} positionName={view.position.name} code="UNFUNDED_COMMITMENT_AMOUNT" name="Unfunded commitment" value={data.undrawnOnFile} /></dd>
            <dt>Difference</dt><dd>{data.difference == null ? 'Nothing on file to compare' : <Fig name="Undrawn difference" value={data.difference} rows={end ? diffRows('Undrawn in the books', end.undrawn, 'on file', data.undrawnOnFile, undefined, onFileRow) : undefined} formula="The books' undrawn less the unfunded commitment on file. Not zero means a draw, repayment or commitment change is missing on one side." />}</dd>
            <dt>Revolving</dt><dd><Text name="Revolving" value={data.revolving ? 'Yes: repayments can be drawn again' : 'No: repayments reduce the commitment'} formula="From the security's Is Revolver on file." rows={view.security ? [bRow('Is Revolver', data.revolving ? 'Yes' : 'No', view.security.id, 'SECURITY', 'IS_REVOLVER', 'Is Revolver', view.security.name ?? '')] : undefined} /></dd>
            <dt>Unfunded rate</dt><dd><Text name="Unfunded rate" value={pct(end?.feeRatePct ?? null)} work={{ kind: 'fees' }} formula={`The Unfunded rate of the contract in force${end?.term ? ` (${end.term})` : ''}, a year on the undrawn; day count ${end?.dayCount || 'Actual/360'}.`} /></dd>
            <dt>Fee accrued in the period</dt><dd><Fig name="Unfunded fee accrued" work={{ kind: 'fees' }} value={data.feeAccrued} formula="Every stretch below added up: undrawn x the unfunded rate x the day-count fraction, summed from the daily accrual entries." /></dd>
            <dt>Fee receivable</dt><dd>{data.feeReceivable == null ? 'Not kept on this basis' : <Fig name="Fee receivable" work={{ kind: 'balance', balance: 'feeReceivable', at: 'closing' }} value={data.feeReceivable} formula="Unfunded fee accrued less commitment fees received, from the fee receivable account." />}</dd>
          </dl>
        )}
        {end?.note ? <p className="resp-note resp-error">{end.note}</p> : null}
      </Section>
      <Section title="Undrawn over the period">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>From</th><th>Through</th><th className="num">Days</th><th className="num">Commitment</th><th className="num">Drawn</th><th className="num">Undrawn</th><th className="num">Unfunded rate</th><th>Day count</th><th className="num">Fee</th><th>Contract</th></tr></thead>
            <tbody>
              {data.stretches.length === 0 && <tr><td colSpan={10} className="resp-note">Nothing undrawn in this period.</td></tr>}
              {data.stretches.map((row, index) => (
                <tr key={index}>
                  <td>{row.from}</td><td>{row.through}</td>
                  <td className="num"><Text name="Days" value={row.days} formula="Days from the From day through the Through day, inside the period." rows={[tRow('From', row.from), tRow('Through', row.through), tRow('= Days', row.days)]} /></td>
                  <td className="num"><Fig name={`Commitment from ${row.from}`} value={row.commitment} formula="The face drawn plus the undrawn over these days." rows={sumRows([['Drawn', row.drawn], ['Undrawn', row.undrawn]], row.commitment, '= Commitment')} /></td>
                  <td className="num"><Fig name={`Drawn from ${row.from}`} value={row.drawn} formula="The lots' face over these days." rows={[mRow("The lots' face", row.drawn, `Held from ${row.from} through ${row.through}`), mRow('Less undrawn', -row.undrawn), mRow('Commitment', row.commitment)]} /></td>
                  <td className="num"><Fig name={`Undrawn from ${row.from}`} value={row.undrawn} formula="The commitment less the face drawn." rows={diffRows('Commitment', row.commitment, 'drawn', row.drawn)} /></td>
                  <td className="num"><Text name="Unfunded rate" value={pct(row.feeRatePct)} formula="The Unfunded rate of the contract in force for these days." rows={[tRow('Contract', row.term || 'None'), tRow('Unfunded rate', pct(row.feeRatePct))]} /></td>
                  <td>{row.dayCount}</td>
                  <td className="num"><Fig name={`Unfunded fee ${row.from} to ${row.through}`} value={row.fee} formula={`${formatMoney(row.undrawn)} undrawn x ${pct(row.feeRatePct)} x the ${row.dayCount} fraction for ${row.days} days, summed from the daily accrual entries.`} rows={feeRows(row)} /></td>
                  <td>{row.term || '—'}{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

function ActivityTab({ view, tabs }: { view: AccountingPositionView; tabs: PositionParts }) {
  const data = tabs.activity.data!;
  const name = view.position.name;
  // Columns for a position in another currency: its cash in that currency, and the FX each entry realized.
  const local = data.rows.some((row) => row.type === 'entry' && row.cashLocal != null);
  const fx = local || data.rows.some((row) => row.type === 'entry' && row.fx !== 0);
  const extra = (local ? 1 : 0) + (fx ? 1 : 0);
  const workings = useWorkings();
  const before = (index: number): number => (index === 0 ? data.openingReceivable ?? 0 : (data.rows[index - 1] as { receivableAfter: number | null }).receivableAfter ?? 0);
  const afterRows = (index: number, moved: number, what: string) => [mRow('Receivable before this row', before(index)), mRow(what, moved), mRow('= Receivable after', before(index) + moved)];
  const blanks = (before: boolean) => (before ? (local ? <td className="num"></td> : null) : fx ? <td className="num"></td> : null);
  return (
    <div className="acct-tab">
      <Section title={`Accrual, amortization and cash, ${data.period.from} to ${data.period.to}`}>
        <dl className="sup-facts">
          <dt>Interest receivable, opening</dt><dd><Fig name="Opening receivable" work={{ kind: 'balance', balance: 'interestReceivable', at: 'opening' }} value={data.openingReceivable} formula="The position's interest receivable the day before the period." /></dd>
          <dt>Accrued</dt><dd><Fig name="Accrued" work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={data.accrued} formula="Every accrual stretch below added up: face x all-in rate x day-count fraction." /></dd>
          <dt>PIK accrued</dt><dd><Fig name="PIK accrued" work={{ kind: 'balance', balance: 'pikReceivable', at: 'accrued' }} value={data.pikAccrued} formula="Face x PIK rate x day-count fraction, every stretch added up." /></dd>
          <dt>Discount accreted</dt><dd><Fig name="Amortized" work={{ kind: 'pnl', group: 'amortization' }} value={data.amortized} formula="Every amortization stretch below added up: the change in the lots' amortized cost towards face (a premium amortizing is negative)." /></dd>
          <dt>Interest receivable, closing</dt><dd><strong><Fig name="Closing receivable" work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing' }} value={data.closingReceivable} formula="Opening plus accrued less interest received." /></strong></dd>
          {fx && <><dt>FX gain (loss) realized</dt><dd><Fig name="FX realized" value={data.fxGain} work={{ kind: 'lines', label: 'FX realized', causes: ['FX_REALIZED'], pnl: true, byEntry: true }} formula="Every entry's FX below added up: the exchange gain or loss realized as amounts in the position's currency settled or were relieved, in the book currency. The month-end revaluation of what is still held is on Balances." /></dd></>}
        </dl>
        {data.rowsLeftOut ? <p className="resp-note">The first {data.rows.length} rows are shown; narrow the period for the rest.</p> : null}
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>What</th><th className="num">Face</th><th>Rate or yield</th><th className="num">Accrued</th><th className="num">Amortized</th><th className="num">Cash</th>{local && <th className="num">Local cash</th>}<th className="num">Cost</th><th className="num">P&amp;L</th>{fx && <th className="num">FX</th>}<th className="num">Receivable after</th></tr></thead>
            <tbody>
              {data.rows.length === 0 && <tr><td colSpan={10 + extra} className="resp-note">No activity in this period.</td></tr>}
              {data.rows.map((row, index) => row.type === 'accrual' ? (
                <tr key={index} className="acct-accrual">
                  <td>{row.date}<small className="acct-sub">through {row.through}</small></td>
                  <td>{row.overdue ? 'Default interest on interest overdue' : 'Accrual'}, {row.days} {row.days === 1 ? 'day' : 'days'}{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                  <td className="num"><Fig name={row.overdue ? 'Interest overdue' : 'Face accruing'} value={row.face} formula={row.overdue ? 'Cash interest past its pay date and not yet received over these days: what default interest on overdue amounts accrues on.' : "The lots' face held over these days."} rows={[mRow(row.overdue ? 'Interest overdue' : "The lots' face", row.face, `${row.date} through ${row.through}`), wRow(workings, { kind: 'accrual', part: 'cash' }, 'Every accrual stretch in the period', data.accrued)]} /></td>
                  <td><Text name="Rate" value={row.rate} formula={`The terms in force for these days; day count ${row.dayCount}.`} work={{ kind: 'lines', label: `Interest income, ${row.date} to ${row.through}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.date, to: row.through }} /></td>
                  <td className="num"><Fig name={`Accrued ${row.date} to ${row.through}, ${name}`} value={row.accrued} formula={`${formatMoney(row.face)} face x the all-in rate x the ${row.dayCount} fraction for ${row.days} days, summed from the daily accrual entries.`} rows={[mRow('Face', row.face), tRow('Rate', row.rate), tRow('Day count', row.dayCount), tRow('Days', row.days, `${row.date} through ${row.through}`), wRow(workings, { kind: 'lines', label: `Interest income, ${row.date} to ${row.through}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.date, to: row.through }, '= Accrued, from the daily entries', row.accrued)]} /></td>
                  <td className="num"></td><td className="num"></td>{blanks(true)}<td className="num"></td>
                  <td className="num"><Fig name="Interest income" value={row.accrued + row.pik} formula="Accrued interest and PIK is income as it accrues." rows={sumRows([['Interest accrued', row.accrued], ['PIK accrued', row.pik]], row.accrued + row.pik, '= Income')} /></td>
                  {blanks(false)}
                  <td className="num"><Fig name="Receivable after" value={row.receivableAfter} formula="The receivable before this row plus what it accrued." rows={afterRows(index, (row.receivableAfter ?? 0) - before(index), 'Accrued')} /></td>
                </tr>
              ) : row.type === 'amortization' ? (
                <tr key={index} className="acct-accrual">
                  <td>{row.date}<small className="acct-sub">through {row.through}</small></td>
                  <td>{row.amount >= 0 ? 'Discount accreted' : 'Premium amortized'}, {row.days} {row.days === 1 ? 'day' : 'days'}{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                  <td className="num"><Fig name="Face amortizing" value={row.face} formula="The lots' face over these days." rows={[mRow("The lots' face", row.face, `${row.date} through ${row.through}`), wRow(workings, { kind: 'amortization' }, 'Every amortization stretch in the period', data.amortized)]} /></td>
                  <td><Text name="Yield" value={row.yieldPct == null ? row.method : `${row.method}, ${row.yieldPct.toFixed(4)}%`} formula="The effective interest yield that takes the lots' amortized cost to face at maturity, or straight line." rows={[tRow('Method', row.method), tRow('Yield', row.yieldPct == null ? '—' : `${row.yieldPct.toFixed(4)}%`), mRow('Amortized cost at the start', row.carryingStart), mRow('Amortized cost at the end', row.carryingEnd), mRow('Face', row.face)]} /></td>
                  <td className="num"></td>
                  <td className="num"><Fig name={`Amortized ${row.date} to ${row.through}, ${name}`} value={row.amount} formula={`Amortized cost ${formatMoney(row.carryingStart)} at the start of the stretch, ${formatMoney(row.carryingEnd)} at its end; the change for the days inside the period, summed from the daily accrual entries.`} rows={[mRow('Amortized cost at the start', row.carryingStart, row.date), mRow('Amortized cost at the end', row.carryingEnd, row.through), tRow('Days', row.days), wRow(workings, { kind: 'lines', label: `Accretion, ${row.date} to ${row.through}`, causes: ['AMORTIZATION'], pnl: true, from: row.date, to: row.through }, '= Amortized, from the daily entries', row.amount)]} /></td>
                  <td className="num"></td>{blanks(true)}<td className="num"></td>
                  <td className="num"><Fig name="Accretion income" value={row.amount} formula="Discount accreted is income as it accretes; a premium amortizing is negative income." work={{ kind: 'lines', label: `Accretion, ${row.date} to ${row.through}`, causes: ['AMORTIZATION'], pnl: true, from: row.date, to: row.through }} /></td>
                  {blanks(false)}
                  <td className="num"><Fig name="Receivable after" value={row.receivableAfter} formula="Amortization does not move the receivable." rows={afterRows(index, 0, 'Amortization moves it by')} /></td>
                </tr>
              ) : (
                <tr key={index}>
                  <td><FlowDate flow={row.flow} date={row.date} /></td>
                  <td>{row.description}<small className="acct-sub">{STATUS_LABELS[row.status] || row.status}{row.adjusts ? `, adjusting ${row.adjusts}` : ''}</small></td>
                  <td className="num"></td><td></td><td className="num"></td>
                  <td className="num">{row.amortization ? <Fig name={`Amortization, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.amortization} formula="The entry's lines in the accumulated amortization account: relieved with the face on a sale or paydown." /> : null}</td>
                  <td className="num"><Fig name={`Cash, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cash} rows={flowRows(row.flow)} formula={fromFlow("The entry's cash lines in the book currency: in positive, out negative. Cash in another currency is translated at the day's exchange rate.", row.flow)} /></td>
                  {local && <td className="num">{row.cashLocal == null ? null : <><Fig name={`Local cash, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cashLocal} formula={`The entry's cash lines in ${row.currency}, the currency they arose in, before translation.`} /><small className="acct-sub"><Text name="Currency" value={row.currency} formula="The currency the entry's cash arose in." work={{ kind: 'entry', entryId: row.entryId }} /></small></>}</td>}
                  <td className="num"><Fig name={`Cost, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.cost} formula="The entry's lines in the investment cost account." /></td>
                  <td className="num"><Fig name={`P&L, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.pnl} formula="The entry's income and expense lines." /></td>
                  {fx && <td className="num"><Fig name={`FX, ${row.description}`} work={{ kind: 'entry', entryId: row.entryId }} value={row.fx} formula="The entry's FX gain and loss lines: the difference between the exchange rate its amounts were booked at and the rate they settled or were relieved at. Part of the P&L." /></td>}
                  <td className="num"><Fig name="Receivable after" value={row.receivableAfter} formula="The receivable before this row plus the entry's receivable lines." rows={afterRows(index, (row.receivableAfter ?? 0) - before(index), "The entry's receivable lines")} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Interest due and received" aside={data.owedBack ? `${formatMoney(data.owedBack)} owed back` : data.stillOwed ? `${formatMoney(data.stillOwed)} still owed` : undefined}>
        {data.payments.length === 0 ? (
          <p className="resp-note">No interest payment falls in these days, or the books have not been run since payments were matched.</p>
        ) : (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Interest for</th><th>Due</th><th className="num">Accrued</th><th className="num">Received</th><th>Received on</th><th className="num">Difference</th><th>Status</th></tr></thead>
              <tbody>
                {data.payments.map((payment) => (
                  <tr key={`${payment.from}|${payment.payDate}`}>
                    <td><Text name="Interest for" value={`${payment.from} to ${payment.through}`} formula="The interest periods paid together with this payment, from the first day in the books." rows={[tRow('From', payment.from), tRow('Through', payment.through), tRow('Paid on', payment.payDate)]} /></td>
                    <td><Text name={`Due, ${payment.from} to ${payment.through}`} value={payment.payDate} rows={[tRow('Period ends', payment.through), tRow('= Pay date', payment.payDate, 'Moved to a business day, or the stated payment date')]} formula="The pay date of the payment period: its end moved to a business day, or the contract's interest payment day after it, or its stated payment date." /></td>
                    <td className="num"><Fig name={`Accrued for ${payment.from} to ${payment.through}`} work={{ kind: 'lines', label: `Interest income, ${payment.from} to ${payment.through}`, causes: ['INTEREST_INCOME'], pnl: true, from: payment.from, to: payment.through }} value={payment.accrued} formula="The cash interest the payment's interest periods accrued on the principal as the books now have it, with any rate adjustment paid with the period; interest owed only on demand and default interest on overdue amounts left out." /></td>
                    <td className="num"><Fig name={`Received for ${payment.from} to ${payment.through}`} work={{ kind: 'lines', label: `Interest received for ${payment.from} to ${payment.through}`, causes: ['INTEREST_RECEIVED'], balance: 'interestReceivable', from: payment.through, to: payment.receivedOn[payment.receivedOn.length - 1] || payment.payDate, byEntry: true, negate: true }} value={payment.received} formula="Interest received on or after the payment period ended and before the next one ended." /></td>
                    <td><Text name="Received on" value={payment.receivedOn.join(', ') || null} formula="The days the interest receipts matched to this payment came in." rows={payment.receivedOn.map((day) => tRow(day, 'Receipt matched'))} /></td>
                    <td className="num"><Fig name={`Difference, ${payment.from} to ${payment.through}`} value={payment.difference} rows={diffRows('Received', payment.received, 'accrued', payment.accrued)} formula="Received, written off and reversed on non-accrual, less accrued: above zero is owed back or netted against the next payment; below zero is still owed. With no rate on file nothing accrued, so the difference is what came in." /></td>
                    <td><Text name={`Status, ${payment.from} to ${payment.through}`} value={payment.status} rows={[mRow('Accrued', payment.accrued), mRow('Received', payment.received), ...(payment.writtenOff ? [mRow('Written off', payment.writtenOff)] : []), ...(payment.reversed ? [mRow('Reversed on non-accrual', payment.reversed)] : []), mRow('Difference', payment.difference), tRow('= Status', payment.status)]} formula="Difference is received, written off and reversed less accrued. Written off when a write-off settles what was still owed; Reversed on non-accrual when the position went on non-accrual and the unpaid accrued was reversed. Settled when received equals accrued to the cent; Owed back when more was received, after any excess paid earlier payments still short; Short or Unpaid when less; Not yet due before the pay date; Began before the books when part of the period was accrued before them; No rate on file when the position has no rate for the period." />{payment.note && <small className="acct-sub"><Text name={`Matched, ${payment.from} to ${payment.through}`} value={payment.note} formula="Part of a receipt moved between payments: an excess pays earlier payments that are due and still short, oldest first." rows={[tRow('Note', payment.note)]} /></small>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

const STATUS_LABELS: Record<string, string> = { COMPUTED: 'Computed, open day', POSTED: 'Posted, locked day' };

/** The relief and amortization methods in force, as the Tax lots tabs show them. */
export function MethodsInForce({ methods }: { methods: Array<{ policy: string; choice: string; description: string; setFor: string; from: string | null }> }) {
  return (
    <dl className="sup-facts">
      {methods.map((method) => (
        <div key={method.policy} className="acct-fact">
          <dt>{method.policy}</dt>
          <dd><strong><Text name={method.policy} value={method.choice} formula={`${method.description} ${method.setFor === 'Default' ? 'No policy is set, so the default applies.' : `Set for the ${method.setFor.toLowerCase()}${method.from && method.from > '1900-01-01' ? ` from ${method.from}` : ''} on Setup, Policies.`}`} /></strong><small className="acct-sub">{method.setFor === 'Default' ? 'Default' : `Set for the ${method.setFor.toLowerCase()}`}</small></dd>
        </div>
      ))}
    </dl>
  );
}

function PositionLotsTab({ tabs, onLot }: { tabs: PositionParts; onLot: (lotId: string) => void }) {
  const data = tabs.lots.data!;
  return (
    <div className="acct-tab">
      <Section title={`Relief and amortization in force at ${data.asOf}`}>
        <MethodsInForce methods={data.methods} />
      </Section>
      <Section title="Tax lots">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Lot</th><th className="num">Held</th><th>Term</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortized</th><th className="num">Amortized cost</th><th className="num">Price</th><th className="num">Yield</th><th>Maturity</th><th className="num">Relieved</th><th className="num">Realized gain</th><th className="num">Income in period</th></tr></thead>
            <tbody>
              {data.lots.length === 0 && <tr><td colSpan={13} className="resp-note">No lots yet. Run the books.</td></tr>}
              {data.currencies.length > 1 && <tr><td colSpan={13} className="resp-note">The lots are in {data.currencies.join(' and ')}: each lot&apos;s figures are in its own currency, so they are not totalled.</td></tr>}
              {data.lots.map((lot) => (
                <tr key={lot.lot} className={`acct-link${lot.open ? '' : ' acct-closed'}`} onClick={() => onLot(lot.lot)}>
                  <td><button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onLot(lot.lot); }}>{lot.label}</button><small className="acct-sub">{lot.open ? lot.openedBy : 'Closed'}</small></td>
                  <td className="num"><Text name="Days held" value={`${lot.holdingDays} days`} formula={`Days from the trade date ${lot.opened} to ${data.asOf}.`} rows={[tRow('Trade date', lot.opened), tRow('End day', data.asOf), tRow('= Days held', lot.holdingDays)]} /></td>
                  <td><Text name="Term" value={lot.term} formula="Long-term once held more than 365 days." rows={[tRow('Days held', lot.holdingDays), tRow('Long-term after', '365 days'), tRow('= Term', lot.term)]} />{lot.currency ? <small className="acct-sub"><Text name="Lot currency" value={lot.currency} rows={[tRow('Currency', lot.currency)]} formula="The currency the lot is held in: its face, cost and amortization are in it. The journal carries them in the book currency at the rates they were booked at." /></small> : null}</td>
                  <td className="num"><Fig name="Face" value={lot.face} formula={`Original face ${formatMoney(lot.originalFace)}, less face relieved, plus PIK capitalized.`} rows={[mRow('Original face', lot.originalFace), mRow('Less face relieved', -lot.relievedFace), mRow('Plus PIK capitalized and other', lot.face - lot.originalFace + lot.relievedFace), mRow('= Face', lot.face)]} /></td>
                  <td className="num"><Fig name="Cost" value={lot.cost} formula={`Original cost ${formatMoney(lot.originalCost)}, less cost relieved, plus PIK capitalized, less any up-front fee taken into it.`} rows={[mRow('Original cost', lot.originalCost), mRow('Relieved, PIK capitalized and fees taken in', lot.cost - lot.originalCost), mRow('= Cost', lot.cost)]} /></td>
                  <td className="num"><Fig name="Amortized" value={lot.amortized} formula="Discount accreted (premium amortized) on the lot and still held: amortization relieved with face has come out." rows={[tRow('Method', lot.amortizationMethod), tRow('Yield', lot.yieldPct == null ? '—' : `${lot.yieldPct.toFixed(4)}%`), mRow('Accreted in the period', lot.amortizedInPeriod), mRow('= Held at the end day', lot.amortized)]} /></td>
                  <td className="num"><Fig strong name="Amortized cost" value={lot.amortizedCost} formula="Cost plus amortized." rows={sumRows([['Cost', lot.cost], ['Amortized', lot.amortized]], lot.amortizedCost, '= Amortized cost')} /></td>
                  <td className="num"><Text name="Carrying price" value={lot.carryingPrice == null ? '—' : lot.carryingPrice.toFixed(4)} formula="Amortized cost per 100 of face." rows={[mRow('Amortized cost', lot.amortizedCost), mRow('Face', lot.face), tRow('= Amortized cost ÷ face × 100', lot.carryingPrice == null ? '—' : lot.carryingPrice.toFixed(4))]} /></td>
                  <td className="num"><Pct name="Yield" value={lot.yieldPct} formula={`${lot.amortizationMethod}: the yield that takes amortized cost to ${lot.redemption == null ? 'face' : 'face plus the exit fee'} at maturity.`} rows={[tRow('Method', lot.amortizationMethod), mRow('Amortized cost', lot.amortizedCost), mRow('Redeems at', lot.redemption ?? lot.face), tRow('Maturity', lot.maturity), pRow('= Yield that takes one to the other', lot.yieldPct)]} /></td>
                  <td>{lot.maturity || '—'}{lot.redemption != null ? <small className="acct-sub">Redeems at <Fig name="Redeems at" value={lot.redemption} formula="Face plus the exit fee the contract states: what the lot accretes to by maturity." rows={[mRow('Face', lot.face), mRow('Exit fee', (lot.redemption ?? lot.face) - lot.face), mRow('= Redeems at', lot.redemption)]} /></small> : null}</td>
                  <td className="num"><Fig name="Face relieved" value={lot.relievedFace} formula="Face taken out of the lot by sales and paydowns." rows={[mRow('Original face', lot.originalFace), mRow('Face now', lot.face), mRow('Face relieved', lot.relievedFace)]} /></td>
                  <td className="num"><Fig name="Realized gain" value={lot.realizedGain} formula="Proceeds less the amortized cost relieved, every relief from the lot added up." rows={[mRow('Realized gain, every relief', lot.realizedGain, 'Open the lot, Relief, for each')]} />{lot.realizedFx ? <small className="acct-sub">FX <Fig name="Realized FX" value={lot.realizedFx} formula="The exchange gain or loss realized on the lot's reliefs, in the book currency." rows={[mRow('Realized FX, every relief', lot.realizedFx)]} /></small> : null}</td>
                  <td className="num"><Fig name="Income in period" value={lot.accruedInPeriod + lot.amortizedInPeriod} formula={`Interest and PIK accrued (${formatMoney(lot.accruedInPeriod)}) plus discount accreted (${formatMoney(lot.amortizedInPeriod)}) on the lot in the period.`} rows={sumRows([['Interest and PIK accrued', lot.accruedInPeriod], ['Discount accreted', lot.amortizedInPeriod]], lot.accruedInPeriod + lot.amortizedInPeriod, '= Income')} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3}>Total</th>
                <th className="num"><Fig name="Face, all lots" value={data.totals.face} formula="Every lot's face added up: the position's par." rows={sumRows(data.lots.map((lot) => [lot.label, lot.face] as [string, number]), data.totals.face)} /></th>
                <th className="num"><Fig name="Cost, all lots" value={data.totals.cost} formula="Every lot's cost added up." rows={sumRows(data.lots.map((lot) => [lot.label, lot.cost] as [string, number]), data.totals.cost)} /></th>
                <th className="num"><Fig name="Amortized, all lots" value={data.totals.amortized} formula="Every lot's amortization added up." rows={sumRows(data.lots.map((lot) => [lot.label, lot.amortized] as [string, number]), data.totals.amortized)} /></th>
                <th className="num"><Fig name="Amortized cost, all lots" value={data.totals.amortizedCost} formula="Every lot's amortized cost added up." rows={sumRows(data.lots.map((lot) => [lot.label, lot.amortizedCost] as [string, number]), data.totals.amortizedCost)} /></th>
                <th colSpan={4}></th>
                <th className="num"><Fig name="Realized gain, all lots" value={data.totals.realizedGain} formula="Every relief's gain added up." rows={sumRows(data.lots.map((lot) => [lot.label, lot.realizedGain] as [string, number]), data.totals.realizedGain)} /></th>
                <th></th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One tax lot under its position.

export function LotPanel({ tabs, tab, onTab }: { tabs: LotTabs; tab: LotTabKey; onTab: (key: LotTabKey) => void }) {
  if (!tabs.activity.data) return <p className="resp-note">This lot is not held in this book on this basis. Choose another lot.</p>;
  return (
    <>
      <Tabs keys={LOT_TAB_KEYS} labels={LOT_TAB_INFO} tab={tab} onTab={onTab} />
      <div hidden={tab !== 'activity'}><LotActivityTab tabs={tabs} /></div>
      <div hidden={tab !== 'income'}><LotIncomeTab tabs={tabs} /></div>
      <div hidden={tab !== 'relief'}><LotReliefTab tabs={tabs} /></div>
    </>
  );
}

function LotActivityTab({ tabs }: { tabs: LotTabs }) {
  const data = tabs.activity.data!;
  const unexplained = data.unexplained.face || data.unexplained.cost || data.unexplained.amortized;
  return (
    <div className="acct-tab">
      <Section title={`Everything applied to the lot since ${data.opened}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>What</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Proceeds</th><th className="num">Gain</th><th className="num">Face after</th><th className="num">Amortized cost after</th></tr></thead>
            <tbody>
              {data.rows.map((row, index) => (
                <tr key={index} className={row.what === 'Discount accreted' || row.what === 'Premium amortized' ? 'acct-accrual' : undefined}>
                  <td>{row.date}</td>
                  <td>{row.what}{row.method ? <small className="acct-sub">{row.method}</small> : null}</td>
                  <td className="num">{row.face ? <Fig name={`Face, ${row.what} ${row.date}`} value={row.face} formula="Face the move put into the lot (positive) or took out (negative)." rows={[mRow('Face before', row.faceAfter - row.face), mRow(row.what, row.face), mRow('= Face after', row.faceAfter)]} /> : null}</td>
                  <td className="num">{row.cost ? <Fig name={`Cost, ${row.what} ${row.date}`} value={row.cost} formula="Cost paid, capitalized or relieved with the face." rows={[mRow('Cost before', row.costAfter - row.cost), mRow(row.what, row.cost), mRow('= Cost after', row.costAfter), ...(row.face && index > 0 ? [tRow('Share of face relieved', `${formatMoney(-row.face)} of ${formatMoney(row.faceAfter - row.face)}`)] : [])]} /> : null}</td>
                  <td className="num">{row.amortization ? <Fig name={`Amortization, ${row.what} ${row.date}`} value={row.amortization} formula={row.face ? 'Accumulated amortization relieved in proportion with the face.' : "The month's stretches of amortization on the lot added up."} rows={[mRow('Amortization before', row.amortizedAfter - row.amortization), mRow(row.what, row.amortization, row.method || undefined), mRow('= Amortization after', row.amortizedAfter)]} /> : null}</td>
                  <td className="num">{row.proceeds != null ? <Fig name="Proceeds" value={row.proceeds} formula="The lot's share of the sale or paydown's cash, by face." rows={[mRow('Face relieved from the lot', -(row.face || 0)), mRow("= The lot's share of the cash", row.proceeds)]} /> : null}</td>
                  <td className="num">{row.gain != null ? <Fig name="Realized gain" value={row.gain} formula="Proceeds less the cost and amortization relieved." rows={[mRow('Proceeds', row.proceeds), mRow('Plus cost relieved', row.cost), mRow('Plus amortization relieved', row.amortization), mRow('= Gain', row.gain)]} /> : null}</td>
                  <td className="num"><Fig name="Face after" value={row.faceAfter} formula="Every face move up to this row added up." rows={sumRows(data.rows.slice(0, index + 1).filter((item) => item.face).map((item) => [`${item.date} · ${item.what}`, item.face] as [string, number]), row.faceAfter, '= Face after')} /></td>
                  <td className="num"><Fig strong name="Amortized cost after" value={row.amortizedCostAfter} formula={`Cost ${formatMoney(row.costAfter)} plus amortization ${formatMoney(row.amortizedAfter)} after this row.`} rows={sumRows([['Cost after', row.costAfter], ['Amortization after', row.amortizedAfter]], row.amortizedCostAfter, '= Amortized cost after')} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={7}>Held now</th>
                <th className="num"><Fig name="Face now" value={data.now.face} formula="The lot's face as the ledger holds it." rows={[mRow('Face after the last row', data.rows[data.rows.length - 1]?.faceAfter ?? null), mRow('Not explained by the rows', data.unexplained.face), mRow('= Face now', data.now.face)]} /></th>
                <th className="num"><Fig name="Amortized cost now" value={data.now.amortizedCost} formula={`Cost ${formatMoney(data.now.cost)} plus amortization ${formatMoney(data.now.amortized)}, as the ledger holds the lot.`} rows={sumRows([['Cost', data.now.cost], ['Amortization', data.now.amortized]], data.now.amortizedCost, '= Amortized cost now')} /></th>
              </tr>
            </tfoot>
          </table>
        </div>
        {unexplained ? <p className="resp-note resp-error">The moves shown do not add up to the lot by {formatMoney(data.unexplained.face)} face, {formatMoney(data.unexplained.cost)} cost and {formatMoney(data.unexplained.amortized)} amortization. Run the books again to record cost on every move.</p> : null}
      </Section>
    </div>
  );
}

function LotIncomeTab({ tabs }: { tabs: LotTabs }) {
  const data = tabs.income.data!;
  return (
    <div className="acct-tab">
      <Section title={`Income, ${data.period.from} to ${data.period.to}`}>
        <dl className="sup-facts">
          <dt>Interest accrued</dt><dd><Fig name="Interest accrued" value={data.interestAccrued} formula="Every accrual stretch below added up, for its days inside the period." rows={sumRows(data.accruals.map((row) => [`${row.from} to ${row.through}`, row.accrued] as [string, number]), data.interestAccrued, '= Interest accrued')} /></dd>
          <dt>PIK accrued</dt><dd><Fig name="PIK accrued" value={data.pikAccrued} formula="Face x PIK rate x day-count fraction, every stretch added up." rows={sumRows(data.accruals.filter((row) => row.pik).map((row) => [`${row.from} to ${row.through}`, row.pik] as [string, number]), data.pikAccrued, '= PIK accrued')} /></dd>
          <dt>Discount accreted</dt><dd><Fig name="Amortized" value={data.amortized} formula="Every amortization stretch below added up, for its days inside the period." rows={sumRows(data.amortization.map((row) => [`${row.from} to ${row.through}`, row.amortized] as [string, number]), data.amortized, '= Discount accreted')} /></dd>
          <dt>Total income</dt><dd><strong><Fig name="Total income" value={data.total} formula="Interest and PIK accrued plus discount accreted." rows={sumRows([['Interest accrued', data.interestAccrued], ['PIK accrued', data.pikAccrued], ['Discount accreted', data.amortized]], data.total, '= Total income')} /></strong></dd>
          <dt>Amortization</dt><dd><Text name="Amortization method" value={data.yieldPct == null ? data.method : `${data.method}, yield ${data.yieldPct.toFixed(4)}% to ${data.maturity}`} formula="The method in force for the lot, and the latest yield the effective interest method solved." rows={[tRow('Method', data.method), tRow('Yield', data.yieldPct == null ? '—' : `${data.yieldPct.toFixed(4)}%`), tRow('To', data.maturity)]} /></dd>
        </dl>
      </Section>
      <Section title="Accrual and amortization stretches">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>From</th><th>Through</th><th className="num">Days</th><th className="num">Face</th><th>Rate or method</th><th className="num">Amortized cost at start</th><th className="num">Amortized cost at end</th><th className="num">Accrued</th><th className="num">Amortized</th></tr></thead>
            <tbody>
              {data.accruals.length + data.amortization.length === 0 && <tr><td colSpan={9} className="resp-note">Nothing accrued or amortized on this lot in the period.</td></tr>}
              {data.accruals.map((row, index) => (
                <tr key={`a${index}`}>
                  <td>{row.from}</td><td>{row.through}</td><td className="num"><Text name="Days accrued" value={row.days} formula="Days of this stretch inside the period, From through Through." rows={[tRow('From', row.from), tRow('Through', row.through), tRow('= Days', row.days)]} /></td>
                  <td className="num"><Fig name="Face accruing" value={row.face} formula="The lot's face over these days." rows={[mRow("The lot's face", row.face, `${row.from} through ${row.through}`)]} /></td>
                  <td><Text name="Rate" value={row.rate} formula="The terms in force for these days." rows={[tRow('Rate', row.rate, `${row.from} through ${row.through}`)]} />{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                  <td></td><td></td>
                  <td className="num"><Fig name="Accrued" value={row.accrued + row.pik} formula={`Cash interest ${formatMoney(row.accrued)} and PIK ${formatMoney(row.pik)} for the days inside the period.`} rows={[mRow('Face', row.face), tRow('Rate', row.rate), tRow('Days', row.days, `${row.from} through ${row.through}`), mRow('Cash interest', row.accrued, 'Face × rate × day-count fraction'), mRow('PIK', row.pik), mRow('= Accrued', row.accrued + row.pik)]} /></td>
                  <td></td>
                </tr>
              ))}
              {data.amortization.map((row, index) => (
                <tr key={`m${index}`} className="acct-accrual">
                  <td>{row.from}</td><td>{row.through}</td><td className="num"><Text name="Days amortized" value={row.days} formula="Days of this amortization stretch, From through Through." rows={[tRow('From', row.from), tRow('Through', row.through), tRow('= Days', row.days)]} /></td>
                  <td className="num"><Fig name="Face amortizing" value={row.face} formula="The lot's face over these days." rows={[mRow("The lot's face", row.face, `${row.from} through ${row.through}`)]} /></td>
                  <td><Text name="Method" value={row.yieldPct == null ? row.method : `${row.method}, ${row.yieldPct.toFixed(4)}%`} formula={`${row.method}${row.couponPct == null ? '' : ` with a cash coupon of ${row.couponPct.toFixed(4)}%`}, to maturity on ${data.maturity || 'the maturity date'}.`} rows={[tRow('Method', row.method), tRow('Yield', row.yieldPct == null ? '—' : `${row.yieldPct.toFixed(4)}%`), tRow('Cash coupon', row.couponPct == null ? '—' : `${row.couponPct.toFixed(4)}%`), tRow('Maturity', data.maturity)]} />{row.note ? <small className="acct-sub acct-neg">{row.note}</small> : null}</td>
                  <td className="num"><Fig name="Amortized cost at start" value={row.carryingStart} formula="Cost plus amortization at the start of the stretch." rows={[mRow('Amortized cost', row.carryingStart, `On ${row.from}`)]} /></td>
                  <td className="num"><Fig name="Amortized cost at end" value={row.carryingEnd} formula="Amortized cost at the start plus what the stretch amortized." rows={sumRows([['Amortized cost at the start', row.carryingStart], ['Amortized over the stretch', row.carryingEnd - row.carryingStart]], row.carryingEnd, '= Amortized cost at the end')} /></td>
                  <td></td>
                  <td className="num"><Fig name="Amortized" value={row.amortized} formula="The stretch's amortization for its days inside the period." rows={[mRow('Amortized cost at the start', row.carryingStart), mRow('Amortized cost at the end', row.carryingEnd), tRow('Yield', row.yieldPct == null ? row.method : `${row.yieldPct.toFixed(4)}%`), tRow('Days in the period', row.days), mRow('= Amortized in the period', row.amortized)]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

function LotReliefTab({ tabs }: { tabs: LotTabs }) {
  const data = tabs.relief.data!;
  const method = (row: typeof data.onSale) => (
    <div className="acct-fact">
      <dt>{row.policy}</dt>
      <dd><strong><Text name={row.policy} value={row.choice} formula={`${row.description} ${row.setFor === 'Default' ? 'No policy is set, so the default applies.' : `Set for the ${row.setFor.toLowerCase()} on Setup, Policies.`}`} /></strong><small className="acct-sub">{row.reads}</small></dd>
    </div>
  );
  return (
    <div className="acct-tab">
      <Section title={`How the lot is relieved, at ${data.asOf}`}>
        <dl className="sup-facts">
          <dt>Held</dt><dd><Text name="Days held" value={`${data.holdingDays} days, ${data.term.toLowerCase()}`} formula="Days from the trade date to the end day; long-term once more than 365." rows={[tRow('Days held', data.holdingDays), tRow('Long-term after', '365 days'), tRow('= Term', data.term)]} /></dd>
          {method(data.onSale)}
          {method(data.onPaydown)}
        </dl>
      </Section>
      <Section title={`Reliefs from the lot (${data.reliefs.length})`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Method</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Amortized cost</th><th className="num">Proceeds</th><th className="num">Gain</th><th>Term</th></tr></thead>
            <tbody>
              {data.reliefs.length === 0 && <tr><td colSpan={9} className="resp-note">Nothing has been relieved from this lot.</td></tr>}
              {data.reliefs.map((row, index) => (
                <tr key={index}>
                  <td>{row.date}</td><td>{row.method}</td>
                  <td className="num"><Fig name="Face relieved" value={row.face} formula="Face the sale or paydown took from the lot." rows={[tRow('Method', row.method), mRow('Face relieved', row.face, row.date)]} /></td>
                  <td className="num"><Fig name="Cost relieved" value={row.cost} formula="The lot's cost in proportion with the face relieved." rows={[mRow('Face relieved', row.face), mRow('= Cost relieved', row.cost, 'The lot\'s cost × face relieved ÷ face held')]} /></td>
                  <td className="num"><Fig name="Amortization relieved" value={row.amortization} formula="The lot's accumulated amortization in proportion with the face relieved." rows={[mRow('Face relieved', row.face), mRow('= Amortization relieved', row.amortization, 'The lot\'s amortization × face relieved ÷ face held')]} /></td>
                  <td className="num"><Fig name="Amortized cost relieved" value={row.amortizedCost} formula="Cost plus amortization relieved." rows={sumRows([['Cost relieved', row.cost], ['Amortization relieved', row.amortization]], row.amortizedCost, '= Amortized cost relieved')} /></td>
                  <td className="num"><Fig name="Proceeds" value={row.proceeds} formula="The lot's share of the cash, by face, with the exit fee taken in when the contract states one." rows={[mRow('Face relieved', row.face), mRow("= The lot's share of the cash", row.proceeds)]} /></td>
                  <td className="num"><Fig strong name="Gain" value={row.gain} formula="Proceeds less the amortized cost relieved, in the lot's currency." rows={diffRows('Proceeds', row.proceeds, 'amortized cost relieved', row.amortizedCost)} />{row.fxGain ? <small className="acct-sub">FX <Fig name="Realized FX" value={row.fxGain} formula="The exchange gain or loss on what was relieved, in the book currency: its carrying value at the day's rate less the same at the rates it was booked at." rows={[mRow('Realized FX', row.fxGain, row.date)]} /></small> : null}</td>
                  <td>{row.term ? <Text name="Term" value={`${row.term}, ${row.holdingDays} days`} formula="Days held at the relief; long-term once more than 365." rows={[tRow('Days held at the relief', row.holdingDays), tRow('= Term', row.term)]} /> : '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>Total</th>
                <th className="num"><Fig name="Face relieved, total" value={data.relievedFace} formula="Every relief's face added up." rows={sumRows(data.reliefs.map((row) => [row.date, row.face] as [string, number]), data.relievedFace)} /></th>
                <th colSpan={3}></th>
                <th className="num"><Fig name="Proceeds, total" value={data.proceeds} formula="Every relief's proceeds added up." rows={sumRows(data.reliefs.map((row) => [row.date, row.proceeds] as [string, number]), data.proceeds)} /></th>
                <th className="num"><Fig name="Gain, total" value={data.realizedGain} formula="Every relief's gain added up." rows={sumRows(data.reliefs.map((row) => [row.date, row.gain] as [string, number]), data.realizedGain)} /></th>
                <th></th>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A facility's interest contracts, principal method and discount policy: drawn on its Accruals tab (FacilityViews.tsx).

const FREQUENCY_OPTIONS: Array<[string, string]> = [['MONTHLY', 'Monthly'], ['QUARTERLY', 'Quarterly'], ['SEMI_ANNUAL', 'Semi-annual'], ['ANNUAL', 'Annual'], ['AT_MATURITY', 'At maturity']];
export const LIST_OPTIONS: Record<string, Array<[string, string]>> = {
  CONTRACT_KIND: [['FUNDED', 'Funded: interest on the face drawn'], ['UNFUNDED', 'Unfunded: the fee on what is undrawn'], ['DELAYED_DRAW', 'Delayed draw: the fee on a delayed draw commitment'], ['LETTER_OF_CREDIT', 'Letter of credit'], ['ADJUSTMENT', 'Rate adjustment: a rate added for its days, in the same interest period']],
  CONTRACT_ADJUSTMENT_REASON: [['DEFAULT', 'Default interest'], ['COVENANT', 'Covenant step-up'], ['GRID', 'Pricing grid step'], ['OTHER', 'Other']],
  CONTRACT_ADJUSTMENT_APPLIES_TO: [['ALL', 'All principal'], ['OVERDUE', 'Overdue amounts: interest past its pay date']],
  CONTRACT_ADJUSTMENT_PAYS: [['WITH_PERIOD', 'With the period'], ['ON_DEMAND', 'On demand']],
  CONTRACT_AMORTIZATION_METHOD: [['SCHEDULE', 'Fixed schedule: the schedule rows'], ['PCT_ORIGINAL', 'Percent of original'], ['PCT_OUTSTANDING', 'Percent of outstanding'], ['LEVEL_PAYMENT', 'Level payment: interest and principal together'], ['BULLET', 'Bullet: all at maturity']],
  CONTRACT_PREPAYMENT_APPLICATION: [['INVERSE_ORDER', 'Inverse order: off the last installments'], ['DIRECT_ORDER', 'Direct order: off the next installments'], ['PRO_RATA', 'Pro rata: recast every installment']],
  CONTRACT_RATE_TYPE: [['FIXED', 'Fixed'], ['FLOATING', 'Floating'], ['BASE_RATE', 'Base rate'], ['PIK', 'PIK'], ['MIXED', 'Mixed cash and PIK']],
  CONTRACT_BASE_RATE: [['TERM_SOFR_1M', 'Term SOFR 1 month'], ['TERM_SOFR_3M', 'Term SOFR 3 month'], ['TERM_SOFR_6M', 'Term SOFR 6 month'], ['SOFR_COMPOUNDED', 'Compounded SOFR'], ['PRIME', 'Prime'], ['BASE_RATE', 'Alternate base rate'], ['EURIBOR_3M', 'EURIBOR 3 month'], ['EURIBOR_6M', 'EURIBOR 6 month'], ['SONIA', 'SONIA'], ['ESTR', 'Euro short-term rate'], ['FIXED', 'Fixed (no index)']],
  CONTRACT_DAY_COUNT: [['ACT_360', 'Actual/360'], ['ACT_365F', 'Actual/365 Fixed'], ['ACT_ACT_ISDA', 'Actual/Actual ISDA'], ['THIRTY_360', '30/360 US']],
  CONTRACT_PAYMENT_FREQUENCY: FREQUENCY_OPTIONS,
  CONTRACT_RESET_FREQUENCY: FREQUENCY_OPTIONS,
  CONTRACT_PRINCIPAL_FREQUENCY: FREQUENCY_OPTIONS,
  CONTRACT_RESET_METHOD: [
    ['IN_ADVANCE', 'In advance: a term rate set at the period start'],
    ['IN_ARREARS', 'In arrears: the daily rate over the period'],
    ['LOOKBACK', 'Lookback: each day takes the rate the lookback earlier'],
    ['OBSERVATION_SHIFT', 'Observation shift: the window moves back the lookback'],
    ['LOCKOUT', 'Lockout: the rate is frozen the lookback before the end'],
    ['PAYMENT_DELAY', 'Payment delay: paid the lookback after the period'],
  ],
  CONTRACT_LOOKBACK_DAY_TYPE: [['BUSINESS', 'Business days of the index'], ['CALENDAR', 'Calendar days']],
  CONTRACT_PIK_ELECTION: [['CASH', 'Cash: all paid in cash'], ['FULL', 'Full PIK: all paid in kind'], ['PARTIAL', 'Partial: the PIK rate in kind, the rest in cash'], ['MANDATORY', 'Mandatory: the PIK rate in kind on top of cash']],
};

type FacilityTerms = NonNullable<FacilityTabs['accruals']['data']>['terms'];
type ContractRow = FacilityTerms['contracts'][number];

/** A unitranche's split under the agreement among lenders, from the security's terms. */
export function UnitrancheSplit({ view, split }: { view: AccountingFacilityView; split: NonNullable<FacilityTerms['split']> }) {
  const data = { split };
  return (
    <table className="acct-table acct-narrow">
      <tbody>
        <tr><td>First-out share</td><td className="num"><Bound bind={attrBind(view.security.id, 'SECURITY', 'AAL_FIRST_OUT_SHARE', 'First-Out Share', view.security.name)} value={String(data.split.firstOutSharePct)}>{`${data.split.firstOutSharePct}%`}</Bound></td></tr>
        <tr><td>Last-out share</td><td className="num"><Pct name="Last-out share" value={data.split.lastOutSharePct} formula="100% less the first-out share." rows={[pRow('Whole', 100), bRow('Less first-out share', `${data.split.firstOutSharePct}%`, view.security.id, 'SECURITY', 'AAL_FIRST_OUT_SHARE', 'First-Out Share', view.security.name), pRow('= Last-out share', data.split.lastOutSharePct)]} /></td></tr>
        {data.split.firstOutFixedRatePct != null ? (
          <tr><td>First-out fixed rate</td><td className="num"><Bound bind={attrBind(view.security.id, 'SECURITY', 'AAL_FIRST_OUT_FIXED_RATE', 'First-Out Fixed Rate', view.security.name)} value={String(data.split.firstOutFixedRatePct)}>{`${data.split.firstOutFixedRatePct}%`}</Bound></td></tr>
        ) : (
          <tr><td>First-out spread</td><td className="num">{data.split.firstOutSpreadBps == null ? '—' : <Bound bind={attrBind(view.security.id, 'SECURITY', 'AAL_FIRST_OUT_SPREAD_BPS', 'First-Out Spread', view.security.name)} value={String(data.split.firstOutSpreadBps)}>{`${data.split.firstOutSpreadBps} bps`}</Bound>}</td></tr>
        )}
        <tr><td>Principal</td><td>{data.split.triggerDate ? <Bound bind={attrBind(view.security.id, 'SECURITY', 'AAL_TRIGGER_DATE', 'Waterfall Trigger Date', view.security.name)} value={data.split.triggerDate}>{data.split.principal}</Bound> : <Text name="Principal" value={data.split.principal} formula="No trigger date on file: principal is shared by the pieces' shares." />}</td></tr>
      </tbody>
    </table>
  );
}

type CouponRows = NonNullable<FacilityTerms['coupons']>;

/** A bond's coupon schedule from the security's dates: each date as on file, and the coupons it gives. */
export function CouponSchedule({ view, coupons }: { view: AccountingFacilityView; coupons: CouponRows }) {
  const bind = (code: string, label: string) => attrBind(view.security.id, 'SECURITY', code, label, view.security.name);
  const dated = (code: string, label: string, value: string | null, blank: string) => (value
    ? <Bound bind={bind(code, label)} value={value}>{value}</Bound>
    : <Text name={label} value={blank} formula={`No ${label} on the security.`} />);
  return (
    <>
      <p className="resp-note">{coupons.basis}</p>
      <table className="acct-table acct-narrow">
        <tbody>
          <tr><td>Dated date</td><td>{dated('INTEREST_ACCRUAL_DATE', 'Dated Date', coupons.datedDate, 'None: interest runs from the coupon before')}</td></tr>
          <tr><td>First coupon</td><td>{dated('FIRST_COUPON_DATE', 'First Coupon Date', coupons.firstCoupon, 'Regular')}</td></tr>
          <tr><td>Penultimate coupon</td><td>{dated('PENULTIMATE_COUPON_DATE', 'Penultimate Coupon Date', coupons.penultimateCoupon, 'Regular to maturity')}</td></tr>
          <tr><td>Frequency</td><td><Bound bind={bind('INTEREST_PAYMENT_FREQUENCY', 'Interest Payment Frequency')} value={coupons.frequency}>{coupons.frequency}</Bound></td></tr>
          <tr><td>Maturity</td><td><Bound bind={bind('MATURITY_DATE', 'Maturity Date')} value={coupons.maturity}>{coupons.maturity}</Bound></td></tr>
          <tr>
            <td>End-of-month coupons</td>
            <td>{coupons.endOfMonthOnFile == null
              ? <Text name="End-of-month coupons" value="No" formula="No End-of-Month Coupons on the security: each coupon keeps the day of the month of the date it is worked back from." />
              : <Bound bind={bind('COUPON_END_OF_MONTH', 'End-of-Month Coupons')} value={String(coupons.endOfMonthOnFile)}>{coupons.endOfMonth ? 'Yes' : coupons.endOfMonthOnFile ? 'Yes, but maturity is not a month end' : 'No'}</Bound>}</td>
          </tr>
          <tr>
            <td>Settlement cycle</td>
            <td>{coupons.settlementDays != null
              ? <Bound bind={bind('SETTLEMENT_CYCLE_DAYS', 'Settlement Cycle Days')} value={String(coupons.settlementDays)}>{`Trade date + ${coupons.settlementDays} business days`}</Bound>
              : <Text name="Settlement cycle" value="On the trade date" formula="No Settlement Cycle Days on the security: a trade with no settle date of its own settles on its trade date." />}</td>
          </tr>
          <tr><td>Coupon period at {view.to}</td><td><Text name={`Coupon period at ${view.to}`} value={coupons.lastCoupon && coupons.nextCoupon ? `${coupons.lastCoupon} to ${coupons.nextCoupon}` : 'Outside the schedule'} rows={[tRow('Last coupon on or before the end day', coupons.lastCoupon), tRow('Next coupon', coupons.nextCoupon)]} formula="The last coupon date on or before the end day to the next, from the schedule above. A trade settling in it buys or sells the interest accrued from its start." /></td></tr>
          <tr><td>Coming coupons</td><td><Text name="Coming coupons" value={coupons.coming.length ? coupons.coming.join(', ') : 'None'} rows={coupons.coming.map((date: string) => tRow(date, 'Coupon date'))} formula="The next coupon dates after the end day, unadjusted; each is paid on the next business day when it is not one." /></td></tr>
        </tbody>
      </table>
    </>
  );
}

const POLICY_CHOICES: Record<string, Array<[string, string]>> = {
  AMORTIZATION_METHOD: [['EFFECTIVE_INTEREST', 'Effective interest'], ['STRAIGHT_LINE', 'Straight line'], ['NONE', 'None']],
  AMORTIZATION_RECAST: [['PROSPECTIVE', 'Prospective'], ['RETROSPECTIVE', 'Retrospective catch-up']],
};

/** Rate adjustments on file, the facility's principal method, and its discount amortization on each basis, which can be set for the facility. */
export function PrincipalAndDiscount({ view, terms, onChanged }: { view: AccountingFacilityView; terms: FacilityTerms; onChanged: () => Promise<void> }) {
  const data = terms;
  const [basis, setBasis] = useState(data.discount[0]?.basis || view.basis);
  const row = data.discount.find((item) => item.basis === basis) || null;
  const [method, setMethod] = useState('');
  const [recast, setRecast] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const contractBind = (id: string, code: string, label: string, name: string) => attrBind(id, 'INTEREST_CONTRACT', code, label, name);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const changes = [['AMORTIZATION_METHOD', method], ['AMORTIZATION_RECAST', recast]].filter(([, value]) => value);
    for (const [key, value] of changes) {
      const result = await setAccountingPolicy({ basis, key, value, securityId: view.security.id, validFrom: null });
      if (result.error) { setBusy(false); return setMessage(result.error); }
    }
    const books = [...new Set(view.holders.filter((holder) => holder.canManage).map((holder) => holder.bookId))];
    await Promise.all(books.map((bookId) => runAccounting(bookId, basis)));
    setBusy(false);
    setMethod('');
    setRecast('');
    setMessage(`Set for ${view.security.name} on ${basis}. ${books.length} holder ${books.length === 1 ? 'book was' : 'books were'} queued to run.`);
    await onChanged();
  }

  return (
    <Section title="Adjustments, principal and discount">
      {data.adjustments.length > 0 && (
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Rate adjustment</th><th>For</th><th>From</th><th>To</th><th className="num">Added (bps)</th><th>On</th><th>Paid as</th><th>Paid</th></tr></thead>
            <tbody>
              {data.adjustments.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_ADJUSTMENT_REASON', 'Adjustment Reason', item.name)} value={item.reason}>{item.reason}</Bound></td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_EFFECTIVE_DATE', 'Effective Date', item.name)} value={item.from || ''}>{item.from || '—'}</Bound></td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_END_DATE', 'End Date', item.name)} value={item.to || ''}>{item.to || 'Maturity'}</Bound></td>
                  <td className="num"><Bound bind={contractBind(item.id, 'CONTRACT_SPREAD_BPS', 'Spread (bps)', item.name)} value={item.addedBps == null ? '' : String(item.addedBps)}>{item.addedBps == null ? '—' : String(item.addedBps)}</Bound></td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_ADJUSTMENT_APPLIES_TO', 'Adjustment Applies To', item.name)} value={item.on}>{item.on}</Bound></td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_PIK_ELECTION', 'PIK Election', item.name)} value={item.paidAs}>{item.paidAs}</Bound></td>
                  <td><Bound bind={contractBind(item.id, 'CONTRACT_ADJUSTMENT_PAYS', 'Adjustment Paid', item.name)} value={item.paid}>{item.paid}</Bound></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <dl className="sup-facts">
        <dt>Principal method</dt>
        <dd>{data.principal.methodFrom ? <Bound bind={contractBind(data.principal.methodFrom.id, 'CONTRACT_AMORTIZATION_METHOD', 'Principal Method', data.principal.methodFrom.name)} value={data.principal.method || ''}>{data.principal.method}</Bound> : <Text name="Principal method" value="Not set on a contract" rows={[tRow('Principal Method on the contracts', 'None set'), tRow('So the engine uses', data.principal.note || 'Bullet at maturity')]} formula={data.principal.note || ''} />}</dd>
        {data.principal.ratePctAYear != null && data.principal.methodFrom && <><dt>Amortization (% a year)</dt><dd><Bound bind={contractBind(data.principal.methodFrom.id, 'CONTRACT_AMORTIZATION_RATE', 'Amortization Rate', data.principal.methodFrom.name)} value={String(data.principal.ratePctAYear)}>{`${data.principal.ratePctAYear}%`}</Bound></dd></>}
        <dt>Prepayments</dt>
        <dd>{data.principal.prepaymentsFrom ? <Bound bind={contractBind(data.principal.prepaymentsFrom.id, 'CONTRACT_PREPAYMENT_APPLICATION', 'Prepayment Application', data.principal.prepaymentsFrom.name)} value={data.principal.prepayments}>{data.principal.prepayments}</Bound> : <Text name="Prepayments" rows={[tRow('Prepayment Application on the contracts', 'None set'), tRow('So the engine applies', data.principal.prepayments)]} value={data.principal.prepayments} formula="No prepayment application on a contract: a prepayment comes off the last installments (inverse order of maturity)." />}</dd>
        {row && <>
          <dt>Discount and premium, {row.basisLabel}</dt>
          <dd><Text name={`Discount and premium, ${row.basis}`} value={row.method} formula={`The amortization method in force for the facility on ${row.basisLabel}: ${row.methodSetFor === 'Default' ? 'no policy is set, so the default applies' : `set for the ${String(row.methodSetFor).toLowerCase()}`}.`} /></dd>
          <dt>When cash flows change</dt>
          <dd><Text name={`When cash flows change, ${row.basis}`} value={row.recast} formula={`What effective interest does when a lot's expected cash flows change, in force for the facility on ${row.basisLabel}: ${row.recastSetFor === 'Default' ? 'no policy is set, so the default applies' : `set for the ${String(row.recastSetFor).toLowerCase()}`}.`} /></dd>
        </>}
      </dl>
      {view.canManage && data.discount.length > 0 && (
        <form className="acct-form" onSubmit={(event) => void save(event)}>
          <label className="sup-field">
            <span>Basis</span>
            <select className="text-input" value={basis} onChange={(event) => setBasis(event.target.value)}>
              {data.discount.map((item) => <option key={item.basis} value={item.basis}>{item.basisLabel}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Discount and premium</span>
            <select className="text-input" value={method} onChange={(event) => setMethod(event.target.value)}>
              <option value="">Leave as it is</option>
              {POLICY_CHOICES.AMORTIZATION_METHOD.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>When cash flows change</span>
            <select className="text-input" value={recast} onChange={(event) => setRecast(event.target.value)}>
              <option value="">Leave as it is</option>
              {POLICY_CHOICES.AMORTIZATION_RECAST.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
          <div className="acct-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || (!method && !recast)}>Set for this facility</button>
          </div>
        </form>
      )}
      {message && <p className="resp-note" role="status">{message}</p>}
    </Section>
  );
}

const RATE_IN_NAME = ['CONTRACT_FIXED_RATE', 'CONTRACT_PIK_RATE'];

export function ContractForm({ view, contract, onCancel, onSaved }: { view: AccountingFacilityView; contract: ContractRow | null; onCancel: () => void; onSaved: (message: string) => Promise<void> }) {
  const initial = Object.fromEntries(CONTRACT_FIELDS.map((field) => [field.code, contract ? String((contract as Record<string, unknown>)[field.code] ?? '') : field.code === 'CONTRACT_DAY_COUNT' ? 'ACT_360' : field.code === 'CONTRACT_RATE_TYPE' ? 'FLOATING' : field.code === 'CONTRACT_EFFECTIVE_DATE' ? view.from : '']));
  const [values, setValues] = useState<Record<string, string>>(initial);
  // The name the cards show: the contract's label, else its record name.
  const [name, setName] = useState(String((contract as Record<string, unknown> | null)?.CONTRACT_LABEL ?? '').trim() || contract?.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fixed = values.CONTRACT_RATE_TYPE === 'FIXED';
  // A rate adjustment states only its dates, the rate it adds (Spread, bps), its PIK election and what it is for.
  const adjustment = values.CONTRACT_KIND === 'ADJUSTMENT';

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const given = name.trim() || `Interest from ${values.CONTRACT_EFFECTIVE_DATE || today()}`;
    // A name that states the rate ("PIK pay 16%") follows a changed rate, so the card reads as the terms do.
    const label = RATE_IN_NAME.reduce((text, code) => renameForRate(text, initial[code], values[code]), given);
    const renamed = contract && label !== given;
    const result = await saveInterestContract({ securityId: view.security.id, contractId: contract?.id || null, name: label, attributes: { ...values, CONTRACT_LABEL: label }, asOf: values.CONTRACT_EFFECTIVE_DATE || today() });
    if (result.error) {
      setBusy(false);
      return setError(result.error);
    }
    // Every holder's book takes the change at its next run; queue them now.
    const books = [...new Set(view.holders.filter((holder) => holder.canManage).map((holder) => holder.bookId))];
    const runs = await Promise.all(books.map((bookId) => runAccounting(bookId, view.basis)));
    const failed = runs.filter((run) => run.error).length;
    setBusy(false);
    await onSaved(`Saved${renamed ? `, renamed "${label}" to match the rate` : ''}. ${books.length - failed} of ${books.length} holder ${books.length === 1 ? 'book was' : 'books were'} queued to run; the accruals update when the runs finish.`);
  }

  return (
    <form className="acct-form acct-contract" onSubmit={(event) => void save(event)}>
      <label className="sup-field acct-grow">
        <span>Contract name</span>
        <input className="text-input" type="text" value={name} onChange={(event) => setName(event.target.value)} placeholder="Such as Q1 2026 interest period" />
      </label>
      {CONTRACT_FIELDS.filter((field) => field.code !== 'CONTRACT_LABEL').map((field) => {
        const hidden = adjustment
          ? NOT_ON_ADJUSTMENT_FIELDS.includes(field.code)
          : (ADJUSTMENT_ONLY_FIELDS.includes(field.code)
            || (fixed && (field.code === 'CONTRACT_BASE_RATE' || field.code === 'CONTRACT_BASE_RATE_FIXING' || field.code === 'CONTRACT_SPREAD_BPS' || field.code === 'CONTRACT_FLOOR_RATE'))
            || (!fixed && field.code === 'CONTRACT_FIXED_RATE'));
        if (hidden) return null;
        const set = (value: string) => setValues((current) => ({ ...current, [field.code]: value }));
        return (
          <label key={field.code} className="sup-field">
            <span>{adjustment && field.code === 'CONTRACT_SPREAD_BPS' ? 'Rate added (bps)' : field.label}</span>
            {field.kind === 'list' ? (
              <select className="text-input" value={values[field.code]} onChange={(event) => set(event.target.value)}>
                <option value="">Not set</option>
                {(LIST_OPTIONS[field.code] || []).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                {values[field.code] && !(LIST_OPTIONS[field.code] || []).some(([code]) => code === values[field.code]) && <option value={values[field.code]}>{values[field.code]}</option>}
              </select>
            ) : (
              <input className="text-input" type={field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text'} step="any" value={values[field.code]} onChange={(event) => set(event.target.value)} />
            )}
          </label>
        );
      })}
      <div className="acct-actions acct-wide">
        <button type="submit" className="btn btn-primary" disabled={busy || !values.CONTRACT_EFFECTIVE_DATE}>{contract ? 'Save the change' : 'Add the contract'}</button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="resp-note resp-error acct-wide" role="alert">{error}</p>}
    </form>
  );
}
