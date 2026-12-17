'use client';

import { ChartFrame } from '@tapestrai/ui';
import { flagTitle } from '@tapestrai/graphql/src/lib/accounting/book-stories';
import { monthLabel, PERIOD_ACTION_LABELS, type PeriodAction } from '@tapestrai/graphql/src/lib/accounting/period-close';
import { capitalNoticeCsv, capitalNoticeHtml } from '@tapestrai/graphql/src/lib/fund-accounting/notices';
import { capitalAccountCsv } from '@tapestrai/graphql/src/lib/fund-accounting/capital-accounts';
import { STATEMENT_KEYS, STATEMENT_TITLES, statementCsv, statementFileName, statementPackFileName, statementPackHtml, statementPackSheets, type Statement, type StatementKey } from '@tapestrai/graphql/src/lib/accounting/statements';
import { navStatementCsv, navStatementFileName, type NavStatementLine, type NavStatementRead } from '@tapestrai/graphql/src/lib/accounting/nav-statement';
import type { RecBind } from '@tapestrai/graphql/src/lib/fund-rec';
import { Bound, Derived, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { manualJournalDraft, type ManualJournalAction } from '@tapestrai/graphql/src/lib/accounting/manual-journals';
import { waitsForApproval } from '@tapestrai/graphql/src/lib/accounting/journal-desk';
import { HOLDING_METHODS, HOLDING_METHOD_LABELS, HOLDING_METHOD_MEANING, type HoldingMethod } from '@tapestrai/graphql/src/lib/fund-accounting/holdings';
import { FUND_BOOK_PRESETS, FUND_KEEPER_LABELS, parseAdminLedgerCsv, parseAdminTrialBalanceCsv, trialBalanceJournal, trialBalanceRef, type AdminFileEntry, type FundBookPreset, type FundKeeper } from '@tapestrai/graphql/src/lib/accounting/fund-book';
import { GL_BATCH_ACTION_LABELS, GL_GRAIN_LABELS, glBatchCsv, glBatchFileName, parseExternalChartCsv } from '@tapestrai/graphql/src/lib/accounting/gl-feed';
import { adminPackCsv, adminPackFiles, type AdminPackFileCode } from '@tapestrai/graphql/src/lib/accounting/admin-pack';
import { consolidationCsv } from '@tapestrai/graphql/src/lib/fund-accounting/consolidation';
import { investorClose } from '@tapestrai/graphql/src/lib/fund-accounting/closes';
import { capitalActivityEvents, parseCapitalActivityCsv, type CapitalActivityEvent } from '@tapestrai/graphql/src/lib/fund-accounting/capital-activity';
import { CARRY_LABELS, OWNER_KIND_LABELS } from '@tapestrai/graphql/src/lib/fund-accounting/capital';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { buildGlBatch, loadExternalAccounts, loadGlBatch, markGlBatch, setExternalLedger, setGlEntity, setGlMapping, closeAccountingPeriod, decideManualJournal, formatMoney, loadAdminEntries, loadAdminBalances, mapAdminAccount, postEntityPickup, setEntityHolding, setSellDownPlan, setFundBook, cancelCapitalEvent, cancelOwnerAllocation, keepOwnerAllocation, postReadyPickups, postFundAccrual, setCarryTerms, postCapitalEvent, postInvestorClose, setFundClass, setFundInterest, type AdminLoadResult, loadAccountingBook, lockAccountingDay, postManualJournal, runAccounting, setAccountingCoverage, today, voidManualJournal, type AccountingDates } from '@/lib/accounting';
import type { FlowSource } from '@tapestrai/graphql/src/lib/accounting/lineage';
import {
  ACCOUNTING_TAB_INFO,
  ACCOUNTING_TAB_KEYS,
  BOOK_FUND_PARTS,
  BOOK_LEDGER_PARTS,
  BOOK_POSITION_PARTS,
  bookParts,
  adminPackInput,
  COVERAGE_LABELS,
  type AccountingBookView,
  type AccountingTabKey,
  type BookTabs,
} from '@tapestrai/graphql/src/lib/accounting/tabs';
import { BorrowingsTab, JournalTab, PnlTab, RollforwardTab, TaxLotsTab, TransactionsTab, TrialBalanceTab } from './LedgerViews';
import { Bars, BridgeChart, BridgeTable, bridgeFloor, bridgeRows, signed, Tile } from './OverviewViews';
import { Col, Fig, IssueList, Line, Pct, PositionsTab, Section, Tabs, Text } from './PositionViews';
import { diffRows, mRow, toDerivation, pRow, ratioRows, sumRows, tRow, useBookSource, useWorkings, wRow, WorkingProvider } from './working';

/** The last day of a month given as YYYY-MM. */
const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * A book (the fund) told as seven stories (docs/INVESTMENT_ACCOUNTING.md, "A book's eight tabs"):
 * Overview, Close, Positions, Activity, P&L, Financing and Ledger. What each says is built in
 * packages/graphql/src/lib/accounting/book-stories.ts and tabs.ts; this file only draws it, and the
 * part views (LedgerViews, PositionViews) draw the figure sets each tab carries.
 */

type Data<K extends AccountingTabKey> = NonNullable<BookTabs[K]['data']>;
export type BookPart = keyof typeof BOOK_POSITION_PARTS | keyof typeof BOOK_LEDGER_PARTS | keyof typeof BOOK_FUND_PARTS;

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
  /** Opens the coverage form for this book (the Set up a book dialog). */
  onCoverage?: (initial?: { basis: string; mode: string; startsOn: string }) => void;
}

const POSITION_PART_KEYS = Object.keys(BOOK_POSITION_PARTS) as Array<keyof typeof BOOK_POSITION_PARTS>;
const LEDGER_PART_KEYS = Object.keys(BOOK_LEDGER_PARTS) as Array<keyof typeof BOOK_LEDGER_PARTS>;
const FUND_PART_KEYS = Object.keys(BOOK_FUND_PARTS) as Array<keyof typeof BOOK_FUND_PARTS>;
const asLabels = <K extends string>(labels: Record<K, string>) => Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, { label }])) as Record<K, { label: string }>;

export function BookPanel(props: BookPanelProps) {
  const { tabs, tab, onTab } = props;
  const loading = (what: string) => <p className="resp-note" role="status">{what}</p>;
  const source = useBookSource(props.view);
  return (
    <WorkingProvider source={source}>
      {/* Fund is shown on a fund that uses it, and while it is open, so an investment-only book keeps eight tabs. */}
      <Tabs keys={ACCOUNTING_TAB_KEYS.filter((key) => key !== 'fund' || tab === 'fund' || tabs.fund.data?.inUse)} labels={ACCOUNTING_TAB_INFO} tab={tab} onTab={onTab} />
      <div className="acct-book-tab" hidden={tab !== 'overview'}>{tabs.overview.data ? <OverviewTab {...props} data={tabs.overview.data} /> : loading('The book has no roll-forward yet. Run the books to build its story.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'close'}>{tabs.close.data ? <CloseTab {...props} data={tabs.close.data} /> : loading('Loading the close…')}</div>
      <div className="acct-book-tab" hidden={tab !== 'positions'}>{tabs.positions.data ? <PositionsStory {...props} data={tabs.positions.data} /> : loading('The position roll-forward is not available for this book yet. Run the books.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'activity'}>{tabs.activity.data ? <ActivityTab {...props} data={tabs.activity.data} /> : loading('The transactions are not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'pnl'}>{tabs.pnl.data ? <PnlStory {...props} data={tabs.pnl.data} /> : loading('The P&L is not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'financing'}>{tabs.financing.data ? <FinancingTab {...props} data={tabs.financing.data} /> : loading('The borrowings are not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'statements'}>{tabs.statements.data ? <StatementsTab {...props} data={tabs.statements.data} /> : loading('The statements need the trial balance and the roll-forward. Run the books.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'fund'}>{tabs.fund.data ? <FundTab {...props} data={tabs.fund.data} /> : loading('The fund is not read yet.')}</div>
      <div className="acct-book-tab" hidden={tab !== 'ledger'}>{tabs.ledger.data ? <LedgerTab {...props} data={tabs.ledger.data} /> : loading('The ledger is not read yet.')}</div>
    </WorkingProvider>
  );
}

// ---------------------------------------------------------------------------------------------
// Overview

function OverviewTab({ data, onTab, onOpen }: BookPanelProps & { data: Data<'overview'> }) {
  const name = data.book;
  const m = data.measures;
  const workings = useWorkings();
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
        <Tile label="Net assets · investment book" sub={<>Assets <Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={b.assets} formula="Every asset account's closing balance in the trial balance." /> less liabilities</>}>
          <Fig name={`NAV, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'NAV' }} value={m.nav} formula="Total assets less liabilities at the end day, from the trial balance. This is the investment book's net assets: management fees, fund expenses and investor capital are not booked here, so it is not the fund's NAV." />
        </Tile>
        <Tile label="GAV · investments" sub={<>From <Fig name={`Opening GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'opening' }} value={m.openingGav} formula="Fair value plus interest, PIK and fee receivable the day before the period." /> · {m.positions} positions</>}>
          <Fig name={`GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'closing' }} value={m.gav} formula="Fair value plus interest, PIK and fee receivable at the end day. Cash and borrowings are not in it." />
        </Tile>
        <Tile label="Cash" sub={<><Pct name={`Cash share of assets, ${name}`} value={m.cashSharePct} formula="Cash over total assets." rows={ratioRows('Cash', m.cash, 'Total assets', b.assets)} /> of assets</>}>
          <Fig name={`Cash, ${name}`} work={{ kind: 'role', role: 'CASH', at: 'closing' }} value={m.cash} formula="The cash account's closing balance in the trial balance." />
        </Tile>
        <Tile label="Borrowings" sub={<><Pct name={`Borrowings to NAV, ${name}`} value={m.borrowingsToNavPct} formula="Borrowings over NAV." rows={ratioRows('Borrowings', m.borrowings, 'NAV', m.nav)} /> of NAV</>}>
          <Fig name={`Borrowings, ${name}`} work={{ kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }} value={m.borrowings} formula="The borrowings account's closing balance: what the book owes its credit facilities." />
        </Tile>
        <Tile label={`Income · ${period}`} sub={<>gains <Fig name={`Gains, ${name}`} work={{ kind: 'pnl', group: 'gains' }} value={m.gains} formula="Realized and unrealized gains in the period, from the income accounts named for gains." /></>}>
          <span className="acct-pos"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={m.income} formula="Interest and fee income in the period, from the income accounts." /></span>
        </Tile>
        <Tile label={`P&L · ${period}`} sub={<>Return on GAV <Pct name={`Return on GAV, ${name}`} value={data.pnl.return.periodPct} formula="P&L over opening GAV." rows={ratioRows('P&L', m.pnl, 'Opening GAV', m.openingGav, wRow(workings, { kind: 'pnl', group: 'total' }, 'P&L', m.pnl), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Opening GAV', m.openingGav))} /></>}>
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
              Capital calls and distributions is what moved NAV that no income or expense account explains. NAV here is the investment book's net assets: no management fee, fund expense or investor capital is booked, so the administrator's NAV will differ by those.
            </p>
          </Col>
          <Col title={`Balance sheet · ${data.period.to}`} aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('financing')}>Financing</button>}>
            <Line label="Investments at fair value"><Fig name={`Investments, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={b.investments} formula="Amortized cost plus unrealized of every position at the end day." /></Line>
            <Line label="Cash"><Fig name={`Cash, ${name}`} work={{ kind: 'role', role: 'CASH', at: 'closing' }} value={b.cash} formula="The cash account's closing balance." /></Line>
            <Line label="Interest, PIK and fee receivable"><Fig name={`Receivables, ${name}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing' }} value={b.receivables} formula="Interest, PIK and fee receivable at the end day." /></Line>
            {b.otherAssets !== 0 && <Line label="Other assets"><Fig name={`Other assets, ${name}`} value={b.otherAssets} formula="Total assets less investments, cash and receivables." rows={[mRow('Total assets', b.assets), mRow('Less investments', -b.investments), mRow('Less cash', -b.cash), mRow('Less receivables', -b.receivables), mRow('= Other assets', b.otherAssets)]} /></Line>}
            <Line label="Total assets" tone="strong"><Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={b.assets} formula="Every asset account's closing balance." /></Line>
            <Line label="Borrowings"><Fig name={`Borrowings, ${name}`} work={{ kind: 'role', role: 'BORROWINGS', at: 'closing' }} value={-b.borrowings} formula="The borrowings account, a credit." /></Line>
            <Line label="Payables and other liabilities"><Fig name={`Payables, ${name}`} work={{ kind: 'accounts', types: ['LIABILITY'], label: 'Payables and other liabilities', exceptRoles: ['BORROWINGS'] }} value={-b.payables} formula="Every other liability account, a credit." /></Line>
            <Line label="NAV" tone="strong"><Fig name={`NAV, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'NAV' }} value={b.nav} formula="Total assets less liabilities." /></Line>
            <Line label="Assets / NAV"><Text name={`Assets to NAV, ${name}`} value={b.assetsToNav == null ? null : `${b.assetsToNav.toFixed(2)}x`} formula="Total assets over NAV." rows={[mRow('Total assets', b.assets), mRow('NAV', b.nav), tRow('= Total assets ÷ NAV', b.assetsToNav == null ? null : `${b.assetsToNav.toFixed(2)}x`)]} /></Line>
            <Line label="Net debt after cash"><Fig name={`Net debt, ${name}`} value={b.netDebt} formula="Borrowings less cash." rows={diffRows('Borrowings', b.borrowings, 'cash', b.cash)} /></Line>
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
                    <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's GAV." rows={ratioRows(`GAV, ${row.position}`, row.gavSharePct != null && m.gav ? (row.gavSharePct / 100) * m.gav : null, 'Book GAV', m.gav, wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }, `GAV, ${row.position}`, row.gavSharePct != null && m.gav ? (row.gavSharePct / 100) * m.gav : null), wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing' }, 'Book GAV', m.gav))} /></td>
                    <td className="num">{row.parLessCost === 0 ? '—' : <Fig name={`Par less cost, ${row.position}`} value={row.parLessCost} formula="Par less amortized cost: discount not yet accreted, or PIK face with no cost on the Cash basis." rows={diffRows('Par', row.par, 'amortized cost', row.amortizedCost, wRow(workings, { kind: 'balance', balance: 'par', at: 'closing', positionId: row.positionId || undefined }, 'Par', row.par))} />}</td>
                    <td className="num"><Text name={`Lots, ${row.position}`} value={row.openLots === row.lots ? String(row.lots) : `${row.openLots} of ${row.lots}`} formula="Open lots, of every lot the position has had." rows={[tRow('Open at the end day', row.openLots), tRow('Lots ever held', row.lots)]} /></td>
                    <td>{row.moved ? <><Fig name={`Face moved, ${row.position}`} value={row.moved} formula="Face added by purchases and draws less face relieved by sales and paydowns in the period." work={{ kind: 'balance', balance: 'par', at: 'closing', notCauses: ['OPENING'], positionId: row.positionId || undefined }} /><small className="acct-sub">{row.movedWhat}</small></> : '—'}</td>
                    <td>{row.flags.length ? <Text name={`Flags, ${row.position}`} value={row.flags.map(flagTitle).join(', ')} formula={`The kinds of flag the last run raised on this position (${row.flags.join(', ')}): see Close.`} /> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Book</th>
                <th className="num"><Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={data.portfolioTotals.par} formula="Every position's face at the end day." /></th>
                <th className="num"><Fig name={`Amortized cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing' }} value={data.portfolioTotals.amortizedCost} formula="Every position's amortized cost at the end day." /></th>
                <th className="num"><Fig name={`Fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={data.portfolioTotals.fairValue} formula="Every position's fair value at the end day." /></th>
                <th className="num">100.00%</th>
                <th className="num"><Fig name={`Par less cost, ${name}`} value={data.portfolioTotals.parLessCost} formula="Par less amortized cost, every position." rows={diffRows('Par', data.portfolioTotals.par, 'amortized cost', data.portfolioTotals.amortizedCost)} /></th>
                <th className="num"><Text name={`Open lots, ${name}`} value={data.portfolioTotals.openLots} formula="Open lots, every position." rows={data.portfolio.map((row) => tRow(row.position, row.openLots))} /></th>
                <th>{data.portfolioTotals.moved ? <Fig name={`Face moved, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing', notCauses: ['OPENING'] }} value={data.portfolioTotals.moved} formula="Face added less face relieved, every position." /> : ''}</th>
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

function CloseTab({ view, tabs, data, dates, onChanged, onCoverage, onTab }: BookPanelProps & { data: Data<'close'> }) {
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

  const closeStory = data.monthEnd || null;
  const [stepNote, setStepNote] = useState('');
  const [stepMessage, setStepMessage] = useState('');

  async function step(periodEnd: string, month: string, action: PeriodAction) {
    if ((action === 'RETURN' || action === 'REOPEN') && !stepNote.trim()) return setStepMessage(`Enter a note first: say why ${month} is ${action === 'RETURN' ? 'sent back' : 'reopened'}.`);
    setBusy(true);
    setStepMessage('');
    const result = await closeAccountingPeriod(view.bookId, view.basis, periodEnd, action, stepNote.trim() || null);
    setBusy(false);
    setStepMessage(result.error || { SUBMIT: `${month} was submitted for review.`, RETURN: `${month} was sent back.`, CLOSE: `${month} is closed and certified.`, REOPEN: `${month} is reopened. Its days stay locked: book the correction, run the books and close it again.` }[action]);
    if (!result.error) {
      setStepNote('');
      await onChanged();
    }
  }

  const m = data.measures;
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Locked through" sub={<>Accounting starts {data.accountingStarts || 'not set'}</>}><Text name={`Locked through, ${name}`} value={data.lockedThrough || 'Not locked'} formula="Days up to it are posted and never change." rows={[tRow('Accounting starts', data.accountingStarts || 'Not set'), tRow('Locked through', data.lockedThrough || 'Not locked'), tRow('End day', view.to)]} /></Tile>
        <Tile label="Days open" sub={m?.accountingStarts ? `${data.lockedThrough || m.accountingStarts} to ${view.to}` : undefined}><Text name={`Days open, ${name}`} value={m ? m.daysOpen : null} formula="Days after Locked through (or from accounting start) to the end day: computed and replaced on every run." rows={m ? [tRow('From', data.lockedThrough ? `the day after ${data.lockedThrough}` : m.accountingStarts || '—'), tRow('To', view.to), tRow('= Days open', m.daysOpen)] : undefined} /></Tile>
        <Tile label="Days with new entries" sub={m?.entryDays.length ? `Latest ${m.entryDays[m.entryDays.length - 1]}` : 'None in the period'}><Text name={`Days with entries, ${name}`} value={m ? m.entryDays.length : data.openDaysWithEntries.length} formula="Open days in the period with computed entries." rows={(m ? m.entryDays : data.openDaysWithEntries).slice(-12).reverse().map((day: string) => tRow(day, 'Has entries'))} /></Tile>
        <Tile label="Last run" sub={data.lastRun ? `${new Date(data.lastRun.finishedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })} · ${data.lastRun.events} events · ${data.lastRun.entries} entries` : undefined}><Text name={`Last run, ${name}`} value={data.lastRun ? new Date(data.lastRun.finishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never run'} formula="When the last run finished." rows={data.lastRun ? [tRow('Finished', new Date(data.lastRun.finishedAt).toLocaleString()), tRow('Events read', data.lastRun.events), tRow('Entries computed', data.lastRun.entries)] : undefined} /></Tile>
        <Tile label="Changed since run" sub={data.eventsChangedSinceLastRun ? 'Run before you lock' : 'Run is current'}><Text name={`Changed since run, ${name}`} value={`${data.eventsChangedSinceLastRun} events`} formula="Events recorded or changed since the last run." rows={[tRow('Last run finished', data.lastRun ? new Date(data.lastRun.finishedAt).toLocaleString() : 'Never'), tRow('Events recorded or changed since', data.eventsChangedSinceLastRun)]} /></Tile>
        <Tile label="Flags" sub={`${data.flags.blocking} blocking · ${data.flagGroups.length} ${data.flagGroups.length === 1 ? 'kind' : 'kinds'}`}><Text name={`Flags, ${name}`} value={data.flags.total} formula="Flags the last run raised." rows={[...data.flagGroups.map((group) => tRow(group.title, `${group.count} on ${group.positions} ${group.positions === 1 ? 'position' : 'positions'}`, group.blocking ? 'Blocking' : group.meaning || undefined)), tRow('= Flags', data.flags.total, `${data.flags.blocking} blocking`)]} /></Tile>
      </div>
      {(data.timeline || closeStory) && (
        <Section title={closeStory ? `Month-end close · ${closeStory.closedThrough ? `closed through ${monthLabel(closeStory.closedThrough)}` : 'no month closed yet'}` : 'Where the year stands'}>
          {data.timeline && <YearTimeline timeline={data.timeline} name={name} />}
          <p className="acct-muted acct-chart-note">
            {suggested ? <>Suggested lock: through <Text name={`Suggested lock, ${name}`} value={suggested} formula="The last month end before the end day, offered when no flag blocks and nothing changed since the run." />. </> : 'No lock suggested: a flag blocks, the run is not current, or the last month end is locked. '}
            {data.nextStep}
          </p>
          {closeStory && <MonthEndClose story={closeStory} name={name} busy={busy} note={stepNote} onNote={setStepNote} message={stepMessage} onStep={(periodEnd, month, action) => void step(periodEnd, month, action)} />}
          {data.restatedBy && <p className="resp-note">The last run restated <Fig name={`P&L restated, ${name}`} value={data.restatedBy.pnlMoved} formula="The P&L the last run moved on days the run before had computed." rows={data.restatedBy ? [mRow('P&L moved', data.restatedBy.pnlMoved), tRow('Days moved', data.restatedBy.daysMoved)] : undefined} /> of P&L on {data.restatedBy.daysMoved} {data.restatedBy.daysMoved === 1 ? 'day' : 'days'}.</p>}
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
            {data.cashFlowsNotTaken > 0 && <Line label="Cash flows not taken" tone="warn"><Text name="Cash flows not taken" value={`${data.cashFlowsNotTaken}: ${Object.entries(data.notTakenByReason).map(([reason, count]) => `${count} ${reason}`).join(', ')}`} formula="Cash flows in the period the engine did not take, by reason." rows={Object.entries(data.notTakenByReason).map(([reason, count]) => tRow(reason, count as number))} /></Line>}
          </Col>
        </div>
      </Section>
      <Section title={`Flags from the last run · ${data.flags.total}, ${data.flags.blocking} blocking`}>
        {data.flagGroups.length === 0 ? <p className="resp-note">Nothing flagged.</p> : data.flagGroups.map((group) => (
          <div key={group.kind} className="acct-flag-group">
            <p><strong className={group.blocking ? 'acct-neg' : undefined}>{group.title}{group.blocking ? ' · blocking' : ''}</strong> <Text name={`${group.title} flags`} value={`${group.count} on ${group.positions} ${group.positions === 1 ? 'position' : 'positions'}`} formula={`Flags of this kind (${group.kind}) from the last run, and the positions they are on.`} />{group.meaning ? <span className="acct-muted"> · {group.meaning}</span> : null}</p>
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
        {view.canManage && onCoverage && <div className="acct-actions"><button type="button" className="btn" onClick={() => onCoverage(current ? { basis: current.basis, mode: current.mode, startsOn: current.startsOn } : undefined)}>Change coverage</button>{!tabs.fund.data?.inUse && <button type="button" className="btn" onClick={() => onTab('fund')}>Set up the fund&apos;s books</button>}</div>}
      </Section>
    </div>
  );
}

/** Saves text as a file from the browser. */
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Saves the four statements as one Excel workbook, a sheet each, amounts as numbers. */
async function downloadPack(statements: Record<StatementKey, Statement>, heading: { book: string; basis: string; standing: string }, to: string) {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();
  for (const sheet of statementPackSheets(statements, heading)) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    ws['!cols'] = sheet.widths.map((wch) => ({ wch }));
    sheet.rows.forEach((row, r) => row.forEach((value, c) => {
      if (r < sheet.headerRows || c === 0 || typeof value !== 'number') return;
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell) cell.z = sheet.percentColumns[c - 1] ? '0.0%' : '#,##0.00;(#,##0.00)';
    }));
    XLSX.utils.book_append_sheet(book, ws, sheet.name);
  }
  XLSX.writeFile(book, statementPackFileName(heading.book, to, 'xlsx'));
}

/** Opens the four statements as a print view, a page each: the browser's print dialog saves it as a PDF. */
function printPack(statements: Record<StatementKey, Statement>, heading: { book: string; basis: string; standing: string }) {
  printHtml(statementPackHtml(statements, heading));
}

/** Prints a page of our own making from a hidden frame. */
function printHtml(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    window.setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}

/** The statement suite: one statement at a time, chosen in the sub-tabs, each with its download. */
/** The Statements tab's sub-tabs: the investment book's four statements, then the fund's full NAV statement. */
type StatementPart = StatementKey | 'navStatement';
const STATEMENT_PARTS: StatementPart[] = [...STATEMENT_KEYS, 'navStatement'];
const STATEMENT_PART_LABELS: Record<StatementPart, { label: string }> = { ...asLabels(STATEMENT_TITLES), navStatement: { label: 'NAV statement' } };

function StatementsTab(props: BookPanelProps & { data: Data<'statements'> }) {
  const { view, part, onPart } = props;
  if (part === 'navStatement') {
    return (
      <div className="acct-tab">
        <NavStatementPart read={view.navStatement} bookId={view.bookId} tabs={<Tabs keys={STATEMENT_PARTS} labels={STATEMENT_PART_LABELS} tab="navStatement" onTab={onPart} />} />
      </div>
    );
  }
  return <BookStatementsPart {...props} />;
}

/** How a book statement figure is worked out, in words. */
function statementFormula(row: Statement['rows'][number], chosen: StatementKey, index: number): string {
  if (row.parts) return index === 0 ? `${row.label}: worked out from the NAV chart lines listed.` : `${row.label} the day before the period, worked out the same way.`;
  if (row.account) return chosen === 'operations' ? `What account ${row.account} moved in the period, from the trial balance on Ledger.` : `Account ${row.account}'s balance in the trial balance on Ledger.`;
  if (row.line) return `The accounts under this NAV chart line, added up${chosen === 'operations' ? ': what they moved in the period' : ''}.`;
  return row.kind === 'total' ? 'The lines above it, added up.' : 'From the positions on the Overview and Positions tabs.';
}

function BookStatementsPart({ view, data, part, onPart }: BookPanelProps & { data: Data<'statements'> }) {
  const name = view.bookName;
  const chosen: StatementKey = (STATEMENT_KEYS as string[]).includes(part || '') ? (part as StatementKey) : 'assetsAndLiabilities';
  const statement: Statement = data.statements[chosen];
  const m = data.measures;
  const heading = { book: data.book, basis: data.basis, standing: data.standing };
  const tone = data.standingKey === 'CLOSED' ? ' is-ok' : data.standingKey === 'LOCKED' ? ' is-warn' : '';
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Total assets" sub={`As of ${data.period.to}`}><Fig name={`Total assets, statements, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={m.totalAssets} formula="Every asset account's closing balance." /></Tile>
        <Tile label="Total liabilities"><Fig name={`Total liabilities, statements, ${name}`} value={m.totalLiabilities} formula="Every liability account's closing balance, shown as an amount owed." /></Tile>
        <Tile label="Net assets · investment book" sub={`Was ${formatMoney(m.netAssetsOpening)} the day before ${data.period.from}`}><Fig name={`Net assets, statements, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'Net assets' }} value={m.netAssets} formula="Total assets less total liabilities. The investment book only: not the fund's NAV." rows={[mRow('Total assets', m.totalAssets), mRow('− Total liabilities', m.totalLiabilities), mRow('= Net assets', m.netAssets)]} /></Tile>
        <Tile label="From operations" sub={`${data.period.from} to ${data.period.to}`}><Fig name={`From operations, ${name}`} value={m.fromOperations} formula="Income and gains less expenses in the period: what the income and expense accounts moved." /></Tile>
        <Tile label="Investments held" sub={`Fair value ${formatMoney(m.fairValue)}`}><Text name={`Investments held, ${name}`} value={m.investments} formula="Positions with par, cost or fair value at the end day." /></Tile>
        <Tile label="Period"><span className={`acct-badge${tone}`}><Text name={`Statement standing, ${name}`} value={data.standingKey === 'CLOSED' ? 'Closed' : data.standingKey === 'LOCKED' ? 'Locked, not closed' : 'Open'} formula={data.standing} rows={[tRow('Locked through', view.lockedThrough || 'Not locked'), tRow('End day', data.period.to)]} /></span></Tile>
      </div>
      <Tabs keys={STATEMENT_PARTS} labels={STATEMENT_PART_LABELS} tab={chosen} onTab={onPart} />
      <Section title={`${statement.title} · ${statement.period}`}>
        <div className="acct-actions acct-statement-actions">
          <button type="button" className="btn" onClick={() => download(statementFileName(data.book, statement, data.period.to), statementCsv(statement, heading))}>Download CSV</button>
          <button type="button" className="btn" onClick={() => STATEMENT_KEYS.forEach((key) => download(statementFileName(data.book, data.statements[key], data.period.to), statementCsv(data.statements[key], heading)))}>Download all four</button>
          <button type="button" className="btn" onClick={() => void downloadPack(data.statements, heading, data.period.to)}>Download Excel pack</button>
          <button type="button" className="btn" onClick={() => printPack(data.statements, heading)}>Print or save as PDF</button>
          <span className="acct-muted">{data.standing}</span>
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table acct-statement">
            <thead><tr><th>{data.book} · {data.basis}</th>{statement.columns.map((column) => <th key={column.label} className="num">{column.label}</th>)}</tr></thead>
            <tbody>
              {statement.rows.map((row) => (
                <tr key={row.key} className={`is-${row.kind}`}>
                  <td style={{ paddingLeft: 12 + row.level * 18 }}>{row.kind === 'line' ? <Text name={`${statement.title} line, ${name}`} value={row.label} formula={row.account ? (row.line ? `Account ${row.account} in the chart, reporting on the NAV chart line ${row.line} (Setup > Accounts).` : `Account ${row.account} in the chart.`) : row.line ? `NAV chart line ${row.line}: the same line as on the NAV statement. ${row.parts ? 'Worked out from other lines.' : 'It adds up the accounts under it.'}` : 'A line of the statement.'} /> : row.label}</td>
                  {row.amounts.map((amount, index) => {
                    const column = statement.columns[index];
                    const what = `${row.label}, ${column.label}, ${name}`;
                    return (
                      <td key={index} className="num">
                        {amount == null ? '' : column.percent
                          ? <Pct name={what} value={amount} formula="Fair value over net assets." rows={[mRow('Net assets', m.netAssets)]} />
                          : <Fig strong={row.kind === 'total'} name={what} value={amount} work={row.account && index === 0 && chosen === 'assetsAndLiabilities' ? { kind: 'account', account: row.account, at: 'closing' } : undefined} formula={statementFormula(row, chosen, index)} rows={row.parts && index === 0 ? row.parts.map((part) => mRow(part.label, part.amount)) : undefined} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {chosen === 'scheduleOfInvestments' && m.investments === 0 && <p className="resp-note">No investment is held at the end day.</p>}
        <p className="acct-muted acct-chart-note">{statement.note}</p>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The fund's full NAV statement: the Reconciliation page's, the administrator's figure against ours.

/** A reconciliation source as the right-click sources panel opens it, on the day it was read. */
function recBind(source: RecBind): AttrBind | null {
  const bind = attrBind(source.entityId, source.domainCode, source.code, source.name, source.entityName);
  return bind && source.asOfDate ? { ...bind, asOfDate: source.asOfDate } : bind;
}

/** A NAV line's amount: dollars, a share count, or dollars a share. */
function navAmount(value: number | null | undefined, unit: NavStatementLine['unit']): string {
  if (value == null || !Number.isFinite(value)) return '';
  if (unit === 'SHARES') return Math.round(value).toLocaleString('en-US');
  if (unit === 'PER_SHARE') return `$${value.toFixed(2)}`;
  return formatMoney(value);
}

const signedNav = (value: number, unit: NavStatementLine['unit']) => `${Math.abs(value) < 0.005 ? '' : value < 0 ? '−' : '+'}${navAmount(Math.abs(value), unit)}`;

/** Rows for a figure's sources, each opening that value's sources. */
function sourceRows(label: string, sources: RecBind[], text: string): DerivationRow[] {
  return sources.length
    ? sources.map((source) => ({ label, sub: [source.entityName, source.sourceCode, source.asOfDate].filter(Boolean).join(' · ') || undefined, value: text, bind: recBind(source) }))
    : [{ label, sub: 'Not on file', value: text || '—' }];
}

/** A figure read from one attribute opens its sources; one with several opens them as rows. */
function Sourced({ name, sources, text, formula }: { name: string; sources: RecBind[]; text: string; formula: string }) {
  if (!text) return null;
  if (sources.length === 1) return <Bound bind={recBind(sources[0])} value={text}>{text}</Bound>;
  return <Derived name={name} how={() => ({ title: name, value: text, formula, rows: sourceRows(name, sources, text) })}>{text}</Derived>;
}

function NavStatementPart({ read, bookId, tabs }: { read: NavStatementRead | null | undefined; bookId: string; tabs: ReactNode }) {
  if (!read) return <>{tabs}<p className="resp-note" role="status">Reading the fund&apos;s NAV statement…</p></>;
  if (read.status === 'UNAVAILABLE') {
    return (
      <>
        {tabs}
        <p className="resp-note" role="status">No NAV statement for this fund: {read.reason}</p>
      </>
    );
  }
  const fund = read.fundName;
  const net = read.statements.find((sheet) => sheet.kind === 'BS')?.lines.filter((line) => line.role === 'TOTAL').find((line) => /net assets/i.test(line.label)) || null;
  const shown = read.statements.flatMap((sheet) => sheet.lines.filter((line) => line.role !== 'HEADER' && line.role !== 'NOTE'));
  const withVariance = shown.filter((line) => line.varianceFlagged);
  const withDrift = shown.filter((line) => line.flagged);
  const recLink = `/s/fund-rec?fund=${encodeURIComponent(bookId)}&tab=stmt`;
  return (
    <>
      <div className="acct-tiles">
        <Tile label="Net assets · administrator" sub={`At ${read.periodEnd}`}>
          <Sourced name={`Net assets, administrator, ${fund}`} sources={net?.currentSources || read.navReportedSources} text={formatMoney(net?.current ?? read.navReported)} formula="The fund administrator's net assets at the period end." />
        </Tile>
        <Tile label="Net assets · internal">
          {net?.internal != null
            ? <Sourced name={`Net assets, internal, ${fund}`} sources={net.internalSources} text={formatMoney(net.internal)} formula="Our own net assets at the period end." />
            : <Text name={`Net assets, internal, ${fund}`} value="Not on file" formula="No internal figure is on file for net assets at the period end." />}
        </Tile>
        <Tile label="Variance">
          {net?.variance != null
            ? <Derived name={`Net assets variance, ${fund}`} how={() => ({ title: `Net assets variance, ${fund}`, value: signedNav(net.variance!, 'AMOUNT'), formula: 'The administrator\'s net assets less ours.', rows: [...sourceRows('Fund admin', net.currentSources, formatMoney(net.current)), ...sourceRows('− Internal', net.internalSources, formatMoney(net.internal)), { label: '= Variance', value: signedNav(net.variance!, 'AMOUNT') }] })}><span className={net.varianceFlagged ? 'acct-neg' : undefined}>{signedNav(net.variance, 'AMOUNT')}</span></Derived>
            : <Text name={`Net assets variance, ${fund}`} value="—" formula="Needs both the administrator's and our net assets." />}
        </Tile>
        <Tile label="Prior NAV" sub={`At ${read.priorPeriodEnd}`}>
          <Sourced name={`Prior NAV, ${fund}`} sources={net?.priorSources || read.navPriorSources} text={formatMoney(net?.prior ?? read.navPrior)} formula="The administrator's net assets at the prior period end." />
        </Tile>
        <Tile label="Lines to look at" sub={`${withVariance.length} variance · ${withDrift.length} drift`}>
          <Derived name={`Lines to look at, ${fund}`} how={() => ({ title: `Lines to look at, ${fund}`, value: String(withVariance.length + withDrift.length), formula: 'Lines whose administrator and internal figures differ past the fund\'s tolerance (variance), and lines that moved from the prior period past the drift threshold with nothing to explain it (drift).', rows: [...withVariance.map((line) => ({ label: line.label, sub: 'Source variance', value: signedNav(line.variance ?? 0, line.unit) })), ...withDrift.map((line) => ({ label: line.label, sub: 'Unexplained drift', value: signedNav(line.change ?? 0, line.unit) }))] })}>{withVariance.length + withDrift.length}</Derived>
        </Tile>
        <Tile label="Period"><Text name={`NAV statement period, ${fund}`} value={read.periodLabel} formula="The fund's close period that the As Of falls in, from its close calendar. The From day does not change it." rows={[tRow('Period end', read.periodEnd), tRow('Compared with', read.priorPeriodEnd)]} /></Tile>
      </div>
      {tabs}
      <div className="acct-actions acct-statement-actions">
        <button type="button" className="btn" onClick={() => download(navStatementFileName(fund, read.periodEnd), navStatementCsv(read))}>Download CSV</button>
        <a className="btn" href={recLink}>Open in Reconciliation</a>
        <span className="acct-muted">The administrator&apos;s NAV statement against ours, as on the Reconciliation page. It carries fees, expenses and investor capital.</span>
      </div>
      {read.statements.length === 0 && <p className="resp-note">No administrator statement is on file for {read.periodLabel}.</p>}
      {read.statements.map((sheet) => (
        <Section key={sheet.kind} title={`${sheet.title} · ${read.periodLabel}`}>
          <div className="acct-tablewrap">
            <table className="acct-table acct-statement acct-nav-statement">
              <NavStatementCols />
              <thead><tr><th>{fund}</th><th className="num">Fund admin</th><th className="num">Internal</th><th className="num">Variance</th><th className="num">Prior</th><th className="num">Change</th><th className="num">%</th></tr></thead>
              <tbody>
                {sheet.lines.map((line) => <NavStatementRow key={line.id} line={line} fund={fund} kind={sheet.kind} />)}
              </tbody>
            </table>
          </div>
        </Section>
      ))}
    </>
  );
}

/**
 * One column grid for every NAV statement table, so Fund admin, Internal, Variance and the rest
 * sit at the same place down the page. The table lays out from these widths (table-layout:
 * fixed), not from each table's own figures; the line column takes what is left.
 */
function NavStatementCols() {
  return (
    <colgroup>
      <col className="acct-nav-col-line" />
      <col className="acct-nav-col-amount" />
      <col className="acct-nav-col-amount" />
      <col className="acct-nav-col-diff" />
      <col className="acct-nav-col-amount" />
      <col className="acct-nav-col-change" />
      <col className="acct-nav-col-pct" />
    </colgroup>
  );
}

function NavStatementRow({ line, fund, kind }: { line: NavStatementLine; fund: string; kind: string }) {
  const headerLike = line.role === 'HEADER' || line.role === 'NOTE';
  const rowKind = line.role === 'HEADER' ? 'is-heading' : line.role === 'TOTAL' || line.role === 'SUBTOTAL' ? 'is-total' : 'is-line';
  const unit = line.unit;
  const what = (column: string) => `${line.label}, ${column}, ${fund}`;
  const admin = headerLike ? '' : navAmount(line.current, unit);
  const internal = headerLike ? '' : navAmount(line.internal, unit);
  const prior = headerLike ? '' : navAmount(line.prior, unit);
  const variance = headerLike || line.variance == null ? '' : signedNav(line.variance, unit);
  const change = line.change == null ? '' : signedNav(line.change, unit);
  const pct = line.changePct == null ? '' : `${line.changePct >= 0 ? '+' : '−'}${Math.abs(line.changePct).toFixed(1)}%`;
  const tone = (value: number | null) => (value == null || Math.abs(value) < 0.005 ? undefined : value < 0 ? 'acct-neg' : undefined);
  return (
    <tr className={rowKind}>
      <td style={{ paddingLeft: 12 + (line.indent || 0) * 18 }}>
        <Derived name={`${line.label}, ${fund}`} how={() => ({
          title: line.label, value: line.label,
          formula: `A line of the ${kind === 'BS' ? 'statement of assets and liabilities' : kind === 'OPS' ? 'statement of operations' : kind === 'CHANGES' ? 'statement of changes in net assets' : 'statement of cash flows'}: one attribute of the fund's NAV statement, read from the fund administrator and from our own figures.`,
          rows: headerLike ? [] : [...sourceRows('Fund admin', line.currentSources, admin), ...sourceRows('Internal', line.internalSources, internal), ...sourceRows('Prior', line.priorSources, prior)],
        })}>{line.label}</Derived>
        {line.varianceFlagged && <span className="acct-badge is-warn acct-nav-flag">Source variance</span>}
        {line.flagged && <span className="acct-badge is-warn acct-nav-flag">Unexplained drift</span>}
      </td>
      <td className="num"><Sourced name={what('fund admin')} sources={line.currentSources} text={admin} formula="The fund administrator's figure at the period end." /></td>
      <td className="num"><Sourced name={what('internal')} sources={line.internalSources} text={internal} formula="Our own figure at the period end." /></td>
      <td className="num">{variance && <Derived name={what('variance')} how={() => ({ title: what('variance'), value: variance, formula: 'The administrator\'s figure less ours.', rows: [...sourceRows('Fund admin', line.currentSources, admin), ...sourceRows('− Internal', line.internalSources, internal), { label: '= Variance', value: variance }] })}><span className={tone(line.variance)}>{variance}</span></Derived>}</td>
      <td className="num"><Sourced name={what('prior')} sources={line.priorSources} text={prior} formula="The administrator's figure at the prior period end." /></td>
      <td className="num">{change && <Derived name={what('change')} how={() => ({ title: what('change'), value: change, formula: 'The administrator\'s figure less its figure at the prior period end.', rows: [...sourceRows('Fund admin', line.currentSources, admin), ...sourceRows('− Prior', line.priorSources, prior), { label: '= Change', value: change }] })}><span className={tone(line.change)}>{change}</span></Derived>}</td>
      <td className="num">{pct && <Derived name={what('change %')} how={() => ({ title: what('change %'), value: pct, formula: 'The change over the prior figure.', rows: [{ label: 'Change', value: change }, { label: '÷ Prior', value: prior }, { label: '= Change %', value: pct }] })}><span className={tone(line.changePct)}>{pct}</span></Derived>}</td>
    </tr>
  );
}

/** What has been booked against each month after the fact, and what a closed month reads now against what it read when closed. */
function PriorPeriod({ story, name }: { story: Data<'ledger'>['priorPeriod']; name: string }) {
  const when = (at: string | null) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  if (!story) return <p className="resp-note" role="status">The prior-period adjustments are not read yet.</p>;
  if (story.totals.entries === 0) return <p className="resp-note">No prior-day adjustment has been booked on this book. A change that reaches a locked day is booked in the first open day and listed here against the month it corrects.</p>;
  const t = story.totals;
  return (
    <>
      <Section title={`Closed months restated · ${t.closedMonthsRestated} of ${t.monthsCorrected} corrected`}>
        <p className="acct-muted">A month's P&L as it was closed, what was recorded against it after its close, and what it reads now. An adjustment recorded before the close is already in the closed figure.</p>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Month corrected</th><th>Close</th><th className="num">P&L as closed</th><th className="num">Adjusted after close</th><th className="num">P&L as known now</th><th className="num">Adjusted before close</th><th className="num">Net assets moved</th><th>Booked in</th></tr></thead>
            <tbody>
              {story.months.map((row) => (
                <tr key={row.month}>
                  <td><Text name={`Month corrected, ${name}`} value={row.label} formula="The month the adjustments correct: the month of the day each one names." rows={[tRow('Month end', row.month)]} /></td>
                  <td><Text name={`Close, ${row.label}, ${name}`} value={row.status || 'Before the months listed'} formula="Where the month's close stands now." rows={row.closedAt ? [tRow('Close certified', when(row.closedAt))] : undefined} /></td>
                  <td className="num">{row.pnlAsClosed == null ? <Text name={`P&L as closed, ${row.label}, ${name}`} value="Not closed" formula="The month has no close in force, so there is no certified figure to restate." /> : <Fig name={`P&L as closed, ${row.label}, ${name}`} value={row.pnlAsClosed} formula="The month's P&L certified at its close." rows={[tRow('Close certified', when(row.closedAt)), mRow('P&L as closed', row.pnlAsClosed)]} />}</td>
                  <td className="num"><Fig name={`Adjusted after close, ${row.label}, ${name}`} value={row.adjustedAfterClose} formula="The P&L of prior-day adjustments that correct this month and were recorded after its close was certified." rows={[tRow('Entries', row.entriesAfterClose), mRow('= Adjusted after close', row.adjustedAfterClose)]} /></td>
                  <td className="num">{row.pnlAsKnownNow == null ? '—' : <Fig strong name={`P&L as known now, ${row.label}, ${name}`} value={row.pnlAsKnownNow} formula="P&L as closed plus what was adjusted after the close." rows={[mRow('P&L as closed', row.pnlAsClosed), mRow('+ Adjusted after close', row.adjustedAfterClose), mRow('= P&L as known now', row.pnlAsKnownNow)]} />}</td>
                  <td className="num"><Fig name={`Adjusted before close, ${row.label}, ${name}`} value={row.adjustedBeforeClose} formula="Adjustments that correct this month and were recorded before its close (already in the closed figure), or while the month is not closed." rows={[tRow('Entries', row.entriesBeforeClose), mRow('= Adjusted before close', row.adjustedBeforeClose)]} /></td>
                  <td className="num"><Fig name={`Net assets moved, ${row.label}, ${name}`} value={row.netAssetsMoved} formula="What every adjustment correcting this month moved in assets less liabilities." /></td>
                  <td><Text name={`Booked in, ${row.label}, ${name}`} value={row.bookedIn.join(', ')} formula="The months the adjustments were booked in: the first open day when each was learned." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Schedule · by month corrected and month booked`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Month corrected</th><th>Booked in</th><th>Recorded</th><th className="num">Entries</th><th className="num">P&L</th><th className="num">Net assets</th></tr></thead>
            <tbody>
              {story.schedule.map((row, index) => (
                <tr key={index}>
                  <td><Text name={`Schedule month corrected, ${name}`} value={row.corrects} formula="The month the adjustments correct." /></td>
                  <td><Text name={`Schedule month booked, ${name}`} value={row.booked} formula="The month the adjustments were booked in." /></td>
                  <td><span className={`acct-badge${row.timing === 'AFTER_CLOSE' ? ' is-warn' : ''}`}><Text name={`Recorded, ${row.corrects} in ${row.booked}, ${name}`} value={row.timingLabel} formula="After the close: recorded after the corrected month's close was certified, so not in the closed figures. Before the close: already in them. Month not closed: nothing certified to restate." /></span></td>
                  <td className="num"><Text name={`Schedule entries, ${row.corrects} in ${row.booked}, ${name}`} value={row.entries} formula="Prior-day adjustment entries in this row." /></td>
                  <td className="num"><Fig name={`Schedule P&L, ${row.corrects} in ${row.booked}, ${name}`} value={row.pnl} formula="The entries' income and expense lines: a positive amount raises the corrected month's P&L." /></td>
                  <td className="num"><Fig name={`Schedule net assets, ${row.corrects} in ${row.booked}, ${name}`} value={row.netAssets} formula="The entries' asset and liability lines." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Entries · ${t.entries}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Booked on</th><th>Corrects</th><th>What</th><th>Recorded</th><th>Status</th><th className="num">P&L</th><th className="num">Net assets</th></tr></thead>
            <tbody>
              {story.entries.map((row) => (
                <tr key={row.entryId}>
                  <td><Text name={`Booked on, ${name}`} value={row.bookedOn} formula="The open day the adjustment was booked in." rows={[tRow('Recorded', when(row.recordedAt))]} /></td>
                  <td><Text name={`Corrects, ${name}`} value={row.corrects} formula="The locked day the adjustment corrects. Balances count it on this day." /></td>
                  <td><Text name={`Adjustment, ${row.bookedOn}, ${name}`} value={row.description} formula="The entry's description from the journal." /></td>
                  <td><Text name={`Recorded, ${row.bookedOn} for ${row.corrects}, ${name}`} value={row.timingLabel} formula="Whether it was recorded after the corrected month's close." rows={[tRow('Recorded', when(row.recordedAt))]} /></td>
                  <td><Text name={`Entry status, ${row.bookedOn}, ${name}`} value={row.status} formula="Computed until its day is locked, then posted." /></td>
                  <td className="num"><Fig name={`Entry P&L, ${row.bookedOn} for ${row.corrects}, ${name}`} value={row.pnl} formula="The entry's income and expense lines." /></td>
                  <td className="num"><Fig name={`Entry net assets, ${row.bookedOn} for ${row.corrects}, ${name}`} value={row.netAssets} formula="The entry's asset and liability lines." /></td>
                </tr>
              ))}
              {story.entriesLeftOut > 0 && <tr><td colSpan={7} className="resp-note">{story.entriesLeftOut} earlier {story.entriesLeftOut === 1 ? 'entry' : 'entries'} not listed. The schedule above counts them.</td></tr>}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

type MonthEnd = NonNullable<Data<'close'>['monthEnd']>;

/** Each ended month of the book: where its close stands, who submitted and closed it, and the step open to the reader. */
function MonthEndClose({ story, name, busy, note, onNote, message, onStep }: { story: MonthEnd; name: string; busy: boolean; note: string; onNote: (value: string) => void; message: string; onStep: (periodEnd: string, month: string, action: PeriodAction) => void }) {
  const when = (at: string | null) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const canAct = story.rows.some((row) => row.actions.length > 0);
  return (
    <div className="acct-monthend">
      <p className="acct-muted">
        {story.next ? story.next.step : 'Every ended month is closed.'}{' '}
        {story.approvalRequired ? 'Maker-checker is on: one person submits a month and a second person closes it.' : 'Maker-checker is off: one person can close a month. Turn it on in Workflows.'}
      </p>
      {story.rows.length === 0 ? <p className="resp-note">No month has ended since the books started{story.startsOn ? ` on ${story.startsOn}` : ''}.</p> : (
        <>
          {canAct && (
            <label className="sup-field acct-monthend-note">
              <span>Note for the step</span>
              <input className="text-input" type="text" value={note} onChange={(event) => onNote(event.target.value)} placeholder="Needed to send back or reopen; optional otherwise" />
            </label>
          )}
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Month</th><th>Status</th><th>Days</th><th>Submitted by</th><th>Closed by</th><th className="acct-num">Net assets at close</th><th>Last step</th><th>Step</th></tr></thead>
              <tbody>
                {story.rows.map((row) => {
                  const net = row.figures.find((figure) => figure.key === 'netAssets');
                  const trail = row.history.map((item) => tRow(`${item.label}${item.byName ? ` by ${item.byName}` : ''}`, when(item.at), item.note || undefined));
                  return (
                    <tr key={row.periodEnd}>
                      <td><Text name={`Month, ${name}`} value={row.month} formula="A month of the book, ending on its last day." rows={[tRow('Month end', row.periodEnd)]} /></td>
                      <td><span className={`acct-badge${row.status === 'CLOSED' ? ' is-ok' : row.status === 'OPEN' ? '' : ' is-warn'}`}><Text name={`Close status, ${row.month}, ${name}`} value={`${row.statusLabel}${row.version && row.version > 1 ? ` · v${row.version}` : ''}`} formula="The latest step of the month's close: Open (nothing yet, or sent back), In review (submitted), Closed (certified) or Reopened." rows={trail.length ? trail : [tRow('Steps', 'None yet')]} /></span></td>
                      <td><Text name={`Days, ${row.month}, ${name}`} value={row.locked ? 'Locked' : 'Open'} formula="Locked days are posted and never change. Closing a month locks its days first. A reopened month stays locked: a correction is a prior-day adjustment." /></td>
                      <td><Text name={`Submitted by, ${row.month}, ${name}`} value={row.preparedBy || '—'} formula="Who submitted the month for review." rows={row.preparedAt ? [tRow('Submitted', when(row.preparedAt))] : undefined} /></td>
                      <td><Text name={`Closed by, ${row.month}, ${name}`} value={row.closedBy ? `${row.closedBy} · ${when(row.closedAt)}` : '—'} formula="Who closed the month, and when. The close certifies the book for the month end." rows={row.closedKnowledgeAt ? [tRow('Closed', when(row.closedAt)), tRow('Certified with knowledge of', when(row.closedKnowledgeAt), 'Set Known to this time to read the books as they were closed.'), tRow('Version', row.version ?? 1)] : undefined} /></td>
                      <td className="acct-num">{net && typeof net.value === 'number' ? <Fig name={`Net assets at close, ${row.month}, ${name}`} value={net.value} formula="The investment book's net assets for the month end, as certified at the close. The live figure can differ after a prior-day adjustment." rows={row.figures.map((figure) => (typeof figure.value === 'number' && !['flags', 'entries'].includes(figure.key) ? mRow(figure.label, figure.value) : tRow(figure.label, String(figure.value ?? '—'))))} /> : '—'}</td>
                      <td>{row.lastStep ? <Text name={`Last step, ${row.month}, ${name}`} value={`${row.lastStep.label}${row.lastStep.byName ? ` by ${row.lastStep.byName}` : ''}${row.lastStep.note ? `: ${row.lastStep.note}` : ''}`} formula="The latest step of the month's close and its note." rows={trail} /> : '—'}</td>
                      <td>
                        {row.actions.length > 0 && <span className="acct-monthend-steps">{row.actions.map((action) => <button key={action} type="button" className={`btn btn-sm${action === 'CLOSE' || (action === 'SUBMIT' && story.approvalRequired) ? ' btn-primary' : ''}`} disabled={busy} onClick={() => onStep(row.periodEnd, row.month, action)}>{PERIOD_ACTION_LABELS[action]}</button>)}</span>}
                        {row.waitingOn && <span className="acct-muted">{row.waitingOn}</span>}
                        {row.actions.length === 0 && !row.waitingOn && '—'}
                      </td>
                    </tr>
                  );
                })}
                {story.rowsLeftOut > 0 && <tr><td colSpan={8} className="resp-note">{story.rowsLeftOut} earlier {story.rowsLeftOut === 1 ? 'month' : 'months'} not shown.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {message && <p className="resp-note" role="status">{message}</p>}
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
  const workings = useWorkings();
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label={`Opening fair value · ${view.from}`}><Fig name={`Opening fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'opening' }} value={m.openingFairValue} formula="Every position's fair value the day before the period." /></Tile>
        <Tile label="Purchases and PIK"><Fig name={`Purchases and PIK, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'added' }} value={m.added} formula="Fair value added by purchases, draws and PIK capitalized." /></Tile>
        <Tile label="Proceeds"><Fig name={`Proceeds, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'relieved' }} value={m.proceeds} formula="Fair value relieved by sales and paydowns." /></Tile>
        <Tile label="Realized · amortized · unrealized"><Fig name={`Other fair value moves, ${name}`} value={m.other} formula="Closing fair value less opening, purchases and proceeds: realized gain, amortization and the change in unrealized." rows={[mRow('Closing fair value', m.closingFairValue), mRow('Less opening fair value', -m.openingFairValue), mRow('Less purchases and PIK', -m.added), mRow('Less proceeds', -m.proceeds), wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing', notCauses: ['OPENING', 'BUY', 'DRAW', 'PIK', 'SELL', 'PAYDOWN', 'REPAYMENT'] }, '= Realized, amortized and unrealized', m.other)]} /></Tile>
        <Tile label="Closing fair value" sub={m.holds ? 'Every position rolls' : 'A position does not roll'}><Fig name={`Closing fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={m.closingFairValue} formula="Every position's fair value at the end day." /></Tile>
        <Tile label="Open lots" sub={m.turningLongTerm.count ? `${m.longTerm} long-term · ${m.turningLongTerm.count} turn long-term${m.turningLongTerm.from ? ` from ${m.turningLongTerm.from}` : ''}` : `${m.longTerm} long-term`}><Text name={`Open lots, ${name}`} value={m.openLots} formula="Tax lots with face at the end day." rows={[tRow('Open lots', m.openLots), tRow('Long-term', m.longTerm), tRow('Turn long-term in the period', m.turningLongTerm.count, m.turningLongTerm.from ? `from ${m.turningLongTerm.from}` : undefined)]} /></Tile>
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
  const workings = useWorkings();
  const bookGav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing' }) : null;
  const openingGav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening' }) : null;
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
              <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's." rows={ratioRows(`GAV, ${row.position}`, workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }) : null, 'Book GAV', bookGav, wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }, `GAV, ${row.position}`, workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }) : null), wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing' }, 'Book GAV', bookGav))} /></td>
              <td className="num"><Fig name={`Interest, ${row.position}`} work={{ kind: 'pnl', group: 'income', positionId: row.positionId || undefined }} value={row.interest} formula="Interest, PIK and accretion for the period." /></td>
              <td className="num"><Fig name={`Fees, ${row.position}`} work={{ kind: 'pnl', group: 'fees', positionId: row.positionId || undefined }} value={row.fees} formula="Fee income for the period." /></td>
              <td className="num"><Fig name={`Gains, ${row.position}`} work={{ kind: 'pnl', group: 'gains', positionId: row.positionId || undefined }} value={row.gains} formula="Realized and unrealized gains, FX and other." /></td>
              <td className="num"><Fig strong name={`Total, ${row.position}`} work={{ kind: 'pnl', group: 'total', positionId: row.positionId || undefined }} value={row.total} formula="Income plus gains." /></td>
              <td className="num"><Text name={`Contribution, ${row.position}`} value={row.contributionBps == null ? null : row.contributionBps.toFixed(1)} formula="The position's P&L over the book's opening GAV, in basis points." rows={[wRow(workings, { kind: 'pnl', group: 'total', positionId: row.positionId || undefined }, `P&L, ${row.position}`, row.total), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Book opening GAV', openingGav), tRow('= P&L ÷ opening GAV × 10,000', row.contributionBps == null ? null : `${row.contributionBps.toFixed(1)} bps`)]} /></td>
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
  const workings = useWorkings();
  const itemRows = (key: string) => (data.cashItems[key] || []).map((item) => {
    const working = workings ? workings.of({ kind: 'entry', entryId: item.entryId }, `${item.date} · ${item.type}`, item.cash) : null;
    return mRow(`${item.date} · ${item.type}`, item.cash, item.position || undefined, working ? () => toDerivation(working) : undefined);
  });
  const allItems = Object.values(data.cashItems).flat();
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
        <Tile label="Cash in" sub="Income, repayments and sales"><Fig name={`Cash in, ${name}`} value={data.totals.cashIn} formula="Every entry's cash in, in the period." rows={sumRows([['Interest received', c.interest], ['Fees received', c.fees], ['Repayments and sales', Math.max(0, c.returned)], ['Borrowed', Math.max(0, c.borrowed)], ['Other', allItems.filter((item) => item.cash > 0).reduce((acc, item) => acc + item.cash, 0) - Math.max(0, c.interest) - Math.max(0, c.fees) - Math.max(0, c.returned) - Math.max(0, c.borrowed)]].filter((part) => part[1]) as Array<[string, number]>, data.totals.cashIn, '= Cash in')} /></Tile>
        <Tile label="Cash out" sub="Purchases, draws and expenses"><Fig name={`Cash out, ${name}`} value={data.totals.cashOut} formula="Every entry's cash out, in the period." rows={sumRows([['Purchases and draws', c.invested], ['Borrowing cost', c.borrowingCost], ['Expenses and distributions', c.expenses]].filter((part) => part[1]) as Array<[string, number]>, data.totals.cashOut, '= Cash out')} /></Tile>
        <Tile label="Net cash" sub={`From ${formatMoney(c.opening)}`}><Fig name={`Net cash, ${name}`} value={c.closing - c.opening} formula="Closing cash less opening cash." rows={diffRows('Closing cash', c.closing, 'opening cash', c.opening, wRow(workings, { kind: 'role', role: 'CASH', at: 'closing' }, 'Closing cash', c.closing))} /></Tile>
        <Tile label="Positions bought"><Text name={`Positions bought, ${name}`} value={data.counts.bought} formula="Positions with a purchase or draw in the period." rows={data.positionsBought.map((position) => tRow(position, 'Bought or drawn'))} /></Tile>
        <Tile label="Positions repaid"><Text name={`Positions repaid, ${name}`} value={data.counts.repaid} formula="Positions with a sale or paydown in the period." rows={data.positionsRepaid.map((position) => tRow(position, 'Sold or paid down'))} /></Tile>
        <Tile label="Waiting to lock" sub={data.counts.computed ? 'Computed, can roll back' : 'Nothing open'}><Text name={`Waiting to lock, ${name}`} value={data.counts.computed} formula="Entries in the period still computed, not posted." rows={[tRow('Computed entries', data.counts.computed, 'Post when their day is locked on Close')]} /></Tile>
      </div>
      <Section title={`Cash and loans at cost · ${view.from} to ${view.to}`}>
        <div className="acct-split-2">
          <Col title="Cash" aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('ledger')}>Ledger</button>}>
            {cashSteps.map((step) => (
              <Line key={step.key} label={step.total ? step.label : `${step.amount >= 0 ? '+' : '−'} ${step.label}`} tone={step.total ? 'strong' : undefined}>
                <Fig name={`${step.label}, ${name}`} value={step.amount} formula={step.total ? "The cash account's balance in the trial balance." : 'The cash of every entry of this kind in the period.'} work={step.total ? { kind: 'role', role: 'CASH', at: step.key === 'opening' ? 'opening' : 'closing' } : undefined} rows={step.total ? undefined : itemRows(step.key)} />
              </Line>
            ))}
            <p className="acct-muted">{c.check === 0 ? `Cash ties to account ${c.account}.` : <>The entries differ from account {c.account} by <Fig name={`Cash check, ${name}`} value={c.check} formula="Closing cash less opening cash and every entry's cash." rows={[mRow('Closing cash', c.closing), mRow('Less opening cash', -c.opening), mRow("Less every entry's cash", -(c.closing - c.opening - c.check)), mRow('= Not explained', c.check)]} />.</>}</p>
          </Col>
          <Col title="Loans at cost" aside={<button type="button" className="acct-linkbtn" onClick={() => onTab('positions')}>Positions</button>}>
            <Line label={`Opening loans at cost · ${view.from}`} tone="strong"><Fig name={`Opening cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'opening' }} value={cost.opening} formula="Every position's amortized cost the day before the period." /></Line>
            <Line label="+ Purchases and draws"><Fig name={`Cost added, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'added' }} value={cost.added} formula="Cost added by purchases, draws and PIK capitalized." /></Line>
            <Line label="− Repayments and sales"><Fig name={`Cost relieved, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'relieved' }} value={cost.relieved} formula="Cost relieved by sales and paydowns." /></Line>
            {cost.other !== 0 && <Line label="± Accretion and other"><Fig name={`Cost other, ${name}`} value={cost.other} formula="Discount accreted, premium amortized and other moves on amortized cost." work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing', notCauses: ['OPENING', 'BUY', 'DRAW', 'PIK', 'SELL', 'PAYDOWN', 'REPAYMENT'] }} /></Line>}
            <Line label={`Loans at cost · ${view.to}`} tone="strong"><Fig name={`Closing cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing' }} value={cost.closing} formula="Every position's amortized cost at the end day." /></Line>
            <p className="acct-muted">Face is <Fig name={`Par less cost, ${name}`} value={cost.parLessCost} formula="Par less amortized cost at the end day." rows={diffRows('Par', cost.par, 'amortized cost', cost.closing, wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Par', cost.par), wRow(workings, { kind: 'balance', balance: 'amortizedCost', at: 'closing' }, 'Less amortized cost', cost.closing == null ? null : -cost.closing))} /> {cost.parLessCost >= 0 ? 'above' : 'below'} cost.</p>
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
        <Tile label="Return on opening NAV"><Pct name={`Return on NAV, ${name}`} value={data.returnOnOpeningNavPct} formula="NAV's change less capital, over opening NAV." rows={[mRow('Closing NAV', data.returnInputs.nav), mRow('Less opening NAV', -data.returnInputs.openingNav), mRow('Less capital calls and distributions', -data.returnInputs.capital), mRow('= NAV earned', data.returnInputs.nav - data.returnInputs.openingNav - data.returnInputs.capital), mRow('Opening NAV', data.returnInputs.openingNav), pRow('= NAV earned ÷ opening NAV', data.returnOnOpeningNavPct)]} /></Tile>
        <Tile label="Income yield on loans" sub="Annualized on average cost"><Pct name={`Income yield, ${name}`} value={data.incomeYieldPct} formula="Period income over the average of opening and closing amortized cost, a year at the same pace." rows={[mRow('Income', data.income), mRow('Opening amortized cost', data.returnInputs.costOpening), mRow('Closing amortized cost', data.returnInputs.costClosing), mRow('Average cost', data.returnInputs.averageCost), tRow('Days in the period', data.returnInputs.days), pRow('= Income ÷ average cost × 365 ÷ days', data.incomeYieldPct)]} /></Tile>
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
                    <td className="num"><Fig name={`Expenses, ${row.month}`} work={{ kind: 'lines', label: `Expenses, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month), causes: ['INTEREST_EXPENSE', 'UNUSED_FEE_EXPENSE', 'FUND_EXPENSE', 'MANAGEMENT_FEE_EXPENSE'] }} value={row.expenses} formula="Expenses in the month." /></td>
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
  const k = l.inputs;
  const first = data.facilities[0];
  const workings = useWorkings();
  const borrowRow = wRow(workings, { kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }, 'Borrowings', k.borrowings);
  const navRow = wRow(workings, { kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'NAV' }, 'NAV', k.nav);
  const cashRow = wRow(workings, { kind: 'role', role: 'CASH', at: 'closing' }, 'Cash', k.cash);
  const times = (value: number | null) => (value == null ? null : `${value.toFixed(2)}x`);
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Drawn" sub={first ? first.facility || undefined : 'No borrowings'}><Fig name={`Drawn, ${name}`} work={{ kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }} value={data.totals?.closing ?? 0} formula="What the book owes its credit facilities at the end day." /></Tile>
        <Tile label="Commitment"><Text name={`Commitment, ${name}`} value={first?.commitment == null ? 'Not set' : formatMoney(first.commitment)} formula="The facility's commitment on file." rows={data.facilities.map((item) => mRow(item.facility || 'Facility', item.commitment, item.commitment == null ? 'Not set' : 'Commitment on file'))} /></Tile>
        <Tile label="Rate"><Text name={`Rate, ${name}`} value={first?.rate?.allIn == null ? 'Not set' : `${first.rate.allIn.toFixed(2)}%`} formula="The all-in rate of the facility's last stretch: its contract, else its pricing on file." rows={data.facilities.map((item) => pRow(item.facility || 'Facility', item.rate?.allIn ?? null, item.rate?.allIn == null ? 'No rate on file' : 'All-in rate, last stretch'))} /></Tile>
        <Tile label="Interest expense"><Fig name={`Interest expense, ${name}`} work={{ kind: 'pnl', group: 'borrowing' }} value={data.totals?.expense ?? 0} formula="Interest and fee expense on the facilities in the period." /></Tile>
        <Tile label="Debt / NAV"><Pct name={`Debt to NAV, ${name}`} value={l.debtToNavPct} formula="Borrowings over NAV." rows={ratioRows('Borrowings', k.borrowings, 'NAV', k.nav, borrowRow, navRow)} /></Tile>
        <Tile label="Net debt after cash"><Fig name={`Net debt, ${name}`} value={l.netDebt} formula="Borrowings less cash." rows={diffRows('Borrowings', k.borrowings, 'cash', k.cash, borrowRow)} /></Tile>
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
                        <td className="num"><Text name={`Illustrative rate ${row.ratePct}%`} value={`${row.ratePct.toFixed(2)}%`} formula="An illustrative all-in rate." rows={[tRow('Rates tried', '5%, 6% and 7%', 'Illustration only: no rate is on file')]} /></td>
                        <td className="num"><Fig name={`Expense at ${row.ratePct}%`} value={row.expense} formula={data.missingTermsBasis || ''} rows={[...k.unpriced.map((item) => mRow(`${item.facility || 'Facility'} × ${row.ratePct}% × ${k.days}/360`, (item.closing * (row.ratePct / 100) * k.days) / 360, `Drawn ${formatMoney(item.closing)}`)), mRow('= Expense missing', row.expense)]} /></td>
                        <td className="num"><Pct name={`Share of NAV at ${row.ratePct}%`} value={row.navSharePct} formula="The missing expense over NAV." rows={ratioRows('Expense missing', row.expense, 'NAV', k.nav, undefined, navRow)} /></td>
                        <td className="num"><Fig name={`Income net at ${row.ratePct}%`} value={row.incomeNet} formula="Income in the period less the missing expense." rows={diffRows('Income', k.income, 'expense missing', row.expense, wRow(workings, { kind: 'pnl', group: 'income' }, 'Income', k.income))} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="acct-muted">Illustration only. {data.missingTermsBasis}</p>
              </>
            ) : <p className="resp-note">Every facility has a rate on file.</p>}
          </Col>
          <Col title="Leverage">
            <Line label="Investments / NAV"><Text name={`Investments to NAV, ${name}`} value={l.investmentsToNav == null ? null : `${l.investmentsToNav.toFixed(2)}x`} formula="Fair value of the investments over NAV." rows={[wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing' }, 'Investments at fair value', k.investments), navRow, tRow('= Investments ÷ NAV', times(l.investmentsToNav))]} /></Line>
            <Line label="Total assets / NAV"><Text name={`Assets to NAV, ${name}`} value={l.assetsToNav == null ? null : `${l.assetsToNav.toFixed(2)}x`} formula="Total assets over NAV." rows={[wRow(workings, { kind: 'accounts', types: ['ASSET'], label: 'Total assets' }, 'Total assets', k.assets), navRow, tRow('= Total assets ÷ NAV', times(l.assetsToNav))]} /></Line>
            <Line label="Debt / GAV"><Pct name={`Debt to GAV, ${name}`} value={l.debtToGavPct} formula="Borrowings over GAV." rows={ratioRows('Borrowings', k.borrowings, 'GAV', k.gav, borrowRow, wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing' }, 'GAV', k.gav))} /></Line>
            <Line label="Cash / borrowings"><Pct name={`Cash to borrowings, ${name}`} value={l.cashToBorrowingsPct} formula="Cash over borrowings." rows={ratioRows('Cash', k.cash, 'Borrowings', k.borrowings, cashRow, borrowRow)} /></Line>
          </Col>
        </div>
      </Section>
      {data.kept ? <BorrowingsTab tabs={parts} /> : <p className="resp-note">The book borrows on no credit facility.</p>}
    </div>
  );
}

/** Journals booked by hand: the form, and each journal with where it stands and what the reader may do. */
function ManualJournals({ story, view, name, onChanged }: { story: Data<'ledger'>['manualJournals']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const blank = () => [{ account: '', debit: '', credit: '' }, { account: '', debit: '', credit: '' }];
  const [date, setDate] = useState('');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState(blank);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [listMessage, setListMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The manual journals are not read yet.</p>;
  const accounts = view.setup.accounts.filter((account) => !account.isHeader && !account.isControl);
  const draft = manualJournalDraft(lines, view.setup.accounts);
  const day = date || view.to || today();
  const lockedDay = Boolean(view.lockedThrough) && day <= (view.lockedThrough as string);
  const when = (at: string | null) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const setLine = (index: number, change: Partial<{ account: string; debit: string; credit: string }>) => setLines((rows) => rows.map((row, at) => (at === index ? { ...row, ...change } : row)));

  async function book(event: React.FormEvent) {
    event.preventDefault();
    if (draft.problem) return setMessage(draft.problem);
    if (!description.trim()) return setMessage('Enter a description: say what the journal is for.');
    setBusy(true);
    const result = await postManualJournal(view.bookId, day, description.trim(), draft.lines);
    setBusy(false);
    setMessage(result.error || (story?.approvalRequired ? 'The journal waits for a second person to approve it.' : 'The journal is booked. The next run posts it.'));
    if (!result.error) {
      setDescription('');
      setLines(blank());
      await onChanged();
    }
  }

  async function act(key: string, action: ManualJournalAction) {
    if (action !== 'APPROVE' && !reason.trim()) return setListMessage(`Enter a reason first: say why the journal is ${action === 'REJECT' ? 'rejected' : 'voided'}.`);
    setBusy(true);
    setListMessage('');
    const result = action === 'VOID' ? await voidManualJournal(view.bookId, key, reason.trim()) : await decideManualJournal(view.bookId, key, action === 'APPROVE', reason.trim() || null);
    setBusy(false);
    setListMessage(result.error || { APPROVE: 'The journal is approved. The next run posts it.', REJECT: 'The journal is rejected.', VOID: 'The journal is voided. The next run takes it out of the books.' }[action]);
    if (!result.error) {
      setReason('');
      await onChanged();
    }
  }

  const c = story.counts;
  return (
    <>
      {story.canManage && (
        <Section title="New journal">
          <form className="acct-mj-form" onSubmit={(event) => void book(event)}>
            <div className="acct-form">
              <label className="sup-field">
                <span>Date</span>
                <input className="text-input" type="date" value={day} max={today()} onChange={(event) => setDate(event.target.value)} />
              </label>
              <label className="sup-field acct-grow">
                <span>Description</span>
                <input className="text-input" type="text" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What the journal is for" />
              </label>
            </div>
            <div className="acct-tablewrap">
              <table className="acct-table acct-mj-lines">
                <thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th><th aria-label="Remove" /></tr></thead>
                <tbody>
                  {lines.map((line, index) => (
                    <tr key={index}>
                      <td>
                        <select className="text-input" aria-label={`Line ${index + 1} account`} value={line.account} onChange={(event) => setLine(index, { account: event.target.value })}>
                          <option value="">Choose an account</option>
                          {accounts.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}</option>)}
                        </select>
                      </td>
                      <td className="num"><input className="text-input acct-mj-amount" inputMode="decimal" aria-label={`Line ${index + 1} debit`} value={line.debit} onChange={(event) => setLine(index, { debit: event.target.value, credit: event.target.value ? '' : line.credit })} /></td>
                      <td className="num"><input className="text-input acct-mj-amount" inputMode="decimal" aria-label={`Line ${index + 1} credit`} value={line.credit} onChange={(event) => setLine(index, { credit: event.target.value, debit: event.target.value ? '' : line.debit })} /></td>
                      <td>{lines.length > 2 && <button type="button" className="acct-linkbtn" onClick={() => setLines((rows) => rows.filter((_, at) => at !== index))}>Remove</button>}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td><button type="button" className="acct-linkbtn" onClick={() => setLines((rows) => [...rows, { account: '', debit: '', credit: '' }])}>Add a line</button></td>
                    <td className="num"><Fig strong name={`New journal debits, ${name}`} value={draft.debits} formula="The debit amounts entered on the lines above, added up." /></td>
                    <td className="num"><Fig strong name={`New journal credits, ${name}`} value={draft.credits} formula="The credit amounts entered on the lines above, added up." /></td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="acct-muted">
              Difference <Fig name={`New journal difference, ${name}`} value={draft.difference} formula="Debits less credits. A journal books only at zero." rows={[mRow('Debits', draft.debits), mRow('− Credits', draft.credits), mRow('= Difference', draft.difference)]} />.{' '}
              {lockedDay ? `${day} is locked, so the run books this in the first open day as a prior-day adjustment that names ${day}. ` : ''}
              {story.approvalRequired ? 'Maker-checker is on: a second person approves the journal before it reaches the books.' : 'The next run posts the journal as written.'}
            </p>
            <div className="acct-actions"><button type="submit" className="btn btn-primary" disabled={busy || Boolean(draft.problem) || !description.trim()}>Book journal</button></div>
            {(message || draft.lines.length > 0) && (message || draft.problem) && <p className="resp-note" role="status">{message || draft.problem}</p>}
          </form>
        </Section>
      )}
      <Section title={`Manual journals · ${c.booked} booked${c.waiting ? ` · ${c.waiting} waiting for approval` : ''}${c.voided ? ` · ${c.voided} voided or rejected` : ''}`}>
        {story.rows.length === 0 && <p className="resp-note">No journal has been booked by hand on this book.</p>}
        {story.rows.length > 0 && (
          <>
            {story.rows.some((row) => row.actions.length > 0) && (
              <label className="sup-field acct-monthend-note">
                <span>Reason (needed to reject or void)</span>
                <input className="text-input" type="text" value={reason} onChange={(event) => setReason(event.target.value)} />
              </label>
            )}
            {listMessage && <p className="resp-note" role="status">{listMessage}</p>}
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>Date</th><th>Description</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th><th>Status</th><th>Entered</th><th>Decided</th><th>Steps</th></tr></thead>
                {story.rows.map((row) => (
                  <tbody key={row.key} className="acct-mj-journal">
                    {row.lines.map((line, index) => (
                      <tr key={index}>
                        {index === 0 && (
                          <>
                            <td rowSpan={row.lines.length}><Text name={`Journal date, ${row.description}, ${name}`} value={row.date} formula={row.onLockedDay ? 'The day the journal belongs to. That day is locked, so the run books it in the first open day as a prior-day adjustment.' : 'The day the journal is booked on.'} /></td>
                            <td rowSpan={row.lines.length}><Text name={`Journal description, ${row.date}, ${name}`} value={row.description} formula="What the person who entered the journal said it is for." /></td>
                          </>
                        )}
                        <td><Text name={`Journal account, ${row.description}, ${name}`} value={`${line.account} ${line.name === line.account ? '' : line.name}`.trim()} formula="The account the line posts to, as entered." /></td>
                        <td className="num">{line.debit == null ? '' : <Fig name={`Debit ${line.account}, ${row.description}, ${name}`} value={line.debit} formula="The line's debit, as entered." />}</td>
                        <td className="num">{line.credit == null ? '' : <Fig name={`Credit ${line.account}, ${row.description}, ${name}`} value={line.credit} formula="The line's credit, as entered." />}</td>
                        {index === 0 && (
                          <>
                            <td rowSpan={row.lines.length}>
                              <span className={`acct-badge${row.standing === 'WAITING' ? ' is-warn' : ''}`}><Text name={`Journal status, ${row.description}, ${name}`} value={row.status} formula="Waiting for approval: in no balance yet. Booked: the run posts it as written. Voided or Rejected: out of the books." rows={row.note ? [tRow('Reason', row.note)] : undefined} /></span>
                              {row.note && <div className="acct-muted">{row.note}</div>}
                            </td>
                            <td rowSpan={row.lines.length}><Text name={`Journal entered by, ${row.description}, ${name}`} value={row.enteredBy || '—'} formula="Who entered the journal, and when." rows={[tRow('Entered', when(row.enteredAt))]} /><div className="acct-muted">{when(row.enteredAt)}</div></td>
                            <td rowSpan={row.lines.length}><Text name={`Journal decided by, ${row.description}, ${name}`} value={row.voidedBy || row.decidedBy || '—'} formula="Who approved, rejected or voided the journal." rows={[tRow('Approved or rejected by', row.decidedBy || '—'), tRow('Voided by', row.voidedBy || '—')]} /></td>
                            <td rowSpan={row.lines.length}>
                              <span className="acct-monthend-steps">
                                {row.actions.map((action) => <button key={action} type="button" className={`btn btn-sm${action === 'APPROVE' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => void act(row.key, action)}>{{ APPROVE: 'Approve', REJECT: 'Reject', VOID: 'Void' }[action]}</button>)}
                              </span>
                              {row.waitingOn && <span className="acct-muted">{row.waitingOn}</span>}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            {story.rowsLeftOut > 0 && <p className="resp-note">{story.rowsLeftOut} older journals are not listed.</p>}
          </>
        )}
      </Section>
    </>
  );
}

/** The fund book: who keeps each part, the NAV proof against the administrator, and its ledger loaded onto ours. */
function FundBook({ story, view, name, onChanged }: { story: Data<'fund'>['fundBook']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [parts, setParts] = useState<Record<string, FundKeeper> | null>(null);
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<{ name: string; entries: AdminFileEntry[]; lines: number; problems: string[]; note?: string } | null>(null);
  const [fileKind, setFileKind] = useState<'GL' | 'TB'>('GL');
  const [tbDay, setTbDay] = useState('');
  const [check, setCheck] = useState<AdminLoadResult | null>(null);
  const [mapTo, setMapTo] = useState<Record<string, string>>({});
  const [loadMessage, setLoadMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The fund book is not read yet.</p>;
  const now = Object.fromEntries(story.parts.map((row) => [row.part, row.keptBy])) as Record<string, FundKeeper>;
  const chosen = parts || now;
  const changed = story.parts.some((row) => chosen[row.part] !== row.keptBy);
  const preset = (Object.keys(FUND_BOOK_PRESETS) as FundBookPreset[]).find((key) => Object.entries(FUND_BOOK_PRESETS[key].parts).every(([part, keeper]) => chosen[part] === keeper)) || '';
  const startDay = from || story.parts.find((row) => row.since)?.since || view.from;
  const postable = view.setup.accounts.filter((account) => !account.isHeader);
  const when = (at: string | null) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

  async function save() {
    setBusy(true);
    const { INVESTMENTS: _kept, ...rest } = chosen;
    const result = await setFundBook(view.bookId, rest, startDay, null);
    setBusy(false);
    setMessage(result.error || 'The setting is saved. The next run reads it.');
    if (!result.error) {
      setParts(null);
      await onChanged();
    }
  }

  async function checkFile(picked: { name: string; entries: AdminFileEntry[] }) {
    setBusy(true);
    const result = await loadAdminEntries(view.bookId, { name: picked.name }, picked.entries, true);
    setBusy(false);
    setCheck(result.data);
    setLoadMessage(result.error);
  }

  async function choose(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    const text = await picked.text();
    if (fileKind === 'TB') {
      const tb = parseAdminTrialBalanceCsv(text);
      const day = tbDay || view.to || today();
      let entries: AdminFileEntry[] = [];
      const problems = [...tb.problems];
      let note = '';
      if (!problems.length) {
        setBusy(true);
        const loaded = await loadAdminBalances(view.bookId, day, trialBalanceRef(day));
        setBusy(false);
        if (loaded.error) problems.push(loaded.error);
        else if (loaded.laterJournals > 0) problems.push(`${loaded.laterJournals} ${loaded.laterJournals === 1 ? 'journal is' : 'journals are'} already loaded after ${day}. Load trial balances in date order: a later one already counts this day's movement.`);
        else {
          const worked = trialBalanceJournal(tb.rows, loaded.balances, day);
          if (worked.entry) entries = [worked.entry]; else problems.push(`Every balance already agrees with what is loaded to ${day}, so there is nothing to load.`);
          note = `Trial balance at ${day}: ${worked.accounts} accounts, ${worked.moved} moved since what was loaded${worked.absent.length ? `; ${worked.absent.length} loaded before and not in the file ${worked.absent.length === 1 ? 'is' : 'are'} taken as nil (${worked.absent.slice(0, 5).join(', ')})` : ''}.`;
        }
      }
      const next = { name: picked.name, entries, lines: entries[0]?.lines.length || 0, problems, note };
      setFile(next);
      setCheck(null);
      setLoadMessage('');
      if (!problems.length && entries.length) await checkFile(next);
      return;
    }
    const parsed = parseAdminLedgerCsv(text);
    const next = { name: picked.name, entries: parsed.entries, lines: parsed.lines, problems: parsed.problems };
    setFile(next);
    setCheck(null);
    setLoadMessage('');
    if (parsed.problems.length === 0 && parsed.entries.length > 0) await checkFile(next);
  }

  async function map(adminAccount: string) {
    const account = mapTo[adminAccount];
    if (!account || !file) return;
    setBusy(true);
    const result = await mapAdminAccount(view.bookId, adminAccount, account);
    setBusy(false);
    if (result.error) return setLoadMessage(result.error);
    await checkFile(file);
  }

  async function load() {
    if (!file) return;
    setBusy(true);
    const result = await loadAdminEntries(view.bookId, { name: file.name }, file.entries, false);
    setBusy(false);
    // Maker-checker kept the load for a second person: nothing is written until it is approved.
    const waits = waitsForApproval(result.data);
    if (waits) {
      setFile(null);
      setCheck(null);
      return setLoadMessage(`${file.name}: ${waits}`);
    }
    if (result.error || !result.data?.loaded) {
      setCheck(result.data);
      return setLoadMessage(result.error || 'The file was not loaded. See what stops it below.');
    }
    setLoadMessage(`${file.name}: ${result.data.new || 0} new, ${result.data.changed || 0} changed, ${result.data.same || 0} already loaded. Run the books to post them.`);
    setFile(null);
    setCheck(null);
    await onChanged();
  }

  const proof = story.proof;
  const ready = Boolean(file && check && !check.loaded && check.unmapped.length === 0 && check.problemCount === 0 && file.problems.length === 0);
  return (
    <>
      <Section title={`Who keeps the fund's books · ${story.settingLabel}`}>
        <p className="acct-muted">Each part of the fund's books is kept here, loaded from the administrator, or off. Investments are always kept here: they are what the fund book is built against.</p>
        <div className="acct-tablewrap">
          <table className="acct-table acct-fb-parts">
            <thead><tr><th>Part</th><th>Kept by</th><th>Since</th></tr></thead>
            <tbody>
              {story.parts.map((row) => (
                <tr key={row.part}>
                  <td><Text name={`Fund book part, ${name}`} value={row.label} formula="A part of the fund's books. Each account in the chart belongs to one." /></td>
                  <td>
                    {story.canManage && row.part !== 'INVESTMENTS'
                      ? (
                        <select className="text-input" aria-label={`${row.label} kept by`} value={chosen[row.part]} onChange={(event) => setParts({ ...chosen, [row.part]: event.target.value as FundKeeper })}>
                          {(Object.keys(FUND_KEEPER_LABELS) as FundKeeper[]).map((key) => <option key={key} value={key}>{FUND_KEEPER_LABELS[key]}</option>)}
                        </select>
                      )
                      : <Text name={`${row.label} kept by, ${name}`} value={row.keeper} formula="Kept here: booked by our own events and workflows. The administrator: loaded from its ledger. Off: not on these books." />}
                  </td>
                  <td><Text name={`${row.label} since, ${name}`} value={row.since || 'As first set up'} formula="The day this setting applies from." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {story.canManage && (
          <div className="acct-form">
            <label className="sup-field">
              <span>Setting</span>
              <select className="text-input" value={preset} onChange={(event) => { const key = event.target.value as FundBookPreset; if (key) setParts({ ...chosen, ...FUND_BOOK_PRESETS[key].parts }); }}>
                <option value="">A setting of its own</option>
                {(Object.keys(FUND_BOOK_PRESETS) as FundBookPreset[]).map((key) => <option key={key} value={key}>{FUND_BOOK_PRESETS[key].label}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>From</span>
              <input className="text-input" type="date" value={startDay} max={today()} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy || !changed} onClick={() => void save()}>Save setting</button>
          </div>
        )}
        {message && <p className="resp-note" role="status">{message}</p>}
      </Section>
      <Section title={`NAV proof · to ${story.to}`}>
        {!proof && <p className="resp-note">This fund keeps the investment book only, so no NAV is claimed. Choose Administrator-fed fund book above and load the administrator's ledger to build one.</p>}
        {proof && (
          <>
            <p className="acct-muted"><span className={`acct-badge${proof.ties ? ' is-ok' : ' is-warn'}`}><Text name={`NAV proof status, ${name}`} value={proof.ties ? 'Ties' : 'Differs'} formula="Ties when the administrator's NAV equals ours." /></span> {proof.status}</p>
            <div className="acct-tablewrap">
              <table className="acct-table acct-statement acct-fb-proof">
                <tbody>
                  <tr className="is-line"><td>Investment book, kept here</td><td className="num"><Fig name={`Investment book net assets, ${name}`} value={proof.investmentBook} formula="Assets less liabilities on the accounts kept here, from our trial balance. Clearing is shown apart." /></td></tr>
                  <tr className="is-line"><td>+ Fund accounts, from the administrator's journals</td><td className="num"><Fig name={`Fund accounts net assets, ${name}`} value={proof.fundAccounts} formula="Assets less liabilities on the accounts the administrator keeps, as its journals posted to our books." /></td></tr>
                  <tr className="is-line"><td>+ Left in clearing</td><td className="num"><Fig name={`Clearing, ${name}`} value={proof.clearing} formula="The administrator clearing account's balance: cash the administrator booked that our events have not matched, or the reverse. Nothing when every receipt is on both sides." /></td></tr>
                  <tr className="is-total"><td>= Our NAV</td><td className="num"><Fig strong name={`Our NAV, ${name}`} value={proof.ourNav} formula="Investment book plus fund accounts plus what is left in clearing." rows={[mRow('Investment book', proof.investmentBook), mRow('+ Fund accounts', proof.fundAccounts), mRow('+ Clearing', proof.clearing), mRow('= Our NAV', proof.ourNav)]} /></td></tr>
                  <tr className="is-line"><td>Administrator's NAV</td><td className="num"><Fig name={`Administrator NAV, ${name}`} value={proof.administratorNav} formula="Assets less liabilities from every journal the administrator's ledger holds to this day, on its own figures." /></td></tr>
                  <tr className="is-total"><td>Difference</td><td className="num"><Fig strong name={`NAV difference, ${name}`} value={proof.difference} formula="The administrator's NAV less ours. It can only sit on the accounts kept here, or in clearing." rows={[mRow("Administrator's NAV", proof.administratorNav), mRow('− Our NAV', proof.ourNav), mRow('= Difference', proof.difference)]} /></td></tr>
                </tbody>
              </table>
            </div>
            {proof.breaks.length > 0 && (
              <div className="acct-tablewrap">
                <table className="acct-table">
                  <thead><tr><th>Where the difference sits</th><th>Part</th><th className="num">Administrator</th><th className="num">Ours</th><th className="num">Difference</th></tr></thead>
                  <tbody>
                    {proof.breaks.map((row) => (
                      <tr key={row.account}>
                        <td><Text name={`Break account, ${name}`} value={`${row.account} ${row.name}`} formula={row.kind === 'CLEARING' ? 'What is left in clearing: a receipt on one side and not the other.' : 'An account kept here that the administrator also books.'} /></td>
                        <td><Text name={`Break part, ${row.account}, ${name}`} value={row.part} formula="The part of the fund's books the account belongs to." /></td>
                        <td className="num"><Fig name={`Administrator ${row.account}, ${name}`} value={row.administrator} formula="The administrator's journals on this account, added up to the day." /></td>
                        <td className="num"><Fig name={`Ours ${row.account}, ${name}`} work={{ kind: 'account', account: row.account, at: 'closing' }} value={row.ours} formula="The account's closing balance in our trial balance." /></td>
                        <td className="num"><Fig strong name={`Break ${row.account}, ${name}`} value={row.difference} formula={row.kind === 'CLEARING' ? 'Clearing, with its sign turned: what our NAV carries that the administrator\'s does not.' : 'The administrator\'s balance less ours.'} rows={[mRow('Administrator', row.administrator), mRow('− Ours', row.ours), mRow('= Difference', row.difference)]} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {proof.notPosted.length > 0 && <p className="resp-note">Loaded and not yet posted on {proof.notPosted.map((row) => `${row.account} ${row.name}`).join(', ')}. Run the books on the Close tab.</p>}
            {proof.unexplained !== 0 && <p className="resp-note">Not explained by the accounts above: <Fig name={`Unexplained, ${name}`} value={proof.unexplained} formula="The difference less the accounts listed. It should be nothing." />.</p>}
          </>
        )}
      </Section>
      <Section title={`Administrator's ledger · ${story.loads.length ? `${story.loads.length} ${story.loads.length === 1 ? 'file' : 'files'} loaded` : 'nothing loaded'}`}>
        {story.canManage && (
          <div className="acct-fb-load">
            <label className="sup-field">
              <span>The file is</span>
              <select className="text-input" value={fileKind} disabled={busy} onChange={(event) => { setFileKind(event.target.value as 'GL' | 'TB'); setFile(null); setCheck(null); setLoadMessage(''); }}>
                <option value="GL">General ledger detail</option>
                <option value="TB">A trial balance</option>
              </select>
            </label>
            {fileKind === 'TB' && <label className="sup-field"><span>Trial balance as of</span><input className="text-input" type="date" value={tbDay || view.to || today()} max={today()} disabled={busy} onChange={(event) => setTbDay(event.target.value)} /></label>}
            <label className="sup-field">
              <span>{fileKind === 'TB' ? 'Trial balance (CSV)' : 'General ledger detail (CSV)'}</span>
              <input className="text-input" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void choose(event)} />
            </label>
            <p className="acct-muted">{fileKind === 'TB'
              ? 'Columns: an account and a Balance (or Debit and Credit). It must add to zero. It is loaded as one journal: each account\'s balance less what is already loaded to that day. Load trial balances in date order.'
              : 'Columns: a date, an account, Debit and Credit (or one Amount), and a journal reference. Rows with the same reference are one journal.'}</p>
            {file && (
              <div className="acct-fb-file">
                {file.note && <p className="acct-muted">{file.note}</p>}
                <p><strong>{file.name}</strong>: {file.entries.length} {file.entries.length === 1 ? 'journal' : 'journals'}, {file.lines} lines{check?.firstDate ? `, ${check.firstDate} to ${check.lastDate}` : ''}.{check && check.unmapped.length === 0 && check.problemCount === 0 ? ` ${formatMoney(check.posts || 0)} of debits post to our books; ${formatMoney(check.keptBeside || 0)} are on accounts kept here and stay beside ours.` : ''}</p>
                {[...file.problems, ...(check?.problems || [])].map((problem) => <p key={problem} className="resp-note">{problem}</p>)}
                {check && check.problemCount > check.problems.length && <p className="resp-note">{check.problemCount - check.problems.length} more problems are not listed.</p>}
                {check && check.unmapped.length > 0 && (
                  <div className="acct-tablewrap">
                    <table className="acct-table">
                      <thead><tr><th>Administrator account with no mapping</th><th className="num">Lines</th><th className="num">Debits</th><th className="num">Credits</th><th>Our account</th><th aria-label="Map" /></tr></thead>
                      <tbody>
                        {check.unmapped.map((row) => (
                          <tr key={row.adminAccount}>
                            <td><Text name={`Unmapped account, ${name}`} value={row.adminAccount} formula="An account in the file with no mapping to ours. The load waits for it." /></td>
                            <td className="num"><Text name={`Unmapped lines, ${row.adminAccount}`} value={row.lines} formula="Lines in the file on this account." /></td>
                            <td className="num"><Fig name={`Unmapped debits, ${row.adminAccount}`} value={row.debits} formula="The file's debits on this account." /></td>
                            <td className="num"><Fig name={`Unmapped credits, ${row.adminAccount}`} value={row.credits} formula="The file's credits on this account." /></td>
                            <td>
                              <select className="text-input" aria-label={`Our account for ${row.adminAccount}`} value={mapTo[row.adminAccount] || ''} onChange={(event) => setMapTo({ ...mapTo, [row.adminAccount]: event.target.value })}>
                                <option value="">Choose an account</option>
                                {postable.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}</option>)}
                              </select>
                            </td>
                            <td><button type="button" className="btn btn-sm" disabled={busy || !mapTo[row.adminAccount]} onClick={() => void map(row.adminAccount)}>Map</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="acct-actions">
                  <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => void load()}>Load journals</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => { setFile(null); setCheck(null); setLoadMessage(''); }}>Clear</button>
                </div>
              </div>
            )}
          </div>
        )}
        {loadMessage && <p className="resp-note" role="status">{loadMessage}</p>}
        {story.loads.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>File</th><th>Loaded</th><th>By</th><th>Days</th><th className="num">Journals</th><th className="num">New</th><th className="num">Changed</th><th className="num">Already loaded</th></tr></thead>
              <tbody>
                {story.loads.map((row) => (
                  <tr key={row.id}>
                    <td><Text name={`Administrator file, ${name}`} value={row.file} formula="The file as it was named when loaded." /></td>
                    <td><Text name={`Loaded at, ${row.file}`} value={when(row.loadedAt)} formula="When the file was loaded." /></td>
                    <td><Text name={`Loaded by, ${row.file}`} value={row.loadedByName || '—'} formula="Who loaded the file." /></td>
                    <td><Text name={`Days, ${row.file}`} value={row.firstDate ? `${row.firstDate} to ${row.lastDate}` : '—'} formula="The first and last day of the file's journals." /></td>
                    <td className="num"><Text name={`Journals, ${row.file}`} value={row.entries} formula="Journals in the file." /></td>
                    <td className="num"><Text name={`New, ${row.file}`} value={row.new} formula="Journals this file added." /></td>
                    <td className="num"><Text name={`Changed, ${row.file}`} value={row.changed} formula="Journals this file changed: each is a new version, the one before it kept." /></td>
                    <td className="num"><Text name={`Already loaded, ${row.file}`} value={row.same} formula="Journals already on the books as this file has them: nothing was written." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title={`Administrator journals · ${story.entryCount} to ${story.to}`}>
        {story.entries.length === 0 && <p className="resp-note">No administrator journal is loaded to this day.</p>}
        {story.entries.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Date</th><th>Reference</th><th>Description</th><th>Administrator account</th><th>Our account</th><th className="num">Debit</th><th className="num">Credit</th><th>Treatment</th></tr></thead>
              {story.entries.map((entry) => (
                <tbody key={entry.ref} className="acct-mj-journal">
                  {entry.lines.map((line, index) => (
                    <tr key={index}>
                      {index === 0 && (
                        <>
                          <td rowSpan={entry.lines.length}><Text name={`Administrator journal date, ${entry.ref}`} value={entry.date} formula="The day the administrator booked the journal." /></td>
                          <td rowSpan={entry.lines.length}><Text name={`Administrator reference, ${name}`} value={entry.ref} formula="The administrator's own reference. Loading it again writes nothing; a change is a new version." rows={[tRow('Version', entry.version)]} /></td>
                          <td rowSpan={entry.lines.length}><Text name={`Administrator description, ${entry.ref}`} value={entry.description} formula="The journal's description in the file." /></td>
                        </>
                      )}
                      <td><Text name={`Administrator account, ${entry.ref}`} value={line.adminAccount} formula="The account as the administrator names it." /></td>
                      <td><Text name={`Our account, ${entry.ref}`} value={line.account} formula="The account of ours it is mapped to." /></td>
                      <td className="num">{line.amount > 0 ? <Fig name={`Debit, ${entry.ref} ${line.adminAccount}`} value={line.amount} formula="The line's debit in the file." /> : ''}</td>
                      <td className="num">{line.amount < 0 ? <Fig name={`Credit, ${entry.ref} ${line.adminAccount}`} value={-line.amount} formula="The line's credit in the file." /> : ''}</td>
                      <td><Text name={`Treatment, ${entry.ref} ${line.adminAccount}`} value={line.treatment} formula="Posted to our books: an account the administrator keeps. Kept beside ours: an account kept here, which our own events book; it is the administrator's side of the NAV proof." /></td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
        {story.entriesLeftOut > 0 && <p className="resp-note">{story.entriesLeftOut} earlier journals are not listed. The proof counts them.</p>}
      </Section>
    </>
  );
}

const CAPITAL_FORMS = { COMMITMENT: 'Commitment', CALL: 'Capital call', RECEIPT: 'Call received', DISTRIBUTION: 'Distribution', PAYMENT: 'Distribution paid', TRANSFER: 'Transfer between owners', SUBSCRIPTION: 'Subscription for units', REDEMPTION: 'Redemption of units', CLOSE: 'Investor close', FILE: 'Capital activity file', OWNER: 'Owner', CLASS: 'Class' } as const;
type CapitalForm = keyof typeof CAPITAL_FORMS;

/** The fund's owners: each interest's capital account, the classes and their terms, the capital events, and the form that records them. */
function Capital({ story, view, name, onChanged }: { story: Data<'fund'>['capital']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [form, setForm] = useState<CapitalForm>('CALL');
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [eventMessage, setEventMessage] = useState('');
  const [admit, setAdmit] = useState<Array<{ interest: string; amount: number }>>([]);
  const [activity, setActivity] = useState<{ name: string; rows: number; events: CapitalActivityEvent[]; problems: string[] } | null>(null);
  if (!story) return <p className="resp-note" role="status">The owners are not read yet. Set a period above the tabs.</p>;
  const set = (key: string) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((now) => ({ ...now, [key]: event.target.value }));
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  const owners = story.interests.filter((row) => row.status === 'ACTIVE');
  const classes = story.classes.filter((row) => row.status === 'ACTIVE');
  const period = `${story.period.from} to ${story.period.to}`;

  const closeRate = Number(f.rate || 0) / 100;
  const closing = form === 'CLOSE' && admit.length
    ? investorClose({
        date: f.date || today(), rate: Number.isFinite(closeRate) && closeRate > 0 ? closeRate : 0, interestTo: f.interestTo === 'FUND' ? 'FUND' : 'EARLIER_OWNERS', feeCatchUp: f.catchUp === 'yes',
        owners: owners.map((row) => ({ code: row.code, owner: row.owner, commitment: row.commitment, calledInside: row.calledInside, feeRate: row.feeRate })),
        admissions: admit, calls: story.calls, firstClose: story.firstClose,
      })
    : null;

  function addToClose() {
    const amount = Number((f.amount || '').replace(/,/g, ''));
    if (!f.owner || !(amount > 0)) return setMessage('Choose the owner and give the commitment it adds.');
    setAdmit((now) => [...now.filter((row) => row.interest !== f.owner), { interest: f.owner, amount }]);
    setF((now) => ({ ...now, owner: '', amount: '' }));
    setMessage('');
  }

  async function chooseActivity(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    const parsed = parseCapitalActivityCsv(await picked.text());
    const worked = capitalActivityEvents(parsed.rows, story!, picked.name);
    setActivity({ name: picked.name, rows: worked.rows, events: worked.events, problems: [...parsed.problems, ...worked.problems] });
    setMessage('');
  }

  /** Records the file's events oldest first, each checked on the server like any other; it stops at the first one refused. */
  async function recordActivity() {
    if (!activity || !activity.events.length || activity.problems.length) return setMessage('Choose a file that reads with no problem first.');
    setBusy(true);
    let recorded = 0;
    let waiting = 0;
    let refused = '';
    for (const item of activity.events) {
      const result = await postCapitalEvent(view.bookId, { kind: item.kind, date: item.date, lines: item.lines.map((line) => ({ interest: line.interest, amount: line.amount })), detail: item.detail, key: item.key });
      if (result.error) { refused = `${CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} on ${item.date} was refused: ${result.error}`; break; }
      recorded += 1;
      if (waitsForApproval(result.data)) waiting += 1;
    }
    setBusy(false);
    setMessage(refused
      ? `${recorded} of ${activity.events.length} events are recorded. ${refused} Nothing after it was recorded.`
      : waiting ? `${activity.name}: ${waiting} of ${recorded} events wait for a second person to approve them in Accounting > Journals > Inbox; nothing of those is booked until then.`
        : `${activity.name}: ${recorded} ${recorded === 1 ? 'event is' : 'events are'} recorded.${story!.keptBy === 'OURS' ? ' The next run posts them to the ledger.' : ''}`);
    if (!refused) setActivity(null);
    if (recorded) await onChanged();
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (form === 'FILE') return recordActivity();
    const amount = Number((f.amount || '').replace(/,/g, ''));
    const date = f.date || today();
    let result: { error?: string | null; data?: unknown };
    let done = '';
    if (form === 'CLOSE') {
      if (!closing) return setMessage('Add at least one owner to the close.');
      if (!closing.canBook) return setMessage(closing.problems[0] || 'The close books nothing.');
      setBusy(true);
      result = await postInvestorClose(view.bookId, { date, admissions: admit, rate: closing.rate, interestTo: closing.interestTo, feeCatchUp: f.catchUp === 'yes' });
      done = `The close is booked as ${closing.events.length} capital events.`;
      if (!result.error) setAdmit([]);
    } else if (form === 'CLASS') {
      if (!f.code || !f.name) return setMessage('A class needs a code and a name.');
      const fee = (f.fee || '').trim() === '' ? null : Number(f.fee) / 100;
      if (fee !== null && (!Number.isFinite(fee) || fee < 0 || fee > 1)) return setMessage('Management fee is a yearly percentage, or empty for a class that pays none.');
      setBusy(true);
      result = await setFundClass(view.bookId, { code: f.code, name: f.name, feeRate: fee, feeBase: f.feeBase || 'COMMITMENT', carry: f.carry || 'PAYS', measure: f.measure || 'CAPITAL' });
      done = `Class ${f.code.toUpperCase()} is saved.`;
    } else if (form === 'OWNER') {
      if (!f.code || !f.name) return setMessage('An owner needs a code and a name.');
      if (!(f.classCode || classes[0]?.code)) return setMessage('Add a class first.');
      const side = (f.sideFee || '').trim();
      const sideRate = side === '' ? null : Number(side) / 100;
      if (f.sideLetter === 'yes' && sideRate !== null && (!Number.isFinite(sideRate) || sideRate < 0 || sideRate > 1)) return setMessage('The side letter fee is a yearly percentage, or empty for no fee.');
      setBusy(true);
      result = await setFundInterest(view.bookId, { code: f.code, ownerName: f.name, ownerKind: f.kind || 'INVESTOR', classCode: f.classCode || classes[0].code, feeOverride: f.sideLetter === 'yes', feeRate: f.sideLetter === 'yes' ? sideRate : null, admittedOn: date });
      done = `${f.name} is saved.`;
    } else if (form === 'TRANSFER') {
      setBusy(true);
      result = await postCapitalEvent(view.bookId, { kind: 'TRANSFER', date, detail: { from: f.from || '', to: f.to || '', fraction: Number(f.percent) / 100, note: f.note || null } });
      done = 'The transfer is recorded.';
    } else if (form === 'SUBSCRIPTION' || form === 'REDEMPTION') {
      const price = Number(f.price);
      if (!f.owner || !(amount > 0) || !(price > 0)) return setMessage('Choose the owner and give the amount and the price a unit.');
      setBusy(true);
      result = await postCapitalEvent(view.bookId, {
        kind: form === 'SUBSCRIPTION' ? 'CALL' : 'DISTRIBUTION', date, lines: [{ interest: f.owner, amount }],
        detail: { unitPrice: price, note: f.note || null, ...(form === 'SUBSCRIPTION' ? { purpose: 'Subscription', outsideCommitment: true } : { character: 'Redemption' }) },
      });
      done = `The ${form === 'SUBSCRIPTION' ? 'subscription' : 'redemption'} is recorded: ${(amount / price).toLocaleString(undefined, { maximumFractionDigits: 6 })} units at ${price.toLocaleString(undefined, { maximumFractionDigits: 6 })} a unit.`;
    } else if (form === 'CALL' || form === 'DISTRIBUTION') {
      if (!(amount > 0)) return setMessage('Give the total amount.');
      setBusy(true);
      result = await postCapitalEvent(view.bookId, {
        kind: form, date, amount,
        detail: { classCodes: f.classCode ? [f.classCode] : null, note: f.note || null, ...(form === 'CALL' ? { purpose: f.purpose || 'Investment', dueDate: f.due || null, outsideCommitment: f.flag === 'yes' } : { character: f.purpose || 'Return of capital', recallable: f.flag === 'yes' }) },
      });
      done = `The ${form === 'CALL' ? 'call' : 'distribution'} is recorded and shared among the owners by commitment.`;
    } else {
      const everyone = !f.owner && form !== 'COMMITMENT';
      const lines = everyone
        ? owners.map((row) => ({ interest: row.code, amount: form === 'RECEIPT' ? row.receivable : row.payable })).filter((line) => line.amount > 0)
        : [{ interest: f.owner || '', amount }];
      if (!everyone && (!f.owner || !Number.isFinite(amount) || amount === 0)) return setMessage('Choose the owner and give the amount.');
      if (everyone && !lines.length) return setMessage(form === 'RECEIPT' ? 'No owner owes anything on calls.' : 'No distribution is waiting to be paid.');
      setBusy(true);
      result = await postCapitalEvent(view.bookId, { kind: form, date, lines, detail: { note: f.note || null } });
      done = `${CAPITAL_FORMS[form]} is recorded.`;
    }
    setBusy(false);
    setMessage(result.error || waitsForApproval(result.data) || `${done} ${story!.keptBy === 'OURS' && !['CLASS', 'OWNER', 'COMMITMENT', 'TRANSFER'].includes(form) ? 'The next run posts it to the ledger.' : ''}`.trim());
    if (!result.error) {
      setF({});
      await onChanged();
    }
  }

  async function cancel(key: string, label: string) {
    const reason = (f[`why:${key}`] || '').trim();
    if (!reason) return setEventMessage('Give the reason beside the event, then choose Cancel event.');
    setBusy(true);
    const result = await cancelCapitalEvent(view.bookId, key, reason);
    setBusy(false);
    setEventMessage(result.error || waitsForApproval(result.data) || `${label} is cancelled. Every version is kept.`);
    if (!result.error) await onChanged();
  }

  const money = (label: string, owner: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${owner}, ${name}`} value={value} formula={formula} rows={rows} />;
  return (
    <>
      <Section title={`Owners · ${story.totals.interests} ${story.totals.interests === 1 ? 'interest' : 'interests'} · ${pct(story.totals.calledPercent)} of commitments called`}>
        <p className="acct-muted">{story.keeper}</p>
        {story.interests.length === 0 && <p className="resp-note">No owner is recorded for this fund. Add a class, then its owners, below: an investor, a feeder fund, the general partner.</p>}
        {story.interests.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Owner</th><th>Class</th><th className="num">Commitment</th><th className="num">Called</th><th className="num">Unfunded</th><th className="num">Receivable</th><th className="num">Distributed</th><th className="num">Payable</th><th className="num">Net contributed</th><th className="num">Fee, period</th><th className="num">Result, period</th></tr></thead>
              <tbody>
                {story.interests.map((row) => (
                  <tr key={row.code}>
                    <td><Text name={`Owner, ${row.code}, ${name}`} value={row.owner} formula="One owner's interest in one class of the fund." rows={[tRow('Interest', row.code), tRow('Kind', row.ownerKindLabel), tRow('Admitted', row.admittedOn || 'Not given'), tRow('Standing', row.status === 'ACTIVE' ? 'Active' : 'Ended'), ...(row.measure === 'UNITS' ? [tRow('Units held', row.units.toLocaleString(undefined, { maximumFractionDigits: 6 }))] : [])]} /><div className="acct-muted">{row.ownerKindLabel}{row.measure === 'UNITS' ? ` · ${row.units.toLocaleString(undefined, { maximumFractionDigits: 6 })} units` : ''}</div></td>
                    <td><Text name={`Class, ${row.owner}, ${name}`} value={row.className} formula="The class whose terms the interest shares. A side letter rate on the interest outranks the class's." rows={[tRow('Management fee', row.feePercent === null ? 'None' : `${pct(row.feePercent)} a year${row.feeFromSideLetter ? ', by side letter' : ''}`)]} /></td>
                    <td className="num">{money('Commitment', row.owner, row.commitment, 'What the owner has agreed to put in: its commitment events added up.', [tRow('Share of all commitments', pct(row.commitmentShare))])}</td>
                    <td className="num">{money('Called', row.owner, row.called, 'Capital called from the owner so far. It is contributed capital from the day of each call.', [mRow('Inside commitment', row.called - row.calledOutsideCommitment), mRow('Outside commitment', row.calledOutsideCommitment)])}</td>
                    <td className="num">{money('Unfunded', row.owner, row.unfunded, 'Commitment, less calls inside commitment, plus recallable distributions.', [mRow('Commitment', row.commitment), mRow('− Called inside commitment', row.called - row.calledOutsideCommitment), mRow('+ Recallable distributions', row.recallable)])}</td>
                    <td className="num">{money('Receivable', row.owner, row.receivable, 'Called and not yet received.', [mRow('Called', row.called), mRow('− Received', row.received)])}</td>
                    <td className="num">{money('Distributed', row.owner, row.distributed, 'Distributions declared to the owner so far.', [mRow('Of which recallable', row.recallable)])}</td>
                    <td className="num">{money('Payable', row.owner, row.payable, 'Distributed and not yet paid.', [mRow('Distributed', row.distributed), mRow('− Paid', row.paid)])}</td>
                    <td className="num">{money('Net contributed', row.owner, row.netContributed, 'Called less distributed, before any share of results.', [mRow('Called', row.called), mRow('− Distributed', row.distributed)])}</td>
                    <td className="num">{money('Management fee for the period', row.owner, row.periodFee, `The owner's fee rate on its fee base for the ${story.allocation.days} days of ${period}. Worked out, not booked to the owner yet.`, [tRow('Rate', row.feePercent === null ? 'None' : `${pct(row.feePercent)} a year`)])}</td>
                    <td className="num">{money('Share of the result for the period', row.owner, row.periodResult, `The owner's share of each class of the fund's income and expense for ${period}, apart from the management fee. Shared by: ${story.allocation.key}. Worked out, not booked to the owner yet.`, [mRow("The fund's result, before the fee", story.allocation.result), mRow('After its fee', row.periodTotal)])}</td>
                  </tr>
                ))}
                <tr className="acct-total-row">
                  <td><Text name={`All owners, ${name}`} value="All owners" formula="Every interest in the fund added up." rows={[tRow('Interests', String(story.interests.length))]} /></td><td />
                  <td className="num">{money('Commitment', 'all owners', story.totals.commitment, 'Every owner\'s commitment added up.')}</td>
                  <td className="num">{money('Called', 'all owners', story.totals.called, 'Every owner\'s calls added up.')}</td>
                  <td className="num">{money('Unfunded', 'all owners', story.totals.unfunded, 'Every owner\'s unfunded commitment added up.')}</td>
                  <td className="num">{money('Receivable', 'all owners', story.totals.receivable, 'Called and not yet received, every owner.')}</td>
                  <td className="num">{money('Distributed', 'all owners', story.totals.distributed, 'Every owner\'s distributions added up.')}</td>
                  <td className="num">{money('Payable', 'all owners', story.totals.payable, 'Distributed and not yet paid, every owner.')}</td>
                  <td className="num">{money('Net contributed', 'all owners', story.totals.netContributed, 'Called less distributed, every owner.')}</td>
                  <td className="num">{money('Management fee for the period', 'all owners', story.totals.periodFee, 'Each owner\'s fee at its own rate, added up.', [mRow('By the terms', story.allocation.feeByTerms), mRow('In the ledger for the period', story.allocation.feeBooked)])}</td>
                  <td className="num">{money('Result for the period', 'all owners', story.totals.periodResult, 'The fund\'s result for the period apart from the management fee. The shares add to it to the cent.', [tRow('Shares add up', story.allocation.exact ? 'Yes' : 'No')])}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {story.interests.length > 0 && <p className="acct-muted">{story.allocation.note}</p>}
        {story.interests.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table acct-fb-proof">
              <thead><tr><th>Agrees to the ledger</th><th className="num">Owners&apos; records</th><th className="num">Ledger</th><th className="num">Difference</th><th>Status</th></tr></thead>
              <tbody>
                {story.ties.map((row) => (
                  <tr key={row.role}>
                    <td><Text name={`Capital tie, ${row.label}, ${name}`} value={`${row.account ? `${row.account} ` : ''}${row.label}`} formula="The ledger account the owners' records must agree to." rows={[tRow('Account', row.account || 'Not mapped')]} /></td>
                    <td className="num">{money(`${row.label}, owners' records`, 'all owners', row.owners, 'The owners\' records added up.')}</td>
                    <td className="num">{money(`${row.label}, ledger`, 'the fund', row.ledger, `The account's balance on this basis at ${story.period.to}, shown positive.`)}</td>
                    <td className="num">{money(`${row.label}, difference`, 'the fund', row.difference, 'Owners\' records less the ledger.', diffRows('Owners\' records', row.owners, 'Ledger', row.ledger))}</td>
                    <td className={row.agrees ? 'acct-pos' : story.keptBy === 'OFF' ? 'acct-muted' : 'acct-neg'}><Text name={`${row.label}, agreement, ${name}`} value={row.agrees ? 'Agrees' : story.keptBy === 'OFF' ? 'Not in the books' : 'Check'} formula="Agrees: the owners' records and the ledger account are the same to the cent. Check: they differ. Not in the books: capital is not part of this fund's books, so the ledger holds nothing to compare." rows={[mRow("Owners' records", row.owners), mRow('Ledger', row.ledger)]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}
      </Section>
      <Section title={`Classes · ${story.classes.length}`}>
        {story.classes.length === 0 && <p className="resp-note">No class yet. A fund usually has one for its fee-paying investors and one, with no fee and no carry, for the general partner&apos;s own commitment.</p>}
        {story.classes.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Class</th><th>Management fee</th><th>Carry</th><th>Takes part in</th><th className="num">Owners</th><th className="num">Commitment</th><th className="num">Called</th></tr></thead>
              <tbody>
                {story.classes.map((row) => (
                  <tr key={row.code}>
                    <td><Text name={`Class, ${row.code}, ${name}`} value={`${row.code} · ${row.name}`} formula="A class of the fund's owners: the terms its interests share." rows={[tRow('Ownership measured by', row.measure === 'UNITS' ? 'Units' : 'Capital'), tRow('Standing', row.status === 'ACTIVE' ? 'Active' : 'Ended')]} /></td>
                    <td><Text name={`Class fee, ${row.code}, ${name}`} value={row.fee} formula="The yearly management fee the class's interests bear, and what it is charged on. A class with none is charged nothing; nothing is refunded." /></td>
                    <td><Text name={`Class carry, ${row.code}, ${name}`} value={row.carryLabel} formula="Whether the class pays carried interest, pays none, or is the class that receives it." /></td>
                    <td><Text name={`Class investments, ${row.code}, ${name}`} value={row.tracks === null ? 'Every investment' : `${row.tracks} named`} formula="A tracking class shares only in the investments it names." /></td>
                    <td className="num"><Text name={`Class owners, ${row.code}, ${name}`} value={String(row.interests)} formula="Interests in the class." /></td>
                    <td className="num">{money('Class commitment', row.name, row.commitment, 'The commitments of the class\'s interests added up.')}</td>
                    <td className="num">{money('Class called', row.name, row.called, 'Capital called from the class\'s interests.')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title={`Capital events · ${story.eventCount}`}>
        {story.events.length === 0 && <p className="resp-note">No capital event to {story.period.to}.</p>}
        {story.events.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Day</th><th>Event</th><th>About</th><th className="num">Amount</th><th>Ledger</th><th>Standing</th><th>Notices</th>{story.canManage && <th>Steps</th>}</tr></thead>
              <tbody>
                {story.events.map((row) => (
                  <tr key={row.key} className={row.status === 'CANCELLED' ? 'acct-cap-cancelled' : undefined}>
                    <td><Text name={`Capital event day, ${row.key}, ${name}`} value={row.date} formula="The day the event takes effect in the owners' records." rows={row.dueDate ? [tRow('Due', row.dueDate)] : []} /></td>
                    <td><Text name={`Capital event, ${row.key}, ${name}`} value={row.kindLabel} formula="A capital event: the only input to the owners' records." rows={[tRow('Entered by', row.by || 'Not recorded'), tRow('Version', String(row.version)), ...(row.dueDate ? [tRow('Due', row.dueDate)] : [])]} /></td>
                    <td><Text name={`Capital event about, ${row.key}, ${name}`} value={row.what || `${row.lines.length} ${row.lines.length === 1 ? 'owner' : 'owners'}`} formula="What the event is for, and the owners it touches." rows={row.lines.slice(0, 12).map((line) => mRow(line.owner, line.amount))} /></td>
                    <td className="num">{row.amount === null ? '' : <Fig name={`${row.kindLabel} on ${row.date}, ${name}`} value={row.amount} formula="The event's amount: its lines by owner added up." rows={row.lines.slice(0, 12).map((line) => mRow(line.owner, line.amount))} />}</td>
                    <td><Text name={`Capital event ledger, ${row.key}, ${name}`} value={row.posts ? 'Booked' : 'Record only'} formula="Booked: the event has a ledger event, which the run posts. Record only: it changes the owners' records and books nothing (a commitment, a transfer, or capital not kept here)." /></td>
                    <td><span className={`acct-badge${row.status === 'ACTIVE' ? ' is-ok' : ''}`}><Text name={`Capital event standing, ${row.key}, ${name}`} value={row.status === 'ACTIVE' ? 'Live' : 'Cancelled'} formula="Live: the event counts in the owners' records. Cancelled: it was taken back with a reason and counts for nothing; every version is kept." rows={row.cancelReason ? [tRow('Reason', row.cancelReason)] : []} /></span>{row.cancelReason && <div className="acct-muted">{row.cancelReason}</div>}</td>
                    <td>
                      {row.notice && row.notice.length > 0 && (
                        <span className="acct-monthend-steps">
                          <button type="button" className="btn btn-sm" aria-label={`Print notices for ${row.kindLabel} on ${row.date}`} onClick={() => printHtml(capitalNoticeHtml(row, name))}>Print</button>
                          <button type="button" className="btn btn-sm" aria-label={`Download notices for ${row.kindLabel} on ${row.date} as CSV`} onClick={() => download(`${name} ${row.kindLabel} notices ${row.date}.csv`.replace(/[^\w. -]+/g, ''), capitalNoticeCsv(row, name))}>CSV</button>
                        </span>
                      )}
                    </td>
                    {story.canManage && (
                      <td>
                        {row.status === 'ACTIVE' && (
                          <span className="acct-monthend-steps">
                            <input className="text-input" aria-label={`Reason to cancel ${row.kindLabel} on ${row.date}`} placeholder="Reason" value={f[`why:${row.key}`] || ''} onChange={set(`why:${row.key}`)} />
                            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel(row.key, `${row.kindLabel} on ${row.date}`)}>Cancel event</button>
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {eventMessage && <p className="resp-note" role="status">{eventMessage}</p>}
      </Section>
      {story.canManage && (
        <Section title="Record a class, an owner or a capital event">
          <form className="acct-form" onSubmit={(event) => void save(event)}>
            <label className="sup-field">
              <span>Record</span>
              <select className="text-input" value={form} onChange={(event) => { setForm(event.target.value as CapitalForm); setMessage(''); }}>
                {(Object.keys(CAPITAL_FORMS) as CapitalForm[]).map((key) => <option key={key} value={key}>{CAPITAL_FORMS[key]}</option>)}
              </select>
            </label>
            {(form === 'CLASS' || form === 'OWNER') && <label className="sup-field"><span>Code</span><input className="text-input" value={f.code || ''} onChange={set('code')} /></label>}
            {(form === 'CLASS' || form === 'OWNER') && <label className="sup-field"><span>Name</span><input className="text-input" value={f.name || ''} onChange={set('name')} /></label>}
            {form === 'CLASS' && <label className="sup-field"><span>Management fee (% a year)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder="None" value={f.fee || ''} onChange={set('fee')} /></label>}
            {form === 'CLASS' && <label className="sup-field"><span>Fee charged on</span><select className="text-input" value={f.feeBase || 'COMMITMENT'} onChange={set('feeBase')}><option value="COMMITMENT">Commitment</option><option value="CAPITAL">Capital</option></select></label>}
            {form === 'CLASS' && <label className="sup-field"><span>Ownership measured by</span><select className="text-input" value={f.measure || 'CAPITAL'} onChange={set('measure')}><option value="CAPITAL">Capital</option><option value="UNITS">Units</option></select></label>}
            {form === 'CLASS' && <label className="sup-field"><span>Carry</span><select className="text-input" value={f.carry || 'PAYS'} onChange={set('carry')}>{Object.entries(CARRY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
            {form === 'OWNER' && <label className="sup-field"><span>Kind</span><select className="text-input" value={f.kind || 'INVESTOR'} onChange={set('kind')}>{Object.entries(OWNER_KIND_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
            {(form === 'OWNER' || form === 'CALL' || form === 'DISTRIBUTION') && (
              <label className="sup-field"><span>{form === 'OWNER' ? 'Class' : 'Classes'}</span>
                <select className="text-input" value={f.classCode || ''} onChange={set('classCode')}>
                  {form !== 'OWNER' && <option value="">Every class</option>}
                  {classes.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
                </select>
              </label>
            )}
            {form === 'OWNER' && <label className="sup-field"><span>Side letter fee</span><select className="text-input" value={f.sideLetter || 'no'} onChange={set('sideLetter')}><option value="no">The class&apos;s fee</option><option value="yes">Its own rate</option></select></label>}
            {form === 'OWNER' && f.sideLetter === 'yes' && <label className="sup-field"><span>Own fee (% a year)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder="None" value={f.sideFee || ''} onChange={set('sideFee')} /></label>}
            {(form === 'SUBSCRIPTION' || form === 'REDEMPTION') && (
              <label className="sup-field"><span>Owner</span>
                <select className="text-input" value={f.owner || ''} onChange={set('owner')}>
                  <option value="">Choose an owner in a unit class</option>
                  {owners.filter((row) => row.measure === 'UNITS').map((row) => <option key={row.code} value={row.code}>{row.owner}</option>)}
                </select>
              </label>
            )}
            {(form === 'SUBSCRIPTION' || form === 'REDEMPTION') && <label className="sup-field"><span>Price a unit</span><input className="text-input acct-mj-amount" inputMode="decimal" value={f.price || ''} onChange={set('price')} /></label>}
            {(form === 'COMMITMENT' || form === 'RECEIPT' || form === 'PAYMENT' || form === 'CLOSE') && (
              <label className="sup-field"><span>Owner</span>
                <select className="text-input" value={f.owner || ''} onChange={set('owner')}>
                  <option value="">{form === 'COMMITMENT' || form === 'CLOSE' ? 'Choose an owner' : form === 'RECEIPT' ? 'Every owner, all that is owed' : 'Every owner, all that is payable'}</option>
                  {owners.map((row) => <option key={row.code} value={row.code}>{row.owner}</option>)}
                </select>
              </label>
            )}
            {form === 'TRANSFER' && <label className="sup-field"><span>From</span><select className="text-input" value={f.from || ''} onChange={set('from')}><option value="">Choose an owner</option>{owners.map((row) => <option key={row.code} value={row.code}>{row.owner}</option>)}</select></label>}
            {form === 'TRANSFER' && <label className="sup-field"><span>To</span><select className="text-input" value={f.to || ''} onChange={set('to')}><option value="">Choose an owner</option>{owners.map((row) => <option key={row.code} value={row.code}>{row.owner}</option>)}</select></label>}
            {form === 'TRANSFER' && <label className="sup-field"><span>Part moved (%)</span><input className="text-input acct-mj-amount" inputMode="decimal" value={f.percent || ''} onChange={set('percent')} /></label>}
            {form === 'FILE' && <label className="sup-field"><span>File (CSV)</span><input className="text-input" type="file" accept=".csv,text/csv" onChange={(event) => void chooseActivity(event)} /></label>}
            {!['CLASS', 'OWNER', 'TRANSFER', 'FILE'].includes(form) && !((form === 'RECEIPT' || form === 'PAYMENT') && !f.owner) && (
              <label className="sup-field"><span>{form === 'CLOSE' ? 'Commitment added' : form === 'COMMITMENT' ? 'Change in commitment' : form === 'CALL' || form === 'DISTRIBUTION' ? 'Total amount' : 'Amount'}</span><input className="text-input acct-mj-amount" inputMode="decimal" value={f.amount || ''} onChange={set('amount')} /></label>
            )}
            {(form === 'CALL' || form === 'DISTRIBUTION') && (
              <label className="sup-field"><span>{form === 'CALL' ? 'Purpose' : 'Character'}</span>
                <select className="text-input" value={f.purpose || ''} onChange={set('purpose')}>
                  {(form === 'CALL' ? ['Investment', 'Management fee', 'Expenses'] : ['Return of capital', 'Income', 'Realized gain']).map((label) => <option key={label} value={label}>{label}</option>)}
                </select>
              </label>
            )}
            {(form === 'CALL' || form === 'DISTRIBUTION') && (
              <label className="sup-field"><span>{form === 'CALL' ? 'Against commitment' : 'Recallable'}</span>
                <select className="text-input" value={f.flag || 'no'} onChange={set('flag')}>
                  <option value="no">{form === 'CALL' ? 'Inside commitment' : 'Not recallable'}</option>
                  <option value="yes">{form === 'CALL' ? 'Outside commitment' : 'Recallable'}</option>
                </select>
              </label>
            )}
            {form === 'CLOSE' && <button type="button" className="btn" onClick={addToClose}>Add to the close</button>}
            {form === 'CLOSE' && <label className="sup-field"><span>Equalisation rate (% a year)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder="None" value={f.rate || ''} onChange={set('rate')} /></label>}
            {form === 'CLOSE' && <label className="sup-field"><span>Interest goes to</span><select className="text-input" value={f.interestTo || 'EARLIER_OWNERS'} onChange={set('interestTo')}><option value="EARLIER_OWNERS">The earlier owners</option><option value="FUND">The fund</option></select></label>}
            {form === 'CLOSE' && <label className="sup-field"><span>Management fee catch-up</span><select className="text-input" value={f.catchUp || 'no'} onChange={set('catchUp')}><option value="no">Leave it out</option><option value="yes">Call it now</option></select></label>}
            {form === 'CALL' && <label className="sup-field"><span>Due</span><input className="text-input" type="date" value={f.due || ''} onChange={set('due')} /></label>}
            {form !== 'FILE' && <label className="sup-field"><span>{form === 'OWNER' ? 'Admitted' : form === 'CLASS' ? 'From' : 'Day'}</span><input className="text-input" type="date" value={f.date || today()} max={today()} disabled={form === 'CLASS'} onChange={set('date')} /></label>}
            {!['CLASS', 'OWNER', 'CLOSE', 'FILE'].includes(form) && <label className="sup-field"><span>Note</span><input className="text-input" value={f.note || ''} onChange={set('note')} /></label>}
            <button type="submit" className="btn btn-primary" disabled={busy || (form === 'CLOSE' && !closing?.canBook) || (form === 'FILE' && (!activity?.events.length || activity.problems.length > 0))}>{form === 'CLOSE' ? 'Book the close' : form === 'FILE' ? 'Record the file' : 'Record'}</button>
          </form>
          {form === 'FILE' && activity && activity.events.length > 0 && (
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>What the file records</th><th>Day</th><th>Owners</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {activity.events.map((item) => (
                    <tr key={item.key}>
                      <td><Text name={`Capital activity file, ${CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} on ${item.date}, ${name}`} value={CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} formula="The file's rows of one kind on one day are one capital event, with a line for each owner. A contribution is a call and its receipt; a distribution with no word of being declared is declared and paid." rows={[tRow('File', activity.name), tRow('Recorded under', item.key)]} /></td>
                      <td><Text name={`Capital activity file, day of ${CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} on ${item.date}, ${name}`} value={item.date} formula="The date on the file's rows." rows={[tRow('File', activity.name)]} /></td>
                      <td><Text name={`Capital activity file, owners in ${CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} on ${item.date}, ${name}`} value={item.lines.length === 1 ? item.lines[0].owner : `${item.lines.length} owners`} formula="Each owner the file names on this day for this kind, matched by its code or its name." rows={item.lines.slice(0, 12).map((line) => mRow(line.owner, line.amount))} /></td>
                      <td className="num">{money(`${CAPITAL_FORMS[item.kind as CapitalForm] || item.kind} on ${item.date} in the file`, 'all owners', item.amount, "The file's rows of this kind on this day, added.", item.lines.slice(0, 12).map((line) => mRow(line.owner, line.amount)))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {form === 'FILE' && activity && <p className="acct-muted">{activity.name}: {activity.rows} {activity.rows === 1 ? 'row' : 'rows'} read into {activity.events.length} {activity.events.length === 1 ? 'event' : 'events'}.</p>}
          {form === 'FILE' && activity && activity.problems.map((problem) => <p key={problem} className="resp-note acct-cap-flag" role="status">{problem}</p>)}
          {closing && (
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>What the close books</th><th className="num">Commitment after</th><th className="num">Share after</th><th className="num">Called before</th><th className="num">Called after</th><th className="num">Pays in</th><th className="num">Paid back</th><th className="num">Interest paid</th><th className="num">Interest received</th><th className="num">Fee catch-up</th></tr></thead>
                <tbody>
                  {closing.owners.map((row) => (
                    <tr key={row.code}>
                      <td><Text name={`Investor close, ${row.owner}, ${name}`} value={row.owner} formula="An owner of the fund at the close. Admitted owners are those whose commitment the close adds." rows={[tRow('In this close', row.admitted ? 'Admitted or increased' : 'Earlier owner'), mRow('Commitment before', row.commitmentBefore), mRow('Commitment added', row.commitmentAdded)]} />{row.admitted && <div className="acct-muted">Admitted · <button type="button" className="acct-linkbtn" onClick={() => setAdmit((now) => now.filter((item) => item.interest !== row.code))}>Remove</button></div>}</td>
                      <td className="num">{money('Commitment after the close', row.owner, row.commitment, 'Commitment before plus what the close adds.', [mRow('Before', row.commitmentBefore), mRow('+ Added', row.commitmentAdded)])}</td>
                      <td className="num"><Text name={`Share after the close, ${row.owner}, ${name}`} value={pct(row.shareAfter)} formula="The owner's commitment over every owner's, after the close." rows={[tRow('Share before', pct(row.shareBefore))]} /></td>
                      <td className="num">{money('Called before the close', row.owner, row.calledBefore, 'Capital called inside commitment, less recallable returns, before the close.')}</td>
                      <td className="num">{money('Called after the close', row.owner, row.calledAfter, "The fund's called capital times the owner's share after the close, to the cent.", [mRow("The fund's called capital", closing.totals.called), tRow('× Share after', pct(row.shareAfter))])}</td>
                      <td className="num">{money('Pays in at the close', row.owner, row.paysIn, 'Called after less called before, where it is higher: a rebalancing call.', [mRow('Called after', row.calledAfter), mRow('− Called before', row.calledBefore)])}</td>
                      <td className="num">{money('Paid back at the close', row.owner, row.paidBack, 'Called before less called after, where it is lower: a recallable return of capital, which restores unfunded commitment.', [mRow('Called before', row.calledBefore), mRow('− Called after', row.calledAfter)])}</td>
                      <td className="num">{money('Equalisation interest paid', row.owner, row.interestPaid, `For each earlier call: the call, times the share of commitments the owner adds now, times ${pct(closing.rate * 100)} a year, for the days from the call to the close.`, story.calls.slice(0, 8).map((call) => mRow(`Call on ${call.date}`, call.amount)))}</td>
                      <td className="num">{money('Equalisation interest received', row.owner, row.interestReceived, 'The interest later owners pay, shared among earlier owners by what each is paid back.', [mRow('Interest in the close', closing.totals.interest), mRow('Paid back to this owner', row.paidBack), mRow('Paid back to all', closing.totals.paidBack)])}</td>
                      <td className="num">{money('Management fee catch-up', row.owner, row.feeCatchUp, "The commitment added, times the owner's fee rate, for the days from the first close to this one. Called on top of commitment.", [mRow('Commitment added', row.commitmentAdded), tRow('First close', story.firstClose || 'Not known')])}</td>
                    </tr>
                  ))}
                  <tr className="acct-total-row">
                    <td><Text name={`Investor close, all owners, ${name}`} value="All owners" formula="Every owner at the close." rows={[tRow('Called of commitments, before', pct(closing.totals.calledPercentBefore)), tRow('Called of commitments, after', pct(closing.totals.calledPercentAfter))]} /></td>
                    <td className="num">{money('Commitment after the close', 'all owners', closing.totals.commitmentAfter, 'Every commitment after the close.', [mRow('Before', closing.totals.commitmentBefore)])}</td>
                    <td /><td className="num">{money('Called before the close', 'all owners', closing.totals.called, "The fund's called capital. A close moves it between owners and does not change it.")}</td>
                    <td className="num">{money('Called after the close', 'all owners', closing.totals.called, "The fund's called capital. A close moves it between owners and does not change it.")}</td>
                    <td className="num">{money('Pays in at the close', 'all owners', closing.totals.paysIn, 'What later owners pay in. It equals what earlier owners are paid back.')}</td>
                    <td className="num">{money('Paid back at the close', 'all owners', closing.totals.paidBack, 'What earlier owners are paid back.')}</td>
                    <td className="num">{money('Equalisation interest paid', 'all owners', closing.totals.interest, 'The interest later owners pay.')}</td>
                    <td className="num">{money('Equalisation interest received', 'all owners', closing.interestTo === 'FUND' ? 0 : closing.totals.interest, 'The interest earlier owners receive. Nothing when it goes to the fund.')}</td>
                    <td className="num">{money('Management fee catch-up', 'all owners', closing.totals.feeCatchUp, 'The fee later owners are called for from the first close.')}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {closing && closing.problems.map((problem) => <p key={problem} className="resp-note acct-cap-flag" role="status">{problem}</p>)}
          <p className="acct-muted">
            {form === 'CALL' && 'A call is shared among the owners by commitment, to the cent, and cannot pass an owner\'s unfunded commitment unless it is outside commitment. It is a receivable from each owner until its receipt is recorded.'}
            {form === 'DISTRIBUTION' && 'A distribution is shared among the owners by commitment, to the cent. It is a payable to each owner until its payment is recorded. A recallable one restores unfunded commitment.'}
            {form === 'COMMITMENT' && 'A commitment changes what the owner can be called for. Give a negative amount to reduce it. It books nothing.'}
            {form === 'RECEIPT' && 'Cash received against calls, for one owner or for all that every owner owes.'}
            {form === 'PAYMENT' && 'Cash paid against distributions, for one owner or for all that is payable.'}
            {form === 'TRANSFER' && 'A transfer moves part of one owner\'s interest to another at carrying value: commitment, calls and distributions all move, and the fund books nothing.'}
            {form === 'CLOSE' && 'A close after the first puts a later owner where it would have been at the first close. Record the owner first (Record: Owner), add each owner with the commitment it adds, and check What the close books. Called capital is reset to the new shares; results to date stay where they are, so the later owner buys in at cost.'}
            {form === 'OWNER' && 'An owner is an investor, a feeder fund, the general partner or an affiliate, in one class. Saving a code the fund already has changes that owner.'}
            {form === 'SUBSCRIPTION' && 'A subscription issues units of a class measured by units: the amount divided by the price a unit on the dealing day, usually the class\'s value of a unit under Capital accounts. It is a receivable from the owner until its receipt is recorded.'}
            {form === 'REDEMPTION' && 'A redemption cancels units: the amount divided by the price a unit. It cannot redeem more units than the owner holds, and is a payable to the owner until its payment is recorded.'}
            {form === 'FILE' && "The administrator's capital activity as a CSV with a Date, an Investor (the owner's code or name), a Type and an Amount on each row. Types read: Commitment, Capital call, Contribution (called and received at once), Receipt, Distribution (declared and paid at once), Distribution declared and Payment. Each kind on each day is one event, checked like any other; recording a file again replaces the events of the same kind and day instead of adding to them."}
            {form === 'CLASS' && 'Leave the fee empty for a class that pays none, such as the general partner\'s own commitment. Saving a code the fund already has changes that class.'}
          </p>
          {message && <p className="resp-note" role="status">{message}</p>}
        </Section>
      )}
    </>
  );
}

/** Fees and carry: the period's management fee by owner, the carry accrued on the fund's waterfall, the terms, and what has been booked. */
function FeesCarry({ story, view, name, onChanged }: { story: Data<'fund'>['feesCarry']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [termsMessage, setTermsMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">Fees and carry need the fund&apos;s owners. Add a class and its owners under Capital, and set a period above the tabs.</p>;
  const set = (key: string) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((now) => ({ ...now, [key]: event.target.value }));
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  const period = `${story.period.from} to ${story.period.to}`;
  const { fee, carry } = story;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;

  async function book(kind: 'MANAGEMENT_FEE' | 'CARRY') {
    setBusy(true);
    const result = await postFundAccrual(view.bookId, kind, view.basis, story!.period.from, story!.period.to);
    setBusy(false);
    setMessage(result.error || waitsForApproval(result.data) || `${kind === 'CARRY' ? 'The carry accrual' : 'The management fee'} for ${period} is booked. The next run posts it.`);
    if (!result.error) await onChanged();
  }

  async function saveTerms(event: React.FormEvent) {
    event.preventDefault();
    const value = (key: string, fallback: number | null) => ((f[key] ?? '').trim() === '' ? fallback : Number(f[key]) / 100);
    const input = { carryRate: value('carry', carry.terms ? carry.terms.carryRate : null), preferredRate: value('pref', carry.terms ? carry.terms.preferredRate : 0), catchUpShare: value('catchUp', carry.terms ? carry.terms.catchUpShare : 1), compounding: f.compounding || carry.terms?.compounding || 'COMPOUND' };
    if (input.carryRate === null || [input.carryRate, input.preferredRate, input.catchUpShare].some((rate) => rate === null || !Number.isFinite(rate) || rate < 0 || rate > 1)) return setTermsMessage('Give each rate as a percentage from 0 to 100.');
    setBusy(true);
    const result = await setCarryTerms(view.bookId, input);
    setBusy(false);
    setTermsMessage(result.error || 'The carry terms are saved.');
    if (!result.error) { setF({}); await onChanged(); }
  }

  return (
    <>
      <Section title={`Management fee · ${period}`}>
        <p className="acct-muted">{fee.keeper}</p>
        {fee.owners.length === 0 && <p className="resp-note">No owner bears a management fee. Give a class a fee under Capital.</p>}
        {fee.owners.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table acct-fb-proof">
              <thead><tr><th>Owner</th><th>Class</th><th className="num">Rate a year</th><th className="num">Commitment</th><th className="num">Fee for the period</th></tr></thead>
              <tbody>
                {fee.owners.map((row) => (
                  <tr key={row.code}>
                    <td><Text name={`Fee owner, ${row.code}, ${name}`} value={row.owner} formula="An owner of the fund and the management fee it bears." rows={[tRow('Interest', row.code)]} /></td>
                    <td><Text name={`Fee class, ${row.owner}, ${name}`} value={row.className} formula="The class whose fee terms the owner shares, unless a side letter gives it its own rate." /></td>
                    <td className="num"><Text name={`Fee rate, ${row.owner}, ${name}`} value={row.feePercent === null ? 'None' : pct(row.feePercent)} formula="The owner's yearly management fee rate. None means it bears no fee." rows={[tRow('From', row.fromSideLetter ? 'A side letter' : 'Its class')]} /></td>
                    <td className="num">{money(`Commitment, ${row.owner}`, row.commitment, "The owner's commitment in force.")}</td>
                    <td className="num">{money(`Management fee, ${row.owner}`, row.fee, `The owner's rate on its fee base for the ${fee.days} days of the period.`, [tRow('Rate', row.feePercent === null ? 'None' : `${pct(row.feePercent)} a year`), tRow('Days', String(fee.days))])}</td>
                  </tr>
                ))}
                <tr className="acct-total-row">
                  <td><Text name={`Fee, all owners, ${name}`} value="All owners" formula="Every owner that bears a fee." rows={fee.exempt.map((owner) => tRow('Bears none', owner))} /></td><td /><td /><td />
                  <td className="num">{money('Management fee by the terms', fee.byTerms, "Each owner's fee at its own rate, added up.", [mRow('Booked for this period', fee.booked ?? 0), mRow('In the ledger for the period', fee.inLedger), mRow('Fee payable at the end day', fee.payable)])}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <div className="acct-actions">
          <span className={`acct-badge${fee.booked !== null && fee.toBook === 0 ? ' is-ok' : ''}`}><Text name={`Fee standing, ${name}`} value={fee.booked !== null && fee.toBook === 0 ? 'Booked' : fee.booked !== null ? 'Booked, and changed since' : 'Not booked'} formula="Whether this period's management fee accrual is on the books at the amount the terms give." rows={[mRow('By the terms', fee.byTerms), mRow('Booked', fee.booked ?? 0), mRow('Still to book', fee.toBook)]} /></span>
          {fee.canBook && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void book('MANAGEMENT_FEE')}>{fee.booked !== null ? 'Book the fee again' : 'Book the fee'}</button>}
        </div>
      </Section>
      <Section title={`Carried interest · accrued at ${story.period.to}`}>
        <p className="acct-muted">{carry.keeper}</p>
        {carry.waitingOn && <p className="resp-note">{carry.waitingOn}</p>}
        {carry.worked && (
          <>
            <p className="acct-muted">
              Net assets before carry {money('Net assets before carry', carry.netAssetsBeforeCarry, "The ledger's net assets with the carry already accrued added back.", [mRow('Net assets', carry.netAssets), mRow('+ Carry accrued in the ledger', carry.accruedInLedger)])}, of which the {carry.payingOwners} {carry.payingOwners === 1 ? 'owner' : 'owners'} paying carry hold <Text name={`Paying share, ${name}`} value={pct(carry.payingShare)} formula={story.note} />: {money('Net assets of the owners paying carry', carry.payingNetAssets, 'Net assets before carry times the paying owners\' share.')} is run through the tiers as if paid out today.
            </p>
            <div className="acct-tablewrap">
              <table className="acct-table acct-fb-proof">
                <thead><tr><th>Tier</th><th className="num">Through the tier</th><th className="num">To the owners</th><th className="num">To the carry receiver</th></tr></thead>
                <tbody>
                  {carry.worked.tiers.map((tier) => (
                    <tr key={tier.key}>
                      <td><Text name={`Waterfall tier, ${tier.key}, ${name}`} value={tier.label} formula="A tier of the fund's waterfall. Each takes what the tiers before it left." rows={tier.key === 'capital' ? [mRow('Capital not yet returned', carry.worked!.unreturnedCapital)] : tier.key === 'pref' ? [mRow('Preferred return outstanding', carry.worked!.preferredOutstanding), tRow('Rate', carry.terms ? `${pct(carry.terms.preferredPercent)} a year, ${carry.terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}` : '')] : tier.key === 'catchUp' ? [tRow("Receiver's share of the tier", carry.terms ? pct(carry.terms.catchUpPercent) : '')] : [tRow("Receiver's share", carry.terms ? pct(carry.terms.carryPercent) : '')]} /></td>
                      <td className="num">{money(`${tier.label}, total`, tier.total, 'What passes through the tier.')}</td>
                      <td className="num">{money(`${tier.label}, to the owners`, tier.lp, "The owners' part of the tier.")}</td>
                      <td className="num">{money(`${tier.label}, to the carry receiver`, tier.gp, "The carry receiver's part of the tier.")}</td>
                    </tr>
                  ))}
                  <tr className="acct-total-row">
                    <td><Text name={`Waterfall total, ${name}`} value="Carry earned on a liquidation today" formula="The carry receiver's part of every tier added up." rows={carry.receivers.map((owner) => tRow('Carry class owner', owner))} /></td>
                    <td className="num">{money('Liquidation, total', carry.payingNetAssets, 'The net assets run through the tiers.')}</td>
                    <td className="num">{money('Liquidation, to the owners', carry.worked.toOwners, 'What the owners would receive.')}</td>
                    <td className="num">{money('Carry earned', carry.worked.earned, 'What the carry receiver would get if the fund paid out its net assets today.')}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="acct-actions">
              <span>This period&apos;s accrual {money('Carry accrual for the period', carry.change, 'Carry earned on a liquidation today, less what earlier periods accrued. Negative when carry has fallen.', [mRow('Earned today', carry.worked.earned), mRow('− Accrued by earlier periods', carry.accruedBefore), mRow('Booked for this period', carry.booked ?? 0), mRow('Accrued in the ledger', carry.accruedInLedger)])}</span>
              <span className={`acct-badge${carry.booked !== null && carry.toBook === 0 ? ' is-ok' : ''}`}><Text name={`Carry standing, ${name}`} value={carry.booked !== null && carry.toBook === 0 ? 'Booked' : carry.booked !== null ? 'Booked, and changed since' : 'Not booked'} formula="Whether this period's carry accrual is on the books at the amount worked out." rows={[mRow('Worked out', carry.change), mRow('Booked', carry.booked ?? 0), mRow('Still to book', carry.toBook)]} /></span>
              {carry.canBook && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void book('CARRY')}>{carry.booked !== null ? 'Book the carry again' : 'Book the carry'}</button>}
            </div>
          </>
        )}
        {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}
        {message && <p className="resp-note" role="status">{message}</p>}
      </Section>
      <Section title="Carry terms">
        {carry.terms
          ? <p className="acct-muted">Carry <Text name={`Carry rate, ${name}`} value={pct(carry.terms.carryPercent)} formula="The carry receiver's share of profit." />, preferred return <Text name={`Preferred return, ${name}`} value={`${pct(carry.terms.preferredPercent)} a year, ${carry.terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}`} formula="What the owners earn on their capital before any carry. A distribution pays it before it returns capital." />, catch-up <Text name={`Catch-up, ${name}`} value={carry.terms.catchUpPercent === 0 ? 'none' : pct(carry.terms.catchUpPercent)} formula="The carry receiver's share of the catch-up tier: 100% is a full catch-up, none means carry is taken only on profit above the preferred return." />.</p>
          : <p className="resp-note">No carry terms yet. A fund with no carry needs none.</p>}
        {story.canManage && (
          <form className="acct-form" onSubmit={(event) => void saveTerms(event)}>
            <label className="sup-field"><span>Carry (%)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder={carry.terms ? String(carry.terms.carryPercent) : '20'} value={f.carry || ''} onChange={set('carry')} /></label>
            <label className="sup-field"><span>Preferred return (% a year)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder={carry.terms ? String(carry.terms.preferredPercent) : '0'} value={f.pref || ''} onChange={set('pref')} /></label>
            <label className="sup-field"><span>Preferred return accrues</span><select className="text-input" value={f.compounding || carry.terms?.compounding || 'COMPOUND'} onChange={set('compounding')}><option value="COMPOUND">Compounded</option><option value="SIMPLE">Simple</option></select></label>
            <label className="sup-field"><span>Catch-up (%)</span><input className="text-input acct-mj-amount" inputMode="decimal" placeholder={carry.terms ? String(carry.terms.catchUpPercent) : '100'} value={f.catchUp || ''} onChange={set('catchUp')} /></label>
            <button type="submit" className="btn btn-primary" disabled={busy}>Save terms</button>
          </form>
        )}
        {termsMessage && <p className="resp-note" role="status">{termsMessage}</p>}
      </Section>
      <Section title={`Accruals booked · ${story.accruals.length}`}>
        {story.accruals.length === 0 && <p className="resp-note">No fee or carry accrual is booked to {story.period.to}.</p>}
        {story.accruals.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table acct-fb-proof">
              <thead><tr><th>Period end</th><th>Accrual</th><th className="num">Amount</th><th>Version</th></tr></thead>
              <tbody>
                {story.accruals.map((row) => (
                  <tr key={`${row.kind}|${row.periodEnd}`}>
                    <td><Text name={`Accrual period, ${row.kind}, ${row.periodEnd}, ${name}`} value={row.periodEnd} formula="The end day of the period the accrual is for." rows={[tRow('From', row.from || 'Not recorded')]} /></td>
                    <td><Text name={`Accrual kind, ${row.kind}, ${row.periodEnd}, ${name}`} value={row.kindLabel} formula="A management fee accrual is the period's charge. A carry accrual is the change in carry accrued." /></td>
                    <td className="num">{money(`${row.kindLabel} accrual, ${row.periodEnd}`, row.amount, 'What the accrual booked: the expense, with the payable on the other side.')}</td>
                    <td><Text name={`Accrual version, ${row.kind}, ${row.periodEnd}, ${name}`} value={String(row.version)} formula="Booking a period again with another amount makes a new version; the earlier ones are kept." rows={[tRow('Booked', String(row.bookedAt).slice(0, 10))]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

/**
 * Fund > Waterfall: the fund's European waterfall as a whole (the tiers, the closes the investors came in at,
 * each investor's line) and one investor's own (its contributions and returns from each close, the preferred
 * return that grew on them, and the tiers). Both are the same calculation as the carry on Fees and carry.
 */
function Waterfall({ story, name }: { story: Data<'fund'>['waterfall']; name: string }) {
  const params = () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const [mode, setModeState] = useState<'fund' | 'investor'>(() => (params().get('waterfall') === 'investor' ? 'investor' : 'fund'));
  const [owner, setOwnerState] = useState<string | null>(() => params().get('owner'));
  if (!story) return <p className="resp-note" role="status">The waterfall needs the fund&apos;s owners. Add a class and its owners under Capital, and set a period above the tabs.</p>;
  const remember = (key: string, value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set(key, value);
    window.history.replaceState(window.history.state, '', url);
  };
  const setMode = (next: 'fund' | 'investor') => { setModeState(next); remember('waterfall', next); };
  const setOwner = (code: string) => { setOwnerState(code); remember('owner', code); };
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const terms = story.terms;
  const termsText = terms ? `${pct(terms.carryPercent)} carry, ${pct(terms.preferredPercent)} a year preferred return ${terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}, ${terms.catchUpPercent === 0 ? 'no catch-up' : `${pct(terms.catchUpPercent)} catch-up`}` : null;
  const HOW = {
    tier: 'A tier of the waterfall. Each investor runs its own share of a liquidation through the tiers in order, each taking what the tiers before it left, and the fund is those investors added up.',
    capital: 'Capital the investor put in and has not had back: contributions less returns of capital.',
    preferred: "The preferred return grown on the investor's own contributions from the day each was paid in, less what has been paid to it. A later close starts its investors' return on the day they paid in.",
    distributable: "What the investor would receive if the fund paid out its net assets today, before carry: its capital account less the carry already allocated to it.",
    carry: "The carry receiver's part of the tiers: the catch-up and its share of the split.",
    toInvestor: "What the investor would receive after carry: its share of the liquidation less the carry.",
    multiple: "What the investor would receive after carry plus what it has already been paid back, over what it contributed.",
  };
  const chosen = story.owners.find((row) => row.code === owner) || story.owners[0] || null;
  const closeText = (row: { closeNumber: number | null; closeLabel: string | null; closeDate: string | null }) => (row.closeLabel ? `${row.closeLabel}, ${row.closeDate}` : 'Not in a close');
  const tierRows = (label: string, tiers: ReadonlyArray<{ key: string; label: string; total: number; gp: number; lp: number }>, state: { capital: number; preferred: number }) => tiers.map((tier) => (
    <tr key={tier.key}>
      <td><Text name={`Waterfall tier, ${tier.key}, ${label}`} value={tier.label} formula={HOW.tier} rows={tier.key === 'capital' ? [mRow('Capital not yet returned', state.capital)] : tier.key === 'pref' ? [mRow('Preferred return outstanding', state.preferred), tRow('Rate', terms ? `${pct(terms.preferredPercent)} a year, ${terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}` : '')] : tier.key === 'catchUp' ? [tRow("Carry receiver's share of the tier", terms ? pct(terms.catchUpPercent) : '')] : [tRow("Carry receiver's share", terms ? pct(terms.carryPercent) : '')]} /></td>
      <td className="num">{money(`${tier.label}, total, ${label}`, tier.total, 'What passes through the tier.')}</td>
      <td className="num">{money(`${tier.label}, to the investors, ${label}`, tier.lp, "The investors' part of the tier.")}</td>
      <td className="num">{money(`${tier.label}, to the carry receiver, ${label}`, tier.gp, "The carry receiver's part of the tier.")}</td>
    </tr>
  ));

  return (
    <>
      <div className="acct-actions">
        <div className="acct-chips" role="radiogroup" aria-label="Waterfall view">
          <button type="button" role="radio" aria-checked={mode === 'fund'} className={`acct-filter${mode === 'fund' ? ' is-on' : ''}`} onClick={() => setMode('fund')}>Fund</button>
          <button type="button" role="radio" aria-checked={mode === 'investor'} className={`acct-filter${mode === 'investor' ? ' is-on' : ''}`} onClick={() => setMode('investor')}>Investor</button>
        </div>
        {termsText && <span className="acct-muted"><Text name={`Waterfall terms, ${name}`} value={termsText} formula="The fund's carry terms. Change them under Fees and carry." rows={terms ? [tRow('Carry receiver', story.receivers.join(', ') || 'No owner receives carry')] : []} /></span>}
      </div>
      {story.waitingOn && <p className="resp-note" role="status">{story.waitingOn}</p>}
      {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}

      {mode === 'fund' && (
        <>
          <Section title={`Fund waterfall · a liquidation at ${story.asOf}`}>
            <p className="acct-muted">
              {story.fund.payingOwners} {story.fund.payingOwners === 1 ? 'investor pays' : 'investors pay'} carry. Their share of net assets, {money('Distributable, all investors', story.fund.distributable, HOW.distributable, [mRow('Contributed', story.fund.contributed), mRow('− Returned', story.fund.returned)])}, is run through the tiers investor by investor ({story.basis.toLowerCase()}) and the results are added up.
              Capital not yet returned {money('Capital outstanding, all investors', story.fund.unreturnedCapital, HOW.capital)}, preferred return outstanding {money('Preferred outstanding, all investors', story.fund.preferredOutstanding, HOW.preferred)}.
            </p>
            {story.fund.tiers.length > 0 && (
              <div className="acct-tablewrap">
                <table className="acct-table acct-fb-proof">
                  <thead><tr><th>Tier</th><th className="num">Through the tier</th><th className="num">To the investors</th><th className="num">To the carry receiver</th></tr></thead>
                  <tbody>
                    {tierRows(`fund, ${name}`, story.fund.tiers, { capital: story.fund.unreturnedCapital, preferred: story.fund.preferredOutstanding })}
                    <tr className="acct-total-row">
                      <td><Text name={`Waterfall total, ${name}`} value="Carry earned on a liquidation today" formula="The carry receiver's part of every tier, for every investor, added up." rows={story.receivers.map((owner) => tRow('Carry class owner', owner))} /></td>
                      <td className="num">{money('Liquidation, total', story.fund.distributable, 'The investors\' shares of net assets run through the tiers.')}</td>
                      <td className="num">{money('Liquidation, to the investors', story.fund.toOwners, 'What the investors would receive after carry.')}</td>
                      <td className="num">{money('Carry earned, all investors', story.fund.earned, HOW.carry, [mRow('Profit above capital', story.fund.profit), tRow('Share of profit', pct(story.fund.carryPercentOfProfit))])}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            {story.notPaying.length > 0 && <p className="acct-muted">Not in the waterfall: {story.notPaying.map((row) => `${row.owner} (${row.why.toLowerCase()})`).join('; ')}.</p>}
          </Section>
          <Section title={`Closes · ${story.closes.length}`}>
            {story.closes.length === 0 && <p className="resp-note">No investor close is recorded. A close admits investors and rebalances what everyone has paid in to the new commitments, under Capital.</p>}
            {story.closes.length > 0 && (
              <div className="acct-tablewrap">
                <table className="acct-table acct-fb-proof">
                  <thead><tr><th>Close</th><th>Day</th><th>Admitted</th><th className="num">Commitments after</th><th className="num">Paid in</th><th className="num">Paid back</th><th className="num">Equalisation interest</th><th className="num">Fee catch-up</th></tr></thead>
                  <tbody>
                    {story.closes.map((close) => (
                      <tr key={close.key}>
                        <td><Text name={`Close, ${close.number}, ${name}`} value={close.label} formula="An investor close: the owners admitted or increased on one day, with contributions rebalanced to the new commitments." rows={close.admitted.map((row) => mRow(row.owner, row.commitment))} /></td>
                        <td><Text name={`Close day, ${close.number}, ${name}`} value={close.date} formula="The day the close was booked. Preferred return starts for a later investor from the day it paid in." /></td>
                        <td><Text name={`Close admitted, ${close.number}, ${name}`} value={close.admitted.map((row) => row.owner).join(', ') || 'No one new'} formula="The owners whose commitment this close added." rows={close.admitted.map((row) => mRow(row.owner, row.commitment))} /></td>
                        <td className="num">{money(`Commitments after close ${close.number}`, close.commitmentAfter, 'Every owner\'s commitment in force after the close.')}</td>
                        <td className="num">{money(`Paid in at close ${close.number}`, close.paysIn, 'Contributions called inside commitment at the close: the later investors paying in on rebalancing, or the first call.')}</td>
                        <td className="num">{money(`Paid back at close ${close.number}`, close.paidBack, 'Earlier investors paid back as a recallable return of capital. It pays no preferred return; what they had accrued stays owed.')}</td>
                        <td className="num">{money(`Equalisation interest, close ${close.number}`, close.interest, 'What later investors pay earlier ones for the time their capital was not in. It passes between investors and is not capital, so it is not in the waterfall.')}</td>
                        <td className="num">{money(`Fee catch-up, close ${close.number}`, close.feeCatchUp, 'The management fee the later investors would have borne from the first close, called on top of commitment.')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
          <Section title={`By investor · ${story.owners.length}`}>
            {story.owners.length === 0 && <p className="resp-note">No owner is in a class that pays carry.</p>}
            {story.owners.length > 0 && (
              <div className="acct-tablewrap">
                <table className="acct-table">
                  <thead><tr><th>Investor</th><th>Came in at</th><th className="num">Capital outstanding</th><th className="num">Preferred outstanding</th><th className="num">Share of liquidation</th><th className="num">Carry</th><th className="num">To the investor</th><th className="num">Multiple</th></tr></thead>
                  <tbody>
                    {story.owners.map((row) => (
                      <tr key={row.code}>
                        <td><button type="button" className="acct-linkbtn" onClick={() => { setOwner(row.code); setMode('investor'); }}><Text name={`Waterfall investor, ${row.code}, ${name}`} value={row.owner} formula="An investor whose class pays carry. Choose the name to open its own waterfall." rows={[tRow('Class', row.className), mRow('Commitment', row.commitment), mRow('Contributed', row.contributed), mRow('Returned', row.returned)]} /></button></td>
                        <td><Text name={`Waterfall close, ${row.owner}, ${name}`} value={closeText(row)} formula="The close the investor was admitted at." /></td>
                        <td className="num">{money(`Capital outstanding, ${row.owner}`, row.capital, HOW.capital, [mRow('Contributed', row.contributed), mRow('− Returned', row.returned)])}</td>
                        <td className="num">{money(`Preferred outstanding, ${row.owner}`, row.preferredOutstanding, HOW.preferred, [mRow('Accrued to the day', row.preferredAccrued)])}</td>
                        <td className="num">{money(`Share of liquidation, ${row.owner}`, row.distributable, HOW.distributable)}</td>
                        <td className="num">{money(`Carry, ${row.owner}`, row.carry, HOW.carry, row.tiers.filter((tier) => tier.gp !== 0).map((tier) => mRow(tier.label, tier.gp)))}</td>
                        <td className="num">{money(`To the investor, ${row.owner}`, row.toInvestor, HOW.toInvestor)}</td>
                        <td className="num"><Text name={`Multiple, ${row.owner}, ${name}`} value={row.netMultiple === null ? 'None' : `${row.netMultiple.toFixed(3)}x`} formula={HOW.multiple} rows={[mRow('To the investor', row.toInvestor), mRow('Already paid back', row.returned), mRow('Contributed', row.contributed)]} /></td>
                      </tr>
                    ))}
                    <tr className="acct-total-row">
                      <td><Text name={`Waterfall, all investors, ${name}`} value="All investors" formula="Every investor that pays carry, added up." /></td><td />
                      <td className="num">{money('Capital outstanding, all investors, total', story.fund.unreturnedCapital, HOW.capital)}</td>
                      <td className="num">{money('Preferred outstanding, all investors, total', story.fund.preferredOutstanding, HOW.preferred)}</td>
                      <td className="num">{money('Share of liquidation, all investors', story.fund.distributable, HOW.distributable)}</td>
                      <td className="num">{money('Carry, all investors', story.fund.earned, HOW.carry)}</td>
                      <td className="num">{money('To the investors, all investors', story.fund.toOwners, HOW.toInvestor)}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}

      {mode === 'investor' && (
        <>
          {!chosen && <Section title="Investor waterfall"><p className="resp-note">No owner is in a class that pays carry.</p></Section>}
          {chosen && (
            <>
              <Section title={`${chosen.owner} · waterfall`}>
                <div className="acct-actions">
                  <label className="sup-field"><span>Investor</span>
                    <select className="text-input" value={chosen.code} onChange={(event) => setOwner(event.target.value)}>
                      {story.owners.map((row) => <option key={row.code} value={row.code}>{row.owner}</option>)}
                    </select>
                  </label>
                </div>
                <p className="acct-muted">
                  <Text name={`Investor class, ${chosen.owner}, ${name}`} value={chosen.className} formula="The class the investor's interest is in." rows={[tRow('Interest', chosen.code)]} />, came in at <Text name={`Investor close, ${chosen.owner}, ${name}`} value={closeText(chosen)} formula="The close the investor was admitted at. Its preferred return runs from the days it paid in." />, commitment {money(`Investor commitment, ${chosen.owner}`, chosen.commitment, "The investor's commitment in force.")}, contributed {money(`Investor contributed, ${chosen.owner}`, chosen.contributed, 'Every call on the investor, including what a close called to rebalance and the fee catch-up.')}, paid back {money(`Investor returned, ${chosen.owner}`, chosen.returned, 'Distributions to the investor, including what a later close paid it back on rebalancing.')}.
                  A liquidation at {story.asOf} would pay it {money(`Investor liquidation, ${chosen.owner}`, chosen.distributable, HOW.distributable)} before carry.
                </p>
                <div className="acct-tablewrap">
                  <table className="acct-table acct-fb-proof">
                    <thead><tr><th>Tier</th><th className="num">Through the tier</th><th className="num">To the investor</th><th className="num">To the carry receiver</th></tr></thead>
                    <tbody>
                      {tierRows(`${chosen.owner}, ${name}`, chosen.tiers, { capital: chosen.capital, preferred: chosen.preferredOutstanding })}
                      <tr className="acct-total-row">
                        <td><Text name={`Waterfall total, ${chosen.owner}, ${name}`} value="Carry on a liquidation today" formula="The carry receiver's part of every tier for this investor." rows={[tRow('Share of profit', pct(chosen.carryPercentOfProfit)), mRow('Profit above capital', chosen.profit)]} /></td>
                        <td className="num">{money(`Liquidation, total, ${chosen.owner}`, chosen.distributable, HOW.distributable)}</td>
                        <td className="num">{money(`Liquidation, to ${chosen.owner}`, chosen.toInvestor, HOW.toInvestor)}</td>
                        <td className="num">{money(`Carry earned, ${chosen.owner}`, chosen.carry, HOW.carry)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Section>
              <Section title={`Contributions, returns and preferred return · ${chosen.steps.length - 1}`}>
                <div className="acct-tablewrap">
                  <table className="acct-table acct-fb-proof">
                    <thead><tr><th>Day</th><th>What</th><th>Close</th><th className="num">Amount</th><th className="num">Days</th><th className="num">Preferred accrued</th><th className="num">Paid to preferred</th><th className="num">Paid to capital</th><th className="num">Capital outstanding</th><th className="num">Preferred outstanding</th></tr></thead>
                    <tbody>
                      {chosen.steps.map((step, index) => (
                        <tr key={`${step.date}|${index}`} className={step.asOf ? 'acct-total-row' : undefined}>
                          <td><Text name={`Waterfall day, ${chosen.owner}, ${index}, ${name}`} value={step.date} formula={step.asOf ? 'The day the waterfall is run as of.' : 'The day of the contribution or return.'} /></td>
                          <td><Text name={`Waterfall step, ${chosen.owner}, ${index}, ${name}`} value={step.what} formula={step.asOf ? 'Preferred return accrued from the last flow to the as-of day.' : 'A call on the investor, or a distribution to it. A rebalancing return at a close pays no preferred return.'} /></td>
                          <td>{step.close === null ? '—' : <Text name={`Waterfall close of step, ${chosen.owner}, ${index}, ${name}`} value={`Close ${step.close}`} formula="The close that booked this flow." />}</td>
                          <td className="num">{step.asOf ? '' : money(`Waterfall amount, ${chosen.owner}, ${index}`, step.amount, 'A contribution is positive and a return negative.')}</td>
                          <td className="num"><Text name={`Waterfall days, ${chosen.owner}, ${index}, ${name}`} value={step.days} formula="Days since the flow before it, over which the preferred return grew." /></td>
                          <td className="num">{money(`Preferred accrued, ${chosen.owner}, ${index}`, step.accrued, `The return on capital${terms?.compounding === 'COMPOUND' ? ' and on the return not yet paid' : ''} for those days, at ${terms ? pct(terms.preferredPercent) : 'the preferred rate'} a year.`)}</td>
                          <td className="num">{money(`Paid to preferred, ${chosen.owner}, ${index}`, step.toPreferred, 'The part of a distribution that paid the preferred return. A distribution pays it first, except a rebalancing return.')}</td>
                          <td className="num">{money(`Paid to capital, ${chosen.owner}, ${index}`, step.toCapital, 'The part of a distribution that returned capital.')}</td>
                          <td className="num">{money(`Capital outstanding after, ${chosen.owner}, ${index}`, step.capital, HOW.capital)}</td>
                          <td className="num">{money(`Preferred outstanding after, ${chosen.owner}, ${index}`, step.preferred, HOW.preferred)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            </>
          )}
        </>
      )}
    </>
  );
}

/** The owners' capital accounts: each rolled from opening to closing, one owner's statement, the allocation to keep and the periods kept. */
function CapitalAccounts({ story, view, name, onChanged }: { story: Data<'fund'>['capitalAccounts']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [owner, setOwnerState] = useState<string | null>(() => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('owner')));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState('');
  if (!story) return <p className="resp-note" role="status">Capital accounts need the fund&apos;s owners. Add a class and its owners under Capital, and set a period above the tabs.</p>;
  const setOwner = (code: string) => {
    setOwnerState(code);
    const url = new URL(window.location.href);
    url.searchParams.set('owner', code);
    window.history.replaceState(window.history.state, '', url);
  };
  const period = `${story.period.from} to ${story.period.to}`;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const chosen = story.accounts.find((row) => row.code === owner) || story.accounts[0] || null;
  const transfers = story.accounts.some((row) => row.period.transfers !== 0 || row.inception.transfers !== 0);
  type Column = (typeof story.accounts)[number]['period'];
  const roll = (column: Column) => [mRow('Opening balance', column.opening), mRow('+ Contributions', column.contributions), mRow('− Distributions', column.distributions), mRow('+ Net income and gains', column.result), mRow('+ Management fee', column.fee), mRow('+ Carried interest', column.carry), mRow('+ Transfers', column.transfers), mRow('Closing balance', column.closing)];
  const HOW = {
    opening: 'What the owner put in less took out before the period, plus its share of every result kept before it.',
    contributions: 'Capital called from the owner in the period.',
    distributions: 'Distributions to the owner in the period, taken off its account.',
    result: "The owner's share of every account's result other than the management fee and carried interest, by capital weighted for the days it was in.",
    fee: 'The management fee the owner bears: the fee in the ledger, among the owners who bear one in proportion to their own terms.',
    carry: "The carried interest the owner bears: the carry in the ledger, among the owners whose class pays it.",
    transfers: 'What moved to or from another owner on a transfer of its interest.',
    closing: 'Opening balance plus contributions, less distributions, plus its share of the result, the fee and the carry, plus transfers.',
  };

  async function keep() {
    setBusy(true);
    const result = await keepOwnerAllocation(view.bookId, view.basis, story!.period.from, story!.period.to);
    setBusy(false);
    setMessage(result.error || `The allocation for ${story!.toKeep!.from} to ${story!.toKeep!.to} is kept.`);
    if (!result.error) await onChanged();
  }
  async function takeBack(periodEnd: string) {
    if (!reason.trim()) return setMessage('Say why the allocation is taken back.');
    setBusy(true);
    const result = await cancelOwnerAllocation(view.bookId, view.basis, periodEnd, reason.trim());
    setBusy(false);
    setMessage(result.error || `The allocation for the period ending ${periodEnd} is taken back.`);
    if (!result.error) { setReason(''); await onChanged(); }
  }

  return (
    <>
      <Section title={`Capital accounts · ${period}`}>
        <div className="acct-actions">
          <span className={`acct-badge${story.standing === 'Kept' ? ' is-ok' : ''}`}><Text name={`Allocation standing, ${name}`} value={story.standing} formula="Whether the period's result is shared among the owners from allocations kept at a close, or worked out now and not kept." rows={[tRow('Kept through', story.keptThrough || 'No period kept'), tRow('Locked through', story.lockedThrough || 'No day')]} /></span>
          {story.tie && <span className={`acct-badge${story.tie.agrees ? ' is-ok' : ''}`}><Text name={`Capital accounts tie, ${name}`} value={story.tie.agrees ? "Agrees to the ledger's net assets" : "Differs from the ledger's net assets"} formula="The owners' closing balances added up, against total assets less liabilities in the ledger at the end day." rows={[mRow("Owners' capital accounts", story.tie.owners), mRow("Ledger's net assets", story.tie.ledger), mRow('Difference', story.tie.difference)]} /></span>}
        </div>
        {story.accounts.length === 0 && <p className="resp-note">The fund has no owners yet. Add them under Capital.</p>}
        {story.accounts.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Owner</th><th className="num">Opening</th><th className="num">Contributions</th><th className="num">Distributions</th><th className="num">Net income and gains</th><th className="num">Management fee</th><th className="num">Carried interest</th>{transfers && <th className="num">Transfers</th>}<th className="num">Closing</th><th className="num">Share</th></tr></thead>
              <tbody>
                {story.accounts.map((row) => (
                  <tr key={row.code} className={chosen?.code === row.code ? 'is-selected' : undefined}>
                    <td><button type="button" className="acct-linkbtn" onClick={() => setOwner(row.code)}><Text name={`Capital account owner, ${row.code}, ${name}`} value={row.owner} formula="An owner of the fund. Choose the name to open its statement." rows={[tRow('Interest', row.code), tRow('Class', row.className), mRow('Commitment', row.commitment), mRow('Unfunded commitment', row.unfunded), ...(row.units !== null ? [tRow('Units held', row.units.toLocaleString(undefined, { maximumFractionDigits: 6 })), tRow('Value of a unit', row.navPerUnit === null ? 'No units' : row.navPerUnit.toFixed(4))] : [])]} /></button></td>
                    <td className="num">{money(`Opening balance, ${row.owner}`, row.period.opening, HOW.opening)}</td>
                    <td className="num">{money(`Contributions, ${row.owner}`, row.period.contributions, HOW.contributions)}</td>
                    <td className="num">{money(`Distributions, ${row.owner}`, row.period.distributions, HOW.distributions)}</td>
                    <td className="num">{money(`Net income and gains, ${row.owner}`, row.period.result, HOW.result, row.causes.filter((item) => item.cause !== 'Management fee' && item.cause !== 'Carried interest').map((item) => mRow(item.cause, item.amount)))}</td>
                    <td className="num">{money(`Management fee borne, ${row.owner}`, row.period.fee, HOW.fee)}</td>
                    <td className="num">{money(`Carried interest borne, ${row.owner}`, row.period.carry, HOW.carry)}</td>
                    {transfers && <td className="num">{money(`Transfers, ${row.owner}`, row.period.transfers, HOW.transfers)}</td>}
                    <td className="num">{money(`Closing balance, ${row.owner}`, row.period.closing, HOW.closing, roll(row.period))}</td>
                    <td className="num"><Text name={`Share of the fund, ${row.owner}, ${name}`} value={`${row.share.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`} formula="The owner's closing balance as a share of every owner's." rows={[mRow('Closing balance', row.period.closing), mRow('All owners', story.totals.period.closing)]} /></td>
                  </tr>
                ))}
                <tr className="acct-total-row">
                  <td><Text name={`Capital accounts, all owners, ${name}`} value="All owners" formula="Every owner's account added up." rows={[mRow('Commitment', story.totals.commitment), mRow('Unfunded commitment', story.totals.unfunded)]} /></td>
                  <td className="num">{money('Opening balance, all owners', story.totals.period.opening, HOW.opening)}</td>
                  <td className="num">{money('Contributions, all owners', story.totals.period.contributions, HOW.contributions)}</td>
                  <td className="num">{money('Distributions, all owners', story.totals.period.distributions, HOW.distributions)}</td>
                  <td className="num">{money('Net income and gains, all owners', story.totals.period.result, HOW.result)}</td>
                  <td className="num">{money('Management fee, all owners', story.totals.period.fee, HOW.fee)}</td>
                  <td className="num">{money('Carried interest, all owners', story.totals.period.carry, HOW.carry)}</td>
                  {transfers && <td className="num">{money('Transfers, all owners', story.totals.period.transfers, 'Transfers between owners add to zero.')}</td>}
                  <td className="num">{money('Closing balance, all owners', story.totals.period.closing, HOW.closing, roll(story.totals.period))}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {story.unitClasses.map((row) => (
          <p key={row.code} className="acct-muted">
            <Text name={`Unit class, ${row.code}, ${name}`} value={row.name} formula="A class whose owners hold units. Units are issued on a subscription and cancelled on a redemption." rows={[tRow('Owners', String(row.owners))]} />: <Text name={`Units outstanding, ${row.code}, ${name}`} value={row.units.toLocaleString(undefined, { maximumFractionDigits: 6 })} formula="Units issued less units redeemed, to the end day." /> units, net assets {money(`Net assets, ${row.name}`, row.netAssets, "The closing capital accounts of the class's owners added up.")}, value of a unit <Text name={`Value of a unit, ${row.code}, ${name}`} value={row.navPerUnit === null ? 'No units' : row.navPerUnit.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 })} formula="The class's net assets divided by its units outstanding." rows={[mRow('Net assets', row.netAssets), tRow('Units', row.units.toLocaleString(undefined, { maximumFractionDigits: 6 }))]} />.
          </p>
        ))}
        {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}
      </Section>
      {chosen && (
        <Section title={`Statement · ${chosen.owner}`}>
          <p className="acct-muted">
            <Text name={`Statement class, ${chosen.owner}, ${name}`} value={chosen.className} formula="The class the owner's interest is in." rows={[tRow('Interest', chosen.code)]} />, commitment {money(`Statement commitment, ${chosen.owner}`, chosen.commitment, "The owner's commitment in force at the end day.")}, unfunded {money(`Statement unfunded, ${chosen.owner}`, chosen.unfunded, 'Commitment less calls inside commitment, plus recallable distributions.')}.
          </p>
          <div className="acct-tablewrap">
            <table className="acct-table acct-fb-proof">
              <thead><tr><th>Capital account</th><th className="num">{period}</th><th className="num">Since inception</th></tr></thead>
              <tbody>
                {([['opening', 'Opening balance'], ['contributions', 'Contributions'], ['distributions', 'Distributions'], ['result', 'Net income and gains'], ['fee', 'Management fee'], ['carry', 'Carried interest'], ...(transfers ? [['transfers', 'Transfers']] : []), ['closing', 'Closing balance']] as Array<[keyof Column, string]>).map(([key, label]) => (
                  <tr key={key} className={key === 'closing' ? 'acct-total-row' : undefined}>
                    <td><Text name={`Statement line, ${label}, ${chosen.owner}, ${name}`} value={label} formula={HOW[key]} /></td>
                    <td className="num">{money(`Statement ${label}, period, ${chosen.owner}`, key === 'distributions' ? -chosen.period[key] : chosen.period[key], HOW[key], key === 'closing' ? roll(chosen.period) : [])}</td>
                    <td className="num">{money(`Statement ${label}, since inception, ${chosen.owner}`, key === 'distributions' ? -chosen.inception[key] : chosen.inception[key], key === 'opening' ? 'An account starts at nothing.' : HOW[key], key === 'closing' ? roll(chosen.inception) : [])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {chosen.causes.length > 0 && (
            <div className="acct-tablewrap">
              <table className="acct-table acct-fb-proof">
                <thead><tr><th>The period by class of income</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {chosen.causes.map((item) => (
                    <tr key={item.cause}>
                      <td><Text name={`Statement class of income, ${item.cause}, ${chosen.owner}, ${name}`} value={item.cause} formula="A ledger account whose result for the period is shared among the owners, never netted with another." /></td>
                      <td className="num">{money(`Statement ${item.cause}, ${chosen.owner}`, item.amount, "The owner's share of this account's result for the period.")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="acct-actions">
            <button type="button" className="btn" onClick={() => download(`${name} capital account ${chosen.owner} ${story.period.to}.csv`.replace(/[^\w. -]+/g, ''), capitalAccountCsv(story, chosen.code, name))}>Download CSV</button>
          </div>
        </Section>
      )}
      <Section title="Keep the period's allocation">
        {!story.toKeep && <p className="resp-note">Every day to {story.period.to} has a kept allocation.</p>}
        {story.toKeep && (
          <>
            <p className="acct-muted">
              {story.toKeep.from} to {story.toKeep.to}: the ledger&apos;s result of {money('Result to allocate', story.toKeep.ledgerResult, "Income less expenses in the ledger for the days not yet kept, on this basis.", [mRow('Shared among the owners', story.toKeep.total)])} is shared by <Text name={`Allocation key, ${name}`} value={story.toKeep.key.toLowerCase()} formula="How every account's result other than the fee and carry is shared. Capital includes the results kept so far; commitment is used until capital is called." />. Keeping it fixes each owner&apos;s share; it books nothing.
            </p>
            {story.toKeep.waitingOn && <p className="resp-note">{story.toKeep.waitingOn}</p>}
            {story.toKeep.canKeep && <div className="acct-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void keep()}>Keep the allocation</button></div>}
          </>
        )}
        {message && <p className="resp-note" role="status">{message}</p>}
      </Section>
      <Section title={`Periods kept · ${story.kept.length}`}>
        {story.kept.length === 0 && <p className="resp-note">No allocation is kept to {story.period.to}.</p>}
        {story.kept.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table acct-fb-proof">
              <thead><tr><th>Period</th><th className="num">Result shared</th><th className="num">Owners</th><th>Kept</th><th /></tr></thead>
              <tbody>
                {story.kept.map((row) => (
                  <tr key={row.periodEnd}>
                    <td><Text name={`Kept period, ${row.periodEnd}, ${name}`} value={`${row.from} to ${row.periodEnd}`} formula="A period whose result is kept as shared among the owners." rows={[tRow('Version', String(row.version))]} /></td>
                    <td className="num">{money(`Result shared, ${row.periodEnd}`, row.total, "The ledger's result for the period, every cent of it with an owner.")}</td>
                    <td className="num"><Text name={`Owners sharing, ${row.periodEnd}, ${name}`} value={String(row.owners)} formula="The owners with a share of the period's result." /></td>
                    <td><Text name={`Kept on, ${row.periodEnd}, ${name}`} value={String(row.keptAt).slice(0, 10)} formula="The day the allocation was kept." rows={[tRow('By', row.by || 'Not recorded')]} /></td>
                    <td>{row.canTakeBack && <button type="button" className="btn" disabled={busy} onClick={() => void takeBack(row.periodEnd)}>Take back</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {story.kept.some((row) => row.canTakeBack) && (
          <label className="sup-field"><span>Reason for taking back</span><input className="text-input" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        )}
      </Section>
    </>
  );
}

/** The structure: what this fund holds in other entities, how each is accounted for, the period's pickup, and who holds this fund. */
/** Fund > Structure: every entity joined to this fund by holdings, each holder above what it holds, an edge a holding with its share. Boxes are laid out by the page; the edges are drawn in pixels over them at the size shown. */
function OwnershipDiagram({ diagram, name }: { diagram: Data<'fund'>['structureDiagram']; name: string }) {
  const frame = useRef<HTMLDivElement | null>(null);
  const [lines, setLines] = useState<{ width: number; height: number; edges: Array<{ key: string; path: string; x: number; y: number; edge: NonNullable<typeof diagram>['edges'][number] }> } | null>(null);
  useLayoutEffect(() => {
    const root = frame.current;
    if (!root || !diagram) return;
    const draw = () => {
      const base = root.getBoundingClientRect();
      const box = (id: string) => { const node = root.querySelector<HTMLElement>(`[data-box="${CSS.escape(id)}"]`); return node ? node.getBoundingClientRect() : null; };
      const into = new Map<string, number>();
      for (const edge of diagram.edges) into.set(edge.to, (into.get(edge.to) || 0) + 1);
      const part = (id: string) => { const node = root.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`); return node ? node.getBoundingClientRect() : null; };
      // Into this fund, a line lands on its net assets; out of it, a line leaves from its assets.
      const centre = (id: string) => { const rect = box(id); return rect ? rect.left + rect.width / 2 : 0; };
      // Spread in the order the other ends sit, so no two lines cross.
      const intoFund = diagram.edges.filter((edge) => edge.to === diagram.thisFund).sort((a, b) => centre(a.from) - centre(b.from));
      const outOfFund = diagram.edges.filter((edge) => edge.from === diagram.thisFund).sort((a, b) => centre(a.to) - centre(b.to));
      const spread = (rect: DOMRect, index: number, count: number) => rect.left + (rect.width * (index + 1)) / (count + 1) - base.left;
      const edges = diagram.edges.flatMap((edge) => {
        const from = box(edge.from); const to = box(edge.to);
        if (!from || !to) return [];
        const equity = diagram.balance && edge.to === diagram.thisFund ? part('equity') : null;
        const assets = diagram.balance && edge.from === diagram.thisFund ? part('assets') : null;
        const x1 = assets ? spread(assets, outOfFund.indexOf(edge), outOfFund.length) : from.left + from.width / 2 - base.left; const y1 = from.bottom - base.top;
        const x2 = equity ? spread(equity, intoFund.indexOf(edge), intoFund.length) : to.left + to.width / 2 - base.left; const y2 = to.top - base.top;
        const mid = y1 + (y2 - y1) / 2;
        // The share sits on the end of the edge that is not shared: near the entity held, unless several hold it.
        const shared = (into.get(edge.to) || 0) > 1;
        return [{ key: `${edge.from}:${edge.to}`, path: `M${x1},${y1} V${mid} H${x2} V${y2}`, x: shared ? x1 : x2, y: shared ? y1 + (mid - y1) / 2 : mid + (y2 - mid) / 2, edge }];
      });
      setLines({ width: base.width, height: base.height, edges });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    return () => observer.disconnect();
  }, [diagram]);
  if (!diagram) return null;
  return (
    <div className="acct-own" ref={frame}>
      {lines && (
        <svg className="acct-own-lines" width={lines.width} height={lines.height} aria-hidden="true">
          {lines.edges.map((line) => <path key={line.key} d={line.path} />)}
        </svg>
      )}
      {diagram.rows.map((row) => (
        <div key={row.level} className="acct-own-row">
          {row.boxes.map((box) => (
            box.isThisFund && diagram.balance ? (
              <div key={box.id} data-box={box.id} className="acct-own-box is-this acct-own-sheet">
                <strong>{box.name}</strong>
                <div className="acct-own-sides">
                  <div data-part="assets" className="acct-own-side">
                    <span className="acct-own-side-head">What it owns</span>
                    {diagram.balance.assets.map((row) => (
                      <span key={row.key} className={`acct-own-line${'entityId' in row ? ' is-held' : ''}`}><span>{row.label}</span><Fig name={`${row.label}, ${name}`} value={row.amount} formula={'entityId' in row ? 'What this fund carries for the entity it holds: what its pickups have booked to the investment.' : 'From the balance sheet on Overview, at the end day.'} /></span>
                    ))}
                    <span className="acct-own-line is-total"><span>Total assets</span><Fig name={`Total assets, ${name}`} value={diagram.balance.totalAssets} formula="Everything the fund owns at the end day." /></span>
                  </div>
                  <div data-part="equity" className="acct-own-side">
                    <span className="acct-own-side-head">What it owes and who owns the rest</span>
                    {diagram.balance.liabilities.map((row) => (
                      <span key={row.key} className="acct-own-line"><span>{row.label}</span><Fig name={`${row.label}, ${name}`} value={row.amount} formula="Owed by the fund at the end day, from the balance sheet on Overview. Lenders are paid before the owners." /></span>
                    ))}
                    <span className="acct-own-line is-total"><span>Net assets</span><Fig name={`Net assets, ${name}`} value={diagram.balance.netAssets} formula="Total assets less what the fund owes: the part its owners own." rows={[mRow('Total assets', diagram.balance.totalAssets), ...diagram.balance.liabilities.map((row) => mRow(`less ${row.label}`, -row.amount)), tRow('= Net assets', formatMoney(diagram.balance.netAssets))]} /></span>
                    {diagram.balance.owners.map((row) => (
                      <span key={row.id} className="acct-own-line is-owner"><span>{row.label} <span className="acct-own-pct">{row.sharePercent}%</span></span><Fig name={`${row.label}'s part of ${name}'s net assets`} value={row.amount} formula="The owner's share of the fund times its net assets: an owner holds a share of what is left after the fund's debts, not of its assets." rows={[mRow('Net assets', diagram.balance!.netAssets), tRow('× Share held', `${row.sharePercent}%`)]} /></span>
                    ))}
                  </div>
                </div>
                <span className="acct-own-meta">This fund · <Text name={`${box.name} close`} value={box.standingLabel} formula="Where the entity's books stand for the period's end: Locked, Ready to lock, Waiting, or Not kept here." /></span>
              </div>
            ) :
            <div key={box.id} data-box={box.id} className={`acct-own-box${box.isThisFund ? ' is-this' : ''}`}>
              {box.canOpen ? <a className="acct-linkbtn" href={`?book=${box.id}&tab=fund&part=structure`}>{box.name}</a> : <strong>{box.name}</strong>}
              <span className="acct-own-meta">
                {box.isThisFund ? 'This fund' : box.ownedByFund != null ? <Text name={`${name}'s share of ${box.name}`} value={`${box.ownedByFund}% owned by this fund`} formula="This fund's share of the entity through every level: the shares along each path multiplied, added across paths." /> : 'Holds into this fund'}
                {' · '}<Text name={`${box.name} close`} value={box.standingLabel} formula="Where the entity's books stand for the period's end: Locked, Ready to lock, Waiting, or Not kept here." />
              </span>
            </div>
          ))}
        </div>
      ))}
      {lines?.edges.map((line) => (
        <span key={line.key} className="acct-own-share" style={{ left: line.x, top: line.y }}>
          <Text name={`${line.edge.holder}'s share of ${line.edge.investee}`} value={`${line.edge.sharePercent}%`} formula={`${line.edge.holder} holds this share of ${line.edge.investee}, accounted for by ${line.edge.methodLabel.toLowerCase()}.`} rows={[tRow('Holder', line.edge.holder), tRow('Held', line.edge.investee), tRow('Method', line.edge.methodLabel)]} />
        </span>
      ))}
    </div>
  );
}

function Structure({ story, diagram, view, name, onChanged }: { story: Data<'fund'>['structure']; diagram: Data<'fund'>['structureDiagram']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [investee, setInvestee] = useState('');
  const [method, setMethod] = useState<HoldingMethod>('EQUITY_PICKUP');
  const [percent, setPercent] = useState('');
  const [since, setSince] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [pickupMessage, setPickupMessage] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  if (!story) return <p className="resp-note" role="status">The structure is not read yet. Set a period above the tabs.</p>;
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  const shown = story.holds.find((row) => row.investeeId === open) || story.holds[0] || null;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const share = Number(percent) / 100;
    if (!investee) return setMessage('Choose the entity held.');
    if (!Number.isFinite(share) || share <= 0 || share > 1) return setMessage('Share held is a percentage above 0, up to 100.');
    setBusy(true);
    const result = await setEntityHolding(view.bookId, investee, method, share, since || view.from, null);
    setBusy(false);
    setMessage(result.error || 'The holding is saved.');
    if (!result.error) {
      setInvestee('');
      setPercent('');
      await onChanged();
    }
  }

  async function end(investeeId: string, label: string) {
    setBusy(true);
    const result = await setEntityHolding(view.bookId, investeeId, 'ENDED', 0, today(), null);
    setBusy(false);
    setMessage(result.error || `The holding in ${label} is ended. What was booked stays booked.`);
    if (!result.error) await onChanged();
  }

  async function book(investeeId: string, label: string) {
    setBusy(true);
    setPickupMessage('');
    const result = await postEntityPickup(view.bookId, investeeId, view.basis, story!.period.from, story!.period.to, null);
    setBusy(false);
    setPickupMessage(result.error || waitsForApproval(result.data) || `The pickup from ${label} is booked for ${story!.period.to}. The next run posts it.`);
    if (!result.error) await onChanged();
  }

  return (
    <>
      <Section title={`Ownership · ${story.heldBy.length ? `${pct(story.heldByOthers)} of this fund held by the entities above it` : 'nothing holds this fund here'}`}>
        {diagram ? <OwnershipDiagram diagram={diagram} name={name} /> : <p className="resp-note">This fund is joined to no other entity by a holding. Add one below: a feeder holds its master, a fund holds a blocker or a holding company, a GP vehicle holds its fund interest. A feeder's holding is recorded on the feeder's own Structure.</p>}
        <p className="acct-muted">Each line is one holding with its share. A line from above lands on this fund's net assets: an owner holds a share of what is left after the fund's debts. A line below leaves from its assets: what the fund holds is among what it owns. Choose an entity to open its own Structure.</p>
      </Section>
      <Section title={`Entities this fund holds · ${story.holds.length}`}>
        {story.holds.length === 0 && <p className="resp-note">This fund holds no other entity. Add one below: a feeder holds its master, a fund holds a blocker or a holding company, a GP vehicle holds its fund interest.</p>}
        {story.holds.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Entity held</th><th>Method</th><th className="num">Share held</th><th className="num">Its net assets</th><th className="num">Carried here</th><th className="num">Pickup, {story.period.from} to {story.period.to}</th><th>Standing</th><th>Steps</th></tr></thead>
              <tbody>
                {story.holds.map((row) => (
                  <tr key={row.investeeId} className={shown?.investeeId === row.investeeId ? 'is-chosen' : undefined}>
                    <td><button type="button" className="acct-linkbtn" onClick={() => setOpen(row.investeeId)}>{row.investee}</button></td>
                    <td><Text name={`Holding method, ${row.investee}, ${name}`} value={row.methodLabel} formula={HOLDING_METHOD_MEANING[row.method]} rows={[tRow('Since', row.since)]} /></td>
                    <td className="num"><Text name={`Share held, ${row.investee}, ${name}`} value={pct(row.sharePercent)} formula="The fraction of the entity this fund owns." rows={[tRow('Since', row.since)]} /></td>
                    <td className="num">{row.investeeNetAssets == null ? '—' : <Fig name={`Net assets, ${row.investee}`} value={row.investeeNetAssets} formula={`${row.investee}'s assets less liabilities at ${story.period.to}, from its own ledger on this basis.`} rows={[tRow('Locked through', row.investeeLockedThrough || 'Not locked')]} />}</td>
                    <td className="num"><Fig name={`Carried here, ${row.investee}, ${name}`} value={row.carrying} formula="What this fund's pickups have booked to its investment in the entity, to the end day." rows={row.pickups.slice(0, 8).map((item) => tRow(`Pickup to ${item.periodEnd}`, formatMoney(Number(item.amount) || 0)))} /></td>
                    <td className="num">{row.pickup ? <Fig strong name={`Pickup, ${row.investee}, ${name}`} value={row.pickup.income} formula={`${row.methodLabel}: ${HOLDING_METHOD_MEANING[row.method]}`} rows={row.pickup.steps.map((step) => (step.label.startsWith('×') ? tRow(step.label, pct(step.value * 100)) : mRow(step.label, step.value)))} /> : '—'}</td>
                    <td>
                      <span className={`acct-badge${row.booked ? ' is-ok' : row.waitingOn ? ' is-warn' : ''}`}><Text name={`Pickup standing, ${row.investee}, ${name}`} value={row.booked ? 'Booked' : row.waitingOn ? 'Waiting' : 'Ready to book'} formula="Booked: this period's pickup is on the books. Waiting: something stops it. Ready to book: the investee is locked through the period's end." rows={row.booked ? [tRow('Booked', new Date(row.booked.bookedAt).toLocaleString()), tRow('Version', row.booked.version)] : undefined} /></span>
                      {row.waitingOn && <div className="acct-muted">{row.waitingOn}</div>}
                    </td>
                    <td>
                      <span className="acct-monthend-steps">
                        {row.canBook && <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void book(row.investeeId, row.investee)}>{row.booked ? 'Book again' : 'Book pickup'}</button>}
                        {story.canManage && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void end(row.investeeId, row.investee)}>End holding</button>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pickupMessage && <p className="resp-note" role="status">{pickupMessage}</p>}
      </Section>
      {shown?.pickup && (
        <Section title={`What the pickup books · ${shown.investee} · ${shown.methodLabel}`}>
          <p className="acct-muted">{HOLDING_METHOD_MEANING[shown.method]} Capital put in less taken out is taken as this fund's share of what the entity's owners moved in the period, <Fig name={`Assumed capital, ${shown.investee}`} value={shown.assumedCapital} formula="Share held times what the entity's owners put in less took out in the period." />, and settles through a clearing account until the cash is booked.</p>
          {shown.pickup.lines.length === 0 && <p className="resp-note">Nothing to book for this period.</p>}
          {shown.pickup.lines.length > 0 && (
            <div className="acct-tablewrap">
              <table className="acct-table acct-fb-proof">
                <thead><tr><th>Line</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
                <tbody>
                  {shown.pickup.lines.map((line) => (
                    <tr key={line.role}>
                      <td><Text name={`Pickup line, ${shown.investee}`} value={line.label} formula="A line the pickup books in this fund's ledger. A pass-through line goes to the same account the entity earned it on." rows={[tRow('Role or account', line.role)]} /></td>
                      <td className="num">{line.amount > 0 ? <Fig name={`Pickup debit, ${line.label}, ${shown.investee}`} value={line.amount} formula="The line's debit." /> : ''}</td>
                      <td className="num">{line.amount < 0 ? <Fig name={`Pickup credit, ${line.label}, ${shown.investee}`} value={-line.amount} formula="The line's credit." /> : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="acct-muted">Carried before <Fig name={`Carrying before, ${shown.investee}`} value={shown.pickup.carryingBefore} formula="What earlier pickups booked to the investment, before this period." />, after <Fig name={`Carrying after, ${shown.investee}`} value={shown.pickup.carryingAfter} formula="Carried before, plus this pickup's result and capital." rows={[mRow('Carried before', shown.pickup.carryingBefore), mRow('+ Picked up', shown.pickup.income), mRow('+ Capital', shown.pickup.capital), mRow('= Carried after', shown.pickup.carryingAfter)]} />. This fund's share of the entity's net assets is <Fig name={`Share of net assets, ${shown.investee}`} value={shown.pickup.shareOfNetAssets} formula="Share held times the entity's net assets at the end day." />.</p>
        </Section>
      )}
      {story.canManage && (
        <Section title="Add or change a holding">
          <form className="acct-form" onSubmit={(event) => void save(event)}>
            <label className="sup-field">
              <span>Entity held</span>
              <select className="text-input" value={investee} onChange={(event) => setInvestee(event.target.value)}>
                <option value="">Choose an entity</option>
                {story.entities.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>Method</span>
              <select className="text-input" value={method} onChange={(event) => setMethod(event.target.value as HoldingMethod)}>
                {HOLDING_METHODS.map((key) => <option key={key} value={key}>{HOLDING_METHOD_LABELS[key]}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>Share held (%)</span>
              <input className="text-input acct-mj-amount" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
            </label>
            <label className="sup-field">
              <span>From</span>
              <input className="text-input" type="date" value={since || view.from} max={today()} onChange={(event) => setSince(event.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>Save holding</button>
          </form>
          <p className="acct-muted">{HOLDING_METHOD_MEANING[method]} Saving a holding the fund already has changes its share or method from now on. A holding that would make a loop is refused.</p>
          {message && <p className="resp-note" role="status">{message}</p>}
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Fund

/** The fund above its investments: its owners, what it holds and who holds it, and the parts of its books beyond the investment book. */
/** The order the fund's family of entities closes in: the entities held first, each with what it waits on. */
function CloseOrder({ story, view, from, name, onChanged }: { story: Data<'fund'>['closeOrder']; view: BookPanelProps['view']; from: string | null; name: string; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The close order needs a period: set As Of above the tabs.</p>;
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  async function bookReady() {
    setBusy(true);
    const result = await postReadyPickups(view.bookId, view.basis, from!, story!.to);
    setBusy(false);
    const done = result.data as { booked?: Array<{ holder: string; investee: string; waits?: boolean }>; refused?: Array<{ holder: string; investee: string; message: string }> } | null;
    const waiting = (done?.booked || []).filter((row) => row.waits).length;
    setMessage(result.error || [
      `Booked ${done?.booked?.length || 0} (${(done?.booked || []).map((row) => `${row.holder} from ${row.investee}${row.waits ? ', waiting for approval' : ''}`).join('; ')}). Run each holder's books to post them.`,
      ...(waiting ? [`${waiting} wait for a second person to approve them in Accounting > Journals > Inbox.`] : []),
      ...(done?.refused || []).map((row) => `Not booked, ${row.holder} from ${row.investee}: ${row.message}`),
    ].join(' '));
    if (!result.error) await onChanged();
  }
  return (
    <Section title={`Close order · period ending ${story.to}`}>
      {story.alone && <p className="resp-note">This fund holds no other entity and none holds it, so it closes on its own. Add a holding under Structure to join it to a feeder, a master or a blocker.</p>}
      {!story.alone && (
        <>
          <div className="acct-actions">
            <span className={`acct-badge${story.done ? ' is-ok' : ''}`}><Text name={`Close order standing, ${name}`} value={story.done ? 'Every entity is locked' : `${story.totals.locked} of ${story.totals.entities - story.totals.outside} locked`} formula="The entities of the family whose books are kept here, and how many are locked through the end day." rows={[tRow('Entities', String(story.totals.entities)), tRow('Locked', String(story.totals.locked)), tRow('Ready to lock', String(story.totals.ready)), tRow('Waiting', String(story.totals.waiting)), tRow('Not kept here', String(story.totals.outside)), tRow('Levels', String(story.totals.levels))]} /></span>
            {story.next.length > 0 && <span>Lock next: <Text name={`Close order next, ${name}`} value={story.next.map((row) => row.name).join(', ')} formula="The entities that can be locked now: everything each holds is locked and picked up." /></span>}
          </div>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th className="num">Step</th><th>Entity</th><th>Locked through</th><th>Standing</th><th>Holds</th><th>Waiting on</th></tr></thead>
              <tbody>
                {story.steps.map((row) => (
                  <tr key={row.id} className={row.isThisFund ? 'is-selected' : undefined}>
                    <td className="num"><Text name={`Close step, ${row.name}, ${name}`} value={String(row.step)} formula="The entity's place in the order: entities held come before their holders." rows={[tRow('Level', String(row.level))]} /></td>
                    <td>{row.canSeeBook && !row.isThisFund
                      ? <a className="acct-linkbtn" href={`?book=${row.id}&tab=close`}><Text name={`Close order entity, ${row.id}, ${name}`} value={row.name} formula="An entity joined to this fund by holdings. Choose it to open its Close tab." rows={[tRow('Level', String(row.level))]} /></a>
                      : <Text name={`Close order entity, ${row.id}, ${name}`} value={row.isThisFund ? `${row.name} (this fund)` : row.name} formula="An entity joined to this fund by holdings." rows={[tRow('Level', String(row.level))]} />}</td>
                    <td><Text name={`Locked through, ${row.name}, ${name}`} value={row.lockedThrough || (row.standing === 'OUTSIDE' ? 'Not kept here' : row.canSee ? 'No day' : 'Not shown to you')} formula="The last day of the entity's books that is posted and can no longer move, on this basis." /></td>
                    <td><span className={`acct-badge${row.standing === 'LOCKED' ? ' is-ok' : ''}`}><Text name={`Close standing, ${row.name}, ${name}`} value={row.standingLabel} formula="Locked: locked through the end day. Ready to lock: everything it holds is locked and picked up. Waiting: something it holds must be locked or picked up first. Not kept here: its books are not on this basis here." rows={row.lockedEarly ? [tRow('Note', 'Locked before what it holds was ready')] : []} /></span></td>
                    <td>{row.holds.length === 0
                      ? <Text name={`Holds nothing, ${row.name}, ${name}`} value="Nothing" formula="The entity holds no other entity, so nothing has to close before it." />
                      : row.holds.map((item) => <div key={item.investeeId}><Text name={`Close order holding, ${row.name} in ${item.investee}, ${name}`} value={`${pct(item.sharePercent)} of ${item.investee}`} formula="A holding in force between two entities of the family." rows={[tRow('Method', item.methodLabel), tRow('Investee locked', item.investeeLocked ? 'Yes' : 'No'), tRow('Pickup for the period', !item.needsPickup ? 'None needed' : item.pickedUp ? 'Booked' : 'Not booked')]} /></div>)}</td>
                    <td>{row.waitingOn.length === 0
                      ? <Text name={`Waiting on nothing, ${row.name}, ${name}`} value={row.standing === 'READY' ? 'Nothing: lock it' : 'Nothing'} formula="Nothing this entity holds stands in the way of locking it." />
                      : row.waitingOn.map((item) => <div key={item}><Text name={`Waiting on, ${row.name}, ${item}, ${name}`} value={item} formula="What must happen before this entity can be locked for the period." /></div>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {story.readyPickups.length > 0 && (
            <div className="acct-actions">
              <span>Pickups ready to book: <Text name={`Pickups ready, ${name}`} value={String(story.readyPickups.length)} formula="Holdings whose entity held is locked through the end day and whose holder has not booked the period's pickup." rows={story.readyPickups.slice(0, 12).map((row) => tRow(row.holder, `from ${row.investee}`))} /></span>
              {view.canManage && from && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void bookReady()}>Book the pickups that are ready</button>}
            </div>
          )}
          {message && <p className="resp-note" role="status">{message}</p>}
          <p className="acct-muted">Lock an entity on its own Close tab. A pickup can also be booked one at a time under Structure on the holder. Run the holder&apos;s books after its pickups, before locking it.</p>
          {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}
        </>
      )}
    </Section>
  );
}

/** The entity's cap table: its borrowings and equity, most senior first, each owner's share and look-through, and what is still to sell down. Read from Financing, Capital and Structure; only a sell-down plan is entered here. */
export function CapTable({ story, view, name, onChanged, onPart }: { story: Data<'fund'>['capTable']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void>; onPart: (part: keyof typeof BOOK_FUND_PARTS) => void }) {
  const [interest, setInterest] = useState('');
  const [percent, setPercent] = useState('');
  const [due, setDue] = useState('');
  const [to, setTo] = useState('');
  const [bridge, setBridge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The cap table is not read yet. Set a period above the tabs.</p>;
  const t = story.totals;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const share = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Pct name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const selling = story.equity.filter((row) => row.sellDown);
  const layerRows = story.layers.map((row) => mRow(row.label, row.amount));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const fraction = Number(percent) / 100;
    if (!interest) return setMessage('Choose the owner whose interest is to be sold down.');
    if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) return setMessage('Part still to sell is a percentage of the interest above 0, up to 100.');
    setBusy(true);
    const result = await setSellDownPlan(view.bookId, interest, fraction, due || null, to.trim() || null, bridge, null);
    setBusy(false);
    setMessage(result.error || 'The plan is saved. It books nothing: book the sale as a transfer under Capital.');
    if (!result.error) {
      setInterest(''); setPercent(''); setDue(''); setTo(''); setBridge(false);
      await onChanged();
    }
  }

  async function end(code: string, label: string) {
    setBusy(true);
    const result = await setSellDownPlan(view.bookId, code, 0, null, null, false, null);
    setBusy(false);
    setMessage(result.error || `The plan for ${label} is ended.`);
    if (!result.error) await onChanged();
  }

  return (
    <>
      <Section title={`Capital structure · ${story.at}`} aside={<span className="acct-monthend-steps"><button type="button" className="acct-linkbtn" onClick={() => onPart('capital')}>Capital</button><button type="button" className="acct-linkbtn" onClick={() => onPart('structure')}>Structure</button></span>}>
        {story.flags.map((flag) => <p key={flag.text} className={`resp-note${flag.severity === 'warn' ? ' acct-cap-flag' : ''}`} role="status">{flag.text}</p>)}
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Layer, most senior first</th><th>Kind</th><th className="num">Amount</th><th className="num">Share of capitalization</th></tr></thead>
            <tbody>
              {story.layers.map((row) => (
                <tr key={row.key}>
                  <td><Text name={`Cap table layer, ${row.label}, ${name}`} value={row.label} formula={row.kind === 'DEBT' ? 'Borrowed money, which is repaid before the owners. A facility comes from Financing; other borrowings are on the ledger with no facility there.' : 'What is left for the owners after the borrowings and other liabilities: net assets.'} /></td>
                  <td><Text name={`Cap table layer kind, ${row.label}, ${name}`} value={row.kind === 'DEBT' ? 'Debt' : 'Equity'} formula="Debt ranks ahead of equity." /></td>
                  <td className="num">{money(`Cap table amount, ${row.label}`, row.amount, row.kind === 'DEBT' ? 'What is drawn at the end day.' : 'Total assets less total liabilities at the end day.', row.kind === 'EQUITY' ? [mRow('Total assets', t.assets), mRow('Less borrowings', -t.borrowings), mRow('Less other liabilities', t.equity - t.assets + t.borrowings)] : [])}</td>
                  <td className="num">{share(`Share of capitalization, ${row.label}`, row.sharePercent, 'The layer over total capitalization: borrowings plus equity.', [mRow(row.label, row.amount), mRow('Total capitalization', t.capitalization)])}</td>
                </tr>
              ))}
              <tr className="acct-total-row">
                <td colSpan={2}><Text name={`Total capitalization, label, ${name}`} value="Total capitalization" formula="Borrowings plus equity: everything raised to hold the entity's assets." /></td>
                <td className="num">{money('Total capitalization', t.capitalization, 'Borrowings plus equity.', layerRows)}</td>
                <td className="num">{t.debtToEquity == null ? '—' : <Text name={`Debt to equity, ${name}`} value={`${t.debtToEquity.toFixed(2)}x debt to equity`} formula="Borrowings over net assets." rows={[mRow('Borrowings', t.borrowings), mRow('Equity', t.equity)]} />}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={`Equity by owner · ${t.holders}`}>
        {story.equity.length === 0 && <p className="resp-note">No owner or holder is on file for this entity. Add its owners under Capital, or the entity that holds it under Structure.</p>}
        {story.equity.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Owner</th><th>Kind</th><th>Class</th><th className="num">Equity</th><th className="num">Share of equity</th><th>Accounted for by</th><th className="num">Its share of assets</th><th className="num">Its share of debt</th><th className="num">Share after sell-down</th></tr></thead>
              <tbody>
                {story.equity.map((row) => {
                  const basis = row.basis === 'CAPITAL_ACCOUNT' ? "The owner's capital account at the end day, from Capital accounts." : row.basis === 'HOLDING' ? "Net assets times the share its holding under Structure says. No owner is on file under Capital." : 'Net assets not held by any entity on file under Structure.';
                  return (
                    <tr key={row.key}>
                      <td><Text name={`Cap table owner, ${row.holder}, ${name}`} value={row.holder} formula={row.interest ? "One owner's interest in one class, from Capital." : row.basis === 'HOLDING' ? 'An entity that holds this one, from Structure.' : 'Owners no record names.'} rows={row.interest ? [tRow('Interest', row.interest), tRow('Units', row.units), tRow('Commitment', row.commitment == null ? null : formatMoney(row.commitment)), tRow('Unfunded', row.unfunded == null ? null : formatMoney(row.unfunded))] : []} /></td>
                      <td><Text name={`Cap table owner kind, ${row.holder}, ${name}`} value={row.kindLabel} formula="What kind of owner this is, set on its interest under Capital." /></td>
                      <td><Text name={`Cap table class, ${row.holder}, ${name}`} value={row.className} formula="The class of the entity's owners the interest is in." /></td>
                      <td className="num">{money(`Equity, ${row.holder}`, row.equity, basis)}</td>
                      <td className="num">{share(`Share of equity, ${row.holder}`, row.sharePercent, row.basis === 'CAPITAL_ACCOUNT' ? "The owner's capital account over every owner's capital account." : 'The share its holding under Structure says.', row.holdingSharePercent == null ? [mRow('Equity', row.equity)] : [mRow('Equity', row.equity), tRow('Its holding under Structure says', `${row.holdingSharePercent}%`)])}</td>
                      <td><Text name={`Cap table method, ${row.holder}, ${name}`} value={row.methodLabel} formula="How the holder accounts for this entity in its own books, from its holding under Structure. Blank for an owner that is not an entity with books here." /></td>
                      <td className="num">{money(`Share of assets, ${row.holder}`, row.attributable.assets, "The owner's share of equity times the entity's total assets: what it owns of the assets behind the entity, before the borrowings.", [mRow('Total assets', t.assets), tRow('Share of equity', `${row.sharePercent}%`)])}</td>
                      <td className="num">{money(`Share of debt, ${row.holder}`, row.attributable.debt, "The owner's share of equity times the entity's borrowings: the debt that ranks ahead of it.", [mRow('Borrowings', t.borrowings), tRow('Share of equity', `${row.sharePercent}%`)])}</td>
                      <td className="num">{row.sellDown ? share(`Share after sell-down, ${row.holder}`, row.sellDown.sharePercentAfter, "The owner's share of equity once the part still to sell is sold.", [tRow('Share of equity now', `${row.sharePercent}%`), tRow('Part of its interest still to sell', `${row.sellDown.fractionPercent}%`)]) : ''}</td>
                    </tr>
                  );
                })}
                <tr className="acct-total-row">
                  <td colSpan={3}><Text name={`Equity by owner total, label, ${name}`} value="Equity" formula="Every owner's equity added up." /></td>
                  <td className="num">{money('Equity by owner, total', story.equity.reduce((sum, row) => sum + row.equity, 0), "Every owner's equity added up. It agrees to net assets when the capital accounts do.", story.equity.map((row) => mRow(row.holder, row.equity)))}</td>
                  <td colSpan={5} />
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {story.byKind.length > 1 && (
          <p className="acct-muted">
            By kind of owner: {story.byKind.map((row, index) => (
              <span key={row.kind}>{index > 0 ? ', ' : ''}{row.kindLabel} <Pct name={`Share of equity, ${row.kindLabel}, ${name}`} value={row.sharePercent} formula="Every owner of this kind added up." rows={story.equity.filter((line) => line.kind === row.kind).map((line) => tRow(line.holder, `${line.sharePercent}%`))} />{row.sharePercentAfter !== row.sharePercent ? <> (<Pct name={`Share of equity after sell-downs, ${row.kindLabel}, ${name}`} value={row.sharePercentAfter} formula="Every owner of this kind once each planned sell-down is done. What is sold leaves this kind." /> after sell-downs)</> : null}</span>
            ))}.
          </p>
        )}
      </Section>
      <Section title={`Planned sell-downs · ${selling.length}`}>
        {selling.length === 0 && <p className="resp-note">Nothing is planned to be sold down. A plan marks a bridge, or equity held for co-investors, with the part still to sell and the day it is due.</p>}
        {selling.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Owner</th><th>Held as</th><th className="num">Part still to sell</th><th className="num">Amount</th><th>Due by</th><th>Meant for</th><th>Standing</th><th /></tr></thead>
              <tbody>
                {selling.map((row) => (
                  <tr key={row.key}>
                    <td><Text name={`Sell-down owner, ${row.holder}, ${name}`} value={row.holder} formula="The owner whose interest is to be sold down." rows={[tRow('Interest', row.interest)]} /></td>
                    <td><Text name={`Sell-down held as, ${row.holder}, ${name}`} value={row.sellDown!.bridge ? 'Bridge' : 'Sell-down'} formula="A bridge is held only until it is sold on. A sell-down is part of a lasting interest held for others." /></td>
                    <td className="num">{share(`Part still to sell, ${row.holder}`, row.sellDown!.fractionPercent, "The part of the owner's interest still to sell, from the plan.")}</td>
                    <td className="num">{money(`Amount still to sell, ${row.holder}`, row.sellDown!.amount, "The part still to sell times the owner's equity.", [mRow('Equity', row.equity), tRow('Part still to sell', `${row.sellDown!.fractionPercent}%`)])}</td>
                    <td><Text name={`Sell-down due, ${row.holder}, ${name}`} value={row.sellDown!.dueOn} formula="The day the sell-down is due to be finished, from the plan." /></td>
                    <td><Text name={`Sell-down meant for, ${row.holder}, ${name}`} value={row.sellDown!.toName} formula="Who the part is meant for, from the plan." /></td>
                    <td><span className={`acct-badge${row.sellDown!.overdue ? ' is-warn' : ' is-ok'}`}><Text name={`Sell-down standing, ${row.holder}, ${name}`} value={row.sellDown!.overdue ? 'Overdue' : 'On plan'} formula="Overdue: the due day is before the end day and part is still to sell." rows={[tRow('Due by', row.sellDown!.dueOn), tRow('End day', story.at)]} /></span></td>
                    <td>{story.canPlan && row.interest && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void end(row.interest!, row.holder)}>End plan</button>}</td>
                  </tr>
                ))}
                <tr className="acct-total-row">
                  <td colSpan={3}><Text name={`Sell-down total, label, ${name}`} value="Still to sell down" formula="Every plan's amount added up." /></td>
                  <td className="num">{money('Still to sell down', t.toSellDown, "Every plan's amount added up.", selling.map((row) => mRow(row.holder, row.sellDown!.amount)))}</td>
                  <td colSpan={4}>{t.bridge > 0 ? <span className="acct-muted">of which bridge {money('Bridge still to sell down', t.bridge, 'The plans marked as a bridge, added up.', selling.filter((row) => row.sellDown!.bridge).map((row) => mRow(row.holder, row.sellDown!.amount)))}</span> : null}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {story.canPlan && story.interests.length > 0 && (
          <form className="acct-form" onSubmit={(event) => void save(event)}>
            <label className="sup-field">
              <span>Owner</span>
              <select className="text-input" value={interest} onChange={(event) => setInterest(event.target.value)}>
                <option value="">Choose an owner</option>
                {story.interests.map((row) => <option key={row.code} value={row.code}>{row.label}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>Part still to sell (%)</span>
              <input className="text-input acct-mj-amount" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
            </label>
            <label className="sup-field">
              <span>Due by</span>
              <input className="text-input" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
            </label>
            <label className="sup-field">
              <span>Meant for</span>
              <input className="text-input" value={to} onChange={(event) => setTo(event.target.value)} />
            </label>
            <label className="sup-field">
              <span>Held as</span>
              <select className="text-input" value={bridge ? 'BRIDGE' : 'SELL_DOWN'} onChange={(event) => setBridge(event.target.value === 'BRIDGE')}>
                <option value="SELL_DOWN">Sell-down</option>
                <option value="BRIDGE">Bridge</option>
              </select>
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>Save plan</button>
          </form>
        )}
        {story.canPlan && story.interests.length === 0 && <p className="acct-muted">A plan is set on an owner's interest. Add the owners under Capital first.</p>}
        {message && <p className="resp-note" role="status">{message}</p>}
      </Section>
    </>
  );
}

/** The fund and the entities it controls as one set of figures: what is added in, what is eliminated, and what belongs to outside owners. It books nothing. */
function Consolidated({ story, view, name }: { story: Data<'fund'>['consolidated']; view: BookPanelProps['view']; name: string }) {
  if (!story) return <p className="resp-note" role="status">The consolidated figures need a period: set As Of above the tabs.</p>;
  const pct = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}%`;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const byMember = (amounts: Record<string, number>) => story.members.map((member) => mRow(member.name, amounts[member.id] || 0));
  type Row = (typeof story.position)[number];
  const table = (title: string, rows: Row[], totals: typeof story.netAssets, totalLabel: string, outside: number, outsideRows: typeof story.outsideOwners.netAssets, mine: number, what: string) => (
    <div className="acct-tablewrap">
      <table className="acct-table">
        <thead><tr><th>Account</th>{story.members.map((member) => <th key={member.id} className="num">{member.name}</th>)}<th className="num">Eliminations</th><th className="num">Consolidated</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.account}>
              <td><Text name={`${title} account ${row.account}, ${name}`} value={`${row.account} ${row.name}`} formula="An account of the chart, as it is named there." rows={[tRow('Type', row.type.charAt(0) + row.type.slice(1).toLowerCase())]} /></td>
              {story.members.map((member) => <td key={member.id} className="num">{money(`${title}, ${row.account} ${row.name}, ${member.name}`, row.amounts[member.id] || 0, `${member.name}'s own ${what} on this account, from its journal.`)}</td>)}
              <td className="num">{money(`${title}, eliminations on ${row.account} ${row.name}`, row.eliminations, 'What holders booked on this account for entities that are now added in line by line, taken out.', row.eliminated.map((item) => mRow(item.label, item.amount)))}</td>
              <td className="num">{money(`${title}, consolidated ${row.account} ${row.name}`, row.consolidated, 'Every entity added up, plus eliminations.', [...byMember(row.amounts), mRow('+ Eliminations', row.eliminations)])}</td>
            </tr>
          ))}
          <tr className="acct-total-row">
            <td><Text name={`${title}, ${totalLabel}, ${name}`} value={totalLabel} formula={`Every account of the ${title.toLowerCase()} added up.`} /></td>
            {story.members.map((member) => <td key={member.id} className="num">{money(`${totalLabel}, ${member.name}`, totals.amounts[member.id] || 0, `${member.name}'s own accounts added up.`)}</td>)}
            <td className="num">{money(`${totalLabel}, eliminations`, totals.eliminations, 'Every elimination added up.')}</td>
            <td className="num">{money(`${totalLabel}, consolidated`, totals.consolidated, 'Every entity added up, plus eliminations.', [...byMember(totals.amounts), mRow('+ Eliminations', totals.eliminations)])}</td>
          </tr>
          <tr>
            <td colSpan={story.members.length + 2}><Text name={`${totalLabel} belonging to outside owners, label, ${name}`} value="Belonging to outside owners" formula="The part of each entity added in that the fund does not own, through every level." /></td>
            <td className="num">{money(`${totalLabel} belonging to outside owners`, outside, "For each entity: its own figure after its eliminations, times the part the fund does not own.", outsideRows.map((item) => mRow(`${item.name}, ${pct(item.outsidePercent)} of ${formatMoney(item.base)}`, item.amount)))}</td>
          </tr>
          <tr className="acct-total-row">
            <td colSpan={story.members.length + 2}><Text name={`${totalLabel} belonging to the fund's owners, label, ${name}`} value="Belonging to the fund's owners" formula="The consolidated figure less the part belonging to outside owners." /></td>
            <td className="num">{money(`${totalLabel} belonging to the fund's owners`, mine, 'The consolidated figure less the part belonging to outside owners.', [mRow('Consolidated', totals.consolidated), mRow('− Outside owners', outside)])}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
  return (
    <>
      <Section title={`Consolidated · at ${story.to}`}>
        {story.alone && <p className="resp-note">This fund controls no entity whose books are kept here, so the figures below are its own. An entity is added in when the fund, or an entity already added in, holds more than half of it (Structure).</p>}
        <div className="acct-actions">
          {!story.alone && <span className={`acct-badge${story.tie.agrees ? ' is-ok' : ''}`}><Text name={`Consolidation tie, ${name}`} value={story.tie.agrees ? "Agrees to the fund's own net assets" : `Differs from the fund's own net assets by ${formatMoney(story.tie.difference)}`} formula="The fund's owners' part of consolidated net assets less the fund's own net assets. They agree when each stake is carried at its share of the entity's net assets; equity pickup, cost or a pickup not booked leaves a difference." rows={[mRow("Belonging to the fund's owners", story.tie.attributable), mRow("− The fund's own net assets", story.tie.fundOwn), mRow('= Difference', story.tie.difference)]} /></span>}
          <span>Consolidated net assets: {money('Consolidated net assets', story.netAssets.consolidated, 'Every entity added up, plus eliminations.', [...byMember(story.netAssets.amounts), mRow('+ Eliminations', story.netAssets.eliminations)])}</span>
          <span>Net result, {story.from} to {story.to}: {money('Consolidated net result', story.netResult.consolidated, 'Income less expense of every entity for the period, plus eliminations.', [...byMember(story.netResult.amounts), mRow('+ Eliminations', story.netResult.eliminations)])}</span>
          <button type="button" className="btn" onClick={() => download(`${name} consolidated ${story.to}.csv`.replace(/[^\w. -]+/g, ''), consolidationCsv(story, { book: name, basis: view.basis }))}>Download CSV</button>
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Entity added in</th><th className="num">Level</th><th className="num">The fund&apos;s part</th><th className="num">Outside owners</th><th>Locked through</th></tr></thead>
            <tbody>
              {story.members.map((member) => (
                <tr key={member.id} className={member.isThisFund ? 'is-selected' : undefined}>
                  <td><Text name={`Consolidated entity, ${member.id}, ${name}`} value={member.isThisFund ? `${member.name} (this fund)` : member.name} formula="An entity whose books are added in account by account: the fund, and each entity a member holds more than half of." /></td>
                  <td className="num"><Text name={`Consolidated level, ${member.name}, ${name}`} value={String(member.level)} formula="How many holdings lie between the fund and the entity." /></td>
                  <td className="num"><Text name={`The fund's part, ${member.name}, ${name}`} value={pct(member.ownedPercent)} formula="The share held at each level between the fund and the entity, multiplied together." /></td>
                  <td className="num"><Text name={`Outside owners' part, ${member.name}, ${name}`} value={pct(member.outsidePercent)} formula="What the fund does not own of the entity: 100% less the fund's part." rows={[tRow("The fund's part", pct(member.ownedPercent))]} /></td>
                  <td><Text name={`Consolidated locked through, ${member.name}, ${name}`} value={member.lockedThrough || 'No day'} formula="The last day of the entity's books that can no longer move. Figures of an entity not locked through the end day can still change." rows={[tRow('End day', story.to)]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {story.flags.map((flag) => <p key={flag} className="resp-note acct-cap-flag" role="status">{flag}</p>)}
        <p className="acct-muted">This is worked out each time it is read and books nothing. Each entity keeps its own books; lock them in the order under Close order.</p>
      </Section>
      <Section title="Assets and liabilities">
        {story.position.length === 0
          ? <p className="resp-note">No entity has a balance at {story.to}.</p>
          : table('Assets and liabilities', story.position, story.netAssets, 'Net assets', story.outsideOwners.netAssetsTotal, story.outsideOwners.netAssets, story.attributable.netAssets, 'balance at the end day')}
        <p className="acct-muted">Debits are positive, so a liability reads negative and the accounts add to net assets.</p>
      </Section>
      <Section title={`Result · ${story.from} to ${story.to}`}>
        {story.result.length === 0
          ? <p className="resp-note">No entity has income or expense in the period.</p>
          : table('Result', story.result, story.netResult, 'Net result', story.outsideOwners.resultTotal, story.outsideOwners.result, story.attributable.result, 'income (positive) or expense (negative) in the period')}
      </Section>
      {story.outside.length > 0 && (
        <Section title="Held and left out">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Entity</th><th>Held by</th><th className="num">Share</th><th>Method</th><th>Why it is not added in</th></tr></thead>
              <tbody>
                {story.outside.map((row) => (
                  <tr key={`${row.holderId}:${row.investeeId}`}>
                    <td><Text name={`Left out of consolidation, ${row.investeeId}, ${name}`} value={row.investee} formula="An entity a member holds that is not added in line by line. It stays in the figures as its holder carries it." /></td>
                    <td><Text name={`Holder of ${row.investee}, ${row.holderId}, ${name}`} value={row.holder} formula="The member that holds it." /></td>
                    <td className="num"><Text name={`Share of ${row.investee} held by ${row.holder}, ${name}`} value={pct(row.sharePercent)} formula="The fraction of the entity the holder holds (Structure)." /></td>
                    <td><Text name={`Method for ${row.investee} held by ${row.holder}, ${name}`} value={row.methodLabel} formula="How the holder accounts for the holding (Structure)." /></td>
                    <td><Text name={`Why ${row.investee} is left out, ${row.holder}, ${name}`} value={row.reason} formula="An entity is added in only when a member holds more than half of it, its books are kept here and you can see them." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </>
  );
}

/** The general ledger feed: what waits for each of the client's own ledgers, the mappings, and the batches built and delivered as files. */
/** The files a third-party administrator takes for the period: each is another tab's figures, downloaded with the pack's key on every row. */
export function AdminPack({ story, view, tabs, name, onPart, onTab }: { story: Data<'ledger'>['adminPack']; view: BookPanelProps['view']; tabs: BookTabs; name: string; onPart: (part: string) => void; onTab: BookPanelProps['onTab'] }) {
  const [message, setMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The administrator pack is not read yet.</p>;
  // The files are built on the click from the same builder the story came from, so the rows are the ones counted.
  const files = () => {
    const input = adminPackInput(view, { positions: tabs.positions.data?.balances.positions, accounts: tabs.ledger.data?.trialBalance?.accounts });
    return input ? adminPackFiles(input) : [];
  };
  const fetchFiles = (codes: AdminPackFileCode[]) => {
    const built = files().filter((file) => codes.includes(file.code) && file.rows.length);
    for (const file of built) download(story.files.find((row) => row.code === file.code)!.fileName, adminPackCsv(file));
    setMessage(built.length ? `${built.length === 1 ? built[0].label : `${built.length} files`} downloaded with key ${story.key}.${story.final ? '' : ' The period is not locked through its end, so these figures can still change.'}` : 'There is nothing to download for this period.');
  };
  const where: Record<AdminPackFileCode, () => void> = {
    TRANSACTIONS: () => onTab('activity'), POSITIONS: () => onTab('positions'), CAPITAL: () => onTab('fund'), TRIAL_BALANCE: () => onPart('trialBalance'),
  };
  const ready = story.files.filter((file) => file.rows > 0);
  return (
    <Section title={`Administrator pack · ${story.period.from} to ${story.period.to}`}>
      <p className="resp-note">The files a third-party administrator takes for this period on {story.basis}. Each is the figures its own tab shows, one row a record. Every row carries the key <Text name={`Pack key, ${name}`} value={story.key} formula="The book, the basis, the period's first and last day and, when the book is read as known on a past day, that day. The same choices always give the same key, so a second copy can be told from a new pack." rows={[tRow('Book', story.book), tRow('Basis', story.basis), tRow('From', story.period.from), tRow('To', story.period.to), tRow('Known', story.knownAt || 'Now')]} />.</p>
      <p className={story.final ? 'acct-pos' : 'acct-neg'} role="status"><Text name={`Pack standing, ${name}`} value={story.standing} formula="Final when the book's last locked day is on or after the period's last day." rows={[tRow('Period ends', story.period.to), tRow('Locked through', story.lockedThrough || 'No day locked')]} /></p>
      {story.notes.map((note) => <p key={note} className="resp-note">{note}</p>)}
      <div className="acct-actions">
        <button type="button" className="btn" disabled={!ready.length} onClick={() => fetchFiles(ready.map((file) => file.code))}>Download all</button>
      </div>
      <table className="acct-table">
        <thead><tr><th>File</th><th>What it holds</th><th>Read from</th><th className="num">Rows</th><th>Control total</th><th className="num">Amount</th><th /></tr></thead>
        <tbody>
          {story.files.map((file) => (
            <tr key={file.code}>
              <td>{file.label}</td>
              <td>{file.holds}</td>
              <td><button type="button" className="acct-linkbtn" onClick={where[file.code]}>{file.from}</button></td>
              <td className="num"><Text name={`${file.label} rows, ${name}`} value={file.rows} formula={file.read ? `The records the ${file.from} tab holds for the period, one row each.` : `The ${file.from} tab has nothing to read for this book and period.`} rows={[tRow('Read from', file.from), tRow('Columns', file.columns)]} /></td>
              <td>{file.rows ? file.controlLabel : ''}</td>
              <td className="num">{file.rows ? <Fig name={`${file.label} ${file.controlLabel.toLowerCase()}, ${name}`} value={file.control} formula={`The ${file.controlLabel} column of the file added up, for the administrator to check against what it loaded.`} rows={[tRow('File', file.fileName), tRow('Rows', file.rows), mRow(file.controlLabel, file.control)]} /> : ''}</td>
              <td>{file.rows > 0 ? <button type="button" className="btn btn-sm" aria-label={`Download ${file.label} as CSV`} onClick={() => fetchFiles([file.code])}>Download CSV</button> : <span className="resp-note">Nothing to send</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {message && <p className="resp-note" role="status">{message}</p>}
    </Section>
  );
}

function GlFeed({ story, view, name, onChanged }: { story: Data<'ledger'>['glFeed']; view: BookPanelProps['view']; name: string; onChanged: () => Promise<void> }) {
  const [picked, setPicked] = useState('');
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [batchMessage, setBatchMessage] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  if (!story) return <p className="resp-note" role="status">The general ledger feed is not read yet.</p>;
  const set = (key: string) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((now) => ({ ...now, [key]: event.target.value }));
  const ledger = story.ledgers.find((row) => row.id === picked) || story.ledgers[0] || null;
  const money = (label: string, value: number, formula: string, rows: ReturnType<typeof mRow>[] = []) => <Fig name={`${label}, ${name}`} value={value} formula={formula} rows={rows} />;
  const accounts = view.setup.accounts.filter((account) => !account.isHeader);

  async function act(run: () => Promise<{ error: string }>, done: string, say: (text: string) => void, clear: string[] = []) {
    setBusy(true);
    const result = await run();
    setBusy(false);
    say(result.error || done);
    if (!result.error) {
      setF((now) => Object.fromEntries(Object.entries(now).filter(([key]) => !clear.includes(key))));
      await onChanged();
    }
  }
  const map = (account: string, theirs: string, from: string | null, key: string) => {
    if (!ledger || !theirs.trim()) return setMessage(`Give the account in ${ledger?.name || 'the other ledger'} first.`);
    return act(() => setGlMapping(view.bookId, ledger.id, account, theirs.trim(), from), `${account} maps to ${theirs.trim()} in ${ledger.name}${from ? ` from ${from}` : ''}.`, setMessage, [key, 'mapFrom']);
  };
  async function fetchFile(batchId: string) {
    setBusy(true);
    const result = await loadGlBatch(batchId);
    setBusy(false);
    if (result.error || !result.batch) return setBatchMessage(result.error || 'The batch could not be read.');
    download(glBatchFileName(result.batch), glBatchCsv(result.batch));
    setBatchMessage(`${result.batch.key} is downloaded. Mark it sent once it is loaded into the other ledger.`);
  }
  async function chooseChart(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !ledger) return;
    const chart = parseExternalChartCsv(await file.text());
    if (chart.problems.length) return setSetupMessage(chart.problems[0]);
    await act(() => loadExternalAccounts(view.bookId, ledger.id, chart.accounts), `${chart.accounts.length} accounts of ${ledger.name} are loaded from ${file.name}.`, setSetupMessage);
  }

  return (
    <>
      <Section title={ledger ? `GL feed · ${ledger.name}` : 'GL feed'}>
        {!ledger && <p className="resp-note">No general ledger outside the platform is set up for this client. {story.canManage ? 'Record one under The other ledger below, then map the accounts and build a batch.' : 'A person who manages the books can record one here.'}</p>}
        {ledger && (
          <>
            <div className="acct-actions">
              {story.ledgers.length > 1 && (
                <label className="sup-field"><span>Ledger</span>
                  <select className="text-input" value={ledger.id} onChange={(event) => { setPicked(event.target.value); setMessage(''); }}>{story.ledgers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
                </label>
              )}
              <span className={`acct-badge${ledger.upToDate ? ' is-ok' : ''}`}><Text name={`GL feed standing, ${ledger.name}, ${name}`} value={ledger.upToDate ? 'Up to date' : ledger.blockers.length ? 'Held back' : `${ledger.waitingLines} journal lines waiting`} formula="Up to date: every locked day is in a batch. Held back: something below must be done before a batch can be built. Otherwise the journal lines of locked days not yet in a batch." rows={[tRow('Journal lines waiting', String(ledger.waitingLines)), tRow('Accounts with no mapping', String(ledger.unmapped))]} /></span>
              <span>Sent through: <Text name={`GL feed sent through, ${ledger.name}, ${name}`} value={ledger.sentThrough || 'Nothing yet'} formula="The last day in a batch that still stands for this ledger. A rejected batch does not count." /></span>
              <span>Locked through: <Text name={`GL feed locked through, ${name}`} value={story.lockedThrough || 'No day'} formula="The last day of the book that can no longer move. A batch carries locked days only." /></span>
              <span>Entity there: <Text name={`GL feed entity, ${ledger.name}, ${name}`} value={ledger.entity || 'Not set'} formula="This book's legal entity or company code in the other ledger, written on every row of a batch." /></span>
              <span>Sends: <Text name={`GL feed grain, ${ledger.name}, ${name}`} value={ledger.grainLabel} formula="What a batch for this ledger holds: every journal line, or one row for each of its accounts on each day." /></span>
              {ledger.canBuild && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act(() => buildGlBatch(view.bookId, view.basis, ledger.id, ledger.buildThrough!), `The batch through ${ledger.buildThrough} is built. Download it under Batches.`, setMessage)}>Build the batch through {ledger.buildThrough}</button>}
            </div>
            {ledger.blockers.map((item) => <p key={item} className="resp-note acct-cap-flag" role="status">{item}</p>)}
            {message && <p className="resp-note" role="status">{message}</p>}
            <p className="acct-muted">A batch is a file a person loads into {ledger.name}. Nothing is sent from here, and a batch is never changed once built: a correction goes out in a later batch.</p>
          </>
        )}
      </Section>
      {ledger && (
        <Section title="Waiting and mappings">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Our account</th><th className="num">Lines waiting</th><th className="num">Amount waiting</th><th>Days</th><th>Account in {ledger.name}</th></tr></thead>
              <tbody>
                {ledger.waiting.length === 0 && <tr><td colSpan={5} className="resp-note">Nothing is waiting: every locked day is in a batch.</td></tr>}
                {ledger.waiting.map((row) => (
                  <tr key={row.account}>
                    <td><Text name={`GL feed waiting account ${row.account}, ${name}`} value={`${row.account} ${row.name}`} formula="An account of our chart with journal lines on locked days not yet in a batch." /></td>
                    <td className="num"><Text name={`GL feed lines waiting on ${row.account}, ${name}`} value={String(row.lines)} formula="Journal lines on this account on locked days after the last standing batch." rows={[tRow('With no mapping on their day', String(row.unmappedLines))]} /></td>
                    <td className="num">{money(`GL feed amount waiting on ${row.account}`, row.amount, 'The waiting lines on this account added up. Debits are positive.')}</td>
                    <td><Text name={`GL feed days waiting on ${row.account}, ${name}`} value={row.firstDay === row.lastDay ? row.firstDay : `${row.firstDay} to ${row.lastDay}`} formula="The first and last day of the waiting lines on this account." /></td>
                    <td>{row.mapped
                      ? <Text name={`GL feed mapping of ${row.account}, ${ledger.name}, ${name}`} value={row.theirAccount || ''} formula="The account in the other ledger these lines go to, by the mapping in force on each line's day." />
                      : story.canManage
                        ? <span className="acct-actions"><input className="text-input" aria-label={`Account in ${ledger.name} for ${row.account}`} placeholder="Not mapped" value={f[`map:${row.account}`] || ''} onChange={set(`map:${row.account}`)} /><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void map(row.account, f[`map:${row.account}`] || '', null, `map:${row.account}`)}>Map</button></span>
                        : <Text name={`GL feed mapping of ${row.account}, ${ledger.name}, ${name}`} value="Not mapped" formula="No mapping is in force for these lines, so no batch can be built." />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {story.canManage && (
            <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void map(f.mapAccount || '', f.mapTheirs || '', f.mapFrom || null, 'mapTheirs'); }}>
              <label className="sup-field"><span>Our account</span>
                <select className="text-input" value={f.mapAccount || ''} onChange={set('mapAccount')}><option value="">Choose an account</option>{accounts.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}</option>)}</select>
              </label>
              <label className="sup-field"><span>Their account</span><input className="text-input" value={f.mapTheirs || ''} onChange={set('mapTheirs')} /></label>
              <label className="sup-field"><span>From</span><input className="text-input" type="date" value={f.mapFrom || ''} onChange={set('mapFrom')} /></label>
              <button type="submit" className="btn" disabled={busy || !f.mapAccount}>Set mapping</button>
            </form>
          )}
          <p className="acct-muted">
            <Text name={`GL feed mappings in force, ${ledger.name}, ${name}`} value={`${ledger.mappings.length} ${ledger.mappings.length === 1 ? 'account is' : 'accounts are'} mapped`} formula="Our accounts with a mapping to this ledger in force today, for every book of the client or this book." rows={ledger.mappings.slice(0, 14).map((row) => tRow(row.account, `${row.theirAccount}, from ${row.validFrom <= '1900-01-01' ? 'the start' : row.validFrom}`))} />.
            {' '}Leave From empty to map an account from the start. A mapping with a day applies to lines from that day and leaves batches already built as they are.
          </p>
        </Section>
      )}
      {story.batches.length > 0 && (
        <Section title="Batches">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Batch</th><th>Ledger</th><th>Days</th><th className="num">Rows</th><th className="num">Debits</th><th>Standing</th><th>Built</th><th>Steps</th></tr></thead>
              <tbody>
                {story.batches.map((row) => (
                  <tr key={row.id}>
                    <td><Text name={`GL batch ${row.key}, ${name}`} value={row.key} formula="The batch's key: the ledger, the entity, the basis and the last day, with a tail that makes it one of a kind. The other ledger can refuse a key it has seen." rows={[tRow('Entity', row.entity)]} /></td>
                    <td><Text name={`Ledger of batch ${row.key}, ${name}`} value={row.ledger} formula="The ledger the batch was built for." rows={[tRow('Holds', GL_GRAIN_LABELS[row.grain] || row.grain)]} /></td>
                    <td><Text name={`Days of batch ${row.key}, ${name}`} value={row.from ? `${row.from} to ${row.to}` : `Through ${row.to}`} formula="The locked days whose journal lines the batch carries." /></td>
                    <td className="num"><Text name={`Rows of batch ${row.key}, ${name}`} value={String(row.lines)} formula="The rows in the file: journal lines, or accounts by day on a summed batch." /></td>
                    <td className="num">{money(`Debits of batch ${row.key}`, row.debits, 'The debit rows of the batch added up. Credits are the same, so the batch adds to zero.')}</td>
                    <td><span className={`acct-badge${row.status === 'ACKNOWLEDGED' ? ' is-ok' : ''}`}><Text name={`Standing of batch ${row.key}, ${name}`} value={row.statusLabel} formula="Built, not sent: the file has not been marked as loaded. Sent: a person loaded it. Acknowledged: the other ledger took it. Rejected: it was refused, and its days wait again." rows={[...(row.note ? [tRow('Note', row.note)] : []), ...(row.statusAt ? [tRow('Marked', row.statusAt.slice(0, 16).replace('T', ' '))] : [])]} /></span></td>
                    <td><Text name={`Built, batch ${row.key}, ${name}`} value={`${row.builtAt.slice(0, 10)}${row.builtByName ? ` by ${row.builtByName}` : ''}`} formula="When the batch was built and who built it." /></td>
                    <td>
                      <span className="acct-actions">
                        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void fetchFile(row.id)}>Download CSV</button>
                        {row.actions.filter((action) => action !== 'REJECTED').map((action) => <button key={action} type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(() => markGlBatch(row.id, action, null), `${row.key} is marked ${action === 'SENT' ? 'sent' : 'acknowledged'}.`, setBatchMessage)}>{GL_BATCH_ACTION_LABELS[action]}</button>)}
                        {row.actions.includes('REJECTED') && <><input className="text-input" aria-label={`Why ${row.key} is rejected`} placeholder="Reason" value={f[`why:${row.id}`] || ''} onChange={set(`why:${row.id}`)} /><button type="button" className="btn btn-sm" disabled={busy} onClick={() => ((f[`why:${row.id}`] || '').trim() ? void act(() => markGlBatch(row.id, 'REJECTED', f[`why:${row.id}`].trim()), `${row.key} is rejected. Its days wait again.`, setBatchMessage, [`why:${row.id}`]) : setBatchMessage('Give the reason beside the batch, then choose Reject.'))}>{GL_BATCH_ACTION_LABELS.REJECTED}</button></>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {batchMessage && <p className="resp-note" role="status">{batchMessage}</p>}
        </Section>
      )}
      {story.canManage && (
        <Section title="The other ledger">
          <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void act(() => setExternalLedger(view.bookId, f.code || ledger?.code || '', f.ledgerName || ledger?.name || '', f.grain || ledger?.grain || 'SUMMARY'), 'The ledger is saved.', setSetupMessage, ['code', 'ledgerName', 'grain']); }}>
            <label className="sup-field"><span>Code</span><input className="text-input" placeholder={ledger?.code || ''} value={f.code || ''} onChange={set('code')} /></label>
            <label className="sup-field"><span>Name</span><input className="text-input" placeholder={ledger?.name || ''} value={f.ledgerName || ''} onChange={set('ledgerName')} /></label>
            <label className="sup-field"><span>A batch holds</span><select className="text-input" value={f.grain || ledger?.grain || 'SUMMARY'} onChange={set('grain')}>{Object.entries(GL_GRAIN_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <button type="submit" className="btn" disabled={busy || !(f.code || ledger)}>Save ledger</button>
          </form>
          {ledger && (
            <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void act(() => setGlEntity(view.bookId, ledger.id, f.entity || ''), `This book is ${(f.entity || '').trim()} in ${ledger.name}.`, setSetupMessage, ['entity']); }}>
              <label className="sup-field"><span>This book&apos;s entity code there</span><input className="text-input" placeholder={ledger.entity || ''} value={f.entity || ''} onChange={set('entity')} /></label>
              <button type="submit" className="btn" disabled={busy || !(f.entity || '').trim()}>Set entity code</button>
              <label className="sup-field"><span>Their chart of accounts (CSV)</span><input className="text-input" type="file" accept=".csv,text/csv" onChange={(event) => void chooseChart(event)} /></label>
            </form>
          )}
          {setupMessage && <p className="resp-note" role="status">{setupMessage}</p>}
          <p className="acct-muted">
            {ledger ? <><Text name={`Chart loaded for ${ledger.name}, ${name}`} value={ledger.chartAccounts ? `${ledger.chartAccounts} accounts of ${ledger.name} are loaded` : `No chart is loaded for ${ledger.name}`} formula="The other ledger's chart of accounts as last loaded. While one is loaded, a mapping can only point at an account in it." />. </> : null}
            Give a code the client already has to change that ledger; a new code records another ledger. The chart file needs an Account column and may have a Name column; loading one replaces the chart loaded before.
          </p>
        </Section>
      )}
    </>
  );
}

function FundTab({ view, data, part, onPart, onChanged }: BookPanelProps & { data: Data<'fund'> }) {
  const name = view.bookName;
  // With no owners recorded but a place in a structure, the tab opens on Structure.
  const ownersRecorded = Boolean(data.capital && (data.capital.classes.length || data.capital.interests.length));
  const inStructure = Boolean(data.structure && (data.structure.holds.length || data.structure.heldBy.length));
  const chosen = (FUND_PART_KEYS as string[]).includes(part || '') ? (part as keyof typeof BOOK_FUND_PARTS) : !ownersRecorded && inStructure ? 'structure' : 'capital';
  return (
    <div className="acct-tab">
      <Tabs keys={FUND_PART_KEYS} labels={asLabels(BOOK_FUND_PARTS)} tab={chosen} onTab={onPart} />
      <div hidden={chosen !== 'capital'}><Capital story={data.capital} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'capitalAccounts'}><CapitalAccounts story={data.capitalAccounts} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'feesCarry'}><FeesCarry story={data.feesCarry} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'waterfall'}><Waterfall story={data.waterfall} name={name} /></div>
      <div hidden={chosen !== 'structure'}><Structure story={data.structure} diagram={data.structureDiagram} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'capTable'}><CapTable story={data.capTable} view={view} name={name} onChanged={onChanged} onPart={onPart} /></div>
      <div hidden={chosen !== 'closeOrder'}><CloseOrder story={data.closeOrder} view={view} from={data.structure?.period.from || null} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'consolidated'}><Consolidated story={data.consolidated} view={view} name={name} /></div>
      <div hidden={chosen !== 'fundBook'}><FundBook story={data.fundBook} view={view} name={name} onChanged={onChanged} /></div>
    </div>
  );
}

// Ledger

function LedgerTab({ view, tabs, data, part, onPart, account, onAccount, onLot, onTab, onChanged }: BookPanelProps & { data: Data<'ledger'> }) {
  const parts = bookParts(tabs);
  const name = view.bookName;
  const chosen = (LEDGER_PART_KEYS as string[]).includes(part || '') ? (part as keyof typeof BOOK_LEDGER_PARTS) : 'trialBalance';
  const tb = data.trialBalance;
  const workings = useWorkings();
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Trial balance" sub={tb ? `Debits ${formatMoney(tb.totals.debit)} = credits` : undefined}><Text name={`Trial balance, ${name}`} value={tb?.balances ? 'In balance' : 'Out of balance'} formula="Debits equal credits and every closing balance adds to zero." rows={tb ? [mRow('Debits', tb.totals.debit), mRow('Credits', tb.totals.credit), tRow('= In balance', tb.balances ? 'Yes' : 'No')] : undefined} /></Tile>
        <Tile label="Total assets"><Fig name={`Total assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET'], label: 'Total assets' }} value={data.byStatement.assets} formula="Every asset account's closing balance." /></Tile>
        <Tile label="Liabilities"><Fig name={`Liabilities, ${name}`} work={{ kind: 'accounts', types: ['LIABILITY'], label: 'Liabilities' }} value={data.byStatement.liabilities} formula="Every liability account's closing balance, a credit." /></Tile>
        <Tile label="Net assets"><Fig name={`Net assets, ${name}`} work={{ kind: 'accounts', types: ['ASSET', 'LIABILITY'], label: 'Net assets' }} value={data.byStatement.nav} formula="Total assets less liabilities." /></Tile>
        <Tile label="Entries this period" sub={data.journal ? `${data.journal.posted} posted · ${data.journal.computed} computed` : undefined}><Text name={`Entries, ${name}`} value={data.journal?.entryCount ?? null} formula="Journal entries dated in the period." rows={data.journal ? [tRow('Posted', data.journal.posted), tRow('Computed', data.journal.computed), tRow('= Entries', data.journal.entryCount)] : undefined} /></Tile>
        <Tile label="Open lots" sub={data.lots ? `${data.lots.longTerm} long-term` : undefined}><Text name={`Open lots, ${name}`} value={data.lots?.openLots ?? null} formula="Tax lots with face at the end day." rows={data.lots ? [tRow('Open lots', data.lots.openLots), tRow('Long-term', data.lots.longTerm)] : undefined} /></Tile>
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
                  <td className="num"><Fig name={row.shouldEqual} value={row.figure} formula={`The figure the ${ACCOUNTING_TAB_INFO[row.tab].label} tab shows.`} rows={[tRow('Shown on', ACCOUNTING_TAB_INFO[row.tab].label), mRow(row.shouldEqual, row.figure)]} /></td>
                  <td className="num"><Fig name={`${row.account} difference`} value={row.difference} formula="Closing less the figure." rows={diffRows(`${row.account} closing`, row.closing, row.shouldEqual, row.figure, wRow(workings, { kind: 'account', account: row.account, at: 'closing' }, `${row.account} closing`, row.closing))} /></td>
                  <td className={row.difference === 0 ? 'acct-pos' : 'acct-neg'}>{row.difference === 0 ? 'Ties' : 'Check'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
      <div hidden={chosen !== 'journal'}><JournalTab tabs={parts} /></div>
      <div hidden={chosen !== 'lots'}><TaxLotsTab tabs={parts} onLot={onLot} /></div>
      <div hidden={chosen !== 'adjustments'}><PriorPeriod story={data.priorPeriod} name={name} /></div>
      <div hidden={chosen !== 'manualJournals'}><ManualJournals story={data.manualJournals} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'glFeed'}><GlFeed story={data.glFeed} view={view} name={name} onChanged={onChanged} /></div>
      <div hidden={chosen !== 'adminPack'}><AdminPack story={data.adminPack} view={view} tabs={tabs} name={name} onPart={onPart} onTab={onTab} /></div>
    </div>
  );
}
