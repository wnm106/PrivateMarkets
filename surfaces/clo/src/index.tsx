'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { CLO_CSS } from './styles';
import { loadBook, loadDrift, loadOpportunities, type Book, type Drift, type Opportunities, type Vehicle } from './lib/data';
import { buildTabs, TAB_INFO, TABS, type TabKey } from './lib/publish';
import { recordPath } from './lib/binds';
import { fmtDay } from './lib/format';
import { headline } from './lib/view';
import { DerivationLayer, Empty, ErrorPanel, Loading } from './components/common';
import { Ribbon } from './components/Ribbon';
import { IndentureTab } from './components/IndentureTab';
import { COLLATERAL_VIEWS, CollateralTab, type CollateralView } from './components/CollateralTab';
import { KpiTab } from './components/KpiTab';
import { DriftTab } from './components/DriftTab';
import { LiabilitiesTab } from './components/LiabilitiesTab';
import { OpportunitiesTab } from './components/OpportunitiesTab';
import { MatrixTab } from './components/MatrixTab';
import { MODEL_VIEWS, ModelTab, type ModelView } from './components/ModelTab';
import { loadModel, type CloModel } from './lib/model';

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

  const vehicle = useMemo(() => book?.vehicles.find((x) => x.id === fundId) ?? null, [book, fundId]);
  // The Model tab shows only for a CLO with a model portfolio, and opens first while it warehouses or ramps up.
  const hasModel = Boolean(vehicle?.modelId);
  const shown = useMemo(() => TABS.filter((t) => t !== 'model' || hasModel), [hasModel]);
  const defaultTab: TabKey = hasModel && (vehicle?.phase === 'Warehouse' || vehicle?.phase === 'Ramp-up') ? 'model' : 'indenture';
  const tab: TabKey = (shown as readonly string[]).includes(tabParam || '') ? (tabParam as TabKey) : defaultTab;
  const [model, setModel] = useState<Slot<CloModel>>(empty);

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
  useEffect(() => {
    if (tab === 'opportunities') setOppsOpened(true);
    if (tab === 'kpis') setKpisOpened(true);
  }, [tab]);
  useEffect(() => { if (vehicle && oppsOpened && opps.key !== vehicle.id) void fetchOpps(vehicle.id); }, [vehicle, oppsOpened, opps.key, fetchOpps]);
  useEffect(() => { if (vehicle && kpisOpened && peers.key !== vehicle.id) void fetchPeers(vehicle.id); }, [vehicle, kpisOpened, peers.key, fetchPeers]);

  const driftData = vehicle && drift.key === vehicle.id ? drift.data : null;
  const oppsData = vehicle && opps.key === vehicle.id ? opps.data : null;
  const peersData = vehicle && peers.key === vehicle.id ? peers.data : null;
  const modelData = vehicle && model.key?.startsWith(vehicle.id) ? model.data : null;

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
    () => buildTabs({ book, vehicle, peers: peersData, drift: driftData, opportunities: oppsData, opportunitiesOpened: oppsOpened, model: modelData }),
    [book, vehicle, peersData, driftData, oppsData, oppsOpened, modelData],
  );
  host.usePublishTabs(tabs);

  // Only Opportunities carries a count; the other tab labels are plain names.
  const counts: Partial<Record<TabKey, string>> = vehicle ? {
    opportunities: oppsData ? String(oppsData.opportunities.length) : undefined,
  } : {};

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
                {counts[t] && <span className="x-count">{counts[t]}</span>}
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
        {tab === 'kpis' && <KpiTab asOf={book.asOfDate} v={vehicle} peers={peersData} peersLoading={peers.loading} peersError={peers.error} onRetry={() => void fetchPeers(vehicle.id)} />}
        {tab === 'matrix' && <MatrixTab key={vehicle.id} v={vehicle} asOf={book.asOfDate} onChanged={() => void load()} />}
        {tab === 'drift' && <DriftTab v={vehicle} drift={driftData} loading={drift.loading} error={drift.error} onRetry={() => void fetchDrift(vehicle.id)} />}
        {tab === 'liabilities' && <LiabilitiesTab v={vehicle} asOf={book.asOfDate} />}
        {tab === 'opportunities' && <OpportunitiesTab v={vehicle} asOf={book.asOfDate} data={oppsData} loading={opps.loading} error={opps.error} onRetry={() => void fetchOpps(vehicle.id)} />}
      </>
    );
  }

  return (
    <div className="view-fade da clo">
      <style>{CLO_CSS}</style>
      <DerivationLayer>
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
      </DerivationLayer>
    </div>
  );
}

export default defineSurface({ manifest, Component: CloManager });
