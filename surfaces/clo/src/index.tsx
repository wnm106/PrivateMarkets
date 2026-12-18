'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { CLO_CSS } from './styles';
import { loadBook, loadDrift, loadOpportunities, type Book, type Drift, type Opportunities, type Opportunity, type Vehicle } from './lib/data';
import { buildTabs, TAB_INFO, TABS, type TabKey } from './lib/publish';
import { recordPath } from './lib/binds';
import { fmtDay } from './lib/format';
import { headline } from './lib/view';
import { Empty, ErrorPanel, Loading } from './components/common';
import { Ribbon } from './components/Ribbon';
import { IndentureTab } from './components/IndentureTab';
import { COLLATERAL_VIEWS, CollateralTab, type CollateralView } from './components/CollateralTab';
import { COMPARE_VIEWS, KpiTab, type CompareView } from './components/KpiTab';
import { DriftTab } from './components/DriftTab';
import { LiabilitiesTab } from './components/LiabilitiesTab';
import { OpportunitiesTab } from './components/OpportunitiesTab';
import { MatrixTab } from './components/MatrixTab';
import { MODEL_VIEWS, ModelTab, type ModelView } from './components/ModelTab';
import { loadModel, type CloModel } from './lib/model';
import { HypoTab, type ChatMessage } from './components/HypoTab';
import { OverridesTab } from './components/OverridesTab';
import { clearOverride, loadOverrides, setOverride, type OverridesData } from './lib/overrides';
import { deleteHypo, loadHypo, loadHypos, saveHypo, searchSecurities, tradesSig, type Hypo, type HypoTrade, type SavedHypo } from './lib/hypo';
import { fmtPar, parseChat, tradeKey } from './lib/hypo-parse';
import { summaryText } from './lib/hypo-view';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

interface Slot<T> { key: string | null; data: T | null; loading: boolean; error: string | null }
const empty = <T,>(): Slot<T> => ({ key: null, data: null, loading: false, error: null });

function CloManager() {
  const host = useSurfaceHost();
  const [tabParam, setTabParam] = useUrlState('tab');
  const [viewParam, setViewParam] = useUrlState('mview');
  const [baselineId, setBaselineId] = useUrlState('baseline');
  const [cviewParam, setCviewParam] = useUrlState('cview');
  const [xviewParam, setXviewParam] = useUrlState('xview');
  const compareView: CompareView = (COMPARE_VIEWS as readonly string[]).includes(xviewParam || '') ? (xviewParam as CompareView) : COMPARE_VIEWS[0];
  const collateralView: CollateralView = (COLLATERAL_VIEWS as readonly string[]).includes(cviewParam || '') ? (cviewParam as CollateralView) : COLLATERAL_VIEWS[0];
  const modelView: ModelView = (MODEL_VIEWS as readonly string[]).includes(viewParam || '') ? (viewParam as ModelView) : MODEL_VIEWS[0];
  // The fund this surface is mounted for: a CLO fund's page hands the fund to it.
  const fundId = host.subject?.domainCode === 'FUND' ? host.subject.entityId : null;

  const [book, setBook] = useState<Book | null>(null);
  const [loading, setLoading] = useState(Boolean(fundId));
  const [error, setError] = useState<string | null>(null);
  const [drift, setDrift] = useState<Slot<Drift>>(empty);
  const [opps, setOpps] = useState<Slot<Opportunities>>(empty);
  const [peers, setPeers] = useState<Slot<Vehicle[]>>(empty);
  const [oppsOpened, setOppsOpened] = useState(false);
  const [kpisOpened, setKpisOpened] = useState(false);
  const run = useRef(0);
  // The Hypo: trades typed in the chat or promoted from an idea, and the pro forma scored for them.
  // They live here so they stay while another tab is open. Nothing is saved.
  const [trades, setTrades] = useState<HypoTrade[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hypo, setHypo] = useState<{ data: Hypo | null; loading: boolean; error: string | null }>({ data: null, loading: false, error: null });
  // The hypos kept for this CLO, and the open one. The open one's trades are kept as they change.
  const [hypos, setHypos] = useState<SavedHypo[]>([]);
  const [activeHypo, setActiveHypo] = useState<string | null>(null);
  const [hypoParam, setHypoParam] = useUrlState('hypo');
  const [save, setSave] = useState<{ state: 'idle' | 'saving' | 'saved' | 'error'; error: string | null }>({ state: 'idle', error: null });
  const activeRef = useRef<string | null>(null);
  const savedSig = useRef(tradesSig([]));
  const hypoLoaded = useRef(false);
  const initialHypo = useRef(hypoParam);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const resolved = useRef<Record<string, string>>({});
  const hypoRun = useRef(0);
  const replyNext = useRef(false);
  const msgId = useRef(0);
  const say = useCallback((from: ChatMessage['from'], text: string) => setMessages((m) => [...m, { id: ++msgId.current, from, text }]), []);

  const load = useCallback(async () => {
    if (!fundId) return;
    const ticket = ++run.current;
    setError(null);
    setLoading(true);
    const r = await loadBook(host, [fundId]);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.book) { setError(r.error || 'Nothing came back.'); return; }
    setBook(r.book);
    setDrift(empty());
    setOpps(empty());
    setPeers(empty());
  }, [host, fundId]);

  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate, fundId]);
  // Opening a CLO opens the hypo it was left on: the one in the link, else the one changed last.
  // Only a new CLO starts this again. A new host (new dates, the right-click panel opening) must not
  // clear the trades on screen: they may not be kept yet.
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => {
    setTrades([]); setMessages([]); setHypo({ data: null, loading: false, error: null }); resolved.current = {};
    setHypos([]); setActiveHypo(null); activeRef.current = null; hypoLoaded.current = false; savedSig.current = tradesSig([]); setSave({ state: 'idle', error: null });
    if (!fundId) return;
    let live = true;
    void loadHypos(hostRef.current, fundId).then((r) => {
      if (!live) return;
      hypoLoaded.current = true;
      if (r.error) { setSave({ state: 'error', error: `Could not read the kept hypos: ${r.error}` }); return; }
      setHypos(r.hypos);
      const pick = r.hypos.find((h) => h.id === initialHypo.current) ?? r.hypos[0] ?? null;
      if (!pick) return;
      activeRef.current = pick.id; setActiveHypo(pick.id); savedSig.current = tradesSig(pick.trades); setTrades(pick.trades);
    });
    return () => { live = false; };
  }, [fundId]);
  useEffect(() => { if (hypoLoaded.current) setHypoParam(activeHypo); }, [activeHypo, setHypoParam]);

  const vehicle = useMemo(() => book?.vehicles.find((x) => x.id === fundId) ?? null, [book, fundId]);
  // The Model tab shows only for a CLO with a model portfolio, and opens first while it warehouses or ramps up.
  const hasModel = Boolean(vehicle?.modelId);
  const shown = useMemo(() => TABS.filter((t) => t !== 'model' || hasModel), [hasModel]);
  const defaultTab: TabKey = hasModel && (vehicle?.phase === 'Warehouse' || vehicle?.phase === 'Ramp-up') ? 'model' : 'indenture';
  const tab: TabKey = (shown as readonly string[]).includes(tabParam || '') ? (tabParam as TabKey) : defaultTab;
  const [model, setModel] = useState<Slot<CloModel>>(empty);
  const [overrides, setOverrides] = useState<Slot<OverridesData>>(empty);

  // Drift warms after the book. Offered loans are scored, and the other CLOs read for the KPIs
  // comparison, only once their tab is opened.
  const fetchDrift = useCallback(async (id: string) => {
    setDrift({ key: id, data: null, loading: true, error: null });
    const r = await loadDrift(host, id);
    setDrift((s) => (s.key === id ? { key: id, data: r.drift, loading: false, error: r.error } : s));
  }, [host]);
  const fetchOpps = useCallback(async (id: string) => {
    setOpps({ key: id, data: null, loading: true, error: null });
    const r = await loadOpportunities(host, id);
    setOpps((s) => (s.key === id ? { key: id, data: r.opportunities, loading: false, error: r.error } : s));
  }, [host]);
  const fetchPeers = useCallback(async (id: string) => {
    setPeers({ key: id, data: null, loading: true, error: null });
    const r = await loadBook(host);
    setPeers((s) => (s.key === id ? { key: id, data: r.book?.vehicles ?? null, loading: false, error: r.error } : s));
  }, [host]);
  useEffect(() => { if (vehicle && drift.key !== vehicle.id) void fetchDrift(vehicle.id); }, [vehicle, drift.key, fetchDrift]);
  // The model warms with the book when the CLO has one; a baseline reads its targets as known then.
  const modelKey = vehicle?.modelId ? `${vehicle.id}|${baselineId || ''}|${book?.asOfDate}|${book?.knowledgeDate}` : null;
  const fetchModel = useCallback(async (id: string, key: string, keep: boolean) => {
    setModel((s) => ({ key, data: keep ? s.data : null, loading: true, error: null }));
    const r = await loadModel(host, id, baselineId || null);
    setModel((s) => (s.key === key ? { key, data: r.model ?? s.data, loading: false, error: r.error } : s));
  }, [host, baselineId]);
  useEffect(() => { if (vehicle && modelKey && model.key !== modelKey) void fetchModel(vehicle.id, modelKey, Boolean(model.data && model.key?.startsWith(vehicle.id))); }, [vehicle, modelKey, model.key, model.data, fetchModel]);
  // The overrides warm with the book: every tab reads the manager's values, and the assistant reads this tab when it is closed.
  const overridesKey = vehicle && book ? `${vehicle.id}|${book.asOfDate}|${book.knowledgeDate}` : null;
  const fetchOverrides = useCallback(async (id: string, key: string) => {
    setOverrides((s) => ({ key, data: s.key?.startsWith(id) ? s.data : null, loading: true, error: null }));
    const r = await loadOverrides(host, id);
    setOverrides((s) => (s.key === key ? { key, data: r.data ?? s.data, loading: false, error: r.error } : s));
  }, [host]);
  useEffect(() => { if (vehicle && overridesKey && overrides.key !== overridesKey) void fetchOverrides(vehicle.id, overridesKey); }, [vehicle, overridesKey, overrides.key, fetchOverrides]);
  // A change takes effect in every test: take the engine's answer again, with the list the change returned.
  const changeOverride = useCallback(async (run: () => Promise<{ data: OverridesData | null; error: string | null }>) => {
    const r = await run();
    if (r.error || !r.data) return r.error || 'Nothing came back.';
    setOverrides((s) => ({ key: s.key, data: r.data, loading: false, error: null }));
    await load();
    setPeers(empty());
    setOpps(empty());
    return null;
  }, [load]);
  useEffect(() => {
    if (tab === 'opportunities') setOppsOpened(true);
    if (tab === 'kpis') setKpisOpened(true);
  }, [tab]);
  useEffect(() => { if (vehicle && oppsOpened && opps.key !== vehicle.id) void fetchOpps(vehicle.id); }, [vehicle, oppsOpened, opps.key, fetchOpps]);
  useEffect(() => { if (vehicle && kpisOpened && peers.key !== vehicle.id) void fetchPeers(vehicle.id); }, [vehicle, kpisOpened, peers.key, fetchPeers]);

  // Keep the open hypo as its trades change, a moment after the last change. A first trade starts a new hypo.
  const tradesRef = useRef(trades);
  tradesRef.current = trades;
  const persist = useCallback(async () => {
    const cur = tradesRef.current;
    const sig = tradesSig(cur);
    if (!fundId || !hypoLoaded.current || sig === savedSig.current || (!activeRef.current && !cur.length)) return;
    setSave({ state: 'saving', error: null });
    const r = await saveHypo(host, { fundId, hypoId: activeRef.current, trades: cur });
    if (!r.hypo) { setSave({ state: 'error', error: `Could not keep the hypo: ${r.error}` }); return; }
    savedSig.current = sig; activeRef.current = r.hypo.id; setActiveHypo(r.hypo.id);
    setHypos((list) => [r.hypo!, ...list.filter((h) => h.id !== r.hypo!.id)]);
    setSave({ state: 'saved', error: null });
  }, [fundId, host]);
  const persistNow = useCallback(() => (saveChain.current = saveChain.current.then(persist, persist)), [persist]);
  useEffect(() => {
    if (!fundId || !hypoLoaded.current || tradesSig(trades) === savedSig.current || (!activeRef.current && !trades.length)) return;
    setSave({ state: 'saving', error: null });
    const timer = setTimeout(() => { void persistNow(); }, 700);
    return () => clearTimeout(timer);
  }, [trades, fundId, persistNow]);
  const openHypo = useCallback((h: SavedHypo | null) => {
    activeRef.current = h?.id ?? null; setActiveHypo(h?.id ?? null);
    const next = h?.trades ?? [];
    savedSig.current = tradesSig(next); resolved.current = {}; replyNext.current = false;
    setTrades(next); setMessages([]);
  }, []);
  const switchHypo = useCallback(async (id: string) => { await persistNow(); const h = hypos.find((x) => x.id === id); if (h) openHypo(h); }, [persistNow, hypos, openHypo]);
  const newHypo = useCallback(async () => { await persistNow(); openHypo(null); }, [persistNow, openHypo]);
  // Save: keep the open hypo under the name typed, with its trades as they are. With no name, a new hypo takes the default one.
  const saveNamed = useCallback(async (name: string) => {
    if (!fundId) return;
    const typed = name.trim();
    const current = hypos.find((h) => h.id === activeRef.current);
    setSave({ state: 'saving', error: null });
    await saveChain.current;
    const trades = tradesRef.current;
    const r = await saveHypo(host, activeRef.current
      ? { fundId, hypoId: activeRef.current, trades, ...(typed && typed !== current?.name ? { name: typed } : {}) }
      : { fundId, trades, ...(typed ? { name: typed } : {}) });
    if (!r.hypo) { setSave({ state: 'error', error: r.error }); return; }
    savedSig.current = tradesSig(trades);
    activeRef.current = r.hypo.id; setActiveHypo(r.hypo.id);
    setHypos((list) => [r.hypo!, ...list.filter((h) => h.id !== r.hypo!.id)]);
    setSave({ state: 'saved', error: null });
  }, [fundId, host, hypos]);
  const removeHypo = useCallback(async () => {
    const id = activeRef.current;
    if (!id) { openHypo(null); return; }
    const gone = hypos.find((h) => h.id === id);
    if (!window.confirm(`Delete ${gone ? `“${gone.name}”` : 'this hypo'} and its ${gone?.trades.length ?? 0} trade${gone?.trades.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
    await saveChain.current;
    const r = await deleteHypo(host, id);
    if (r.error) { setSave({ state: 'error', error: `Could not delete the hypo: ${r.error}` }); return; }
    const rest = hypos.filter((h) => h.id !== id);
    setHypos(rest); openHypo(rest[0] ?? null); setSave({ state: 'idle', error: null });
  }, [hypos, host, openHypo]);

  // The pro forma is scored again whenever a trade changes (or the dates do), a moment after the last change.
  const hypoFund = vehicle?.id ?? null;
  useEffect(() => {
    if (!hypoFund) return;
    if (!trades.length) { hypoRun.current += 1; setHypo({ data: null, loading: false, error: null }); return; }
    const ticket = ++hypoRun.current;
    setHypo((h) => ({ ...h, loading: true, error: null }));
    const timer = setTimeout(async () => {
      const r = await loadHypo(host, hypoFund, trades, resolved.current);
      if (ticket !== hypoRun.current) return;
      for (const l of r.hypo?.legs ?? []) if (l.key && l.securityId) resolved.current[l.key] = l.securityId;
      setHypo({ data: r.hypo ?? null, loading: false, error: r.error });
      if (replyNext.current) {
        replyNext.current = false;
        say('hypo', r.hypo ? summaryText(r.hypo) : `Could not score the trades: ${r.error}`);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [trades, hypoFund, book?.asOfDate, book?.knowledgeDate, host, say]);

  const addTrades = useCallback((added: HypoTrade[]) => {
    setTrades((cur) => {
      // One trade per security: a new one replaces the earlier one, by name or by the security it resolved to.
      const sameSecurity = (a: HypoTrade, b: HypoTrade) => a.key === b.key || Boolean((a.securityId ?? resolved.current[a.key]) && (a.securityId ?? resolved.current[a.key]) === (b.securityId ?? resolved.current[b.key]));
      return [...cur.filter((t) => !added.some((n) => sameSecurity(t, n))), ...added];
    });
  }, []);
  const onHypoSend = useCallback((text: string, picks: Record<string, string> = {}) => {
    say('you', text.trim());
    const p = parseChat(text, Object.keys(picks));
    if (p.command?.kind === 'clear') { setTrades([]); say('hypo', 'Cleared every trade.'); return; }
    if (p.command?.kind === 'undo') {
      if (!trades.length) { say('hypo', 'There is nothing to undo.'); return; }
      setTrades((cur) => cur.slice(0, -1)); say('hypo', `Removed ${trades[trades.length - 1].query}.`); return;
    }
    if (p.command?.kind === 'remove') {
      const key = tradeKey(p.command.query);
      const hit = trades.filter((t) => tradeKey(t.query).includes(key) || (hypo.data?.legs.find((l) => l.key === t.key)?.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '').includes(key));
      if (!hit.length) { say('hypo', `No trade in the list matches “${p.command.query}”.`); return; }
      setTrades((cur) => cur.filter((t) => !hit.includes(t))); say('hypo', `Removed ${hit.map((t) => t.query).join(', ')}.`); return;
    }
    if (!p.trades.length) { say('hypo', p.problems.join(' ') || 'No trade found.'); return; }
    // A name picked from the search list goes with its security, so it cannot be read as another.
    const picked = (q: string) => picks[q.trim().toLowerCase()] ?? null;
    addTrades(p.trades.map((t) => ({ key: tradeKey(t.query), query: t.query, securityId: picked(t.query), par: t.par, max: t.max, price: t.price, from: 'chat' as const })));
    replyNext.current = true;
    say('hypo', `Added ${p.trades.map((t) => `${t.max ? 'max buy' : t.par! > 0 ? `buy ${fmtPar(t.par!)}` : `sell ${fmtPar(-t.par!)}`} @${t.query}${t.price != null ? ` at ${t.price}` : ''}`).join(', ')}. Scoring…${p.problems.length ? ` Could not read: ${p.problems.join(' ')}` : ''}`);
  }, [trades, hypo.data, say, addTrades]);
  const setTradeSize = useCallback((key: string, par: number | null, max: boolean) => setTrades((cur) => cur.map((t) => (t.key === key ? { ...t, par, max } : t))), []);
  const searchHypoSecurities = useCallback(async (query: string) => (fundId ? (await searchSecurities(host, fundId, query)).list : []), [fundId, host]);
  const removeTrade = useCallback((key: string) => setTrades((cur) => cur.filter((t) => t.key !== key)), []);
  const pickSecurity = useCallback((key: string, securityId: string) => { resolved.current[key] = securityId; setTrades((cur) => cur.map((t) => (t.key === key ? { ...t, securityId } : t))); }, []);
  // An idea from the Opportunities tab: a max buy, or an explicit par, added to the hypo.
  const promote = useCallback((o: Opportunity, size: { par: number } | { max: true }) => {
    addTrades([{ key: `sec:${o.securityId}`, query: o.name, securityId: o.securityId, par: 'par' in size ? size.par : null, max: 'max' in size, price: null, from: 'idea' }]);
    say('hypo', `Added ${'max' in size ? 'max buy' : `buy ${fmtPar(size.par)}`} of ${o.name} from the ideas.`);
  }, [addTrades, say]);

  const driftData = vehicle && drift.key === vehicle.id ? drift.data : null;
  const oppsData = vehicle && opps.key === vehicle.id ? opps.data : null;
  const peersData = vehicle && peers.key === vehicle.id ? peers.data : null;
  const modelData = vehicle && model.key?.startsWith(vehicle.id) ? model.data : null;
  const overridesData = vehicle && overrides.key?.startsWith(vehicle.id) ? overrides.data : null;

  host.useCrumbs([
    { label: 'Fund surface', href: host.href('/fund-surface') },
    ...(vehicle ? [{ label: vehicle.name, href: host.basePath }, { label: TAB_INFO[tab].label }] : []),
  ]);
  host.usePublishFocus(vehicle ? {
    entityId: vehicle.id, entityName: vehicle.name, entityCode: vehicle.code, domainCode: 'FUND',
    summary: `CLO${vehicle.manager ? ` managed by ${vehicle.manager}` : ''}${vehicle.phase ? `, in its ${vehicle.phase.toLowerCase()} period` : ''}`,
    snapshot: {
      collateralPar: Math.round(vehicle.collateral.par), notesPar: Math.round(vehicle.collateral.notesPar),
      warf: headline(vehicle, 'WARF')?.value ?? null, was: headline(vehicle, 'WAS')?.value ?? null, wal: headline(vehicle, 'WAL')?.value ?? null,
      diversity: vehicle.diversity.score, breaches: vehicle.summary.breaches,
    },
  } : null);
  const tabs = useMemo(
    () => buildTabs({ book, vehicle, peers: peersData, drift: driftData, opportunities: oppsData, opportunitiesOpened: oppsOpened, model: modelData, hypo: { trades, result: hypo.data, saved: hypos, activeId: activeHypo }, overrides: overridesData }),
    [book, vehicle, peersData, driftData, oppsData, oppsOpened, modelData, trades, hypo.data, hypos, activeHypo, overridesData],
  );
  host.usePublishTabs(tabs);

  let body;
  if (!fundId) {
    body = (
      <Empty>
        This surface opens for one CLO. Open a CLO fund from the <a className="x-rec" href={host.href('/fund-surface')}>fund list</a>: a fund with a CLO transaction record opens here.
      </Empty>
    );
  } else if (loading && !book) body = <Loading text="Reading the CLO and scoring its tests…" />;
  else if (error && !book) body = <ErrorPanel message={`Could not load the CLO: ${error}`} onRetry={() => void load()} />;
  else if (!book || !vehicle) {
    body = (
      <Empty>
        This fund has no CLO transaction record, so there is nothing to show here. <a className="x-rec" href={host.href(recordPath.fund(fundId))}>Open the fund page</a>.
      </Empty>
    );
  } else {
    body = (
      <>
        <div className="da-stick">
          <Ribbon v={vehicle} asOf={book.asOfDate} />
          <div className="da-tabs x-tabs" role="tablist">
            {shown.map((t) => (
              <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === defaultTab ? null : t)}>
                {TAB_INFO[t].label}
              </button>
            ))}
          </div>
        </div>
        {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
        {book.errors.length > 0 && <p className="x-note">{book.errors.slice(0, 3).join('; ')}</p>}
        {tab === 'model' && (
          <ModelTab
            v={vehicle} model={modelData} loading={model.loading} error={model.error}
            onRetry={() => modelKey && void fetchModel(vehicle.id, modelKey, true)}
            view={modelView} setView={(next) => setViewParam(next === MODEL_VIEWS[0] ? null : next)}
            baselineId={baselineId} setBaselineId={setBaselineId}
            onChanged={() => modelKey && void fetchModel(vehicle.id, modelKey, true)}
          />
        )}
        {tab === 'indenture' && <IndentureTab key={vehicle.id} v={vehicle} asOf={book.asOfDate} />}
        {tab === 'collateral' && <CollateralTab key={vehicle.id} v={vehicle} view={collateralView} setView={(next) => setCviewParam(next === COLLATERAL_VIEWS[0] ? null : next)} />}
        {tab === 'kpis' && <KpiTab asOf={book.asOfDate} v={vehicle} peers={peersData} peersLoading={peers.loading} peersError={peers.error} onRetry={() => void fetchPeers(vehicle.id)} view={compareView} setView={(next) => setXviewParam(next === COMPARE_VIEWS[0] ? null : next)} />}
        {tab === 'matrix' && <MatrixTab key={vehicle.id} v={vehicle} asOf={book.asOfDate} onChanged={() => void load()} />}
        {tab === 'drift' && <DriftTab v={vehicle} drift={driftData} loading={drift.loading} error={drift.error} onRetry={() => void fetchDrift(vehicle.id)} />}
        {tab === 'liabilities' && <LiabilitiesTab v={vehicle} asOf={book.asOfDate} />}
        {tab === 'opportunities' && <OpportunitiesTab v={vehicle} asOf={book.asOfDate} data={oppsData} loading={opps.loading} error={opps.error} onRetry={() => void fetchOpps(vehicle.id)}
          hypo={trades} onPromote={promote} onDrop={(id) => removeTrade(`sec:${id}`)} onOpenHypo={() => setTabParam('hypo')} />}
        {tab === 'overrides' && (
          <OverridesTab
            key={vehicle.id} v={vehicle} asOf={book.asOfDate} data={overridesData} loading={overrides.loading} error={overrides.error}
            onRetry={() => overridesKey && void fetchOverrides(vehicle.id, overridesKey)}
            onSet={(a) => changeOverride(() => setOverride(host, { fundId: vehicle.id, ...a }))}
            onClear={(o) => changeOverride(() => clearOverride(host, { fundId: vehicle.id, entityId: o.entityId, attributeCode: o.attributeCode, from: book.asOfDate }))}
          />
        )}
        {tab === 'hypo' && (
          <HypoTab
            v={vehicle} trades={trades} hypo={hypo.data} loading={hypo.loading} error={hypo.error} messages={messages}
            hypos={hypos} activeId={activeHypo} save={save} onSwitch={(id) => void switchHypo(id)} onNew={() => void newHypo()} onSave={(n) => void saveNamed(n)} onDelete={() => void removeHypo()}
            onSend={onHypoSend} onSearch={searchHypoSecurities} onSet={setTradeSize} onRemove={removeTrade} onPick={pickSecurity}
            onClear={() => { setTrades([]); say('hypo', 'Cleared every trade.'); }}
            onRetry={() => setTrades((cur) => [...cur])}
          />
        )}
      </>
    );
  }

  return (
    <div className="view-fade da clo">
      <style>{CLO_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">{vehicle ? vehicle.name : 'CLO'}</span>{' '}
          <span className="page-meta">{vehicle ? `· CLO${book ? ` · as of ${fmtDay(book.asOfDate)}` : ''}` : ''}</span>
        </div>
        {fundId && (
          <a className="btn btn-sm" href={host.href(recordPath.fund(fundId))} title="The fund page: NAV, investors, capital activity and certification">
            Open fund page
          </a>
        )}
        {loading && book && <span className="x-note" role="status">Refreshing…</span>}
      </header>
      {body}
    </div>
  );
}

export default defineSurface({ manifest, Component: CloManager });
