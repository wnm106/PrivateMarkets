'use client';

import { bookTree, ROLE_LABELS, type BookHolding } from '@tapestrai/graphql/src/lib/accounting/book-tree';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageScroll } from './page-scroll';
import {
  formatMoney,
  loadAccountingBook,
  loadAccountingBooks,
  loadAccountingFacilities,
  loadAccountingFacility,
  loadAccountingPosition,
  loadAccountingSetup,
  loadAccountingEngine,
  loadBookNavStatement,
  loadAccountingWorkflows,
  loadAccountingJournals,
  loadAgentNotices,
  loadAgentNotice,
  type JournalDeskView,
  loadFunds,
  previewAccountingWorkflow,
  knownNote,
  lockAccountingDay,
  runAccounting,
  setAccountingCoverage,
  today,
  type AccountingDates,
  type AccountingFacilitySummary,
  type AccountingTabs,
  type KnownBooks,
  type FacilityTabs,
  type PositionTabs,
  type SetupTabs,
  type WorkflowsView,
} from '@/lib/accounting';
import type { NavStatementRead } from '@tapestrai/graphql/src/lib/accounting/nav-statement';
import { RollBackTransaction, WorkflowsPanel, type PlannedWorkflow } from './WorkflowViews';
import { JournalsPanel } from './JournalViews';
import { AgentNoticePanel, AgentNoticesPanel } from './AgentNoticeViews';
import { NOTICE_DESK_LABELS, NOTICE_TAB_LABELS, noticeDeskItemOf, noticeDeskTabs, noticeTabOf, noticeTabs, type NoticeDeskItem, type NoticeDeskView, type NoticeTab, type NoticeView } from '@tapestrai/graphql/src/lib/accounting/notice-desk';
import { JOURNAL_ITEM_LABELS, journalDeskTabs, journalItemOf, type JournalItem } from '@tapestrai/graphql/src/lib/accounting/journal-desk';
import { POST_ACTION_LABELS, POST_SLUGS, PostMenu, PostPanel, postOfSlug, type PostAction, type PostMenuItem, type PostTarget } from './PostViews';
import {
  stepOf,
  WORKFLOW_ITEM_LABELS,
  WORKFLOW_SLUGS,
  workflowOfSlug,
  workflowTabs,
  type WorkflowItem,
  type WorkflowStep,
} from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import type { InboxTarget } from '@tapestrai/graphql/src/lib/accounting/workflow-inbox';
import type { WorkflowKind } from '@tapestrai/graphql/src/lib/accounting/workflows';
import type { WorkflowBatch } from '@tapestrai/graphql/src/lib/accounting/workflow-store';
import type { FlowSource } from '@tapestrai/graphql/src/lib/accounting/lineage';
import { BorrowingsTab, JournalTab, PnlTab, RollforwardTab, TaxLotsTab, TransactionsTab, TrialBalanceTab } from './LedgerViews';
import { Fig, LotPanel, PositionPanel, PositionsTab, Text } from './PositionViews';
import { Derived } from '@/components/detail/DerivedValue';
import { FacilityPanel } from './FacilityViews';
import type { TriedPrepayment } from './ScheduleViews';
import { FACILITY_LEDGER_PART_KEYS, type FacilityLedgerPart } from '@tapestrai/graphql/src/lib/accounting/facility-stories';
import { EngineOffBanner, SetupPanel } from './SetupViews';
import { BookPanel, CoverageForm } from './BookViews';
import { BookOverviewTab } from './OverviewViews';
import { LOT_TAB_KEYS, lotTabs, type LotTabKey } from '@tapestrai/graphql/src/lib/accounting/lot-tabs';
import { engineOffBanner, SETUP_TAB_KEYS, setupTabs, type SetupTabKey } from '@tapestrai/graphql/src/lib/accounting/setup-tabs';
import { lotLabel } from '@tapestrai/graphql/src/lib/accounting/tax-lots';
import {
  FACILITY_TAB_KEYS,
  facilityTabs,
  POSITION_TAB_KEYS,
  POSITION_TAB_MOVED,
  positionTabs,
  type AccountingFacilityView,
  type AccountingPositionView,
  type FacilityTabKey,
  type PositionTabKey,
} from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import { useTemporalStore } from '@/lib/store';
import {
  ACCOUNTING_TAB_KEYS,
  ACCOUNTING_TAB_MOVED,
  accountingBooksTab,
  fundCloseRows,
  type FundCloseRow,
  accountingTabs,
  COVERAGE_LABELS,
  type AccountingBookSummary,
  type AccountingBookView,
  type AccountingTabKey,
} from '@tapestrai/graphql/src/lib/accounting/tabs';

/**
 * The Accounting page: a tree of the books the client has set up (the tree
 * stops at funds: a position opens from its fund's Positions tab and other
 * tables, a tax lot from the position's Tax lots table), the facilities
 * they hang off, and the client's setup, beside the chosen thing's views.
 * A book: Today, Positions, Roll-forward, Transactions, Daily P&L, Trial
 * balance (with an account's ledger), Journal, Tax lots, Coverage. A position
 * in a book: P&L build, Accrual terms, Activity, Tax lots. A tax lot: Activity,
 * Income, Relief. A facility across its holders: Accruals, Accrual terms,
 * Assets and liabilities. Setup: Chart of accounts, Posting rules, Policies.
 * Workflows: Global activity, Contract roll, Cross transfer and Restructuring
 * (New, Preview, Booked), and Booked batches (Booked, Rolled back).
 * The ledger is computed by the accounting.process job; this page reads it,
 * queues runs, locks days, sets coverage and policies and edits a facility's
 * interest contracts. The chosen book, position, lot, facility or setup,
 * account, basis, period start and tab are in the URL. The period ends at the
 * top bar's As Of; Known says which version of the books is read; the view
 * scope narrows the lists of books and facilities, never a book's figures.
 * See docs/INVESTMENT_ACCOUNTING.md.
 */

const MODE_ORDER = ['BOOK_OF_RECORD', 'SHADOW', 'REPORTING_ONLY'] as const;

function monthStart(date: string) {
  return `${date.slice(0, 7)}-01`;
}

export function AccountingWorkspace() {
  const pathname = usePathname() || '/accounting';
  const searchParams = useSearchParams();
  const detailPane = useRef<HTMLDivElement>(null);
  usePageScroll(detailPane);
  const [books, setBooks] = useState<AccountingBookSummary[]>([]);
  // Books the view scope leaves out of the tree: a link to one still opens it.
  const [outsideBooks, setOutsideBooks] = useState<AccountingBookSummary[]>([]);
  const [holdings, setHoldings] = useState<BookHolding[]>([]);
  const [allBases, setAllBases] = useState<Array<{ code: string; label: string; engineReady: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [bookId, setBookId] = useState<string | null>(searchParams.get('book'));
  const [basis, setBasis] = useState<string | null>(searchParams.get('basis'));
  const askedTab = searchParams.get('tab');
  // A link to one of a book's or position's earlier tabs opens the tab (and part) that now tells its story.
  const bookMoved = askedTab ? ACCOUNTING_TAB_MOVED[askedTab] : undefined;
  const bookAsked = bookMoved?.tab || askedTab;
  // Fund book, Structure and Capital were parts of Ledger before the Fund tab: an older link still opens them.
  const movedToFund = bookAsked === 'ledger' && ['fundBook', 'structure', 'capital'].includes(searchParams.get('part') || '');
  const [tab, setTabState] = useState<AccountingTabKey>(movedToFund ? 'fund' : bookAsked && (ACCOUNTING_TAB_KEYS as string[]).includes(bookAsked) ? (bookAsked as AccountingTabKey) : 'overview');
  // The period ends at the top bar's As Of and starts at From (the month start of As Of unless chosen).
  const to = useTemporalStore((state) => state.asOfDate) || today();
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const viewScopeVersion = useTemporalStore((state) => state.viewScopeVersion);
  const dates: AccountingDates = useMemo(() => ({ asOfDate: to, knowledgeDate }), [to, knowledgeDate]);
  const [askedFrom, setFrom] = useState(searchParams.get('from'));
  const from = askedFrom && askedFrom <= to ? askedFrom : monthStart(to);
  const [outsideScope, setOutsideScope] = useState(0);
  // A past Known: the books as known then, worked out by a job. While it works the page asks again.
  const [known, setKnown] = useState<KnownBooks>({ status: 'LIVE' });
  const [askAgain, setAskAgain] = useState(0);
  const [view, setView] = useState<AccountingBookView | null>(null);
  const [tabs, setTabs] = useState<AccountingTabs | null>(null);
  const [bookError, setBookError] = useState('');
  const [settingUp, setSettingUp] = useState<false | true | { bookId: string; bookName: string; initial?: { basis: string; mode: string; startsOn: string } }>(false);
  const [positionId, setPositionId] = useState<string | null>(searchParams.get('position'));
  const [facilityId, setFacilityId] = useState<string | null>(searchParams.get('facility'));
  const positionMoved = askedTab ? POSITION_TAB_MOVED[askedTab] : undefined;
  const positionAsked = positionMoved?.tab || askedTab;
  const [positionTab, setPositionTabState] = useState<PositionTabKey>(positionAsked && (POSITION_TAB_KEYS as string[]).includes(positionAsked) ? (positionAsked as PositionTabKey) : 'overview');
  // The sub-tab of a book's Positions or Ledger, or a position's Ledger.
  const [part, setPartState] = useState<string | null>(searchParams.get('part') || (searchParams.get('position') ? positionMoved?.part : bookMoved?.part) || (searchParams.get('account') ? 'trialBalance' : null));
  // A link to one of the facility's earlier tabs opens the tab that now tells its story.
  const facilityAsked = askedTab ? FACILITY_TAB_MOVED[askedTab] || askedTab : null;
  const [facilityTab, setFacilityTabState] = useState<FacilityTabKey>(facilityAsked && (FACILITY_TAB_KEYS as string[]).includes(facilityAsked) ? (facilityAsked as FacilityTabKey) : 'overview');
  const askedPart = searchParams.get('part') || (askedTab && askedTab in LEDGER_PART_MOVED ? LEDGER_PART_MOVED[askedTab] : null) || (searchParams.get('account') ? 'trialBalance' : null);
  const [ledgerPart, setLedgerPartState] = useState<FacilityLedgerPart>(askedPart && (FACILITY_LEDGER_PART_KEYS as string[]).includes(askedPart) ? (askedPart as FacilityLedgerPart) : 'journal');
  const [facilities, setFacilities] = useState<AccountingFacilitySummary[] | null>(null);
  // A prepayment tried on the Schedule tab of a facility or position: "amount@date" in the URL, never booked.
  const [tried, setTriedState] = useState<TriedPrepayment | null>(() => triedFrom(searchParams.get('prepay')));
  const [positionView, setPositionView] = useState<{ view: AccountingPositionView; tabs: PositionTabs } | null>(null);
  const [facilityView, setFacilityView] = useState<{ view: AccountingFacilityView; tabs: FacilityTabs } | null>(null);
  const [detailError, setDetailError] = useState('');
  const [setupOpen, setSetupOpen] = useState(searchParams.get('setup') === '1');
  const [setupTab, setSetupTabState] = useState<SetupTabKey>(askedTab && (SETUP_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as SetupTabKey) : 'accounts');
  const [setupView, setSetupView] = useState<{ tabs: SetupTabs } | null>(null);
  const [lotId, setLotId] = useState<string | null>(searchParams.get('lot'));
  const [lotTab, setLotTabState] = useState<LotTabKey>(askedTab && (LOT_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as LotTabKey) : 'activity');
  const [account, setAccount] = useState<string | null>(searchParams.get('account'));
  const [workflow, setWorkflowState] = useState<WorkflowItem | null>(workflowOfSlug(searchParams.get('workflow')));
  // Journals is one item in the tree (?journals=<tab>): every posting a person makes by hand, across the books.
  const [journals, setJournals] = useState<JournalItem | null>(journalItemOf(searchParams.get('journals')));
  const [journalView, setJournalView] = useState<JournalDeskView | null>(null);
  // Agent notices is one item in the tree (?notices=<tab>); one notice opens on its own tabs (?notice=<id>&ntab=<tab>).
  const [notices, setNotices] = useState<NoticeDeskItem | null>(noticeDeskItemOf(searchParams.get('notices')) || (searchParams.get('notice') ? 'queue' : null));
  const [noticeDesk, setNoticeDesk] = useState<NoticeDeskView | null>(null);
  const [noticeId, setNoticeId] = useState<string | null>(searchParams.get('notice'));
  const [noticeTab, setNoticeTabState] = useState<NoticeTab>(noticeTabOf(searchParams.get('ntab')) || 'notice');
  const [noticeView, setNoticeView] = useState<NoticeView | null>(null);
  // Choosing any other item leaves Journals and Agent notices: every chooser sets the workflow, so that closes them too.
  const setWorkflow = (next: WorkflowItem | null) => {
    setWorkflowState(next);
    setJournals(null);
    setNotices(null);
    setNoticeId(null);
  };
  // The step of the workflow open: ?step=, or an old ?tab= of New or Preview.
  const [workflowStep, setWorkflowStepState] = useState<WorkflowStep>(stepOf(searchParams.get('step')) || stepOf(askedTab) || 'setup');
  const [rollContract, setRollContract] = useState<string | null>(searchParams.get('contract'));
  const [workflowSeed, setWorkflowSeed] = useState<{ kind: WorkflowKind; input: Record<string, unknown> } | null>(null);
  const [workflowsView, setWorkflowsView] = useState<WorkflowsView | null>(null);
  const [rollWindow, setRollWindow] = useState<{ from: string; to: string } | null>(null);
  const [planned, setPlanned] = useState<PlannedWorkflow | null>(null);
  // The draft, or booking awaiting approval, open in its workflow (?draft=): its inputs fill Set up.
  const [openedBatch, setOpenedBatch] = useState<WorkflowBatch | null>(null);
  const [draftAsked, setDraftAsked] = useState<string | null>(searchParams.get('draft'));
  const [rollingBack, setRollingBack] = useState<FlowSource | null>(null);
  // Posting in place on the facility or position open (?post=): the panel takes the place of its tabs.
  const [postAction, setPostAction] = useState<PostAction | null>(postOfSlug(searchParams.get('post')));
  const [postContract, setPostContract] = useState<string | null>(null);
  const [postPlanned, setPostPlanned] = useState<PlannedWorkflow | null>(null);
  // A posting just booked: the page asks again until every book it touched has run, then reads the ledger again.
  const [booked, setBooked] = useState<{ title: string; bookIds: string[]; since: string; started: number; state: 'RUNNING' | 'DONE' | 'SLOW' } | null>(null);

  const writeUrl = useCallback((next: Record<string, string | null>) => {
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    // Any other item closes Journals and Agent notices.
    if ('workflow' in next && !('journals' in next)) params.delete('journals');
    if ('workflow' in next && !('notices' in next)) {
      params.delete('notices');
      params.delete('notice');
      params.delete('ntab');
    }
    // Leaving Workflows drops its step and the contract an Inbox link picked.
    if ('workflow' in next && !next.workflow) {
      params.delete('step');
      params.delete('contract');
      params.delete('draft');
    }
    const text = params.toString();
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);

  const loadList = useCallback(async () => {
    const result = await loadAccountingBooks(dates);
    setBooks(result.books);
    setOutsideBooks(result.outside);
    setHoldings(result.holdings);
    setAllBases(result.bases);
    setOutsideScope(result.outsideScope);
    setListError(result.error);
    setLoading(false);
    void loadAccountingFacilities(dates).then((found) => setFacilities(found.facilities));
    return result.books;
    // viewScopeVersion: the lists are read again when another view scope is picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dates, viewScopeVersion]);

  const bases = useMemo(() => (bookId ? [...books, ...outsideBooks].filter((book) => book.bookId === bookId) : []), [books, outsideBooks, bookId]);
  const chosenBasis = basis && bases.some((book) => book.basis === basis) ? basis : bases.find((book) => book.mode !== 'REPORTING_ONLY')?.basis || bases[0]?.basis || null;
  const summary = bases.find((book) => book.basis === chosenBasis) || null;

  const loadOne = useCallback(async () => {
    if (!bookId || !chosenBasis) return;
    const result = await loadAccountingBook(bookId, chosenBasis, from, dates);
    setView(result.view);
    setTabs(result.tabs);
    setKnown(result.known);
    setBookError(result.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, chosenBasis, from, dates, askAgain]);

  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => {
    setView(null);
    setTabs(null);
    setBookError('');
    void loadOne();
  }, [loadOne]);
  // The fund's full NAV statement (the Reconciliation page's) is read apart from the book, so the book shows first.
  const [navStatement, setNavStatement] = useState<NavStatementRead | null>(null);
  useEffect(() => {
    setNavStatement(null);
    if (!bookId) return;
    let live = true;
    void loadBookNavStatement(bookId, dates).then((read) => { if (live) setNavStatement(read); });
    return () => { live = false; };
  }, [bookId, dates, askAgain]);

  const loadPosition = useCallback(async () => {
    if (!bookId || !chosenBasis || !positionId || facilityId) return;
    const result = await loadAccountingPosition(bookId, positionId, chosenBasis, from, dates);
    setPositionView(result.view && result.tabs ? { view: result.view, tabs: result.tabs } : null);
    setKnown(result.known);
    setDetailError(result.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, chosenBasis, positionId, facilityId, from, dates, askAgain]);
  useEffect(() => {
    setPositionView(null);
    setDetailError('');
    void loadPosition();
  }, [loadPosition]);

  const loadFacility = useCallback(async () => {
    if (!facilityId) return;
    const result = await loadAccountingFacility(facilityId, basis, from, dates);
    setFacilityView(result.view && result.tabs ? { view: result.view, tabs: result.tabs } : null);
    setKnown(result.known);
    setDetailError(result.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facilityId, basis, from, dates, askAgain]);
  useEffect(() => {
    setFacilityView(null);
    setDetailError('');
    void loadFacility();
  }, [loadFacility]);

  // While the books as known at a past Known are worked out, ask again every few seconds.
  useEffect(() => {
    if (known.status !== 'PENDING') return;
    const timer = window.setTimeout(() => setAskAgain((value) => value + 1), 4000);
    return () => window.clearTimeout(timer);
  }, [known]);

  const loadSetup = useCallback(async () => {
    if (!setupOpen) return;
    const result = await loadAccountingSetup();
    setSetupView(result.tabs ? { tabs: result.tabs } : null);
    setDetailError(result.error);
  }, [setupOpen]);
  useEffect(() => {
    setSetupView(null);
    void loadSetup();
  }, [loadSetup]);

  // The client's engine as known at the Known date: while it is off, every Accounting screen says so.
  const [engineBanner, setEngineBanner] = useState<string | null>(null);
  const loadEngine = useCallback(async () => {
    setEngineBanner(engineOffBanner(await loadAccountingEngine(knowledgeDate || null).catch(() => null)));
  }, [knowledgeDate]);
  useEffect(() => { void loadEngine(); }, [loadEngine]);

  const loadWorkflows = useCallback(async () => {
    if (!workflow) return;
    const result = await loadAccountingWorkflows(dates, rollWindow || undefined);
    setWorkflowsView(result.view);
    setDetailError(result.error);
  }, [workflow, dates, rollWindow]);
  useEffect(() => {
    setWorkflowsView(null);
    void loadWorkflows();
    // The item changes nothing the view reads; only opening the branch does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(workflow), dates, rollWindow]);

  const loadJournals = useCallback(async () => {
    if (!journals) return;
    const result = await loadAccountingJournals(dates);
    setJournalView(result.view);
    setDetailError(result.error);
  }, [journals, dates]);
  useEffect(() => {
    setJournalView(null);
    void loadJournals();
    // The tab changes nothing the desk reads; only opening Journals does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(journals), dates]);

  const loadNotices = useCallback(async () => {
    if (!notices) return;
    const result = await loadAgentNotices(dates);
    setNoticeDesk(result.view);
    setDetailError(result.error);
  }, [notices, dates]);
  useEffect(() => {
    setNoticeDesk(null);
    void loadNotices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(notices), dates]);
  const loadNotice = useCallback(async () => {
    if (!notices || !noticeId) return;
    const result = await loadAgentNotice(noticeId, dates);
    setNoticeView(result.view);
    setDetailError(result.error);
  }, [notices, noticeId, dates]);
  useEffect(() => {
    setNoticeView(null);
    void loadNotice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(notices), noticeId, dates]);

  const refresh = useCallback(async () => {
    await Promise.all([loadList(), loadOne(), loadPosition(), loadFacility(), loadSetup(), loadWorkflows(), loadEngine(), loadJournals(), loadNotices(), loadNotice()]);
  }, [loadList, loadOne, loadPosition, loadFacility, loadSetup, loadWorkflows, loadEngine, loadJournals, loadNotices, loadNotice]);

  const openPost = (action: PostAction | null, contractId: string | null = null) => {
    setPostAction(action);
    setPostContract(contractId);
    setPostPlanned(null);
    writeUrl({ post: action ? POST_SLUGS[action] : null });
  };
  // Another thing chosen in the tree closes a posting left open on the last one.
  const chosenKey = `${bookId}|${positionId}|${facilityId}|${lotId}|${setupOpen}|${workflow}|${journals}|${notices}|${noticeId}`;
  const lastChosen = useRef(chosenKey);
  useEffect(() => {
    if (lastChosen.current === chosenKey) return;
    lastChosen.current = chosenKey;
    if (postAction) openPost(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey]);
  // After a booking, ask every few seconds whether each book it touched has run since; then read the ledger again.
  useEffect(() => {
    if (!booked || booked.state !== 'RUNNING') return;
    const timer = window.setTimeout(async () => {
      const result = await loadAccountingBooks(dates);
      const rows = [...result.books, ...result.outside].filter((row) => booked.bookIds.includes(row.bookId) && row.mode !== 'REPORTING_ONLY');
      const ran = rows.length > 0 && rows.every((row) => row.lastRun && new Date(row.lastRun.finishedAt).getTime() > new Date(booked.since).getTime());
      if (ran) {
        setBooked({ ...booked, state: 'DONE' });
        await refresh();
      } else if (Date.now() - booked.started > 180_000) {
        setBooked({ ...booked, state: 'SLOW' });
      } else {
        // The same booking, a new object: the timer is set again.
        setBooked({ ...booked });
      }
    }, 3000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booked]);
  // Open a workflow on the Workflows item with the thing it is started from filled in.
  const startWorkflow = (kind: WorkflowKind, input: Record<string, unknown>) => {
    chooseWorkflow(kind);
    setWorkflowSeed({ kind, input });
  };
  const choose = (id: string | null, open?: AccountingTabKey) => {
    setBookId(id);
    setBasis(null);
    setPositionId(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, book: id, basis: null, position: null, facility: null, setup: null, lot: null, account: null, tab: open && open !== 'overview' ? open : null });
    setTabState(open || 'overview');
  };
  const chooseSetup = (openTab?: SetupTabKey) => {
    const nextTab = openTab || setupTab;
    if (openTab) setSetupTabState(openTab);
    setSetupOpen(true);
    setBookId(null);
    setPositionId(null);
    setFacilityId(null);
    setLotId(null);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, setup: '1', book: null, basis: null, position: null, facility: null, lot: null, account: null, tab: nextTab === 'accounts' ? null : nextTab });
  };
  const chooseLot = (book: string, position: string, lot: string | null, fromBasis?: string | null) => {
    if (book !== bookId) setBookId(book);
    if (fromBasis !== undefined) setBasis(fromBasis);
    setFacilityId(null);
    setSetupOpen(false);
    setPositionId(position);
    setLotId(lot);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, book, position, lot, facility: null, setup: null, account: null, ...(fromBasis !== undefined ? { basis: fromBasis } : {}), tab: lot ? (lotTab === 'activity' ? null : lotTab) : 'ledger', part: lot ? null : 'lots' });
    if (!lot) {
      setPositionTabState('ledger');
      setPartState('lots');
    }
  };
  const setLotTab = (next: LotTabKey) => {
    setLotTabState(next);
    writeUrl({ tab: next === 'activity' ? null : next });
  };
  const setSetupTab = (next: SetupTabKey) => {
    setSetupTabState(next);
    writeUrl({ tab: next === 'accounts' ? null : next });
  };
  const chooseAccount = (code: string | null) => {
    setAccount(code);
    writeUrl({ account: code });
  };
  const choosePosition = (book: string, id: string | null) => {
    if (book !== bookId) {
      setBookId(book);
      setBasis(facilityView?.view.basis || null);
    }
    setFacilityId(null);
    setSetupOpen(false);
    setPositionId(id);
    setTriedState(null);
    setLotId(null);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, book, position: id, lot: null, facility: null, setup: null, account: null, basis: book !== bookId ? facilityView?.view.basis || null : basis, tab: id ? (positionTab === 'overview' ? null : positionTab) : null });
    if (!id) setTabState('positions');
  };
  const chooseFacility = (id: string) => {
    setFacilityId(id);
    setPositionId(null);
    setLotId(null);
    setSetupOpen(false);
    setAccount(null);
    setWorkflow(null);
    setTriedState(null);
    writeUrl({ prepay: null, workflow: null, facility: id, position: null, lot: null, setup: null, book: null, account: null, tab: facilityTab === 'overview' ? null : facilityTab });
  };
  const chooseNotices = (item: NoticeDeskItem, id: string | null = null) => {
    setWorkflowState(null);
    setJournals(null);
    setNotices(item);
    setNoticeId(id);
    if (id !== noticeId) setNoticeTabState('notice');
    setBookId(null);
    setPositionId(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    writeUrl({ workflow: null, journals: null, notices: item, notice: id, ntab: null, book: null, basis: null, position: null, facility: null, setup: null, lot: null, account: null, tab: null, part: null });
  };
  const setNoticeTab = (next: NoticeTab) => {
    setNoticeTabState(next);
    writeUrl({ ntab: next === 'notice' ? null : next });
  };
  // Make a draft, or Open in Workflows: the batch opens in its workflow once Workflows has read it.
  const openNoticeBatch = (batchId: string) => {
    chooseWorkflow('INBOX');
    setDraftAsked(batchId);
  };
  const chooseJournals = (item: JournalItem) => {
    setWorkflowState(null);
    setNotices(null);
    setNoticeId(null);
    setJournals(item);
    setBookId(null);
    setPositionId(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    writeUrl({ workflow: null, journals: item, book: null, basis: null, position: null, facility: null, setup: null, lot: null, account: null, tab: null, part: null });
  };
  // Workflows is one item in the tree; its tabs are Inbox, each workflow and History (?workflow=), and a
  // workflow's step is ?step=.
  const chooseWorkflow = (item: WorkflowItem, contractId: string | null = null) => {
    const keepStep = item === workflow;
    setWorkflowSeed(null);
    setWorkflow(item);
    setOpenedBatch(null);
    if (!keepStep) setWorkflowStepState('setup');
    setRollContract(contractId);
    setBookId(null);
    setPositionId(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    writeUrl({ workflow: WORKFLOW_SLUGS[item], book: null, basis: null, position: null, facility: null, setup: null, lot: null, account: null, tab: null, step: keepStep && workflowStep !== 'setup' ? workflowStep : null, contract: contractId, draft: null });
  };
  // Open a draft or a booking awaiting approval in its workflow: Set up takes its inputs, and Check works it
  // out again from what is on file now. One awaiting approval opens on Check, where it is approved.
  const openBatch = async (batch: WorkflowBatch) => {
    const kind = batch.kind as WorkflowKind;
    chooseWorkflow(kind);
    setOpenedBatch(batch);
    writeUrl({ draft: batch.id });
    const input = batch.input?.input;
    if (!input) return setWorkflowStep('setup');
    const result = await previewAccountingWorkflow(kind, input, to);
    if (!result.plan) return setWorkflowStep('setup');
    setPlanned({ kind, input, plan: result.plan, batchId: batch.id });
    setWorkflowStep('check');
  };
  const keepOpened = (batch: WorkflowBatch | null) => {
    setOpenedBatch(batch);
    writeUrl({ draft: batch?.id || null });
  };
  // ?draft= opens once the bookings have loaded.
  useEffect(() => {
    if (!draftAsked || !workflowsView) return;
    const found = workflowsView.batches.find((batch) => batch.id === draftAsked);
    setDraftAsked(null);
    if (found) void openBatch(found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftAsked, workflowsView]);
  const setWorkflowStep = (next: WorkflowStep) => {
    setWorkflowStepState(next);
    writeUrl({ step: next === 'setup' ? null : next });
  };
  // An Inbox next step: a workflow, a position's accruals, a facility's terms or a book's close.
  const goFromInbox = (target: InboxTarget) => {
    if (target.kind === 'workflow') {
      const batch = target.batchId ? workflowsView?.batches.find((row) => row.id === target.batchId) : null;
      if (batch) return void openBatch(batch);
      chooseWorkflow(target.workflow, target.contractId || null);
      // A payment short or unpaid opens its workflow on the fund, position and amount it names.
      if (target.positionId) setWorkflowSeed({ kind: target.workflow, input: { bookId: target.bookId, positionId: target.positionId, ...(target.amount != null ? { amount: target.amount } : {}) } });
      return;
    }
    setWorkflow(null);
    setRollContract(null);
    if (target.kind === 'facility') {
      const next = (FACILITY_TAB_KEYS as string[]).includes(target.tab) ? (target.tab as FacilityTabKey) : 'overview';
      setFacilityTabState(next);
      setFacilityId(target.securityId);
      setPositionId(null);
      setLotId(null);
      setBookId(null);
      setSetupOpen(false);
      setAccount(null);
      return writeUrl({ workflow: null, step: null, contract: null, facility: target.securityId, position: null, lot: null, setup: null, book: null, account: null, tab: next === 'overview' ? null : next });
    }
    // The facility-accounting work names a position's terms tab Accruals and a book's lock tab Close; until
    // then the tab that holds them today opens.
    const positionTabWanted = (POSITION_TAB_KEYS as string[]).includes(target.tab) ? target.tab : 'terms';
    const bookTabWanted = (ACCOUNTING_TAB_KEYS as string[]).includes(target.tab) ? target.tab : 'today';
    setBookId(target.bookId);
    setBasis(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    if (target.kind === 'position') {
      setPositionId(target.positionId);
      setPositionTabState(positionTabWanted as PositionTabKey);
      return writeUrl({ workflow: null, step: null, contract: null, book: target.bookId, position: target.positionId, lot: null, facility: null, setup: null, account: null, basis: null, tab: positionTabWanted });
    }
    setPositionId(null);
    setTabState(bookTabWanted as AccountingTabKey);
    writeUrl({ workflow: null, step: null, contract: null, book: target.bookId, position: null, lot: null, facility: null, setup: null, account: null, basis: null, tab: bookTabWanted });
  };
  // Work a workflow out on the server, show it on Preview; the error, if any, goes back to the form.
  const previewWorkflow = async (kind: WorkflowKind, input: unknown): Promise<string> => {
    const result = await previewAccountingWorkflow(kind, input, to);
    if (result.error || !result.plan) return result.error || 'The workflow could not be worked out.';
    setPlanned({ kind, input, plan: result.plan, batchId: openedBatch && openedBatch.kind === kind ? openedBatch.id : null });
    setWorkflowStep('check');
    return '';
  };
  const setTab = (next: AccountingTabKey) => {
    setTabState(next);
    setPartState(null);
    writeUrl({ tab: next === 'overview' ? null : next, part: null });
  };
  const setPositionTab = (next: PositionTabKey) => {
    setPositionTabState(next);
    setPartState(null);
    writeUrl({ tab: next === 'overview' ? null : next, part: null });
  };
  const setPart = (next: string) => {
    setPartState(next);
    writeUrl({ part: next });
  };
  const setTried = (next: TriedPrepayment | null) => {
    setTriedState(next);
    writeUrl({ prepay: next ? `${next.amount}@${next.date}` : null });
  };
  const setFacilityTab = (next: FacilityTabKey) => {
    setFacilityTabState(next);
    writeUrl({ tab: next === 'overview' ? null : next, part: next === 'ledger' && ledgerPart !== 'journal' ? ledgerPart : null });
  };
  const setLedgerPart = (next: FacilityLedgerPart) => {
    setLedgerPartState(next);
    writeUrl({ part: next === 'journal' ? null : next });
  };
  // Review and lock: a holder's book on its Close tab, where its days are locked and its entries post.
  const lockInBook = (id: string) => {
    choose(id);
    setTabState('close');
    writeUrl({ tab: 'close' });
  };
  const chooseBasis = (next: string) => {
    setBasis(next);
    writeUrl({ basis: next });
  };
  const setPeriod = (nextFrom: string) => {
    setFrom(nextFrom);
    writeUrl({ from: nextFrom === monthStart(to) ? null : nextFrom, to: null });
  };

  const byBook = useMemo(() => {
    const out = new Map<string, AccountingBookSummary[]>();
    for (const book of books) out.set(book.bookId, [...(out.get(book.bookId) || []), book]);
    return out;
  }, [books]);
  // A book sits under its strongest coverage across its bases.
  // One branch of funds by name. Each row is the fund's strongest coverage across its bases, shown as a tag:
  // coverage says how a fund is kept, not where a person looks for it.
  const strongest = (rows: AccountingBookSummary[]) => rows.find((row) => row.mode === MODE_ORDER.find((candidate) => rows.some((item) => item.mode === candidate))) || rows[0];
  const fundRows = [...byBook.values()].map(strongest).sort((a, b) => a.bookName.localeCompare(b.bookName));
  // Funds by strategy, a master kept with its feeders and blockers: the order and indent of the fund rows.
  const tree = bookTree(fundRows, holdings);
  // Under a fund, the funds that hold it are listed as Investors and the ones it holds as Investments, each group under its own label.
  const placed = tree.strategies.flatMap((strategy) => [
    ...(tree.byStrategy ? [{ strategy: strategy.label, funds: strategy.funds, row: null, depth: 0, relation: null as string | null, short: null as string | null, group: null as string | null }] : []),
    ...strategy.families.flatMap((family) => {
      const labelled = new Set<string>();
      return family.members.flatMap((member) => {
        const key = `${member.parentId}:${member.role}`;
        const head = member.role && !labelled.has(key) ? (labelled.add(key), [{ strategy: strategy.label, funds: 0, row: null, depth: member.depth, relation: null as string | null, short: null as string | null, group: ROLE_LABELS[member.role] as string | null }]) : [];
        return [...head, { strategy: strategy.label, funds: 0, row: fundRows.find((row) => row.bookId === member.bookId) || null, depth: member.depth, relation: member.relation, short: member.short, group: null as string | null }];
      });
    }),
  ]);
  const branches = [{ mode: 'ALL', rows: fundRows }];

  const booksTab = accountingBooksTab(loading ? null : books, outsideScope, today(), holdings);
  const facilitySummary = facilityId ? facilities?.find((row) => row.securityId === facilityId) || null : null;
  // The tree lists the facilities in the view scope; one outside it still opens from a link.
  const listedFacilities = (facilities || []).filter((row) => !row.outsideScope);
  const positionName = positionView?.view.position.name || (positionId && view?.positions[positionId]?.name) || null;
  const positionLots = useMemo(() => (positionView ? positionView.view.activity.lots.filter((lot) => lot.positionId === positionView.view.position.id) : []), [positionView]);
  const chosenLot = lotId ? positionLots.find((lot) => lot.id === lotId) || null : null;
  const lotView = useMemo(() => (lotId && positionView ? lotTabs(positionView.view, lotId) : lotTabs(null, null)), [lotId, positionView]);
  // The Trial balance tab with an account's ledger open is built here, from the same view, by the same builder.
  // So is the book with its NAV statement once that is read: the same builder read_surface uses.
  const bookView = useMemo(() => (view && navStatement ? { ...view, navStatement } : view), [view, navStatement]);
  const bookTabs = useMemo(() => (bookView && (account || navStatement) ? accountingTabs(bookView, account ? { account } : {}) : tabs), [bookView, tabs, account, navStatement]);
  const positionShown = useMemo(() => (positionView && (account || tried) ? positionTabs(positionView.view, { account, whatIf: tried }) : positionView?.tabs || null), [positionView, account, tried]);
  const facilityOverview = (facilityView?.tabs.overview.data || null) as NonNullable<FacilityTabs['overview']['data']> | null;
  // Opened on: the first lot's trade date, kept once read so Since opening stays chosen while the period loads.
  const [facilityOpenedOn, setFacilityOpenedOn] = useState<string | null>(null);
  useEffect(() => { if (facilityOverview?.lifecycle.openedOn) setFacilityOpenedOn(facilityOverview.lifecycle.openedOn); }, [facilityOverview]);
  useEffect(() => { setFacilityOpenedOn(null); }, [facilityId]);
  const facilityHeader = facilityOverview
    ? [facilityOverview.books.join(', '), facilityOverview.lifecycle.openedOn ? `Opening lot ${facilityOverview.lifecycle.openedOn}` : null, facilityOverview.lifecycle.maturity ? `Matures ${facilityOverview.lifecycle.maturity}` : null, `Basis ${facilityOverview.basis}`].filter(Boolean).join(' · ')
    : null;
  const facilityShown = useMemo(() => (facilityView && (account || tried) ? facilityTabs(facilityView.view, { account, whatIf: tried }) : facilityView?.tabs || null), [facilityView, account, tried]);
  const facilityBases = facilitySummary ? [...new Set(facilitySummary.holders.map((holder) => holder.basis))].sort() : [];
  usePublishViewContext({
    activity: 'viewing',
    kind: 'accounting',
    label: 'Accounting',
    summary: loading
      ? 'Accounting'
      : notices
        ? noticeId ? `Agent notice ${noticeView?.notice.fileName || ''}: ${NOTICE_TAB_LABELS[noticeTab]}, read on ${to}` : `Accounting agent notices: ${NOTICE_DESK_LABELS[notices]}, read on ${to}`
      : journals
        ? `Accounting journals: ${JOURNAL_ITEM_LABELS[journals]}, read on ${to}`
      : workflow
        ? `Accounting workflows: ${WORKFLOW_ITEM_LABELS[workflow]}, read on ${to}`
      : setupOpen
        ? 'Accounting setup: the chart of accounts, posting rules and policies'
        : facilityId
        ? `Accounting for the facility ${facilitySummary?.name || ''} across its holders, ${from} to ${to}`
        : positionId && summary
          ? `Accounting for ${lotId ? `the tax lot ${chosenLot ? lotLabel(chosenLot) : lotId} of ` : ''}${positionName || 'a position'} in ${summary.bookName} on the ${chosenBasis} basis, ${from} to ${to}`
          : summary
        ? `Accounting for ${summary.bookName} on the ${chosenBasis} basis, ${from} to ${to}`
        : `${byBook.size} ${byBook.size === 1 ? 'book' : 'books'} set up in Accounting`,
    snapshot: loading ? undefined : {
      chosen: notices
        ? { agentNotices: true, tab: noticeId ? NOTICE_TAB_LABELS[noticeTab] : NOTICE_DESK_LABELS[notices], notice: noticeId ? noticeView?.notice.fileName || noticeId : null, asOfDate: to, knowledgeDate }
        : journals
        ? { journals: true, tab: JOURNAL_ITEM_LABELS[journals], asOfDate: to, knowledgeDate }
        : workflow
        ? { workflows: true, tab: WORKFLOW_ITEM_LABELS[workflow], step: workflowStep, asOfDate: to, checked: planned?.plan.title || null }
        : setupOpen
        ? { setup: true, tab: setupTab }
        : facilityId
        ? { facility: facilitySummary?.name || facilityId, basis: facilityView?.view.basis || basis, from, to, knowledgeDate, tab: facilityTab, posting: postAction ? { action: POST_ACTION_LABELS[postAction], checked: postPlanned?.plan.title || null } : null }
        : summary ? { book: summary.bookName, position: positionId ? positionName : null, lot: lotId && chosenLot ? lotLabel(chosenLot) : null, account, basis: chosenBasis, from, to, knowledgeDate, tab: lotId ? lotTab : positionId ? positionTab : tab, posting: postAction && positionId ? { action: POST_ACTION_LABELS[postAction], checked: postPlanned?.plan.title || null } : null } : null,
      books: booksTab.data,
    },
  });
  // Every Workflows tab is published, open or not, from the one view.
  const workflowShown = useMemo(() => (workflow ? workflowTabs(workflowsView, planned?.plan || null) : null), [workflow, workflowsView, planned]);
  const journalShown = useMemo(() => (journals ? journalDeskTabs(journalView) : null), [journals, journalView]);
  const noticeShown = useMemo(() => (notices ? (noticeId ? noticeTabs(noticeView) : noticeDeskTabs(noticeDesk)) : null), [notices, noticeId, noticeView, noticeDesk]);
  usePublishTabs(
    notices && noticeShown ? noticeShown
    : journals && journalShown ? journalShown
    : workflow && workflowShown ? workflowShown
    : setupOpen ? (setupView?.tabs || setupTabs(null))
      : facilityId ? (facilityShown || facilityTabs(null))
        : lotId && positionId && bookId ? lotView
          : positionId && bookId ? (positionShown || positionTabs(null))
            : bookId ? (bookTabs || accountingTabs(null)) : { books: booksTab },
  );

  const live = known.status === 'LIVE';
  const inPlace = (actions: PostAction[]): PostMenuItem[] => actions.map((action) => ({ key: action, label: POST_ACTION_LABELS[action], onPick: () => openPost(action) }));
  const facilityMenu = facilityId && facilityView?.view.canManage && !facilityView.view.asKnown ? [
    { title: 'Post on this facility', items: inPlace(['INTEREST', 'DRAW', 'PAYDOWN', 'FEE', 'ROLL']) },
    { title: 'Start in Workflows', items: [{ key: 'restructure', label: 'Restructuring', hint: 'Into new tranches', onPick: () => startWorkflow('RESTRUCTURING', { securityId: facilityId }) }] },
    { title: 'From the agent', items: [{ key: 'notices', label: 'Agent notices', hint: 'Read a notice', onPick: () => chooseNotices('queue') }] },
  ] : [];
  const positionSecurity = positionView?.view.security?.id || null;
  const positionMenu = positionId && bookId && !lotId && positionView?.view.canManage && live ? [
    { title: 'Post on this position', items: positionSecurity ? inPlace(['INTEREST', 'DRAW', 'PAYDOWN', 'FEE']) : [] },
    { title: 'Start in Workflows', items: [
      { key: 'writeoff', label: 'Write off or reserve interest', onPick: () => startWorkflow('INTEREST_SHORTFALL', { bookId, positionId }) },
      { key: 'nonaccrual', label: 'Non-accrual', hint: 'Put on or take off', onPick: () => startWorkflow('NON_ACCRUAL', { bookId, positionId }) },
      { key: 'transfer', label: 'Cross transfer', hint: 'To another fund', onPick: () => startWorkflow('CROSS_TRANSFER', { fromBookId: bookId, items: [{ positionId }] }) },
    ] },
    { title: 'Journals', items: [{ key: 'adjust', label: 'Adjust a position', hint: 'Journals', onPick: () => chooseJournals('adjust') }] },
  ] : [];
  const openBookPart = (nextTab: AccountingTabKey, nextPart: string | null) => {
    setTabState(nextTab);
    setPartState(nextPart);
    writeUrl({ tab: nextTab === 'overview' ? null : nextTab, part: nextPart });
  };
  const bookMenu = bookId && !positionId && view?.canManage && !view.asKnown ? [
    { title: 'Investments', items: [
      { key: 'loan', label: 'New loan', hint: 'Workflows', onPick: () => startWorkflow('NEW_LOAN', { bookId }) },
      { key: 'transfer', label: 'Cross transfer', hint: 'Workflows', onPick: () => startWorkflow('CROSS_TRANSFER', { fromBookId: bookId }) },
    ] },
    { title: 'Fund', items: [
      // The fund's own books (capital, fees and carry) are offered once they are set up; until then, the way in.
      ...(bookTabs?.fund?.data?.inUse ? [
        { key: 'capital', label: 'Capital call or distribution', hint: 'Fund, Capital', onPick: () => openBookPart('fund', 'capital') },
        { key: 'fees', label: 'Management fee and carry', hint: 'Fund, Fees and carry', onPick: () => openBookPart('fund', 'feesCarry') },
      ] : [{ key: 'fundSetup', label: 'Set up the fund\'s books', hint: 'Fund', onPick: () => openBookPart('fund', null) }]),
      { key: 'journal', label: 'New journal', hint: 'Journals', onPick: () => chooseJournals('new') },
      { key: 'run', label: 'Run the books', hint: 'Close', onPick: () => openBookPart('close', null) },
    ] },
  ] : [];
  const postTarget: PostTarget | null = !postAction || !live ? null
    : facilityId ? { action: postAction, securityId: facilityId, name: facilitySummary?.name || facilityView?.view.security.name || 'the facility', contractId: postContract }
      : positionId && positionSecurity && postAction !== 'ROLL' ? { action: postAction, securityId: positionSecurity, name: positionName || 'the position', positionId, bookName: summary?.bookName || null }
        : null;
  const previewPost = (kind: WorkflowKind, input: unknown) => previewAccountingWorkflow(kind, input, to);
  const afterPost = (done: { title: string; bookIds: string[]; batch: WorkflowBatch | null }) => {
    setBooked({ title: done.title, bookIds: done.bookIds, since: done.batch?.bookedAt || done.batch?.createdAt || new Date().toISOString(), started: Date.now(), state: 'RUNNING' });
    openPost(null);
    // Back on the thing's Activity tab, where the posting shows once its books have run.
    if (facilityId) setFacilityTab('activity');
    else setPositionTab('activity');
  };
  const bookedNote = booked && (
    <p className="acct-callout acct-booked" role="status">
      <span>
        <strong>Booked: {booked.title}.</strong>{' '}
        {booked.state === 'RUNNING' ? <>Running the books of <Text name="Books running" value={booked.bookIds.length} formula="The funds the posting wrote a cash flow in: each is asked to run once it is booked." /> {booked.bookIds.length === 1 ? 'fund' : 'funds'}; this page reads the ledger again when they finish.</>
          : booked.state === 'DONE' ? 'The books have run: the figures here include it.'
            : 'The books have not finished running. Open the fund and choose Run the books on its Close tab.'}
      </span>
      {booked.state !== 'RUNNING' && <button type="button" className="btn btn-sm" onClick={() => setBooked(null)}>Dismiss</button>}
    </p>
  );
  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        {notices ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            <button type="button" className="crumb-link acct-crumb" onClick={() => chooseNotices('queue')}>Agent notices</button>
            <span className="sep">›</span>
            <span className="crumb-current">{noticeId ? noticeView?.notice.fileName || 'Notice' : NOTICE_DESK_LABELS[notices]}</span>
          </>
        ) : journals ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            <button type="button" className="crumb-link acct-crumb" onClick={() => chooseJournals('inbox')}>Journals</button>
            <span className="sep">›</span>
            <span className="crumb-current">{JOURNAL_ITEM_LABELS[journals]}</span>
          </>
        ) : workflow ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            <button type="button" className="crumb-link acct-crumb" onClick={() => chooseWorkflow('INBOX')}>Workflows</button>
            <span className="sep">›</span>
            <span className="crumb-current">{WORKFLOW_ITEM_LABELS[workflow]}</span>
          </>
        ) : setupOpen ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            <span className="crumb-current">Setup</span>
          </>
        ) : facilityId ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            <span className="crumb-current">{facilitySummary?.name || 'Facility'}</span>
          </>
        ) : summary ? (
          <>
            <button type="button" className="crumb-link acct-crumb" onClick={() => choose(null)}>Accounting</button>
            <span className="sep">›</span>
            {positionId ? (
              <>
                <button type="button" className="crumb-link acct-crumb" onClick={() => choosePosition(summary.bookId, null)}>{summary.bookName}</button>
                <span className="sep">›</span>
                {lotId ? (
                  <>
                    <button type="button" className="crumb-link acct-crumb" onClick={() => chooseLot(summary.bookId, positionId, null)}>{positionName || 'Position'}</button>
                    <span className="sep">›</span>
                    <span className="crumb-current">{chosenLot ? lotLabel(chosenLot) : 'Tax lot'}</span>
                  </>
                ) : <span className="crumb-current">{positionName || 'Position'}</span>}
              </>
            ) : <span className="crumb-current">{summary.bookName}</span>}
          </>
        ) : (
          <span className="crumb-current">Accounting</span>
        )}
      </div>
      {/* The ribbon stays in view while the page scrolls; the open item's tab menu pins under it (page-scroll.ts). */}
      <div className="da-stick">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Accounting</div>
            <div className="page-meta">Each fund&apos;s investment books: what it holds, what it earned, and where its close stands.</div>
          </div>
        </div>
        <button type="button" className="btn" onClick={() => setSettingUp(true)}>Set up a book</button>
      </div>
      </div>

      {engineBanner && <EngineOffBanner text={engineBanner} onOpen={() => chooseSetup('engine')} />}
      {listError && <div role="alert" className="resp-note resp-error">{listError}</div>}

      <div className="resp-split acct-split">
        <div className="resp-pane">
          <ul className="resp-tree" role="tree" aria-label="Funds, facilities, journals, workflows and setup">
            <li role="treeitem" aria-selected={!bookId && !facilityId && !setupOpen && !workflow && !journals && !notices}>
              <div className={`resp-node${!bookId && !facilityId && !setupOpen && !workflow && !journals && !notices ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={!bookId && !facilityId && !setupOpen && !workflow && !journals && !notices ? 'true' : undefined} onClick={() => choose(null)}>
                  <span className="resp-node-name">All funds</span>
                  <span className="resp-scope"><Text name="Books" rows={[...[...byBook.values()].map((rows) => ({ label: rows[0].bookName, sub: rows.map((row) => row.basis).join(' · '), value: '1' })), { label: '= Books', value: String(byBook.size) }]} value={byBook.size} formula="The number of books the client keeps in Accounting." /></span>
                </button>
              </div>
            </li>
            <li role="treeitem" aria-selected={setupOpen}>
              <div className={`resp-node${setupOpen ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={setupOpen ? 'true' : undefined} onClick={() => chooseSetup()}>
                  <span className="resp-node-name">Setup</span>
                  <span className="resp-scope">Chart and policies</span>
                </button>
              </div>
            </li>
            <li role="treeitem" aria-selected={Boolean(workflow)}>
              <div className={`resp-node${workflow ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={workflow ? 'true' : undefined} onClick={() => chooseWorkflow('INBOX')}>
                  <span className="resp-node-name">Workflows</span>
                  <span className="resp-scope">Book, check and roll back</span>
                  {workflowsView && workflowsView.inbox.attention.length > 0 && <span className="resp-tag">{workflowsView.inbox.attention.length} to look at</span>}
                </button>
              </div>
            </li>
            <li role="treeitem" aria-selected={Boolean(journals)}>
              <div className={`resp-node${journals ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={journals ? 'true' : undefined} onClick={() => chooseJournals('inbox')}>
                  <span className="resp-node-name">Journals</span>
                  <span className="resp-scope">Post to the ledger by hand</span>
                </button>
              </div>
            </li>
            <li role="treeitem" aria-selected={Boolean(notices)}>
              <div className={`resp-node${notices ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={notices ? 'true' : undefined} onClick={() => chooseNotices('queue')}>
                  <span className="resp-node-name">Agent notices</span>
                  <span className="resp-scope">Read, match and draft</span>
                </button>
              </div>
            </li>
            {loading && <li className="resp-tree-note">Loading books…</li>}
            {!loading && branches.map((branch) => branch.rows.length > 0 && (
              <li key={branch.mode} role="treeitem" aria-expanded aria-selected={false}>
                <div className="resp-node resp-node-type acct-tree-head">
                  <span className="resp-node-name acct-branch">Funds</span>
                  <span className="resp-scope"><Text name="Funds with books" rows={[...branch.rows.map((row) => ({ label: row.bookName, sub: COVERAGE_LABELS[row.mode], value: '1' })), { label: '= Funds', value: String(branch.rows.length) }]} value={branch.rows.length} formula="The funds the client keeps books for, each with its coverage." /></span>
                </div>
                <ul role="group">
                  {placed.map((item, index) => {
                    if (!item.row && item.group) {
                      return (
                        <li key={`group:${index}`} role="presentation">
                          <div className="acct-tree-group" style={{ paddingLeft: 12 + (tree.byStrategy ? 10 : 0) + item.depth * 12 }}>{item.group}</div>
                        </li>
                      );
                    }
                    if (!item.row) {
                      return (
                        <li key={`strategy:${item.strategy}`} role="treeitem" aria-expanded aria-selected={false}>
                          <div className="resp-node acct-tree-head" style={{ paddingLeft: 12 }}>
                            <span className="resp-node-name acct-branch">{item.strategy}</span>
                            <span className="resp-scope"><Text name={`Funds in ${item.strategy}`} value={item.funds} formula="The funds listed under this strategy: each fund whose own strategy this is, and the feeders and blockers joined to it by holdings." rows={placed.filter((other) => other.row && other.strategy === item.strategy).map((other) => ({ label: other.row!.bookName, sub: other.relation || undefined, value: '1' }))} /> {item.funds === 1 ? 'fund' : 'funds'}</span>
                          </div>
                        </li>
                      );
                    }
                    const row = item.row;
                    const indent = (tree.byStrategy ? 10 : 0) + item.depth * 12;
                    // The tree stops at funds: a position opens from the fund's tabs, and its fund stays selected while it is open.
                    const active = row.bookId === bookId && !facilityId && !setupOpen;
                    const flags = (byBook.get(row.bookId) || []).reduce((acc, item) => acc + (item.lastRun?.flags || 0), 0);
                    return (
                      <li key={row.bookId} role="treeitem" aria-selected={active}>
                        <div className={`resp-node acct-fund-node${active ? ' is-selected' : ''}`} style={{ paddingLeft: 12 + indent }}>
                          <button type="button" className="resp-pick" aria-current={active ? 'true' : undefined} onClick={() => choose(row.bookId)}>
                            <span className="resp-node-name acct-fund-name" title={[row.bookName, item.relation, row.lockedThrough ? `Locked through ${row.lockedThrough}` : 'Not locked', flags > 0 ? `${flags} flagged` : null].filter(Boolean).join(' · ')}>{row.bookName}</span>
                            {item.short && <span className="acct-held-tag">{item.short}</span>}
                            {row.lockedThrough && row.lockedThrough >= to && (
                              <Derived className="acct-lock" name={`${row.bookName} locked`} how={() => ({ title: `${row.bookName} locked`, value: `Locked through ${row.lockedThrough}`, formula: 'The lock icon shows when the book is locked through the As Of date: nothing on or before that day can change without rolling the lock back.', rows: [{ label: 'Locked through', value: row.lockedThrough! }, { label: 'As Of', value: to }] })}>
                                <svg width="14" height="14" viewBox="0 0 14 14" role="img" aria-label={`Locked through ${row.lockedThrough}`}><rect x="2.5" y="6" width="9" height="6.5" rx="1.2" fill="currentColor" /><path d="M4.5 6V4.5a2.5 2.5 0 0 1 5 0V6" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
                              </Derived>
                            )}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
            {!loading && books.length === 0 && <li className="resp-tree-note">No book is set up yet. Choose Set up a book.</li>}
            {!loading && listedFacilities.length > 0 && (
              <li role="treeitem" aria-expanded aria-selected={false}>
                <div className="resp-node resp-node-type acct-tree-head">
                  <span className="resp-node-name acct-branch">Facilities</span>
                  <span className="resp-scope"><Text name="Facilities" rows={[...listedFacilities.map((row) => ({ label: row.name, value: '1' })), { label: '= Facilities', value: String(listedFacilities.length) }]} value={listedFacilities.length} formula="The number of facilities held by any book, in the view scope." /></span>
                </div>
                <ul role="group">
                  {listedFacilities.map((row) => {
                    const on = row.securityId === facilityId;
                    const books = new Set(row.holders.map((holder) => holder.bookId)).size;
                    return (
                      <li key={row.securityId} role="treeitem" aria-selected={on}>
                        <div className={`resp-node${on ? ' is-selected' : ''}`} style={{ paddingLeft: 24 }}>
                          <button type="button" className="resp-pick" aria-current={on ? 'true' : undefined} onClick={() => chooseFacility(row.securityId)}>
                            <span className="resp-node-name">{row.name}</span>
                            <span className="resp-scope">{books} {books === 1 ? 'book' : 'books'}</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            )}
          </ul>
        </div>

        <div ref={detailPane} className="resp-pane resp-detail" aria-live="polite">
          {notices ? (
            <>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : noticeId ? (
                !noticeView ? <div className="resp-note">Loading…</div> : (
                  <AgentNoticePanel view={noticeView} tab={noticeTab} dates={dates} onTab={setNoticeTab} onBack={() => chooseNotices(notices)} onChanged={refresh} onOpenBatch={openNoticeBatch} />
                )
              ) : !noticeDesk ? (
                <div className="resp-note">Loading…</div>
              ) : (
                <AgentNoticesPanel item={notices} view={noticeDesk} onItem={(item) => chooseNotices(item)} onOpen={(id) => chooseNotices(notices, id)} onChanged={refresh} />
              )}
            </>
          ) : journals ? (
            <>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !journalView ? (
                <div className="resp-note">Loading…</div>
              ) : (
                <JournalsPanel item={journals} view={journalView} onItem={chooseJournals} onChanged={refresh} />
              )}
            </>
          ) : workflow ? (
            <>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !workflowsView ? (
                <div className="resp-note">Loading…</div>
              ) : (
                <WorkflowsPanel item={workflow} view={workflowsView} step={workflowStep} onItem={(item) => chooseWorkflow(item)} onStep={setWorkflowStep} planned={planned}
                  onPreview={previewWorkflow} onBooked={refresh} onWindow={setRollWindow} onGo={goFromInbox} rollContract={rollContract} seed={workflowSeed}
                  opened={openedBatch} onOpen={(batch) => void openBatch(batch)} onOpened={keepOpened} />
              )}
            </>
          ) : setupOpen ? (
            <>
              <h2 className="resp-detail-title">Setup<small className="acct-sub">The chart of accounts, posting rules and policies the books run on</small></h2>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !setupView ? (
                <div className="resp-note">Loading the setup…</div>
              ) : (
                <SetupPanel tabs={setupView.tabs} tab={setupTab} onTab={setSetupTab} onChanged={refresh} />
              )}
            </>
          ) : facilityId ? (
            <>
              <h2 className="resp-detail-title">{facilitySummary?.name || facilityView?.view.security.name || 'Loading…'}{facilityHeader ? <small className="acct-sub">{facilityHeader}</small> : null}</h2>
              <div className="acct-controls">
                {facilityBases.length > 1 && (
                  <label className="sup-field">
                    <span>Basis</span>
                    <select className="text-input" value={facilityView?.view.basis || basis || ''} onChange={(event) => chooseBasis(event.target.value)}>
                      {facilityBases.map((code) => <option key={code} value={code}>{code}</option>)}
                    </select>
                  </label>
                )}
                <PeriodControls from={from} to={to} onChange={setPeriod} openedOn={facilityOpenedOn} />
                {!postTarget && <PostMenu groups={facilityMenu} />}
              </div>
              {bookedNote}
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : postTarget ? (
                <PostPanel target={postTarget} dates={dates} previewWorkflow={previewPost} onClose={() => openPost(null)} onBooked={afterPost} onPlanned={setPostPlanned} />
              ) : !facilityView ? (
                <div className="resp-note" role="status">{knownNote(known) || 'Loading the facility…'}</div>
              ) : (
                <>
                {facilityView.view.asKnown && (
                  <p className="resp-note acct-known" role="status">The facility as known at <Text name="Known at" value={new Date(facilityView.view.asKnown.knowledgeAt).toLocaleString()} formula="The Known date in the top bar: the contracts, values and each holder's books were read from what was on record then. A change made later, such as a new rate, is not in them." />. Set Known to now to change its terms.</p>
                )}
                <FacilityPanel view={facilityView.view} tabs={facilityShown || facilityView.tabs} tab={facilityTab} onTab={setFacilityTab} ledgerPart={ledgerPart} onLedgerPart={setLedgerPart} onOpen={choosePosition} onLot={(book, position, lot) => chooseLot(book, position, lot, facilityView.view.basis || null)} onLock={lockInBook} onChanged={refresh} account={account} onAccount={chooseAccount} onRoll={facilityMenu.length ? (contractId) => openPost('ROLL', contractId) : undefined} tried={tried} onTry={setTried} />
                </>
              )}
            </>
          ) : !bookId ? (
            <BooksPanel books={books} holdings={holdings} loading={loading} outsideScope={outsideScope} onChoose={(id, open) => choose(id, open)} />
          ) : lotId && positionId && summary ? (
            <>
              <h2 className="resp-detail-title">{chosenLot ? lotLabel(chosenLot) : positionView ? 'Tax lot' : 'Loading…'}<small className="acct-sub">{positionName} · {summary.bookName} · {chosenBasis}</small></h2>
              <div className="acct-controls">
                <PeriodControls from={from} to={to} onChange={setPeriod} />
              </div>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !positionView ? (
                <div className="resp-note">Loading the lot…</div>
              ) : (
                <LotPanel tabs={lotView} tab={lotTab} onTab={setLotTab} />
              )}
            </>
          ) : positionId && summary ? (
            <>
              <h2 className="resp-detail-title">{positionName || 'Loading…'}<small className="acct-sub">{[positionView?.view.position.detail, summary.bookName, chosenBasis].filter(Boolean).join(' · ')}</small></h2>
              <div className="acct-controls">
                <PeriodControls from={from} to={to} onChange={setPeriod} />
                {!postTarget && <PostMenu groups={positionMenu} />}
              </div>
              {bookedNote}
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : postTarget ? (
                <PostPanel target={postTarget} dates={dates} previewWorkflow={previewPost} onClose={() => openPost(null)} onBooked={afterPost} onPlanned={setPostPlanned} />
              ) : !positionView ? (
                <div className="resp-note" role="status">{knownNote(known) || 'Loading the position…'}</div>
              ) : (
                <PositionPanel view={positionView.view} tabs={positionShown || positionView.tabs} tab={positionTab} onTab={setPositionTab} part={part} onPart={setPart} onFacility={chooseFacility} onLot={(lot) => chooseLot(summary.bookId, positionId, lot)} account={account} onAccount={chooseAccount} tried={tried} onTry={setTried} />
              )}
            </>
          ) : !summary && !loading ? (
            <div role="alert" className="resp-note resp-error">This book is not set up in Accounting, or you cannot see it.</div>
          ) : (
            <>
              <h2 className="resp-detail-title">{summary?.bookName || 'Loading…'}</h2>
              <div className="acct-controls">
                <label className="sup-field">
                  <span>Basis</span>
                  <select className="text-input" value={chosenBasis || ''} onChange={(event) => chooseBasis(event.target.value)}>
                    {bases.map((book) => <option key={book.basis} value={book.basis}>{book.basis} · {COVERAGE_LABELS[book.mode]}</option>)}
                  </select>
                </label>
                <PeriodControls from={from} to={to} onChange={setPeriod} />
                <PostMenu groups={bookMenu} />
              </div>
              {(() => {
                const structure = bookTabs?.fund?.data?.structure;
                if (!structure || !(structure.holds.length || structure.heldBy.length)) return null;
                const name = summary?.bookName || '';
                const piece = (who: string, percent: number, method: string, key: string) => (
                  <span key={key} className="acct-structure-piece"><Text name={`${name}: ${who}`} value={`${who} ${percent}%`} formula="A holding recorded on Fund > Structure: the share held and the method it is accounted for by." rows={[{ label: 'Share', value: `${percent}%` }, { label: 'Method', value: method }]} /></span>
                );
                return (
                  <p className="acct-structure-line">
                    {structure.heldBy.length > 0 && <span><strong>Held by</strong> {structure.heldBy.map((row) => piece(row.holder, row.sharePercent, row.methodLabel, `by:${row.holderId}`))}</span>}
                    {structure.holds.length > 0 && <span><strong>Holds</strong> {structure.holds.map((row) => piece(row.investee, row.sharePercent, row.methodLabel, `holds:${row.investeeId}`))}</span>}
                    <button type="button" className="acct-linkbtn" onClick={() => { setTabState('fund'); setPartState('structure'); writeUrl({ tab: 'fund', part: 'structure' }); }}>See the structure</button>
                  </p>
                );
              })()}
              {view?.asKnown && (
                <p className="resp-note acct-known" role="status">The books as known at <Text name="Known at" value={new Date(view.asKnown.knowledgeAt).toLocaleString()} formula="The Known date in the top bar: these books were worked out from the values, links, coverage, locks, posted entries and manual events on record then. A booking recorded later is not in them." />. Set Known to now to change them.</p>
              )}
              {!view?.asKnown && view?.lastRun && to > view.lastRun.finishedAt.slice(0, 10) && (
                <p className="resp-note">Books run through <Text name="Books run through" value={view.lastRun.finishedAt.slice(0, 10)} formula="The day the last run finished: the engine works out each day up to the day it runs. Days after it, up to As Of, carry the last balances." />; As Of is later.</p>
              )}
              {bookError ? (
                <div role="alert" className="resp-note resp-error">{bookError}</div>
              ) : !view || !bookTabs ? (
                <div className="resp-note" role="status">{knownNote(known) || 'Loading the ledger…'}</div>
              ) : (
                <BookPanel view={bookView || view} tabs={bookTabs} tab={tab} onTab={setTab} onCoverage={view.canManage ? (initial) => setSettingUp({ bookId: view.bookId, bookName: view.bookName, initial }) : undefined} part={part} onPart={setPart} account={account} onAccount={chooseAccount} dates={dates} onChanged={refresh}
                  onOpen={(id) => choosePosition(view.bookId, id)} onLot={(position, lot) => chooseLot(view.bookId, position, lot)} onRollBack={view.canManage && !view.asKnown ? setRollingBack : undefined} />
              )}
            </>
          )}
        </div>
      </div>

      {rollingBack && <RollBackTransaction flow={rollingBack} onClose={() => setRollingBack(null)} onDone={refresh} />}
      {settingUp && (
        <SetUpDialog
          bases={allBases}
          book={settingUp === true ? undefined : settingUp}
          onClose={() => setSettingUp(false)}
          onDone={async (id) => {
            const changed = settingUp !== true;
            setSettingUp(false);
            await loadList();
            if (changed) await refresh();
            else choose(id);
          }}
        />
      )}
    </div>
  );
}

/** Where a link to a facility's earlier tabs goes now. */
/** A tried prepayment from its URL text, "amount@date". */
function triedFrom(text: string | null): TriedPrepayment | null {
  const [amount, date] = String(text || '').split('@');
  return Number(amount) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? { amount: Number(amount), date } : null;
}

const FACILITY_TAB_MOVED: Record<string, string> = { terms: 'accruals', balances: 'positions', rollforward: 'positions', transactions: 'activity', trialBalance: 'ledger', journal: 'ledger', lots: 'ledger' };
const LEDGER_PART_MOVED: Record<string, string> = { trialBalance: 'trialBalance', journal: 'journal', lots: 'lots' };

const quarterStart = (date: string) => `${date.slice(0, 4)}-${String(Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;

/** The period's start; it ends at the top bar's As Of. Presets for the month, quarter and year to date, and Since opening when it is known. */
function PeriodControls({ from, to, onChange, openedOn }: { from: string; to: string; onChange: (from: string) => void; openedOn?: string | null }) {
  const presets: Array<[string, string]> = [['MTD', monthStart(to)], ['QTD', quarterStart(to)], ['YTD', `${to.slice(0, 4)}-01-01`], ...(openedOn && openedOn <= to ? [['Since opening', openedOn] as [string, string]] : [])];
  return (
    <>
      {openedOn !== undefined && (
        <div className="acct-presets" role="group" aria-label="Period">
          {presets.map(([label, start]) => <button key={label} type="button" className={from === start ? 'is-on' : undefined} aria-pressed={from === start} onClick={() => onChange(start)}>{label}</button>)}
        </div>
      )}
      <label className="sup-field">
        <span>From</span>
        <input className="text-input" type="date" value={from} max={to} onChange={(event) => event.target.value && onChange(event.target.value)} />
      </label>
      <div className="sup-field">
        <span>Through</span>
        <span className="acct-through"><Text name="Period ends" value={to} formula="The As Of date in the top bar: the period read ends on it, and balances are as of it." /></span>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="acct-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

export function BooksPanel({ books, holdings = [], loading, outsideScope, onChoose }: { books: AccountingBookSummary[]; holdings?: BookHolding[]; loading: boolean; outsideScope: number; onChoose: (id: string, tab?: AccountingTabKey) => void }) {
  const day = today();
  const tab = accountingBooksTab(loading ? null : books, outsideScope, day, holdings);
  const close = tab.data?.close;
  // The table follows the tree: funds by strategy, each master with its feeders, blockers and vehicles indented under it, one row a fund.
  const funds = fundCloseRows(books, day);
  const fundOf = new Map(funds.map((fund) => [fund.bookId, fund]));
  const tree = bookTree([...new Map(books.map((book) => [book.bookId, book])).values()], holdings);
  type Ordered = { kind: 'strategy'; label: string; funds: number } | { kind: 'fund'; fund: FundCloseRow; depth: number; relation: string | null; short: string | null };
  const ordered: Ordered[] = tree.strategies.flatMap((strategy) => [
    ...(tree.byStrategy ? [{ kind: 'strategy' as const, label: strategy.label, funds: strategy.funds }] : []),
    ...strategy.families.flatMap((family) => family.members.flatMap((member) => {
      const fund = fundOf.get(member.bookId);
      return fund ? [{ kind: 'fund' as const, fund, depth: member.depth, relation: member.relation, short: member.short }] : [];
    })),
  ]);
  const tone: Record<string, string> = { CURRENT: ' is-ok', IN_REVIEW: ' is-warn', REOPENED: ' is-warn', BEHIND: ' is-marks' };
  return (
    <>
      <h2 className="resp-detail-title">All funds</h2>
      {outsideScope > 0 && <p className="resp-note"><Text name="Funds outside the view scope" value={outsideScope} formula="Funds the client keeps that the view scope picked in the top bar leaves out of this list." /> {outsideScope === 1 ? 'fund is' : 'funds are'} outside the view scope and not listed.</p>}
      {loading ? (
        <div className="resp-note">Loading…</div>
      ) : books.length === 0 ? (
        <div className="resp-note">No fund is set up yet. Choose Set up a book to account for a fund on the Cash basis.</div>
      ) : (
        <>
          {close && tab.data && (
            <div className="acct-tiles">
              <div className="acct-tile"><span className="acct-tile-label">Closed through {tab.data.lastEndedMonth}</span><strong className="acct-tile-value"><Text name="Funds closed" value={close.closed} formula="Funds whose month-end close is certified through the last ended month." rows={[{ label: 'Funds listed', value: String(funds.length) }, { label: 'Closed', value: String(close.closed) }]} /></strong><span className="acct-tile-sub">of {funds.length} listed</span></div>
              <div className="acct-tile"><span className="acct-tile-label">In review</span><strong className="acct-tile-value"><Text name="Funds in review" value={close.inReview} formula="Funds whose next month is submitted and waiting for a second person to close it or send it back." /></strong><span className="acct-tile-sub">waiting on a reviewer</span></div>
              <div className="acct-tile"><span className="acct-tile-label">Reopened</span><strong className="acct-tile-value"><Text name="Funds reopened" value={close.reopened} formula="Funds with a closed month reopened and not closed again." /></strong><span className="acct-tile-sub">to close again</span></div>
              <div className="acct-tile"><span className="acct-tile-label">To close</span><strong className="acct-tile-value"><Text name="Funds to close" value={close.toClose} formula="Funds with an ended month that is open: not submitted and not closed." /></strong><span className="acct-tile-sub">{close.monthsToClose} {close.monthsToClose === 1 ? 'month' : 'months'} across all funds</span></div>
            </div>
          )}
          <p className="acct-muted acct-chart-note">This is the accounting close of each fund's investment book. The NAV close against the administrator is on <a className="acct-linkbtn" href="/s/fund-rec">Reconciliation</a>.</p>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead>
                <tr><th>Fund</th><th>Bases</th><th>Coverage</th><th>Close</th><th>Closed through</th><th>Where it stands</th><th>Locked through</th><th>Last run</th><th className="num">Flags</th><th className="num">Events since run</th></tr>
              </thead>
              <tbody>
                {ordered.map((item) => {
                  if (item.kind === 'strategy') {
                    return <tr key={`strategy:${item.label}`} className="acct-group-row"><th colSpan={10}>{item.label} <span className="acct-muted"><Text name={`Funds in ${item.label}`} value={item.funds} formula="The funds listed under this strategy: each fund whose own strategy this is, and the feeders, blockers and vehicles joined to it by holdings." /> {item.funds === 1 ? 'fund' : 'funds'}</span></th></tr>;
                  }
                  const { fund, depth, relation, short } = item;
                  const name = fund.bookName;
                  const byBasis = (pick: (row: FundCloseRow['perBasis'][number]) => string) => fund.perBasis.length > 1 ? fund.perBasis.map((row) => ({ label: row.basis, value: pick(row) })) : undefined;
                  return (
                    <tr key={fund.bookId}>
                      <td className="acct-fund-cell" style={{ paddingLeft: 12 + depth * 18 }}>
                        <span className="acct-fund-line">
                          <button type="button" className="acct-linkbtn" onClick={() => onChoose(fund.bookId)}>{name}</button>
                          {short && <span className="acct-held-tag"><Text name={`${name} holding`} value={short} formula="How this fund is joined to the one it sits under: the share it holds of that fund, or the share of it that fund holds, from the holdings recorded on Fund > Structure." rows={relation ? [{ label: 'Holding', value: relation }] : undefined} /></span>}
                        </span>
                      </td>
                      <td><Text name={`${name} bases`} value={fund.bases.join(' · ')} formula="The bases this fund's books are kept on. Each figure on this row rolls them up." rows={fund.perBasis.map((row) => ({ label: row.basis, value: row.coverage }))} /></td>
                      <td><Text name={`${name} coverage`} value={COVERAGE_LABELS[fund.mode]} formula="How the engine keeps this fund's books, its strongest across bases: beside your own books, as the book of record, or reported on only." rows={byBasis((row) => row.coverage)} /></td>
                      <td><span className={`acct-badge${tone[fund.close.standing] || ''}`}><Text name={`${name} close`} value={fund.close.label} formula="The basis furthest behind. Closed: certified through the last ended month. In review: the next month is submitted. Reopened: a closed month is open again. To close: an ended month is open." rows={byBasis((row) => row.standing) || [{ label: 'Month to work on', value: fund.close.nextMonth || 'None' }, { label: 'Ended months not closed', value: String(fund.close.monthsToClose) }]} /></span></td>
                      <td><Text name={`${name} closed through`} value={fund.closedThroughMonth || '—'} formula="The latest month whose close is certified on every basis." rows={byBasis((row) => row.closedThrough || 'No month yet')} /></td>
                      <td>{fund.close.standing === 'NOT_KEPT' || fund.close.standing === 'NOT_STARTED' || fund.close.standing === 'CURRENT' ? <span className="acct-muted">{fund.close.line}</span> : <button type="button" className="acct-linkbtn" onClick={() => onChoose(fund.bookId, 'close')}>{fund.close.line}</button>}</td>
                      <td><Text name={`${name} locked through`} value={fund.lockedThrough || 'Not locked'} formula="The last posted day on every basis. Days up to it never change." rows={byBasis((row) => row.lockedThrough || 'Not locked')} /></td>
                      <td><Text name={`${name} last run`} value={fund.lastRun ? new Date(fund.lastRun).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'} formula="When the latest run of this fund's books finished, on any basis." rows={byBasis((row) => (row.lastRun ? new Date(row.lastRun).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'))} /></td>
                      <td className="num"><Text name={`${name} flags`} value={fund.flags} formula="What the last run flagged, added up across bases." rows={byBasis((row) => String(row.flags))} /></td>
                      <td className="num"><Text name={`${name} events since run`} value={fund.eventsSinceRun} formula="Events recorded or changed since the last run finished, added up across bases." rows={byBasis((row) => String(row.eventsSinceRun))} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

/** Sets coverage: for a fund chosen here (a new book), or for the book given (a change to its coverage). */
function SetUpDialog({ bases, book, onClose, onDone }: { bases: Array<{ code: string; label: string; engineReady: boolean }>; book?: { bookId: string; bookName: string; initial?: { basis: string; mode: string; startsOn: string } }; onClose: () => void; onDone: (bookId: string) => Promise<void> }) {
  const [funds, setFunds] = useState<Array<{ id: string; code: string; name: string }> | null>(null);
  const [fundId, setFundId] = useState(book?.bookId || '');
  useEffect(() => { if (!book) void loadFunds().then(setFunds); }, [book]);
  const title = book ? `Coverage of ${book.bookName}` : 'Set up a book';
  return (
    <div className="rd-backdrop" role="presentation" onClick={onClose}>
      <div className="sup-dialog acct-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className="sup-dialog-head">
          <h2>{title}</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        
        {!book && (
          <label className="sup-field">
            <span>Fund</span>
            <select className="text-input" value={fundId} onChange={(event) => setFundId(event.target.value)}>
              <option value="">{funds ? 'Choose a fund' : 'Loading funds…'}</option>
              {(funds || []).map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
            </select>
          </label>
        )}
        {fundId && <CoverageForm bookId={fundId} bases={bases} initial={book?.initial} onSaved={() => onDone(fundId)} />}
      </div>
    </div>
  );
}
