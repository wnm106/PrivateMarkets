'use client';

import { ChartFrame } from '@tapestrai/ui';
import { useState } from 'react';
import { formatMoney, loadAccountingBook, lockAccountingDay, runAccounting, setAccountingCoverage, today, type AccountingDates } from '@/lib/accounting';
import type { FlowSource } from '@tapestrai/graphql/src/lib/accounting/lineage';
import {
  ACCOUNTING_TAB_INFO,
  ACCOUNTING_TAB_KEYS,
  BOOK_LEDGER_PARTS,
  BOOK_POSITION_PARTS,
  bookParts,
  COVERAGE_LABELS,
  type AccountingBookView,
  type AccountingTabKey,
  type BookTabs,
} from '@tapestrai/graphql/src/lib/accounting/tabs';
import { BorrowingsTab, JournalTab, PnlTab, RollforwardTab, TaxLotsTab, TransactionsTab, TrialBalanceTab } from './LedgerViews';
import { Bars, BridgeChart, BridgeTable, bridgeFloor, bridgeRows, signed, Tile } from './OverviewViews';
import { Col, Fig, IssueList, Line, Pct, PositionsTab, Section, Tabs, Text } from './PositionViews';
import { useBookSource, WorkingProvider } from './working';

/** The last day of a month given as YYYY-MM. */
const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * A book (the fund) told as seven stories (docs/INVESTMENT_ACCOUNTING.md, "A book's seven tabs"):
 * Overview, Close, Positions, Activity, P&L, Financing and Ledger. What each says is built in
 * packages/graphql/src/lib/accounting/book-stories.ts and tabs.ts; this file only draws it, and the
 * part views (LedgerViews, PositionViews) draw the figure sets each tab carries.
 */

type Data<K extends AccountingTabKey> = NonNullable<BookTabs[K]['data']>;
export type BookPart = keyof typeof BOOK_POSITION_PARTS | keyof typeof BOOK_LEDGER_PARTS;

export interface BookPanelProps {
  view: AccountingBookView;
  tabs: BookTabs;
  tab: AccountingTabKey;
  onTab: (key: AccountingTabKey) => void;
  /** The sub-tab of Positions (balances, rollforward, lots, income) or Ledger (trialBalance, journal, lots). */
  part: string | null;
  onPart: (part: string) => void;
  account: string | null;
  onAccount: (code: string | null) => void;
  dates: AccountingDates;
  onChanged: () => Promise<void>;
  onOpen: (positionId: string) => void;
  onLot: (positionId: string, lotId: string) => void;
  onRollBack?: (flow: FlowSource) => void;
}

const POSITION_PART_KEYS = Object.keys(BOOK_POSITION_PARTS) as Array<keyof typeof BOOK_POSITION_PARTS>;
const LEDGER_PART_KEYS = Object.keys(BOOK_LEDGER_PARTS) as Array<keyof typeof BOOK_LEDGER_PARTS>;
const asLabels = <K extends string>(labels: Record<K, string>) => Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, { label }])) as Record<K, { label: string }>;

export function BookPanel(props: BookPanelProps) {
  const { tabs, tab, onTab } = props;
  const loading = (what: string) => <p className="resp-note" role="status">{what}</p>;
  const source = useBookSource(props.view);
  return (
    <WorkingProvider source={source}>
      <Tabs keys={ACCOUNTING_TAB_KEYS} labels={ACCOUNTING_TAB_INFO} tab={tab} onTab={onTab} />
      <div className="acct-book-tab" hidden={tab !== 'overview'}>{tabs.overview.data ? <OverviewTab {...props} data={tabs.overview.data} /> : loading('The book has no roll-forward yet. Run the books to build its story.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'close'}>{tabs.close.data ? <CloseTab {...props} data={tabs.close.data} /> : loading('Loading the close…')}</div>
      <div className="acct-book-tab" hidden={tab !== 'positions'}>{tabs.positions.data ? <PositionsStory {...props} data={tabs.positions.data} /> : loading('The position roll-forward is not available for this book yet. Run the books.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'activity'}>{tabs.activity.data ? <ActivityTab {...props} data={tabs.activity.data} /> : loading('The transactions are not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'pnl'}>{tabs.pnl.data ? <PnlStory {...props} data={tabs.pnl.data} /> : loading('The P&L is not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'financing'}>{tabs.financing.data ? <FinancingTab {...props} data={tabs.financing.data} /> : loading('The borrowings are not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'ledger'}>{tabs.ledger.data ? <LedgerTab {...props} data={tabs.ledger.data} /> : loading('The ledger is not read yet.')}</div>
    </WorkingProvider>
  );
}

// ---------------------------------------------------------------------------------------------
// Overview

function OverviewTab({ data, onTab, onOpen }: BookPanelProps & { data: Data<'overview'> }) {
  const name = data.book;
  const m = data.measures;
  const period = `${data.period.from} to ${data.period.to}`;
  const nav = data.navBridge;
  const navSteps = [
    { key: 'opening', label: `Opening NAV · ${data.period.from}`, amount: nav.opening, total: true },
    ...nav.steps.filter((step) => step.amount !== 0 || step.key === 'interest').map((step) => ({ key: step.key, label: step.label, amount: step.amount, total: false })),
    { key: 'closing', label: `NAV · ${data.period.to}`, amount: nav.closing, total: true },
  ];
  const floor = bridgeFloor(navSteps);
  const b = data.balanceSheet;
  return (
    <div className="acct-tab">
      <IssueList issues={data.issues} labels={ACCOUNTING_TAB_INFO} title={`${data.issues.length} ${data.issues.length === 1 ? 'thing changes' : 'things change'} the numbers`} onTab={onTab} />
      <div className="acct-tiles">
        <Tile label="NAV" sub={<>Assets <Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={b.assets} formula="Every asset account's closing balance in the trial balance." /> less liabilities</>}>
          <Fig name={`NAV, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'NAV' }} value={m.nav} formula="Total assets less liabilities at the end day, from the trial balance." />
        </Tile>
        <Tile label="GAV · investments" sub={<>From <Fig name={`Opening GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'opening' }} value={m.openingGav} formula="Fair value plus interest, PIK and fee receivable the day before the period." /> · {m.positions} positions</>}>
          <Fig name={`GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'closing' }} value={m.gav} formula="Fair value plus interest, PIK and fee receivable at the end day. Cash and borrowings are not in it." />
        </Tile>
        <Tile label="Cash" sub={<><Pct name={`Cash share of assets, ${name}`} value={m.cashSharePct} formula="Cash over total assets." /> of assets</>}>
          <Fig name={`Cash, ${name}`} work={{ kind: 'role', role: 'CASH', at: 'closing' }} value={m.cash} formula="The cash account's closing balance in the trial balance." />
        </Tile>
        <Tile label="Borrowings" sub={<><Pct name={`Borrowings to NAV, ${name}`} value={m.borrowingsToNavPct} formula="Borrowings over NAV." /> of NAV</>}>
          <Fig name={`Borrowings, ${name}`} value={m.borrowings} formula="The borrowings account's closing balance: what the book owes its credit facilities." />
        </Tile>
        <Tile label={`Income · ${period}`} sub={<>gains <Fig name={`Gains, ${name}`} work={{ kind: 'pnl', group: 'gains' }} value={m.gains} formula="Realized and unrealized gains in the period, from the income accounts named for gains." /></>}>
          <span className="acct-pos"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={m.income} formula="Interest and fee income in the period, from the income accounts." /></span>
        </Tile>
        <Tile label={`P&L · ${period}`} sub={<>Return on GAV <Pct name={`Return on GAV, ${name}`} value={data.pnl.return.periodPct} formula="P&L over opening GAV." /></>}>
          <span className={signed(m.pnl)}><Fig name={`P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={m.pnl} formula="Every day's reported P&L in the period, adjustments on the day they adjust." /></span>
        </Tile>
      </div>
      <Section title={`NAV bridge and balance sheet · ${period}`}>
        <div className="acct-split-2">
          <Col title="NAV bridge" aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('ledger')}>Ledger</button>}>
            <Bars label={`NAV bridge for ${name}`} rows={bridgeRows(navSteps, floor)} floor={floor} />
            <p className="acct-muted acct-chart-note">
              {floor > 0 ? `The scale starts at ${formatMoney(floor)}. ` : ''}
              {nav.hasExpenseAccounts ? '' : 'The chart has no expense accounts, so no borrowing cost or fund expense can post. '}
              Capital calls and distributions is what moved NAV that no income or expense account explains.
            </p>
          </Col>
          <Col title={`Balance sheet · ${data.period.to}`} aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('financing')}>Financing</button>}>
            <Line label="Investments at fair value"><Fig name={`Investments, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={b.investments} formula="Amortized cost plus unrealized of every position at the end day." /></Line>
            <Line label="Cash"><Fig name={`Cash, ${name}`} work={{ kind: 'role', role: 'CASH', at: 'closing' }} value={b.cash} formula="The cash account's closing balance." /></Line>
            <Line label="Interest, PIK and fee receivable"><Fig name={`Receivables, ${name}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing' }} value={b.receivables} formula="Interest, PIK and fee receivable at the end day." /></Line>
            {b.otherAssets !== 0 && <Line label="Other assets"><Fig name={`Other assets, ${name}`} value={b.otherAssets} formula="Total assets less investments, cash and receivables." /></Line>}
            <Line label="Total assets" tone="strong"><Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={b.assets} formula="Every asset account's closing balance." /></Line>
            <Line label="Borrowings"><Fig name={`Borrowings, ${name}`} value={-b.borrowings} formula="The borrowings account, a credit." /></Line>
            <Line label="Payables and other liabilities"><Fig name={`Payables, ${name}`} work={{ kind: 'accounts', types: ['LIABILITY'], label: 'Payables and other liabilities', exceptRoles: ['BORROWINGS'] }} value={-b.payables} formula="Every other liability account, a credit." /></Line>
            <Line label="NAV" tone="strong"><Fig name={`NAV, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'NAV' }} value={b.nav} formula="Total assets less liabilities." /></Line>
            <Line label="Assets / NAV"><Text name={`Assets to NAV, ${name}`} value={b.assetsToNav == null ? null : `${b.assetsToNav.toFixed(2)}x`} formula="Total assets over NAV." /></Line>
            <Line label="Net debt after cash"><Fig name={`Net debt, ${name}`} value={b.netDebt} formula="Borrowings less cash." /></Line>
          </Col>
        </div>
      </Section>
      <Section title={`GAV story · ${period}`}>
        <div className="acct-split-2">
          <BridgeChart steps={data.bridge} name={name} />
          <BridgeTable steps={data.bridge} check={data.bridgeCheck} name={name} />
        </div>
      </Section>
      <Section title={`Portfolio · ${data.portfolio.filter((row) => !row.exited).length} positions`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Position</th><th className="num">Par</th><th className="num">Amortized cost</th><th className="num">Fair value</th><th className="num">Share of GAV</th><th className="num">Par − cost</th><th className="num">Lots</th><th>This period</th><th>Flags</th></tr></thead>
            <tbody>
              {data.portfolio.length === 0 && <tr><td colSpan={9} className="resp-note">No position has balances in this period.</td></tr>}
              {data.portfolio.map((row) => {
                const open = () => row.positionId && onOpen(row.positionId);
                return (
                  <tr key={row.positionId || row.position} className={row.positionId ? 'acct-link' : undefined} onClick={open}>
                    <td>{row.positionId ? <button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); open(); }}>{row.position}</button> : row.position}{row.exited ? <small className="acct-sub">Exited</small> : null}</td>
                    <td className="num"><Fig name={`Par, ${row.position}`} work={{ kind: 'balance', balance: 'par', at: 'closing', positionId: row.positionId || undefined }} value={row.par} formula="Face held at the end day." /></td>
                    <td className="num"><Fig name={`Amortized cost, ${row.position}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing', positionId: row.positionId || undefined }} value={row.amortizedCost} formula="Cost plus discount accreted, less premium amortized." /></td>
                    <td className="num"><Fig name={`Fair value, ${row.position}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing', positionId: row.positionId || undefined }} value={row.fairValue} formula="Amortized cost plus unrealized." /></td>
                    <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's GAV." /></td>
                    <td className="num">{row.parLessCost === 0 ? '—' : <Fig name={`Par less cost, ${row.position}`} value={row.parLessCost} formula="Par less amortized cost: discount not yet accreted, or PIK face with no cost on the Cash basis." />}</td>
                    <td className="num"><Text name={`Lots, ${row.position}`} value={row.openLots === row.lots ? String(row.lots) : `${row.openLots} of ${row.lots}`} formula="Open lots, of every lot the position has had." /></td>
                    <td>{row.moved ? <><Fig name={`Face moved, ${row.position}`} value={row.moved} formula="Face added by purchases and draws less face relieved by sales and paydowns in the period." /><small className="acct-sub">{row.movedWhat}</small></> : '—'}</td>
                    <td>{row.flags.length ? <Text name={`Flags, ${row.position}`} value={row.flags.join(', ')} formula="The kinds of flag the last run raised on this position: see Close." /> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Book</th>
                <th className="num">{formatMoney(data.portfolioTotals.par)}</th>
                <th className="num">{formatMoney(data.portfolioTotals.amortizedCost)}</th>
                <th className="num">{formatMoney(data.portfolioTotals.fairValue)}</th>
                <th className="num">100.00%</th>
                <th className="num">{formatMoney(data.portfolioTotals.parLessCost)}</th>
                <th className="num">{data.portfolioTotals.openLots}</th>
                <th>{data.portfolioTotals.moved ? formatMoney(data.portfolioTotals.moved) : ''}</th>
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
// Close

const MODES = ['REPORTING_ONLY', 'SHADOW', 'BOOK_OF_RECORD'] as const;

function CloseTab({ view, data, dates, onChanged }: BookPanelProps & { data: Data<'close'> }) {
  const name = view.bookName;
  const [through, setThrough] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lockable = view.canManage && data.coverage !== COVERAGE_LABELS.REPORTING_ONLY;
  const suggested = data.timeline?.suggestedLock || null;
  const current = view.coverage.find((row) => row.basis === view.basis && !row.positionId);

  async function run() {
    setBusy(true);
    setMessage('');
    const result = await runAccounting(view.bookId, view.basis);
    if (result.error) {
      setBusy(false);
      return setMessage(result.error);
    }
    setMessage('Queued. The books are being run; this page updates when the run finishes.');
    const before = view.lastRun?.finishedAt || '';
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const latest = await loadAccountingBook(view.bookId, view.basis, view.from, dates);
      if ((latest.view?.lastRun?.finishedAt || '') !== before) {
        setMessage('The books were run.');
        break;
      }
      if (attempt === 14) setMessage('The run is still queued. Is the worker running? Refresh later.');
    }
    setBusy(false);
    await onChanged();
  }

  async function lock(event: React.FormEvent) {
    event.preventDefault();
    const day = through || suggested;
    if (!day) return;
    setBusy(true);
    const result = await lockAccountingDay(view.bookId, view.basis, day, note.trim() || null);
    setBusy(false);
    setMessage(result.error || `Locked through ${day}.`);
    if (!result.error) {
      setThrough('');
      setNote('');
      await onChanged();
    }
  }

  const m = data.measures;
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Locked through" sub={<>Accounting starts {data.accountingStarts || 'not set'}</>}><Text name={`Locked through, ${name}`} value={data.lockedThrough || 'Not locked'} formula="Days up to it are posted and never change." /></Tile>
        <Tile label="Days open" sub={m?.accountingStarts ? `${data.lockedThrough || m.accountingStarts} to ${view.to}` : undefined}><Text name={`Days open, ${name}`} value={m ? m.daysOpen : null} formula="Days after Locked through (or from accounting start) to the end day: computed and replaced on every run." /></Tile>
        <Tile label="Days with new entries" sub={m?.entryDays.length ? `Latest ${m.entryDays[m.entryDays.length - 1]}` : 'None in the period'}><Text name={`Days with entries, ${name}`} value={m ? m.entryDays.length : data.openDaysWithEntries.length} formula="Open days in the period with computed entries." /></Tile>
        <Tile label="Last run" sub={data.lastRun ? `${new Date(data.lastRun.finishedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })} · ${data.lastRun.events} events · ${data.lastRun.entries} entries` : undefined}><Text name={`Last run, ${name}`} value={data.lastRun ? new Date(data.lastRun.finishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never run'} formula="When the last run finished." /></Tile>
        <Tile label="Changed since run" sub={data.eventsChangedSinceLastRun ? 'Run before you lock' : 'Run is current'}><Text name={`Changed since run, ${name}`} value={`${data.eventsChangedSinceLastRun} events`} formula="Events recorded or changed since the last run." /></Tile>
        <Tile label="Flags" sub={`${data.flags.blocking} blocking · ${data.flagGroups.length} ${data.flagGroups.length === 1 ? 'rule' : 'rules'}`}><Text name={`Flags, ${name}`} value={data.flags.total} formula="Flags the last run raised." /></Tile>
      </div>
      {data.timeline && (
        <Section title="Where the year stands">
          <YearTimeline timeline={data.timeline} name={name} />
          <p className="acct-muted acct-chart-note">
            {suggested ? <>Suggested lock: through <Text name={`Suggested lock, ${name}`} value={suggested} formula="The last month end before the end day, offered when no flag blocks and nothing changed since the run." />. </> : 'No lock suggested: a flag blocks, the run is not current, or the last month end is locked. '}
            {data.nextStep}
          </p>
          {data.restatedBy && <p className="resp-note">The last run restated <Fig name={`P&L restated, ${name}`} value={data.restatedBy.pnlMoved} formula="The P&L the last run moved on days the run before had computed." /> of P&L on {data.restatedBy.daysMoved} {data.restatedBy.daysMoved === 1 ? 'day' : 'days'}.</p>}
        </Section>
      )}
      <Section title="Run and lock">
        <div className="acct-split-2">
          <Col title="Run, then lock">
            {view.canManage ? (
              <>
                <div className="acct-actions"><button type="button" className="btn" disabled={busy || !lockable} onClick={() => void run()}>Run the books</button></div>
                <form className="acct-lock" onSubmit={(event) => void lock(event)}>
                  <label className="sup-field">
                    <span>Lock through</span>
                    <input className="text-input" type="date" value={through || suggested || ''} min={view.lockedThrough || undefined} max={today()} onChange={(event) => setThrough(event.target.value)} />
                  </label>
                  <label className="sup-field acct-grow">
                    <span>Note</span>
                    <input className="text-input" type="text" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional" />
                  </label>
                  <button type="submit" className="btn btn-primary" disabled={busy || !(through || suggested) || !lockable}>Lock days</button>
                </form>
                <p className="acct-muted">Locking freezes every day through the date you pick. Days after it stay open for the next run.</p>
                {message && <p className="resp-note" role="status">{message}</p>}
              </>
            ) : <p className="resp-note">You can read this book but not run or lock it.</p>}
          </Col>
          <Col title="Before you lock">
            {data.checklist.map((row) => (
              <Line key={row.key} label={row.check} tone={row.pass ? undefined : 'warn'}>
                <Text name={row.check} value={`${row.pass ? '✓ ' : ''}${row.detail}`} formula={`${row.check}: ${row.pass ? 'met' : 'not met'}.`} />
              </Line>
            ))}
            {data.cashFlowsNotTaken > 0 && <Line label="Cash flows not taken" tone="warn"><Text name="Cash flows not taken" value={`${data.cashFlowsNotTaken}: ${Object.entries(data.notTakenByReason).map(([reason, count]) => `${count} ${reason}`).join(', ')}`} formula="Cash flows in the period the engine did not take, by reason." /></Line>}
          </Col>
        </div>
      </Section>
      <Section title={`Flags from the last run · ${data.flags.total}, ${data.flags.blocking} blocking`}>
        {data.flagGroups.length === 0 ? <p className="resp-note">Nothing flagged.</p> : data.flagGroups.map((group) => (
          <div key={group.kind} className="acct-flag-group">
            <p><strong className={group.blocking ? 'acct-neg' : undefined}>{group.kind}{group.blocking ? ' · blocking' : ''}</strong> <Text name={`${group.kind} flags`} value={`${group.count} on ${group.positions} ${group.positions === 1 ? 'position' : 'positions'}`} formula="Flags of this kind from the last run, and the positions they are on." />{group.meaning ? <span className="acct-muted"> · {group.meaning}</span> : null}</p>
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>Position</th><th>What happened</th></tr></thead>
                <tbody>
                  {group.rows.map((row, index) => <tr key={index}><td>{row.position || '—'}</td><td>{row.message}</td></tr>)}
                  {group.rowsLeftOut > 0 && <tr><td colSpan={2} className="resp-note">{group.rowsLeftOut} more of the same kind.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </Section>
      <Section title="Coverage · which bases the engine keeps">
        <table className="acct-table">
          <thead><tr><th>Basis</th><th>Applies to</th><th>Coverage</th><th>Starts</th><th>Ledger</th><th>Note</th></tr></thead>
          <tbody>
            {data.coverageByBasis.rows.map((row, index) => (
              <tr key={index}><td>{row.basis}</td><td>{row.position}</td><td>{row.mode}</td><td>{row.startsOn}</td><td>{data.coverageByBasis.bases.find((item) => item.basis === row.basis)?.kept || '—'}</td><td>{row.note || '—'}</td></tr>
            ))}
          </tbody>
        </table>
        {view.canManage && <CoverageForm bookId={view.bookId} bases={view.setup.bases} initial={current ? { basis: current.basis, mode: current.mode, startsOn: current.startsOn } : undefined} onSaved={onChanged} />}
      </Section>
    </div>
  );
}

/** The year from accounting start to the end day: the locked stretch, the days with new entries and the suggested lock. */
function YearTimeline({ timeline, name }: { timeline: NonNullable<Data<'close'>['timeline']>; name: string }) {
  const start = timeline.start || timeline.to.slice(0, 4) + '-01-01';
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const months: string[] = [];
  for (let at = new Date(`${start.slice(0, 7)}-01T00:00:00Z`); at.toISOString().slice(0, 10) <= timeline.to; at.setUTCMonth(at.getUTCMonth() + 1)) {
    const text = at.toISOString().slice(0, 10);
    if (text >= start) months.push(text);
  }
  return (
    <ChartFrame label={`Where the year stands for ${name}`} height={84}>
      {({ width }) => {
        const left = 8;
        const right = 8;
        const x = (date: string) => left + ((day(date) - day(start)) / Math.max(1, day(timeline.to) - day(start))) * (width - left - right);
        const lockedTo = timeline.lockedThrough && timeline.lockedThrough >= start ? x(timeline.lockedThrough) : null;
        return (
          <>
            <rect className="acct-life-ahead" x={left} y={18} width={width - left - right} height={26} rx={2} />
            {lockedTo != null && <rect className="acct-life-held" x={left} y={18} width={Math.max(2, lockedTo - left)} height={26} rx={2} />}
            {timeline.suggestedLock && <rect className="acct-life-open" x={lockedTo ?? left} y={18} width={Math.max(2, x(timeline.suggestedLock) - (lockedTo ?? left))} height={26} rx={2} />}
            {timeline.entryDays.map((date) => <line key={date} className="acct-life-today" x1={x(date)} x2={x(date)} y1={14} y2={48} />)}
            {months.map((month, index) => (index % Math.max(1, Math.ceil(months.length / Math.max(2, Math.floor(width / 70)))) === 0
              ? <text key={month} className="acct-chart-label" x={x(month)} y={64} textAnchor="middle">{new Date(`${month}T00:00:00Z`).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}</text>
              : null))}
            <text className="acct-chart-value acct-life-text" x={left + 4} y={12}>{timeline.lockedThrough ? `Locked through ${timeline.lockedThrough}` : `Nothing locked since ${start}`}</text>
            {timeline.suggestedLock && <text className="acct-chart-label acct-life-text" x={x(timeline.suggestedLock)} y={80} textAnchor="end">{`Suggested lock ${timeline.suggestedLock}`}</text>}
            <text className="acct-chart-value acct-life-text" x={width - right} y={12} textAnchor="end">{`End day ${timeline.to}`}</text>
          </>
        );
      }}
    </ChartFrame>
  );
}

export function CoverageForm({ bookId, bases, initial, onSaved }: { bookId: string; bases: Array<{ code: string; label: string; engineReady: boolean }>; initial?: { basis: string; mode: string; startsOn: string }; onSaved: () => Promise<void> | void }) {
  const [basis, setBasis] = useState(initial?.basis || bases.find((item) => item.engineReady)?.code || 'CASH');
  const [mode, setMode] = useState(initial?.mode || 'SHADOW');
  const [startsOn, setStartsOn] = useState(initial?.startsOn || `${today().slice(0, 7)}-01`);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await setAccountingCoverage({ bookId, basis, mode, startsOn, note: note.trim() || null });
    setBusy(false);
    setMessage(result.error || 'Saved. Run the books to bring the ledger up to date.');
    if (!result.error) await onSaved();
  }

  return (
    <form className="acct-form" onSubmit={(event) => void save(event)}>
      <label className="sup-field">
        <span>Basis</span>
        <select className="text-input" value={basis} onChange={(event) => setBasis(event.target.value)}>
          {bases.map((item) => <option key={item.code} value={item.code}>{item.label}{item.engineReady ? '' : ' (reported only for now)'}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>Coverage</span>
        <select className="text-input" value={mode} onChange={(event) => setMode(event.target.value)}>
          {MODES.map((value) => <option key={value} value={value}>{COVERAGE_LABELS[value]}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>Accounting starts</span>
        <input className="text-input" type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
      </label>
      <label className="sup-field acct-grow">
        <span>Note</span>
        <input className="text-input" type="text" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional" />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !startsOn}>Save coverage</button>
      {message && <p className="resp-note acct-wide" role="status">{message}</p>}
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Positions

function PositionsStory({ view, tabs, data, part, onPart, onOpen, onLot }: BookPanelProps & { data: Data<'positions'> }) {
  const parts = bookParts(tabs);
  const m = data.measures;
  const name = view.bookName;
  const chosen = (POSITION_PART_KEYS as string[]).includes(part || '') ? (part as keyof typeof BOOK_POSITION_PARTS) : 'balances';
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label={`Opening fair value · ${view.from}`}><Fig name={`Opening fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'opening' }} value={m.openingFairValue} formula="Every position's fair value the day before the period." /></Tile>
        <Tile label="Purchases and PIK"><Fig name={`Purchases and PIK, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'added' }} value={m.added} formula="Fair value added by purchases, draws and PIK capitalized." /></Tile>
        <Tile label="Proceeds"><Fig name={`Proceeds, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'relieved' }} value={m.proceeds} formula="Fair value relieved by sales and paydowns." /></Tile>
        <Tile label="Realized · amortized · unrealized"><Fig name={`Other fair value moves, ${name}`} value={m.other} formula="Closing fair value less opening, purchases and proceeds: realized gain, amortization and the change in unrealized." /></Tile>
        <Tile label="Closing fair value" sub={m.holds ? 'Every position rolls' : 'A position does not roll'}><Fig name={`Closing fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={m.closingFairValue} formula="Every position's fair value at the end day." /></Tile>
        <Tile label="Open lots" sub={m.turningLongTerm.count ? `${m.longTerm} long-term · ${m.turningLongTerm.count} turn long-term${m.turningLongTerm.from ? ` from ${m.turningLongTerm.from}` : ''}` : `${m.longTerm} long-term`}><Text name={`Open lots, ${name}`} value={m.openLots} formula="Tax lots with face at the end day." /></Tile>
      </div>
      <Tabs keys={POSITION_PART_KEYS} labels={asLabels(BOOK_POSITION_PARTS)} tab={chosen} onTab={onPart} />
      <div hidden={chosen !== 'balances'}><PositionsTab tabs={parts} onOpen={onOpen} /></div>
      <div hidden={chosen !== 'rollforward'}><RollforwardTab tabs={parts} onOpen={onOpen} /></div>
      <div hidden={chosen !== 'lots'}><TaxLotsTab tabs={parts} onLot={onLot} /></div>
      <div hidden={chosen !== 'income'}>
        <Section title={`Income by position · ${view.from} to ${view.to}`}>
          <IncomeByPosition rows={data.income} onOpen={onOpen} />
        </Section>
      </div>
    </div>
  );
}

function IncomeByPosition({ rows, onOpen }: { rows: Data<'positions'>['income']; onOpen: (positionId: string) => void }) {
  return (
    <div className="acct-tablewrap">
      <table className="acct-table">
        <thead><tr><th>Position</th><th className="num">Cost</th><th className="num">Share of GAV</th><th className="num">Interest, PIK, accretion</th><th className="num">Fees</th><th className="num">Gains</th><th className="num">Total</th><th className="num">Contribution (bps)</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={8} className="resp-note">No position earned in the period.</td></tr>}
          {rows.map((row) => (
            <tr key={row.positionId || row.position} className={row.positionId ? 'acct-link' : undefined} onClick={() => row.positionId && onOpen(row.positionId)}>
              <td>{row.position}</td>
              <td className="num"><Fig name={`Cost, ${row.position}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing', positionId: row.positionId || undefined }} value={row.cost} formula="Amortized cost at the end day." /></td>
              <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's." /></td>
              <td className="num"><Fig name={`Interest, ${row.position}`} work={{ kind: 'pnl', group: 'income', positionId: row.positionId || undefined }} value={row.interest} formula="Interest, PIK and accretion for the period." /></td>
              <td className="num"><Fig name={`Fees, ${row.position}`} work={{ kind: 'pnl', group: 'fees', positionId: row.positionId || undefined }} value={row.fees} formula="Fee income for the period." /></td>
              <td className="num"><Fig name={`Gains, ${row.position}`} work={{ kind: 'pnl', group: 'gains', positionId: row.positionId || undefined }} value={row.gains} formula="Realized and unrealized gains, FX and other." /></td>
              <td className="num"><Fig strong name={`Total, ${row.position}`} work={{ kind: 'pnl', group: 'total', positionId: row.positionId || undefined }} value={row.total} formula="Income plus gains." /></td>
              <td className="num"><Text name={`Contribution, ${row.position}`} value={row.contributionBps == null ? null : row.contributionBps.toFixed(1)} formula="The position's P&L over the book's opening GAV, in basis points." /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Activity

function ActivityTab({ view, tabs, data, onOpen, onRollBack, onTab }: BookPanelProps & { data: Data<'activity'> }) {
  const parts = bookParts(tabs);
  const name = view.bookName;
  const c = data.cash;
  const cost = data.cost;
  const cashSteps = [
    { key: 'opening', label: `Opening cash · ${view.from}`, amount: c.opening, total: true },
    { key: 'interest', label: 'Interest received', amount: c.interest, total: false },
    { key: 'fees', label: 'Fees received', amount: c.fees, total: false },
    { key: 'returned', label: 'Repayments and sales', amount: c.returned, total: false },
    { key: 'invested', label: 'Purchases and draws', amount: c.invested, total: false },
    { key: 'borrowed', label: 'Borrowed less repaid', amount: c.borrowed, total: false },
    { key: 'borrowingCost', label: 'Borrowing cost', amount: c.borrowingCost, total: false },
    { key: 'expenses', label: 'Expenses and distributions', amount: c.expenses, total: false },
    { key: 'other', label: 'Other', amount: c.other, total: false },
    { key: 'closing', label: `Cash · ${view.to}`, amount: c.closing, total: true },
  ].filter((step) => step.total || step.amount !== 0);
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Cash in" sub="Income, repayments and sales"><Fig name={`Cash in, ${name}`} value={data.totals.cashIn} formula="Every entry's cash in, in the period." /></Tile>
        <Tile label="Cash out" sub="Purchases, draws and expenses"><Fig name={`Cash out, ${name}`} value={data.totals.cashOut} formula="Every entry's cash out, in the period." /></Tile>
        <Tile label="Net cash" sub={`From ${formatMoney(c.opening)}`}><Fig name={`Net cash, ${name}`} value={c.closing - c.opening} formula="Closing cash less opening cash." /></Tile>
        <Tile label="Positions bought"><Text name={`Positions bought, ${name}`} value={data.counts.bought} formula="Positions with a purchase or draw in the period." /></Tile>
        <Tile label="Positions repaid"><Text name={`Positions repaid, ${name}`} value={data.counts.repaid} formula="Positions with a sale or paydown in the period." /></Tile>
        <Tile label="Waiting to lock" sub={data.counts.computed ? 'Computed, can roll back' : 'Nothing open'}><Text name={`Waiting to lock, ${name}`} value={data.counts.computed} formula="Entries in the period still computed, not posted." /></Tile>
      </div>
      <Section title={`Cash and loans at cost · ${view.from} to ${view.to}`}>
        <div className="acct-split-2">
          <Col title="Cash" aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('ledger')}>Ledger</button>}>
            {cashSteps.map((step) => (
              <Line key={step.key} label={step.total ? step.label : `${step.amount >= 0 ? '+' : '−'} ${step.label}`} tone={step.total ? 'strong' : undefined}>
                <Fig name={`${step.label}, ${name}`} value={step.amount} formula={step.total ? "The cash account's balance in the trial balance." : 'The cash of every entry of this kind in the period.'} />
              </Line>
            ))}
            <p className="acct-muted">{c.check === 0 ? `Cash ties to account ${c.account}.` : <>The entries differ from account {c.account} by <Fig name={`Cash check, ${name}`} value={c.check} formula="Closing cash less opening cash and every entry's cash." />.</>}</p>
          </Col>
          <Col title="Loans at cost" aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('positions')}>Positions</button>}>
            <Line label={`Opening loans at cost · ${view.from}`} tone="strong"><Fig name={`Opening cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'opening' }} value={cost.opening} formula="Every position's amortized cost the day before the period." /></Line>
            <Line label="+ Purchases and draws"><Fig name={`Cost added, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'added' }} value={cost.added} formula="Cost added by purchases, draws and PIK capitalized." /></Line>
            <Line label="− Repayments and sales"><Fig name={`Cost relieved, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'relieved' }} value={cost.relieved} formula="Cost relieved by sales and paydowns." /></Line>
            {cost.other !== 0 && <Line label="± Accretion and other"><Fig name={`Cost other, ${name}`} value={cost.other} formula="Discount accreted, premium amortized and other moves on amortized cost." /></Line>}
            <Line label={`Loans at cost · ${view.to}`} tone="strong"><Fig name={`Closing cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing' }} value={cost.closing} formula="Every position's amortized cost at the end day." /></Line>
            <p className="acct-muted">Face is <Fig name={`Par less cost, ${name}`} value={cost.parLessCost} formula="Par less amortized cost at the end day." /> {cost.parLessCost >= 0 ? 'above' : 'below'} cost.</p>
          </Col>
        </div>
      </Section>
      <TransactionsTab tabs={parts} onOpen={onOpen} onRollBack={onRollBack} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// P&L

function PnlStory({ view, tabs, data, onOpen }: BookPanelProps & { data: Data<'pnl'> }) {
  const parts = bookParts(tabs);
  const name = view.bookName;
  const rows = data.incomeByType.map((row) => ({ key: row.cause, label: row.cause, from: 0, to: row.amount, tone: row.amount >= 0 ? 'up' as const : 'down' as const, value: row.amount }));
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Income"><span className="acct-pos"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.income} formula="Interest and fee income in the period." /></span></Tile>
        <Tile label="Expenses"><Fig name={`Expenses, ${name}`} work={{ kind: 'pnl', group: 'borrowing' }} value={data.expenses} formula="Borrowing cost and other expenses in the period, from the expense accounts." /></Tile>
        <Tile label="Gains"><Fig name={`Gains, ${name}`} work={{ kind: 'pnl', group: 'gains' }} value={data.gains} formula="Realized and unrealized gains in the period." /></Tile>
        <Tile label="Return on opening NAV"><Pct name={`Return on NAV, ${name}`} value={data.returnOnOpeningNavPct} formula="NAV's change less capital, over opening NAV." /></Tile>
        <Tile label="Income yield on loans" sub="Annualized on average cost"><Pct name={`Income yield, ${name}`} value={data.incomeYieldPct} formula="Period income over the average of opening and closing amortized cost, a year at the same pace." /></Tile>
        <Tile label="P&L"><span className={signed(data.total)}><Fig name={`P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.total} formula="Every day's reported P&L in the period." /></span></Tile>
      </div>
      <Section title={`Income by type and month · ${view.from} to ${view.to}`}>
          <Col title="By type">{rows.length ? <Bars label={`P&L by cause for ${name}`} rows={rows} /> : <p className="resp-note">No P&amp;L in the period.</p>}</Col>
          <Col title="By month">
            <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Month</th><th className="num">Interest</th><th className="num">Fees</th><th className="num">Gains</th><th className="num">Expenses</th><th className="num">Total</th></tr></thead>
              <tbody>
                {data.byMonth.map((row) => (
                  <tr key={row.month}>
                    <td>{row.month}</td>
                    <td className="num"><Fig name={`Interest, ${row.month}`} work={{ kind: 'lines', label: `Interest, PIK and accretion, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month), causes: ['INTEREST_INCOME', 'INTEREST_PURCHASED', 'INTEREST_SOLD', 'PIK_INCOME', 'AMORTIZATION'] }} value={row.interest} formula="Interest, PIK and accretion in the month." /></td>
                    <td className="num"><Fig name={`Fees, ${row.month}`} work={{ kind: 'lines', label: `Fees, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month), causes: ['FEE_INCOME', 'COMMITMENT_FEE_INCOME', 'UPFRONT_FEE', 'EXIT_FEE', 'DIVIDEND_INCOME'] }} value={row.fees} formula="Fee income in the month." /></td>
                    <td className="num"><Fig name={`Gains, ${row.month}`} work={{ kind: 'lines', label: `Gains, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month), causes: ['REALIZED_GAIN', 'UNREALIZED', 'UNREALIZED_REVERSED', 'FX_REALIZED', 'FX_REVALUATION', 'FX_UNREALIZED_REVERSED'] }} value={row.gains} formula="Realized, unrealized and FX in the month." /></td>
                    <td className="num"><Fig name={`Expenses, ${row.month}`} value={row.expenses} formula="Expenses in the month." /></td>
                    <td className="num"><Fig strong name={`Total, ${row.month}`} work={{ kind: 'lines', label: `P&L, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month) }} value={row.total} formula="The month's reported P&L." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </Col>
      </Section>
      <Section title="By position">
        <IncomeByPosition rows={data.byPosition} onOpen={onOpen} />
      </Section>
      <Section title="Day by day">
        <PnlTab tabs={parts} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Financing

function FinancingTab({ view, tabs, data }: BookPanelProps & { data: Data<'financing'> }) {
  const parts = bookParts(tabs);
  const name = view.bookName;
  const l = data.leverage;
  const first = data.facilities[0];
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Drawn" sub={first ? first.facility || undefined : 'No borrowings'}><Fig name={`Drawn, ${name}`} work={{ kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }} value={data.totals?.closing ?? 0} formula="What the book owes its credit facilities at the end day." /></Tile>
        <Tile label="Commitment"><Text name={`Commitment, ${name}`} value={first?.commitment == null ? 'Not set' : formatMoney(first.commitment)} formula="The facility's commitment on file." /></Tile>
        <Tile label="Rate"><Text name={`Rate, ${name}`} value={first?.rate?.allIn == null ? 'Not set' : `${first.rate.allIn.toFixed(2)}%`} formula="The all-in rate of the facility's last stretch: its contract, else its pricing on file." /></Tile>
        <Tile label="Interest expense"><Fig name={`Interest expense, ${name}`} work={{ kind: 'pnl', group: 'borrowing' }} value={data.totals?.expense ?? 0} formula="Interest and fee expense on the facilities in the period." /></Tile>
        <Tile label="Debt / NAV"><Pct name={`Debt to NAV, ${name}`} value={l.debtToNavPct} formula="Borrowings over NAV." /></Tile>
        <Tile label="Net debt after cash"><Fig name={`Net debt, ${name}`} value={l.netDebt} formula="Borrowings less cash." /></Tile>
      </div>
      {data.unpriced.length > 0 && (
        <div className="acct-callout" role="status">
          <strong>{data.unpriced.length === 1 ? 'A facility has no rate on file, so it costs nothing on these books.' : `${data.unpriced.length} facilities have no rate on file, so they cost nothing on these books.`}</strong>
          <p>Interest and unused fees cannot accrue, so income overstates what the fund kept.{data.hasExpenseAccounts ? '' : ' The chart has no expense accounts either, so the expense would have nowhere to post.'}</p>
        </div>
      )}
      <Section title="Leverage and what missing terms are worth">
        <div className="acct-split-2">
          <Col title="What the missing terms are worth">
            {data.missingTerms ? (
              <>
                <table className="acct-table">
                  <thead><tr><th className="num">All-in rate</th><th className="num">Expense missing</th><th className="num">Share of NAV</th><th className="num">Income net of it</th></tr></thead>
                  <tbody>
                    {data.missingTerms.map((row) => (
                      <tr key={row.ratePct}>
                        <td className="num"><Text name={`Illustrative rate ${row.ratePct}%`} value={`${row.ratePct.toFixed(2)}%`} formula="An illustrative all-in rate." /></td>
                        <td className="num"><Fig name={`Expense at ${row.ratePct}%`} value={row.expense} formula={data.missingTermsBasis || ''} /></td>
                        <td className="num"><Pct name={`Share of NAV at ${row.ratePct}%`} value={row.navSharePct} formula="The missing expense over NAV." /></td>
                        <td className="num"><Fig name={`Income net at ${row.ratePct}%`} value={row.incomeNet} formula="Income in the period less the missing expense." /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="acct-muted">Illustration only. {data.missingTermsBasis}</p>
              </>
            ) : <p className="resp-note">Every facility has a rate on file.</p>}
          </Col>
          <Col title="Leverage">
            <Line label="Investments / NAV"><Text name={`Investments to NAV, ${name}`} value={l.investmentsToNav == null ? null : `${l.investmentsToNav.toFixed(2)}x`} formula="Fair value of the investments over NAV." /></Line>
            <Line label="Total assets / NAV"><Text name={`Assets to NAV, ${name}`} value={l.assetsToNav == null ? null : `${l.assetsToNav.toFixed(2)}x`} formula="Total assets over NAV." /></Line>
            <Line label="Debt / GAV"><Pct name={`Debt to GAV, ${name}`} value={l.debtToGavPct} formula="Borrowings over GAV." /></Line>
            <Line label="Cash / borrowings"><Pct name={`Cash to borrowings, ${name}`} value={l.cashToBorrowingsPct} formula="Cash over borrowings." /></Line>
          </Col>
        </div>
      </Section>
      {data.kept ? <BorrowingsTab tabs={parts} /> : <p className="resp-note">The book borrows on no credit facility.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Ledger

function LedgerTab({ view, tabs, data, part, onPart, account, onAccount, onLot, onTab }: BookPanelProps & { data: Data<'ledger'> }) {
  const parts = bookParts(tabs);
  const name = view.bookName;
  const chosen = (LEDGER_PART_KEYS as string[]).includes(part || '') ? (part as keyof typeof BOOK_LEDGER_PARTS) : 'trialBalance';
  const tb = data.trialBalance;
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Trial balance" sub={tb ? `Debits ${formatMoney(tb.totals.debit)} = credits` : undefined}><Text name={`Trial balance, ${name}`} value={tb?.balances ? 'In balance' : 'Out of balance'} formula="Debits equal credits and every closing balance adds to zero." /></Tile>
        <Tile label="Total assets"><Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={data.byStatement.assets} formula="Every asset account's closing balance." /></Tile>
        <Tile label="Liabilities"><Fig name={`Liabilities, ${name}`} work={{ kind: 'accounts', types: ['LIABILITY'], label: 'Liabilities' }} value={data.byStatement.liabilities} formula="Every liability account's closing balance, a credit." /></Tile>
        <Tile label="Net assets"><Fig name={`Net assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'Net assets' }} value={data.byStatement.nav} formula="Total assets less liabilities." /></Tile>
        <Tile label="Entries this period" sub={data.journal ? `${data.journal.posted} posted · ${data.journal.computed} computed` : undefined}><Text name={`Entries, ${name}`} value={data.journal?.entryCount ?? null} formula="Journal entries dated in the period." /></Tile>
        <Tile label="Open lots" sub={data.lots ? `${data.lots.longTerm} long-term` : undefined}><Text name={`Open lots, ${name}`} value={data.lots?.openLots ?? null} formula="Tax lots with face at the end day." /></Tile>
      </div>
      <Tabs keys={LEDGER_PART_KEYS} labels={asLabels(BOOK_LEDGER_PARTS)} tab={chosen} onTab={onPart} />
      <div hidden={chosen !== 'trialBalance'}>
        <TrialBalanceTab tabs={parts} account={account} onAccount={onAccount} />
        <Section title="Ties to the other tabs">
          <table className="acct-table">
            <thead><tr><th>Account</th><th className="num">Closing</th><th>Should equal</th><th className="num">Figure</th><th className="num">Difference</th><th>Status</th></tr></thead>
            <tbody>
              {data.ties.length === 0 && <tr><td colSpan={6} className="resp-note">No balance account to tie.</td></tr>}
              {data.ties.map((row) => (
                <tr key={`${row.account}|${row.shouldEqual}`}>
                  <td>{row.account} {row.name}</td>
                  <td className="num"><Fig name={`${row.account} closing`} work={{ kind: 'account', account: row.account, at: 'closing' }} value={row.closing} formula="The account's closing balance in the trial balance." /></td>
                  <td><button type="button" className="acct-linkbtn" onClick={() => onTab(row.tab)}>{row.shouldEqual}</button></td>
                  <td className="num"><Fig name={row.shouldEqual} value={row.figure} formula={`The figure the ${ACCOUNTING_TAB_INFO[row.tab].label} tab shows.`} /></td>
                  <td className="num"><Fig name={`${row.account} difference`} value={row.difference} formula="Closing less the figure." /></td>
                  <td className={row.difference === 0 ? 'acct-pos' : 'acct-neg'}>{row.difference === 0 ? 'Ties' : 'Check'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
      <div hidden={chosen !== 'journal'}><JournalTab tabs={parts} /></div>
      <div hidden={chosen !== 'lots'}><TaxLotsTab tabs={parts} onLot={onLot} /></div>
    </div>
  );
}
