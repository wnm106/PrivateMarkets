'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { OPS_CSS } from './styles';
import { loadBook, scoreFacilities, type OperationsBook } from './lib/data';
import { buildTabs } from './lib/publish';
import { DUE_TAB, TAB_INFO, tabsFor, type TabKey } from './lib/tab-info';
import { buildTree, Ctx, dueToday, facilityView, parseScope, recFundOf, scopeKey, type Scope } from './lib/view';
import { loadCashRec, type CashRec } from './lib/cash-rec';
import { loadCashRules, type FinderStatus, type RuleBook } from './lib/cash-rules';
import { fmtDay, fmtUsd, label } from './lib/format';
import { ScopeTree } from './components/Tree';
import { CashRecTab, CashTab, FinancingTab, FundingTab, InvestorsTab, PaymentsTab, PositionsTab } from './components/HubTabs';
import { CalendarTab, CashLadderTab } from './components/PlanningTabs';
import { BorrowingBaseTab, CertificatesTab, ConcentrationTab, CovenantsTab, DrawsTab, EligibilityTab } from './components/FacilityTabs';
import { DueTodayTab } from './components/DueTodayTab';
import { CashRulesTab } from './components/CashRulesTab';
import { Derived, Spinner } from './components/common';
import { recordHref } from './lib/routes';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

function Operations() {
  const host = useSurfaceHost();
  const [item, setItem] = useUrlState('item');
  const [tabParam, setTabParam] = useUrlState('tab');
  const [book, setBook] = useState<OperationsBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scoring, setScoring] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const run = useRef(0);
  const scored = useRef(new Set<string>());

  const load = useCallback(async () => {
    const ticket = ++run.current;
    setLoading(true);
    setError(null);
    const r = await loadBook(host);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.book) { setError(r.error || 'Nothing came back.'); return; }
    setBook(r.book);
  }, [host]);
  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate]);

  const ctx = useMemo(() => (book ? new Ctx(book) : null), [book]);
  const scope = useMemo(() => (book ? parseScope(book, item) : { kind: 'firm' as const }), [book, item]);
  const onFacility = scope.kind === 'facility';
  const tabs = tabsFor(onFacility);
  const tab = (tabs as string[]).includes(tabParam || '') ? (tabParam as TabKey) : tabs[0];
  const facility = onFacility && ctx ? ctx.facility.get(scope.id) ?? null : null;
  const editable = host.permissions.includes('entity.write');

  /** Score a facility's rules once when it is opened and nothing is stored for the As Of date, as the deal's Borrowing base tab does. */
  const score = useCallback(async (facilityId: string) => {
    if (!book) return;
    setScoring(true); setScoreError(null);
    const failed = await scoreFacilities(host, book, [facilityId]);
    setScoring(false);
    if (failed) setScoreError(failed);
    await load();
  }, [book, host, load]);
  useEffect(() => {
    if (!book || !facility || !book.unscoredFacilityIds.includes(facility.id)) return;
    const key = `${facility.id}|${book.asOfDate}`;
    if (scored.current.has(key)) return;
    scored.current.add(key);
    void score(facility.id);
  }, [book, facility, score]);

  host.useCrumbs([{ label: 'Operations', href: host.basePath }, ...(ctx && scope.kind !== 'firm' ? [{ label: ctx.scopeLabel(scope) }] : []), ...(tab !== tabs[0] ? [{ label: TAB_INFO[tab].label }] : [])]);
  host.usePublishFocus(ctx && scope.kind !== 'firm' ? {
    entityId: scope.id,
    entityName: ctx.scopeLabel(scope),
    domainCode: scope.kind === 'fund' ? 'FUND' : scope.kind === 'account' ? 'BANK_ACCOUNT' : 'CREDIT_FACILITY',
    summary: `Selected in the Operations hub's tree.`,
  } : null);
  // The fund whose cash reconciliation the selection works on, read once it is chosen so the tab and the assistant both have it.
  const hubScope = useMemo<Scope>(() => (scope.kind === 'facility' && ctx ? { kind: 'fund', id: ctx.facility.get(scope.id)?.fundId ?? '' } : scope), [ctx, scope]);
  const recFund = ctx ? recFundOf(ctx, hubScope) : null;
  const [cashRec, setCashRec] = useState<CashRec | null>(null);
  const [recError, setRecError] = useState<string | null>(null);
  const recRun = useRef(0);
  const loadRec = useCallback(async () => {
    const ticket = ++recRun.current;
    if (!recFund) { setCashRec(null); setRecError(null); return; }
    const r = await loadCashRec(host, recFund);
    if (ticket !== recRun.current) return;
    setRecError(r.error);
    if (r.rec) setCashRec(r.rec);
  }, [host, recFund]);
  // The fund's match rules and the client's rule finder, read with the reconciliation so both tabs publish.
  const [cashRules, setCashRules] = useState<{ fundId: string; book: RuleBook; finder: FinderStatus | null } | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const rulesRun = useRef(0);
  const loadRules = useCallback(async () => {
    const ticket = ++rulesRun.current;
    if (!recFund) { setCashRules(null); setRulesError(null); return; }
    const r = await loadCashRules(host, recFund);
    if (ticket !== rulesRun.current) return;
    setRulesError(r.error);
    if (r.book) setCashRules({ fundId: recFund, book: r.book, finder: r.finder });
  }, [host, recFund]);
  useEffect(() => { setCashRec(null); setCashRules(null); void loadRec(); void loadRules(); }, [recFund, host.asOfDate, host.knowledgeDate]);
  const recSaved = useCallback(async () => { await Promise.all([loadRec(), loadRules()]); void load(); }, [loadRec, loadRules, load]);

  const published = useMemo(() => buildTabs({ book, scope, cashRec, cashRules }), [book, scope, cashRec, cashRules]);
  host.usePublishTabs(published);

  const tree = useMemo(() => (ctx ? buildTree(ctx) : null), [ctx]);
  const due = useMemo(() => (ctx ? dueToday(ctx, scope) : []), [ctx, scope]);
  const select = (key: string | null) => { setItem(key); if (Boolean(key?.startsWith('facility:')) !== onFacility) setTabParam(null); };
  const openTab = (next: string, nextItem: string | null) => { if (nextItem !== scopeKey(scope)) setItem(nextItem); setTabParam(next === DUE_TAB ? null : next); };

  let body;
  if (loading && !book) body = <div className="x-empty" role="status"><Spinner /> Reading every fund, account, facility and payment…</div>;
  else if (error && !book) body = <div className="x-error" role="alert">Could not load the operations book: {error} <button className="btn btn-sm" onClick={() => void load()}>Try again</button></div>;
  else if (!ctx || !tree) body = <div className="x-empty">Nothing came back.</div>;
  else {
    const fv = facility ? facilityView(ctx, facility) : null;
    body = (
      <div className="x-layout">
        <ScopeTree root={tree} selected={scopeKey(scope)} onSelect={select} />
        <div className="x-panel">
          <div className="da-stick">
            <header className="x-scopehead">
              <div>
                <span className="da-chip">{scope.kind === 'firm' ? 'Firm' : scope.kind === 'fund' ? 'Fund' : scope.kind === 'account' ? 'Bank account' : label(facility?.type ?? null)}</span>
                <h2>{scope.kind === 'firm' ? 'All funds' : scope.kind === 'fund' ? <a href={host.href(recordHref('FUND', scope.id))}>{ctx.scopeLabel(scope)}</a> : <a href={host.href(recordHref(scope.kind === 'account' ? 'BANK_ACCOUNT' : 'CREDIT_FACILITY', scope.id))}>{ctx.scopeLabel(scope)}</a>}</h2>
                {fv && <p>{fv.borrower}{fv.parent ? ` · under ${fv.parent}` : ''}{facility?.lender ? ` · ${facility.lender}` : ''} · commitment {fmtUsd(facility?.commitment)}</p>}
                {scope.kind === 'account' && <p>{ctx.fundName(ctx.account.get(scope.id)?.fundId)}</p>}
              </div>
              {onFacility && facility && (
                <button className="btn btn-sm" disabled={scoring} onClick={() => void score(facility.id)} title="Score the facility's rules again at the As Of date">{scoring ? <><Spinner />Scoring…</> : 'Score again'}</button>
              )}
            </header>
            <div className="da-tabs x-tabs" role="tablist">
              {tabs.map((t) => (
                <button key={t} role="tab" className={tab === t ? 'on' : ''} aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === tabs[0] ? null : t)}>
                  {TAB_INFO[t].label}{t === DUE_TAB && due.length > 0 && (
                    <Derived name="Items due" how={() => ({ title: 'Items due', value: String(due.length), formula: `Everything due for ${ctx.scopeLabel(scope)} at ${fmtDay(ctx.asOf)}, blocking first. Red when any item is blocking.`, rows: due.slice(0, 40).map((d) => ({ label: d.text, sub: TAB_INFO[d.tab as TabKey]?.label ?? d.tab, value: d.tone === 'breach' ? 'Blocking' : 'To watch' })), more: Math.max(0, due.length - 40) })}>
                      <span className={`x-count${due.some((d) => d.tone === 'breach') ? ' breach' : ''}`} aria-label={`${due.length} items`}>{due.length}</span>
                    </Derived>
                  )}
                </button>
              ))}
            </div>
          </div>
          {scoreError && <div className="x-error" role="alert">Could not score the facility: {scoreError}</div>}
          {error && <div className="x-error" role="alert">Could not refresh: {error}</div>}
          <div className={loading ? 'x-stale' : undefined} aria-busy={loading || undefined} role="tabpanel">
            {tab === DUE_TAB && <DueTodayTab ctx={ctx} scope={scope} onOpen={openTab} />}
            {tab === 'cash' && <CashTab ctx={ctx} scope={scope} />}
            {tab === 'positions' && <PositionsTab ctx={ctx} scope={scope} />}
            {tab === 'funding' && <FundingTab ctx={ctx} scope={scope} />}
            {tab === 'forecast' && <CashLadderTab ctx={ctx} scope={scope} editable={editable} onSaved={() => void load()} />}
            {tab === 'calendar' && <CalendarTab ctx={ctx} scope={scope} onOpen={(t, at) => openTab(t, at ?? scopeKey(scope))} />}
            {tab === 'investors' && <InvestorsTab ctx={ctx} scope={scope} />}
            {tab === 'financing' && <FinancingTab ctx={ctx} scope={scope} onOpen={(id) => { setItem(`facility:${id}`); setTabParam(null); }} />}
            {tab === 'payments' && <PaymentsTab ctx={ctx} scope={scope} />}
            {tab === 'cashRules' && (recFund
              ? <CashRulesTab rec={cashRec && cashRec.fundId === recFund ? cashRec : null} book={cashRules && cashRules.fundId === recFund ? cashRules.book : null} finder={cashRules?.finder ?? null} error={rulesError || recError} editable={editable} onSaved={recSaved} onRetry={() => { void loadRec(); void loadRules(); }} />
              : <div className="x-empty">Match rules belong to a fund. Choose a fund or one of its bank accounts in the tree, or choose a fund under Cash reconciliation.</div>)}
            {tab === 'cashRec' && <CashRecTab ctx={ctx} scope={scope} recFund={recFund} rec={cashRec} recError={recError} editable={editable} onSelectFund={(id) => setItem(`fund:${id}`)} onSaved={recSaved} onRetry={() => void loadRec()} />}
            {facility && tab === 'borrowingBase' && <BorrowingBaseTab ctx={ctx} facility={facility} scoring={scoring} onScore={() => void score(facility.id)} />}
            {facility && tab === 'eligibility' && <EligibilityTab ctx={ctx} facility={facility} scoring={scoring} onScore={() => void score(facility.id)} />}
            {facility && tab === 'concentration' && <ConcentrationTab ctx={ctx} facility={facility} scoring={scoring} onScore={() => void score(facility.id)} />}
            {facility && tab === 'covenants' && <CovenantsTab ctx={ctx} facility={facility} scoring={scoring} onScore={() => void score(facility.id)} />}
            {facility && tab === 'draws' && <DrawsTab ctx={ctx} facility={facility} />}
            {facility && tab === 'certificates' && <CertificatesTab ctx={ctx} facility={facility} />}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="view-fade da operations">
      <style>{OPS_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">Operations</span>{' '}
          <span className="page-meta">· Cash, funding, liquidity, financing and payments{book ? ` · as of ${fmtDay(book.asOfDate)}` : ''}</span>
        </div>
        <div className="x-headacts">
          {loading && book && <span className="x-refreshing" role="status"><Spinner />Reading again…</span>}
        </div>
      </header>
      {body}
    </div>
  );
}

export default defineSurface({ manifest, Component: Operations });
