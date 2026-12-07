'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  loadAccountingBook,
  loadAccountingBooks,
  loadAccountingFacilities,
  loadAccountingFacility,
  loadAccountingPosition,
  loadAccountingSetup,
  loadAccountingWorkflows,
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
import { RollBackTransaction, WorkflowsPanel, type PlannedWorkflow } from './WorkflowViews';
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
import { FacilityPanel, Fig, LotPanel, PositionPanel, PositionsTab, Text } from './PositionViews';
import { SetupPanel } from './SetupViews';
import { BookOverviewTab } from './OverviewViews';
import { LOT_TAB_KEYS, lotTabs, type LotTabKey } from '@tapestrai/graphql/src/lib/accounting/lot-tabs';
import { SETUP_TAB_KEYS, setupTabs, type SetupTabKey } from '@tapestrai/graphql/src/lib/accounting/setup-tabs';
import { lotLabel } from '@tapestrai/graphql/src/lib/accounting/tax-lots';
import {
  FACILITY_TAB_KEYS,
  facilityTabs,
  POSITION_TAB_KEYS,
  positionTabs,
  type AccountingFacilityView,
  type AccountingPositionView,
  type FacilityTabKey,
  type PositionTabKey,
} from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import { useTemporalStore } from '@/lib/store';
import {
  ACCOUNTING_TAB_INFO,
  ACCOUNTING_TAB_KEYS,
  accountingBooksTab,
  accountingTabs,
  COVERAGE_LABELS,
  type AccountingBookSummary,
  type AccountingBookView,
  type AccountingTabKey,
} from '@tapestrai/graphql/src/lib/accounting/tabs';

/**
 * The Accounting page: a tree of the books the client has set up, each book's
 * positions under it and each position's tax lots under that, the facilities
 * they hang off, and the client's setup, beside the chosen thing's views.
 * A book: Today, Positions, Roll-forward, Transactions, Daily P&L, Trial
 * balance (with an account's ledger), Journal, Tax lots, Coverage. A position
 * in a book: P&L build, Accrual terms, Activity, Tax lots. A tax lot: Activity,
 * Income, Relief. A facility across its holders: Accruals, Accrual terms,
 * Assets and liabilities. Setup: Chart of accounts, Posting rules, Policies.
 * Workflows: Global paydown, Contract roll, Cross transfer and Restructuring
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
  const [books, setBooks] = useState<AccountingBookSummary[]>([]);
  // Books the view scope leaves out of the tree: a link to one still opens it.
  const [outsideBooks, setOutsideBooks] = useState<AccountingBookSummary[]>([]);
  const [allBases, setAllBases] = useState<Array<{ code: string; label: string; engineReady: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [bookId, setBookId] = useState<string | null>(searchParams.get('book'));
  const [basis, setBasis] = useState<string | null>(searchParams.get('basis'));
  const askedTab = searchParams.get('tab');
  const [tab, setTabState] = useState<AccountingTabKey>(askedTab && (ACCOUNTING_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as AccountingTabKey) : 'overview');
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
  const [settingUp, setSettingUp] = useState(false);
  const [positionId, setPositionId] = useState<string | null>(searchParams.get('position'));
  const [facilityId, setFacilityId] = useState<string | null>(searchParams.get('facility'));
  const [positionTab, setPositionTabState] = useState<PositionTabKey>(askedTab && (POSITION_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as PositionTabKey) : 'overview');
  const [facilityTab, setFacilityTabState] = useState<FacilityTabKey>(askedTab && (FACILITY_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as FacilityTabKey) : 'overview');
  const [facilities, setFacilities] = useState<AccountingFacilitySummary[] | null>(null);
  const [positionView, setPositionView] = useState<{ view: AccountingPositionView; tabs: PositionTabs } | null>(null);
  const [facilityView, setFacilityView] = useState<{ view: AccountingFacilityView; tabs: FacilityTabs } | null>(null);
  const [detailError, setDetailError] = useState('');
  const [setupOpen, setSetupOpen] = useState(searchParams.get('setup') === '1');
  const [setupTab, setSetupTabState] = useState<SetupTabKey>(askedTab && (SETUP_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as SetupTabKey) : 'accounts');
  const [setupView, setSetupView] = useState<{ tabs: SetupTabs } | null>(null);
  const [lotId, setLotId] = useState<string | null>(searchParams.get('lot'));
  const [lotTab, setLotTabState] = useState<LotTabKey>(askedTab && (LOT_TAB_KEYS as string[]).includes(askedTab) ? (askedTab as LotTabKey) : 'activity');
  const [account, setAccount] = useState<string | null>(searchParams.get('account'));
  const [workflow, setWorkflow] = useState<WorkflowItem | null>(workflowOfSlug(searchParams.get('workflow')));
  // The step of the workflow open: ?step=, or an old ?tab= of New or Preview.
  const [workflowStep, setWorkflowStepState] = useState<WorkflowStep>(stepOf(searchParams.get('step')) || stepOf(askedTab) || 'setup');
  const [rollContract, setRollContract] = useState<string | null>(searchParams.get('contract'));
  const [workflowsView, setWorkflowsView] = useState<WorkflowsView | null>(null);
  const [rollWindow, setRollWindow] = useState<{ from: string; to: string } | null>(null);
  const [planned, setPlanned] = useState<PlannedWorkflow | null>(null);
  // The draft, or booking awaiting approval, open in its workflow (?draft=): its inputs fill Set up.
  const [openedBatch, setOpenedBatch] = useState<WorkflowBatch | null>(null);
  const [draftAsked, setDraftAsked] = useState<string | null>(searchParams.get('draft'));
  const [rollingBack, setRollingBack] = useState<FlowSource | null>(null);

  const writeUrl = useCallback((next: Record<string, string | null>) => {
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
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
    setDetailError(result.error);
  }, [facilityId, basis, from, dates]);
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

  const refresh = useCallback(async () => {
    await Promise.all([loadList(), loadOne(), loadPosition(), loadFacility(), loadSetup(), loadWorkflows()]);
  }, [loadList, loadOne, loadPosition, loadFacility, loadSetup, loadWorkflows]);

  const choose = (id: string | null) => {
    setBookId(id);
    setBasis(null);
    setPositionId(null);
    setFacilityId(null);
    setSetupOpen(false);
    setLotId(null);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, book: id, basis: null, position: null, facility: null, setup: null, lot: null, account: null, tab: null });
    setTabState('overview');
  };
  const chooseSetup = () => {
    setSetupOpen(true);
    setBookId(null);
    setPositionId(null);
    setFacilityId(null);
    setLotId(null);
    setAccount(null);
    setWorkflow(null);
    writeUrl({ workflow: null, setup: '1', book: null, basis: null, position: null, facility: null, lot: null, account: null, tab: setupTab === 'accounts' ? null : setupTab });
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
    writeUrl({ workflow: null, book, position, lot, facility: null, setup: null, account: null, ...(fromBasis !== undefined ? { basis: fromBasis } : {}), tab: lot ? (lotTab === 'activity' ? null : lotTab) : 'lots' });
    if (!lot) setPositionTabState('lots');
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
    writeUrl({ workflow: null, facility: id, position: null, lot: null, setup: null, book: null, account: null, tab: facilityTab === 'overview' ? null : facilityTab });
  };
  // Workflows is one item in the tree; its tabs are Inbox, each workflow and History (?workflow=), and a
  // workflow's step is ?step=.
  const chooseWorkflow = (item: WorkflowItem, contractId: string | null = null) => {
    const keepStep = item === workflow;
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
      return chooseWorkflow(target.workflow, target.contractId || null);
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
    writeUrl({ tab: next === 'overview' ? null : next });
  };
  const setPositionTab = (next: PositionTabKey) => {
    setPositionTabState(next);
    writeUrl({ tab: next === 'overview' ? null : next });
  };
  const setFacilityTab = (next: FacilityTabKey) => {
    setFacilityTabState(next);
    writeUrl({ tab: next === 'overview' ? null : next });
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
  const branches = MODE_ORDER.map((mode) => ({
    mode,
    rows: [...byBook.values()]
      .filter((rows) => MODE_ORDER.find((candidate) => rows.some((row) => row.mode === candidate)) === mode)
      .map((rows) => rows[0]),
  }));

  const booksTab = accountingBooksTab(loading ? null : books, outsideScope);
  const facilitySummary = facilityId ? facilities?.find((row) => row.securityId === facilityId) || null : null;
  // The tree lists the facilities in the view scope; one outside it still opens from a link.
  const listedFacilities = (facilities || []).filter((row) => !row.outsideScope);
  const positionName = positionView?.view.position.name || (positionId && view?.positions[positionId]?.name) || null;
  const bookPositions = useMemo(() => {
    const rows = tabs?.positions?.data?.positions || [];
    // Each is named by the security it holds, with a line of its terms (lien, coupon, maturity).
    return rows.filter((row) => row.positionId).map((row) => ({ id: row.positionId!, name: row.position || row.positionId!, detail: view?.positions[row.positionId!]?.detail || '' })).sort((a, b) => a.name.localeCompare(b.name));
  }, [tabs, view]);
  const positionLots = useMemo(() => (positionView ? positionView.view.activity.lots.filter((lot) => lot.positionId === positionView.view.position.id) : []), [positionView]);
  const chosenLot = lotId ? positionLots.find((lot) => lot.id === lotId) || null : null;
  const lotView = useMemo(() => (lotId && positionView ? lotTabs(positionView.view, lotId) : lotTabs(null, null)), [lotId, positionView]);
  // The Trial balance tab with an account's ledger open is built here, from the same view, by the same builder.
  const bookTabs = useMemo(() => (view && account ? accountingTabs(view, { account }) : tabs), [view, tabs, account]);
  const positionShown = useMemo(() => (positionView && account ? positionTabs(positionView.view, { account }) : positionView?.tabs || null), [positionView, account]);
  const facilityShown = useMemo(() => (facilityView && account ? facilityTabs(facilityView.view, { account }) : facilityView?.tabs || null), [facilityView, account]);
  const facilityBases = facilitySummary ? [...new Set(facilitySummary.holders.map((holder) => holder.basis))].sort() : [];
  usePublishViewContext({
    activity: 'viewing',
    kind: 'accounting',
    label: 'Accounting',
    summary: loading
      ? 'Accounting'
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
      chosen: workflow
        ? { workflows: true, tab: WORKFLOW_ITEM_LABELS[workflow], step: workflowStep, asOfDate: to, checked: planned?.plan.title || null }
        : setupOpen
        ? { setup: true, tab: setupTab }
        : facilityId
        ? { facility: facilitySummary?.name || facilityId, basis: facilityView?.view.basis || basis, from, to, knowledgeDate, tab: facilityTab }
        : summary ? { book: summary.bookName, position: positionId ? positionName : null, lot: lotId && chosenLot ? lotLabel(chosenLot) : null, account, basis: chosenBasis, from, to, knowledgeDate, tab: lotId ? lotTab : positionId ? positionTab : tab } : null,
      books: booksTab.data,
    },
  });
  // Every Workflows tab is published, open or not, from the one view.
  const workflowShown = useMemo(() => (workflow ? workflowTabs(workflowsView, planned?.plan || null) : null), [workflow, workflowsView, planned]);
  usePublishTabs(
    workflow && workflowShown ? workflowShown
    : setupOpen ? (setupView?.tabs || setupTabs(null))
      : facilityId ? (facilityShown || facilityTabs(null))
        : lotId && positionId && bookId ? lotView
          : positionId && bookId ? (positionShown || positionTabs(null))
            : bookId ? (bookTabs || accountingTabs(null)) : { books: booksTab },
  );

  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        {workflow ? (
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
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Accounting</div>
            <div className="page-meta">The investment ledger built from the position up. A book opens on its GAV story and each position's contribution; a position on its value, P&amp;L, accrual terms, activity and trial balance; a facility on its economics, key activity and P&amp;L across its holders.</div>
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setSettingUp(true)}>Set up a book</button>
      </div>

      {listError && <div role="alert" className="resp-note resp-error">{listError}</div>}

      <div className="resp-split acct-split">
        <div className="resp-pane">
          <ul className="resp-tree" role="tree" aria-label="Books by coverage">
            <li role="treeitem" aria-selected={!bookId && !facilityId && !setupOpen && !workflow}>
              <div className={`resp-node${!bookId && !facilityId && !setupOpen && !workflow ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={!bookId && !facilityId && !setupOpen && !workflow ? 'true' : undefined} onClick={() => choose(null)}>
                  <span className="resp-node-name">All books</span>
                  <span className="resp-scope"><Text name="Books" value={byBook.size} formula="The number of books the client keeps in Accounting." /></span>
                </button>
              </div>
            </li>
            <li role="treeitem" aria-selected={setupOpen}>
              <div className={`resp-node${setupOpen ? ' is-selected' : ''}`}>
                <button type="button" className="resp-pick" aria-current={setupOpen ? 'true' : undefined} onClick={chooseSetup}>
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
            {loading && <li className="resp-tree-note">Loading books…</li>}
            {!loading && branches.map((branch) => branch.rows.length > 0 && (
              <li key={branch.mode} role="treeitem" aria-expanded aria-selected={false}>
                <div className="resp-node resp-node-type">
                  <span className="resp-node-name acct-branch">{COVERAGE_LABELS[branch.mode]}</span>
                  <span className="resp-scope"><Text name={`${COVERAGE_LABELS[branch.mode]} books`} value={branch.rows.length} formula="The number of books kept this way." /></span>
                </div>
                <ul role="group">
                  {branch.rows.map((row) => {
                    const active = row.bookId === bookId && !positionId && !facilityId && !setupOpen;
                    const open = row.bookId === bookId && !facilityId && !setupOpen;
                    const flags = (byBook.get(row.bookId) || []).reduce((acc, item) => acc + (item.lastRun?.flags || 0), 0);
                    return (
                      <li key={row.bookId} role="treeitem" aria-selected={active}>
                        <div className={`resp-node${active ? ' is-selected' : ''}`} style={{ paddingLeft: 24 }}>
                          <button type="button" className="resp-pick" aria-current={active ? 'true' : undefined} onClick={() => choose(row.bookId)}>
                            <span className="resp-node-name">{row.bookName}</span>
                            <span className="resp-scope">{row.lockedThrough ? `Locked ${row.lockedThrough}` : 'Not locked'}</span>
                            {flags > 0 && <span className="resp-tag">{flags} flagged</span>}
                          </button>
                        </div>
                        {open && bookPositions.length > 0 && (
                          <ul role="group" aria-label={`Positions in ${row.bookName}`}>
                            {bookPositions.map((position) => {
                              const open = position.id === positionId;
                              const on = open && !lotId;
                              return (
                                <li key={position.id} role="treeitem" aria-selected={on}>
                                  <div className={`resp-node${on ? ' is-selected' : ''}`} style={{ paddingLeft: 40 }}>
                                    <button type="button" className="resp-pick" aria-current={on ? 'true' : undefined} onClick={() => choosePosition(row.bookId, position.id)}>
                                      <span className="resp-node-name">{position.name}</span>
                                      {position.detail && <span className="acct-held">{position.detail}</span>}
                                    </button>
                                  </div>
                                  {open && positionLots.length > 0 && (
                                    <ul role="group" aria-label={`Tax lots of ${position.name}`}>
                                      {positionLots.map((lot) => {
                                        const picked = lot.id === lotId;
                                        return (
                                          <li key={lot.id} role="treeitem" aria-selected={picked}>
                                            <div className={`resp-node${picked ? ' is-selected' : ''}`} style={{ paddingLeft: 56 }}>
                                              <button type="button" className="resp-pick" aria-current={picked ? 'true' : undefined} onClick={() => chooseLot(row.bookId, position.id, lot.id)}>
                                                <span className="resp-node-name">{lotLabel(lot)}</span>
                                                <span className="resp-scope">{Number(lot.face) > 0 ? <Fig name={`${lotLabel(lot)}, face held`} value={Number(lot.face)} formula="Face the lot holds now: its original face plus PIK capitalized, less every relief (accounting.lots)." /> : 'Closed'}</span>
                                              </button>
                                            </div>
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
            {!loading && books.length === 0 && <li className="resp-tree-note">No book is set up yet. Choose Set up a book.</li>}
            {!loading && listedFacilities.length > 0 && (
              <li role="treeitem" aria-expanded aria-selected={false}>
                <div className="resp-node resp-node-type">
                  <span className="resp-node-name acct-branch">Facilities</span>
                  <span className="resp-scope"><Text name="Facilities" value={listedFacilities.length} formula="The number of facilities held by any book, in the view scope." /></span>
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

        <div className="resp-pane resp-detail" aria-live="polite">
          {workflow ? (
            <>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !workflowsView ? (
                <div className="resp-note">Loading…</div>
              ) : (
                <WorkflowsPanel item={workflow} view={workflowsView} step={workflowStep} onItem={(item) => chooseWorkflow(item)} onStep={setWorkflowStep} planned={planned}
                  onPreview={previewWorkflow} onBooked={refresh} onWindow={setRollWindow} onGo={goFromInbox} rollContract={rollContract}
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
              <h2 className="resp-detail-title">{facilitySummary?.name || facilityView?.view.security.name || 'Loading…'}</h2>
              <div className="acct-controls">
                {facilityBases.length > 1 && (
                  <label className="sup-field">
                    <span>Basis</span>
                    <select className="text-input" value={facilityView?.view.basis || basis || ''} onChange={(event) => chooseBasis(event.target.value)}>
                      {facilityBases.map((code) => <option key={code} value={code}>{code}</option>)}
                    </select>
                  </label>
                )}
                <PeriodControls from={from} to={to} onChange={setPeriod} />
              </div>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !facilityView ? (
                <div className="resp-note">Loading the facility…</div>
              ) : (
                <FacilityPanel view={facilityView.view} tabs={facilityShown || facilityView.tabs} tab={facilityTab} onTab={setFacilityTab} onOpen={choosePosition} onLot={(book, position, lot) => chooseLot(book, position, lot, facilityView.view.basis || null)} onChanged={refresh} account={account} onAccount={chooseAccount} />
              )}
            </>
          ) : !bookId ? (
            <BooksPanel books={books} loading={loading} outsideScope={outsideScope} onChoose={choose} />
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
              </div>
              {detailError ? (
                <div role="alert" className="resp-note resp-error">{detailError}</div>
              ) : !positionView ? (
                <div className="resp-note" role="status">{knownNote(known) || 'Loading the position…'}</div>
              ) : (
                <PositionPanel view={positionView.view} tabs={positionShown || positionView.tabs} tab={positionTab} onTab={setPositionTab} onFacility={chooseFacility} onLot={(lot) => chooseLot(summary.bookId, positionId, lot)} account={account} onAccount={chooseAccount} />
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
              </div>
              {view?.asKnown && (
                <p className="resp-note acct-known" role="status">The books as known at <Text name="Known at" value={new Date(view.asKnown.knowledgeAt).toLocaleString()} formula="The Known date in the top bar: these books were worked out from the values, links, coverage, locks, posted entries and manual events on record then. A booking recorded later is not in them." />. Set Known to now to change them.</p>
              )}
              {!view?.asKnown && view?.lastRun && to > view.lastRun.finishedAt.slice(0, 10) && (
                <p className="resp-note">Books run through <Text name="Books run through" value={view.lastRun.finishedAt.slice(0, 10)} formula="The day the last run finished: the engine works out each day up to the day it runs. Days after it, up to As Of, carry the last balances." />; As Of is later.</p>
              )}
              <div className="da-tabs" role="tablist">
                {ACCOUNTING_TAB_KEYS.map((key) => (
                  <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>
                    {ACCOUNTING_TAB_INFO[key].label}
                  </button>
                ))}
              </div>
              {bookError ? (
                <div role="alert" className="resp-note resp-error">{bookError}</div>
              ) : !view || !bookTabs ? (
                <div className="resp-note" role="status">{knownNote(known) || 'Loading the ledger…'}</div>
              ) : (
                <>
                  <div hidden={tab !== 'overview'}><BookOverviewTab tabs={bookTabs} onOpen={(id) => choosePosition(view.bookId, id)} onTab={setTab} /></div>
                  <div hidden={tab !== 'today'}><TodayTab view={view} tabs={bookTabs} dates={dates} onChanged={refresh} /></div>
                  <div hidden={tab !== 'positions'}><PositionsTab tabs={bookTabs} onOpen={(id) => choosePosition(view.bookId, id)} /></div>
                  <div hidden={tab !== 'rollforward'}><RollforwardTab tabs={bookTabs} onOpen={(id) => choosePosition(view.bookId, id)} /></div>
                  <div hidden={tab !== 'transactions'}><TransactionsTab tabs={bookTabs} onOpen={(id) => choosePosition(view.bookId, id)} onRollBack={view.canManage && !view.asKnown ? setRollingBack : undefined} /></div>
                  <div hidden={tab !== 'pnl'}><PnlTab tabs={bookTabs} /></div>
                  <div hidden={tab !== 'trialBalance'}><TrialBalanceTab tabs={bookTabs} account={account} onAccount={chooseAccount} /></div>
                  <div hidden={tab !== 'journal'}><JournalTab tabs={bookTabs} /></div>
                  <div hidden={tab !== 'borrowings'}><BorrowingsTab tabs={bookTabs} /></div>
                  <div hidden={tab !== 'lots'}><TaxLotsTab tabs={bookTabs} onLot={(position, lot) => chooseLot(view.bookId, position, lot)} /></div>
                  <div hidden={tab !== 'coverage'}><CoverageTab view={view} tabs={bookTabs} onChanged={refresh} /></div>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {rollingBack && <RollBackTransaction flow={rollingBack} onClose={() => setRollingBack(null)} onDone={refresh} />}
      {settingUp && (
        <SetUpDialog
          bases={allBases}
          onClose={() => setSettingUp(false)}
          onDone={async (id) => {
            setSettingUp(false);
            await loadList();
            choose(id);
          }}
        />
      )}
    </div>
  );
}

/** The period's start; it ends at the top bar's As Of. */
function PeriodControls({ from, to, onChange }: { from: string; to: string; onChange: (from: string) => void }) {
  return (
    <>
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

function BooksPanel({ books, loading, outsideScope, onChoose }: { books: AccountingBookSummary[]; loading: boolean; outsideScope: number; onChoose: (id: string) => void }) {
  const tab = accountingBooksTab(loading ? null : books, outsideScope);
  return (
    <>
      <h2 className="resp-detail-title">All books</h2>
      {outsideScope > 0 && <p className="resp-note"><Text name="Books outside the view scope" value={outsideScope} formula="Books the client keeps that the view scope picked in the top bar leaves out of this list." /> {outsideScope === 1 ? 'book is' : 'books are'} outside the view scope and not listed.</p>}
      {loading ? (
        <div className="resp-note">Loading…</div>
      ) : books.length === 0 ? (
        <div className="resp-note">No book is set up yet. Choose Set up a book to account for a fund on the Cash basis.</div>
      ) : (
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr><th>Book</th><th>Basis</th><th>Coverage</th><th>Starts</th><th>Locked through</th><th>Last run</th><th className="num">Flags</th><th className="num">Events since run</th></tr>
            </thead>
            <tbody>
              {books.map((book) => (
                <tr key={`${book.bookId}:${book.basis}`} className="acct-link" onClick={() => onChoose(book.bookId)}>
                  <td><button type="button" className="acct-linkbtn" onClick={() => onChoose(book.bookId)}>{book.bookName}</button></td>
                  <td>{book.basis}</td>
                  <td>{COVERAGE_LABELS[book.mode]}</td>
                  <td>{book.startsOn}</td>
                  <td>{book.lockedThrough || 'Not locked'}</td>
                  <td>{book.lastRun ? new Date(book.lastRun.finishedAt).toLocaleString() : 'Never'}</td>
                  <td className="num"><Text name={`${book.bookName} flags`} value={book.lastRun?.flags ?? 0} formula="What the last run flagged on this basis." /></td>
                  <td className="num"><Text name={`${book.bookName} events since run`} value={book.eventsSinceRun} formula="Events recorded or changed since the last run finished." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function TodayTab({ view, tabs, dates, onChanged }: { view: AccountingBookView; tabs: AccountingTabs; dates: AccountingDates; onChanged: () => Promise<void> }) {
  const data = tabs.today.data!;
  const [through, setThrough] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const suggested = view.lockedThrough ? null : data.accountingStarts;
  const lockable = view.canManage && data.coverage !== COVERAGE_LABELS.REPORTING_ONLY;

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
    if (!through) return;
    setBusy(true);
    const result = await lockAccountingDay(view.bookId, view.basis, through, note.trim() || null);
    setBusy(false);
    setMessage(result.error || `Locked through ${through}.`);
    if (!result.error) {
      setThrough('');
      setNote('');
      await onChanged();
    }
  }

  return (
    <div className="acct-tab">
      <Section title="Where the book stands">
        <dl className="sup-facts">
          <dt>Coverage</dt><dd>{data.coverage}</dd>
          <dt>Accounting starts</dt><dd>{data.accountingStarts || 'Not set'}</dd>
          <dt>Locked through</dt><dd>{data.lockedThrough || 'Not locked yet'}</dd>
          <dt>Open days with entries</dt><dd>{data.openDaysWithEntries.length ? `${data.openDaysWithEntries.length} (${data.openDaysWithEntries[0]} to ${data.openDaysWithEntries[data.openDaysWithEntries.length - 1]})` : 'None in this period'}</dd>
          <dt>Last run</dt><dd>{data.lastRun ? `${new Date(data.lastRun.finishedAt).toLocaleString()}: ${data.lastRun.events} events, ${data.lastRun.entries} entries, ${data.lastRun.priorDayAdjustments} prior-day adjustments` : 'Never run'}</dd>
          <dt>Changed since the run</dt><dd>{data.eventsChangedSinceLastRun} events</dd>
          {data.restatedBy && <>
            <dt>Restated by</dt>
            <dd><Fig name="P&L restated by the last run" value={data.restatedBy.pnlMoved} formula={`The P&L the last run moved, against the run before it (${new Date(data.restatedBy.since).toLocaleString()}), on ${data.restatedBy.daysMoved} ${data.restatedBy.daysMoved === 1 ? 'day' : 'days'} that run had computed: each day's P&L after less before, added up.`} /><small className="acct-sub">on {data.restatedBy.daysMoved} {data.restatedBy.daysMoved === 1 ? 'day' : 'days'}</small></dd>
          </>}
          <dt>Next step</dt><dd><strong>{data.nextStep}</strong></dd>
        </dl>
        {data.restatedBy && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <caption>What the last run restated</caption>
              <thead><tr><th>What</th><th>Dated</th><th>Recorded</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {data.restatedBy.backdated.length === 0 && <tr><td colSpan={4} className="resp-note">No event dated back: the days moved because terms, rates or policies changed.</td></tr>}
                {data.restatedBy.backdated.map((event, index) => (
                  <tr key={index}>
                    <td><Text name="Backdated event" value={`${event.change}: ${event.type}${event.position ? `, ${event.position}` : ''}`} formula={`An event recorded or changed since the run before, dated before it${event.label ? `: ${event.label}` : ''}.`} /></td>
                    <td><Text name="Dated" value={event.effectiveDate} formula="The day the event is effective: the books from it on were restated." /></td>
                    <td><Text name="Recorded" value={new Date(event.recordedAt).toLocaleString()} formula="When the event was recorded or changed." /></td>
                    <td className="num"><Fig name={`Amount, ${event.type}`} value={event.amount} formula="The event's cash amount." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="acct-table">
              <thead><tr><th>Day</th><th className="num">P&amp;L before</th><th className="num">P&amp;L after</th><th className="num">Moved</th></tr></thead>
              <tbody>
                {data.restatedBy.days.map((day) => (
                  <tr key={day.date}>
                    <td><Text name="Day restated" value={day.date} formula="A day the run before had computed whose P&L the last run moved." /></td>
                    <td className="num"><Fig name={`P&L before, ${day.date}`} value={day.before} formula="The day's P&L as the run before computed it: its income and expense lines, a prior-day adjustment counted on the day it adjusts." /></td>
                    <td className="num"><Fig name={`P&L after, ${day.date}`} value={day.after} formula="The day's P&L as the last run computed it." /></td>
                    <td className="num"><Fig name={`Moved, ${day.date}`} value={day.moved} formula="After less before." /></td>
                  </tr>
                ))}
                {data.restatedBy.daysLeftOut > 0 && <tr><td colSpan={4} className="resp-note">{data.restatedBy.daysLeftOut} more days moved; the first 60 are shown.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {view.canManage && (
        <Section title="Run and lock">
          <div className="acct-actions">
            <button type="button" className="btn" disabled={busy || !lockable} onClick={() => void run()}>Run the books</button>
          </div>
          <form className="acct-lock" onSubmit={(event) => void lock(event)}>
            <label className="sup-field">
              <span>Lock through</span>
              <input className="text-input" type="date" value={through} min={view.lockedThrough || undefined} max={today()} placeholder={suggested || ''} onChange={(event) => setThrough(event.target.value)} />
            </label>
            <label className="sup-field acct-grow">
              <span>Note</span>
              <input className="text-input" type="text" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional" />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy || !through || !lockable}>Lock days</button>
          </form>
          {message && <p className="resp-note" role="status">{message}</p>}
        </Section>
      )}
      <Section title={`Flags from the last run (${data.flags.total}, ${data.flags.blocking} blocking)`}>
        {data.flags.first.length === 0 ? (
          <p className="resp-note">Nothing flagged.</p>
        ) : (
          <table className="acct-table">
            <thead><tr><th>Flag</th><th>Position</th><th>What happened</th></tr></thead>
            <tbody>
              {data.flags.first.map((flag, index) => (
                <tr key={index}><td>{flag.blocking ? <strong>{flag.kind} (blocking)</strong> : flag.kind}</td><td>{flag.position || '—'}</td><td>{flag.message}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title={`Cash flows not taken (${data.cashFlowsNotTaken})`}>
        {data.cashFlowsNotTaken === 0 ? (
          <p className="resp-note">Every cash flow in the period was taken.</p>
        ) : (
          <table className="acct-table">
            <thead><tr><th>Why</th><th className="num">Cash flows</th></tr></thead>
            <tbody>{Object.entries(data.notTakenByReason).map(([reason, count]) => <tr key={reason}><td>{reason}</td><td className="num"><Text name={`Cash flows not taken: ${reason}`} value={count} formula="Cash flows in the period the engine did not take, for this reason." /></td></tr>)}</tbody>
          </table>
        )}
      </Section>
    </div>
  );
}

const MODES = ['REPORTING_ONLY', 'SHADOW', 'BOOK_OF_RECORD'] as const;

function CoverageForm({ bookId, bases, initial, onSaved }: { bookId: string; bases: Array<{ code: string; label: string; engineReady: boolean }>; initial?: { basis: string; mode: string; startsOn: string }; onSaved: () => Promise<void> | void }) {
  const [basis, setBasis] = useState(initial?.basis || bases.find((item) => item.engineReady)?.code || 'CASH');
  const [mode, setMode] = useState(initial?.mode || 'SHADOW');
  const [startsOn, setStartsOn] = useState(initial?.startsOn || monthStart(today()));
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

function CoverageTab({ view, tabs, onChanged }: { view: AccountingBookView; tabs: AccountingTabs; onChanged: () => Promise<void> }) {
  const data = tabs.coverage.data!;
  const current = view.coverage.find((row) => row.basis === view.basis && !row.positionId);
  return (
    <div className="acct-tab">
      <Section title="Coverage in force">
        <table className="acct-table">
          <thead><tr><th>Basis</th><th>Applies to</th><th>Coverage</th><th>Starts</th><th>Note</th></tr></thead>
          <tbody>{data.rows.map((row, index) => <tr key={index}><td>{row.basis}</td><td>{row.position}</td><td>{row.mode}</td><td>{row.startsOn}</td><td>{row.note || '—'}</td></tr>)}</tbody>
        </table>
      </Section>
      {view.canManage && (
        <Section title="Change coverage">
          <CoverageForm bookId={view.bookId} bases={view.setup.bases} initial={current ? { basis: current.basis, mode: current.mode, startsOn: current.startsOn } : undefined} onSaved={onChanged} />
        </Section>
      )}
      <Section title="Bases">
        <table className="acct-table">
          <thead><tr><th>Basis</th><th>Kept</th></tr></thead>
          <tbody>{data.bases.map((row) => <tr key={row.basis}><td>{row.label}</td><td>{row.kept}</td></tr>)}</tbody>
        </table>
      </Section>
    </div>
  );
}

function SetUpDialog({ bases, onClose, onDone }: { bases: Array<{ code: string; label: string; engineReady: boolean }>; onClose: () => void; onDone: (bookId: string) => Promise<void> }) {
  const [funds, setFunds] = useState<Array<{ id: string; code: string; name: string }> | null>(null);
  const [fundId, setFundId] = useState('');
  useEffect(() => { void loadFunds().then(setFunds); }, []);
  return (
    <div className="rd-backdrop" role="presentation" onClick={onClose}>
      <div className="sup-dialog acct-dialog" role="dialog" aria-modal="true" aria-label="Set up a book" onClick={(event) => event.stopPropagation()}>
        <div className="sup-dialog-head">
          <h2>Set up a book</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        
        <label className="sup-field">
          <span>Fund</span>
          <select className="text-input" value={fundId} onChange={(event) => setFundId(event.target.value)}>
            <option value="">{funds ? 'Choose a fund' : 'Loading funds…'}</option>
            {(funds || []).map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
          </select>
        </label>
        {fundId && <CoverageForm bookId={fundId} bases={bases} onSaved={() => onDone(fundId)} />}
      </div>
    </div>
  );
}
