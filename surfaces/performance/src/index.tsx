'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { PERF_CSS } from './styles';
import { loadBook, loadFundIds, loadIncome, type Book } from './lib/data';
import { incomeGroupBy, incomeStory, type IncomeData } from './lib/income';
import { contextFor } from './lib/view';
import { buildTabs } from './lib/publish';
import { TAB_INFO, TAB_MOVED, TABS, type TabKey } from './lib/tab-info';
import { fmtDay } from './lib/format';
import { heldOutFundIds } from './lib/signals';
import { fundsStory, investorStory, overviewStory, type PortfolioGroupBy } from './lib/stories';
import { BusyBar, ErrorPanel, Loading, Spinner } from './components/common';
import { OverviewTab } from './components/OverviewTab';
import { DealView, PortfolioTab, type DealLayout } from './components/PortfolioTab';
import { FundsTab, VehicleView, type FundsFilter } from './components/FundsTab';
import { InvestorsTab } from './components/InvestorsTab';
import { ExploreTab } from './components/ExploreTab';
import { IncomeTab } from './components/IncomeTab';
import { emptyPick } from './lib/pick-tree';
import { FIRM_SCOPE, resolveScope, scopeFundIds, scopeTree } from './lib/scope';
import { DEFAULT_SPEC, isDefaultSpec, queryKey, specRequest, STANDARD_PERIODS, type AdhocSpec } from './lib/adhoc';

const PERIOD_SHORT: Record<string, string> = { ITD: 'Inception', LTM: 'LTM', YTD: 'YTD', QTD: 'QTD' };

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

function Performance() {
  const host = useSurfaceHost();
  const [tabParam, setTabParam] = useUrlState('tab');
  const [periodParam, setPeriodParam] = useUrlState('period');
  const [dealParam, setDealParam] = useUrlState('deal');
  const [fundParam, setFundParam] = useUrlState('fund');
  const [groupParam, setGroupParam] = useUrlState('group');
  const [layoutParam, setLayoutParam] = useUrlState('layout');
  const [showParam, setShowParam] = useUrlState('show');
  const [lpParam, setLpParam] = useUrlState('lp');
  const [scopeParam, setScopeParam] = useUrlState('scope');
  const [basisParam, setBasisParam] = useUrlState('basis');
  const [incomeByParam, setIncomeByParam] = useUrlState('incomeBy');
  const incomeBy = incomeGroupBy(incomeByParam);
  const moved = tabParam ? TAB_MOVED[tabParam] : undefined;
  const tab: TabKey = moved ?? ((TABS as string[]).includes(tabParam || '') ? (tabParam as TabKey) : 'overview');
  const groupBy: PortfolioGroupBy = groupParam === 'fund' || groupParam === 'sector' ? groupParam : 'deal';
  const layout: DealLayout = layoutParam === 'fund' || layoutParam === 'matrix' ? layoutParam : 'tranche';
  const fundsFilter = (showParam || 'all') as FundsFilter;

  const [fundIds, setFundIds] = useState<string[] | null>(null);
  const [book, setBook] = useState<Book | null>(null);
  const [netBook, setNetBook] = useState<Book | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [spec, setSpec] = useState<AdhocSpec>(DEFAULT_SPEC);
  const [applied, setApplied] = useState<AdhocSpec>(DEFAULT_SPEC);
  const [adhocBook, setAdhocBook] = useState<Book | null>(null);
  const [adhocLoading, setAdhocLoading] = useState(false);
  const [adhocError, setAdhocError] = useState<string | null>(null);
  /** The book measured over the scope picked on Overview, kept with the scope it is for. */
  const [scoped, setScoped] = useState<{ key: string; book: Book | null; error: string | null } | null>(null);
  const scopeRun = useRef(0);
  const [scopeRetry, setScopeRetry] = useState(0);
  const run = useRef(0);
  const bookRun = useRef(0);

  /** Only the latest load lands: an earlier date that answers late neither shows nor ends the wait. */
  const load = useCallback(async () => {
    const ticket = ++bookRun.current;
    setError(null);
    setLoading(true);
    const funds = await loadFundIds(host);
    if (ticket !== bookRun.current) return;
    if (funds.error) { setError(funds.error); setLoading(false); return; }
    setFundIds(funds.ids);
    const r = await loadBook(host, funds.ids);
    if (ticket !== bookRun.current) return;
    setLoading(false);
    if (r.error || !r.book) { setError(r.error || 'Nothing came back.'); return; }
    setBook(r.book);
    // A family whose net TVPI is implausible is held out of pooled net: measure the firm again without it.
    const first = r.book.windows[0];
    const held = first ? heldOutFundIds(contextFor(r.book, first)) : [];
    setNetBook(null);
    if (held.length) {
      const ex = await loadBook(host, funds.ids, null, { excludeFundIds: held });
      if (ticket === bookRun.current && ex.book) setNetBook(ex.book);
    }
  }, [host]);

  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate]);

  /** The Explore selection. With nothing chosen it is the firm-wide book already loaded. */
  const measure = useCallback(async (next: AdhocSpec) => {
    const ticket = ++run.current;
    setApplied(next);
    setAdhocError(null);
    if (isDefaultSpec(next) || !fundIds || !book) { setAdhocBook(null); setAdhocLoading(false); return; }
    setAdhocLoading(true);
    const { filter, windows } = specRequest(next, book.asOfDate);
    const r = await loadBook(host, fundIds, windows, filter);
    if (ticket !== run.current) return;
    setAdhocLoading(false);
    if (r.error || !r.book) { setAdhocError(`Could not measure the selection: ${r.error || 'nothing came back'}.`); return; }
    setAdhocBook(r.book);
  }, [host, fundIds, book]);

  // Figures follow the view: a changed selection is measured shortly after the last change.
  useEffect(() => {
    if (queryKey(spec) === queryKey(applied)) { if (spec !== applied) setApplied(spec); return; }
    const timer = setTimeout(() => { if (spec.periods.length + spec.custom.length > 0 && !emptyPick(spec)) void measure(spec); }, 500);
    return () => clearTimeout(timer);
  }, [spec]);
  // A new As Of or Knowledge date measures the applied selection again.
  useEffect(() => { if (book && !isDefaultSpec(applied)) void measure(applied); }, [book]);

  const adhocResult = isDefaultSpec(applied) ? book : adhocBook;
  const window = book?.windows.find((w) => w.key === periodParam) ?? book?.windows[0] ?? null;
  const ctx = useMemo(() => (book && window ? contextFor(book, window) : null), [book, window]);
  const netWindow = netBook?.windows.find((w) => w.key === window?.key);
  const netCtx = useMemo(() => (netBook && netWindow ? contextFor(netBook, netWindow) : null), [netBook, netWindow]);
  const heldOut = useMemo(() => (ctx ? fundsStory(ctx, { ctx: null, heldOut: [] }).views.filter((v) => v.heldOut).map((v) => v.family.label) : []), [ctx]);
  const scope = useMemo(() => ({ ctx: netCtx, heldOut }), [netCtx, heldOut]);
  const heldFunds = useMemo(() => (ctx ? heldOutFundIds(ctx) : []), [ctx]);

  // The Overview's scope: All funds, a family or a fund. A family or fund is measured as its own book.
  const where = useMemo(() => (ctx ? resolveScope(ctx, scopeParam) : FIRM_SCOPE), [ctx, scopeParam]);
  useEffect(() => {
    if (!book || where.level === 'firm' || !where.key) return;
    if (scoped?.key === where.key && scoped.book && scoped.book.asOfDate === book.asOfDate && scoped.book.knowledgeDate === book.knowledgeDate) return;
    const ticket = ++scopeRun.current;
    const key = where.key;
    setScoped({ key, book: null, error: null });
    void loadBook(host, scopeFundIds(book, where)).then((r) => {
      if (ticket === scopeRun.current) setScoped({ key, book: r.book, error: r.error });
    });
  }, [book, where.key, scopeRetry]);
  const scopedBook = where.level !== 'firm' && scoped?.key === where.key ? scoped.book : null;
  const scopedWindow = scopedBook?.windows.find((w) => w.key === window?.key) ?? scopedBook?.windows[0];
  const scopedCtx = useMemo(() => (scopedBook && scopedWindow ? contextFor(scopedBook, scopedWindow) : null), [scopedBook, scopedWindow]);
  const overviewCtx = where.level === 'firm' ? ctx : scopedCtx;
  const overviewNet = useMemo(() => (where.level === 'firm' ? scope : { ctx: null, heldOut: scopedCtx ? fundsStory(scopedCtx, { ctx: null, heldOut: [] }).views.filter((v) => v.heldOut).map((v) => v.family.label) : [] }), [where.level, scope, scopedCtx]);
  const tree = useMemo(() => (ctx ? scopeTree(ctx) : []), [ctx]);

  // Income by basis from the ledger, over the window the other tabs use. Read once the book is in,
  // whichever tab is open, so the assistant has every tab (docs/SURFACE_TABS.md).
  const [income, setIncome] = useState<{ key: string; data: IncomeData | null; error: string | null } | null>(null);
  const [incomeRetry, setIncomeRetry] = useState(0);
  const incomeRun = useRef(0);
  const incomeKey = book && window ? `${book.asOfDate}|${book.knowledgeDate}|${window.key}|${incomeRetry}` : null;
  useEffect(() => {
    if (!book || !window || !fundIds || !incomeKey) return;
    if (income?.key === incomeKey) return;
    const ticket = ++incomeRun.current;
    setIncome({ key: incomeKey, data: null, error: null });
    void loadIncome(host, book, window, fundIds).then((r) => {
      if (ticket === incomeRun.current) setIncome({ key: incomeKey, data: r.income, error: r.error });
    });
  }, [incomeKey]);
  const incomeData = income?.key === incomeKey ? income.data : null;
  const story = useMemo(() => (book && incomeData ? incomeStory(book, incomeData, basisParam, incomeBy) : null), [book, incomeData, basisParam, incomeBy]);

  // Portfolio is measured over the same pick as Overview, so its rows and totals tie to Overview's.
  const scopeUsed = tab === 'overview' || tab === 'portfolio';
  const scopeLoading = where.level !== 'firm' && !scopedCtx && !(scoped?.key === where.key && scoped.error);
  const dealId = tab === 'portfolio' && dealParam && (overviewCtx ? overviewCtx.group('DEAL', dealParam) : scopeLoading) ? dealParam : null;
  const fundId = tab === 'funds' && fundParam && ctx && (ctx.group('FUND', fundParam) || ctx.group('FAMILY', fundParam)) ? fundParam : null;
  const openTab = (t: TabKey) => { setDealParam(null); setFundParam(null); setTabParam(t === 'overview' ? null : t); };
  const openScope = (key: string | null) => { setDealParam(null); if (tab !== 'portfolio') setTabParam(null); setScopeParam(key); };
  const openDeal = (id: string) => { setFundParam(null); setTabParam('portfolio'); setDealParam(id); };
  const openFund = (id: string) => { setDealParam(null); setTabParam('funds'); setFundParam(id); };

  const sub = dealId ? (overviewCtx ?? ctx)?.group('DEAL', dealId)?.label : fundId ? (ctx?.group('FUND', fundId) ?? ctx?.group('FAMILY', fundId))?.label : null;
  const scopeCrumbs = tab === 'overview' && where.level !== 'firm' && where.familyId
    ? [
      { label: 'Overview', href: host.basePath },
      { label: ctx?.group('FAMILY', where.familyId)?.label ?? where.name, href: where.vehicleId ? `${host.basePath}?scope=${encodeURIComponent(where.familyId)}` : undefined },
      ...(where.vehicleId ? [{ label: where.name.replace(/^.*?: /, '') }] : []),
    ]
    : [];
  host.useCrumbs([
    { label: 'Performance', href: host.basePath },
    ...scopeCrumbs,
    ...(tab !== 'overview' ? [{ label: TAB_INFO[tab].label, href: sub ? `${host.basePath}?tab=${tab}` : undefined }] : []),
    ...(sub ? [{ label: sub }] : []),
  ]);
  host.usePublishFocus(null);
  const tabs = useMemo(() => buildTabs({ book, windowKey: window?.key ?? 'ITD', netBook, dealId, fundId, adhoc: { book: adhocResult, spec: applied, stale: queryKey(spec) !== queryKey(applied) }, overview: { scope: where.key, book: scopedBook }, income: { data: incomeData, basis: basisParam, groupBy: incomeBy } }), [book, window, netBook, dealId, fundId, adhocResult, applied, spec, where.key, scopedBook, incomeData, basisParam, incomeBy]);
  host.usePublishTabs(tabs);

  const exclude = lpParam === 'ex' && Boolean(netCtx);
  let body;
  if (loading && !book) body = <Loading text="Measuring every fund, deal and investor…" />;
  else if (error && !book) body = <ErrorPanel message={`Could not load performance: ${error}`} onRetry={() => void load()} />;
  else if (!book || !ctx) body = <ErrorPanel message="Nothing came back." onRetry={() => void load()} />;
  else {
    const investorCtx = exclude && netCtx ? netCtx : ctx;
    body = (
      <>
        {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
        <div className={loading ? 'x-stale' : undefined} aria-busy={loading || undefined}>
          {tab === 'overview' && (
            <OverviewTab tree={tree} selected={where.key} onScope={openScope}
              loading={where.level !== 'firm' && !scoped?.error}
              ctx={overviewCtx} netCtx={where.level === 'firm' ? netCtx : null}
              story={overviewCtx ? overviewStory(overviewCtx, overviewNet, where) : null}
              onTab={openTab} onDeal={openDeal} />
          )}
          {scopeUsed && where.level !== 'firm' && scoped?.key === where.key && scoped.error && <ErrorPanel message={`Could not measure ${where.name}: ${scoped.error}`} onRetry={() => setScopeRetry((n) => n + 1)} />}
          {tab === 'portfolio' && (dealId
            ? (overviewCtx ? <DealView ctx={overviewCtx} scope={where} dealId={dealId} layout={layout} onLayout={(l) => setLayoutParam(l === 'tranche' ? null : l)} onFund={openFund} /> : <Loading text="Measuring the funds you picked…" />)
            : <PortfolioTab tree={tree} selected={where.key} onScope={openScope} scope={where} loading={scopeLoading} ctx={overviewCtx}
              groupBy={groupBy} onGroupBy={(g) => setGroupParam(g === 'deal' ? null : g)} onDeal={openDeal} onFund={openFund} />)}
          {tab === 'funds' && (fundId
            ? <VehicleView ctx={ctx} fundId={fundId} onDeal={openDeal} />
            : <FundsTab ctx={ctx} netCtx={netCtx} story={fundsStory(ctx, scope)} filter={fundsFilter} onFilter={(f) => setShowParam(f === 'all' ? null : f)} onFund={openFund} />)}
          {tab === 'income' && (
            <IncomeTab story={story} loading={!incomeData && !income?.error} error={income?.key === incomeKey ? income.error : null}
              onRetry={() => setIncomeRetry((n) => n + 1)}
              onBasis={(code) => setBasisParam(story?.bases[0] && code === (story.bases.find((b) => b.kind === 'GAAP') ?? story.bases[0]).code ? null : code)}
              onGroupBy={(g) => setIncomeByParam(g === 'deal' ? null : g)} />
          )}
          {tab === 'investors' && <InvestorsTab ctx={investorCtx} story={investorStory(investorCtx, new Set(exclude ? [] : heldFunds), heldOut)} exclude={exclude} onExclude={(on) => setLpParam(on ? 'ex' : null)} />}
        </div>
        {tab === 'explore' && (
          <ExploreTab base={book} result={adhocResult} loading={adhocLoading} error={adhocError} spec={spec} applied={applied} heldOut={{ names: heldOut, fundIds: heldFunds }}
            onChange={setSpec}
            onRetry={() => void measure(spec)}
            onReset={() => { setSpec(DEFAULT_SPEC); }}
            onExcludeHeldOut={() => setSpec({ ...spec, funds: { mode: 'except', values: [...new Set([...(spec.funds.mode === 'except' ? spec.funds.values : []), ...heldFunds])] } })} />
        )}
      </>
    );
  }

  const title = tab === 'overview' ? (where.level === 'firm' ? 'All funds, firm aggregate' : where.name) : tab === 'portfolio' ? `${TAB_INFO[tab].label} · ${where.name}` : TAB_INFO[tab].label;
  const statementEnd = scopeUsed ? (overviewCtx ? overviewNetEnd(overviewCtx) : null) : ctx ? overviewNetEnd(ctx) : null;
  return (
    <div className="view-fade da performance">
      <style>{PERF_CSS}</style>
      <div className="da-stick">
        <header className="page-header x-head">
          <div className="page-title-block">
            <span className="page-title">Performance</span>{' '}
            <span className="page-meta">· {title}{book ? ` · gross as of ${fmtDay(window?.endDate ?? book.asOfDate)}` : ''}{statementEnd ? ` · net from LP statements to ${fmtDay(statementEnd)}` : ''}</span>
          </div>
          {tab !== 'explore' && (
            <div className="acct-presets" role="group" aria-label="Period">
              {STANDARD_PERIODS.map((p) => (
                <button key={p.key} type="button" className={(window?.key ?? 'ITD') === p.key ? 'is-on' : undefined} aria-pressed={(window?.key ?? 'ITD') === p.key} title={p.label} onClick={() => setPeriodParam(p.key === 'ITD' ? null : p.key)}>{PERIOD_SHORT[p.key]}</button>
              ))}
            </div>
          )}
          {loading && book && <span className="x-refreshing" role="status"><Spinner />Measuring again{host.asOfDate ? ` as of ${fmtDay(host.asOfDate)}` : ''}…</span>}
        </header>
        <div className="da-tabs x-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t} type="button" className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => openTab(t)}>{TAB_INFO[t].label}</button>
          ))}
        </div>
      </div>
      <BusyBar on={loading || adhocLoading} />
      {body}
    </div>
  );
}

/** The latest LP statement the firm's net runs to. */
function overviewNetEnd(ctx: ReturnType<typeof contextFor>): string | null {
  let latest: string | null = null;
  for (const a of ctx.book.accounts) for (const s of a.statements) if (s.periodEnd <= ctx.window.endDate && (!latest || s.periodEnd > latest)) latest = s.periodEnd;
  return latest;
}

export default defineSurface({ manifest, Component: Performance });
