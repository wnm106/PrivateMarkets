'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { SECURITY_CSS } from './styles';
import { loadSecurity, loadValuation, saveValuationMark, VALUES, type AssetClass, type SavedMark, type SecurityBook, type Valuation, type ValuationInputs } from './lib/data';
import { buildTabs, flagTab, TAB_INFO_BY_CLASS, TABS_BY_CLASS, type TabKey } from './lib/publish';
import { recordPath } from './lib/binds';
import { fmtDay } from './lib/format';
import { Empty, ErrorPanel, Loading, RecordLink } from './components/common';
import { Badge } from './components/ui';
import { Ribbon } from './components/Ribbon';
import { OverviewTab } from './components/OverviewTab';
import { TermsTab } from './components/TermsTab';
import { PositionsTab } from './components/PositionsTab';
import { RiskTab } from './components/RiskTab';
import { PerformanceTab } from './components/PerformanceTab';
import { CapitalTab, LookThroughTab, StatementsTab } from './components/FundTabs';
import { ValuationTab } from './components/ValuationTab';
import { AbsOverviewTab, AbsRibbon, CashflowsTab, CollateralTab, StructureTab } from './components/AbsTabs';
import { loadAbs, type AbsInputs, type AbsStructure } from './lib/abs';
import { CapTableTab, EquityFlowsTab, ExitTab, PeOverviewTab, PeRibbon } from './components/PeTabs';
import { loadPe, type PeInputs, type PeInvestment } from './lib/pe';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

const CLASS_LABEL: Record<AssetClass, string> = { LOAN: 'Loan', BOND: 'Bond', EQUITY: 'Equity', FUND: 'Fund interest', ABS: 'Asset-backed', PE: 'Private equity' };

/**
 * One security on the surface for its asset class. The page that mounts it (a security's address,
 * by the SECURITY_SURFACE handoffs) hands it the security; the asset class is the surface's own.
 */
export function SecuritySurface({ assetClass }: { assetClass: AssetClass }) {
  const host = useSurfaceHost();
  const tabs = TABS_BY_CLASS[assetClass];
  const info = TAB_INFO_BY_CLASS[assetClass];
  const [tabParam, setTabParam] = useUrlState('tab');
  const [section, setSection] = useUrlState('section');
  const [by, setBy] = useUrlState('by');
  const tab: TabKey = (tabs as readonly string[]).includes(tabParam || '') ? (tabParam as TabKey) : tabs[0];
  const goTab = (t: TabKey) => setTabParam(t === tabs[0] ? null : t);
  const securityId = host.subject?.domainCode === 'SECURITY' ? host.subject.entityId : null;

  const [book, setBook] = useState<SecurityBook | null>(null);
  const [loading, setLoading] = useState(Boolean(securityId));
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const load = useCallback(async () => {
    if (!securityId) return;
    const ticket = ++run.current;
    setError(null);
    setLoading(true);
    const r = await loadSecurity(host, securityId, assetClass);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.book) { setError(r.error || 'Nothing came back.'); return; }
    setBook(r.book);
  }, [host, securityId, assetClass]);
  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate, securityId]);

  // The valuation runs once the book is in, and again when the inputs change. Inputs live in the URL.
  const [valParam, setValParam] = useUrlState('val');
  const valInputs = useMemo<ValuationInputs | null>(() => { try { return valParam ? JSON.parse(valParam) as ValuationInputs : null; } catch { return null; } }, [valParam]);
  const [valuation, setValuation] = useState<Valuation | null>(null);
  const [valLoading, setValLoading] = useState(false);
  const [valError, setValError] = useState<string | null>(null);
  const valRun = useRef(0);
  const runValuation = useCallback(async (inputs: ValuationInputs | null) => {
    if (!securityId || !VALUES(assetClass)) return;
    const ticket = ++valRun.current;
    setValLoading(true);
    setValError(null);
    const r = await loadValuation(host, securityId, assetClass, inputs);
    if (ticket !== valRun.current) return;
    setValLoading(false);
    if (r.error || !r.valuation) { setValError(r.error || 'Nothing came back.'); return; }
    setValuation(r.valuation);
  }, [host, securityId, assetClass]);
  useEffect(() => { if (book?.security) void runValuation(valInputs); }, [book, valInputs]);
  const onRunValuation = (inputs: ValuationInputs | null) => {
    const next = inputs && Object.keys(inputs).length ? JSON.stringify(inputs) : null;
    if (next === valParam) void runValuation(inputs);
    else setValParam(next);
  };

  // An asset-backed class runs its projection (collateral, then the note waterfall) once the book is in, and again
  // when the inputs change. Inputs live in the URL, so a link opens the same run.
  const isAbs = assetClass === 'ABS';
  const [absParam, setAbsParam] = useUrlState('abs');
  const absInputs = useMemo<Partial<AbsInputs> | null>(() => { try { return absParam ? JSON.parse(absParam) as Partial<AbsInputs> : null; } catch { return null; } }, [absParam]);
  const [abs, setAbs] = useState<AbsStructure | null>(null);
  const [absLoading, setAbsLoading] = useState(false);
  const [absError, setAbsError] = useState<string | null>(null);
  const absRun = useRef(0);
  const runAbs = useCallback(async (inputs: Partial<AbsInputs> | null) => {
    if (!securityId || !isAbs) return;
    const ticket = ++absRun.current;
    setAbsLoading(true);
    setAbsError(null);
    const r = await loadAbs(host, securityId, inputs);
    if (ticket !== absRun.current) return;
    setAbsLoading(false);
    if (r.error || !r.abs) { setAbsError(r.error || 'Nothing came back.'); return; }
    setAbs(r.abs);
  }, [host, securityId, isAbs]);
  useEffect(() => { if (book?.security) void runAbs(absInputs); }, [book, absInputs]);
  const onRunAbs = (inputs: Partial<AbsInputs> | null) => {
    const next = inputs && Object.keys(inputs).length ? JSON.stringify(inputs) : null;
    if (next === absParam) void runAbs(inputs);
    else setAbsParam(next);
  };

  // A private equity class reads the company's cap table and steps its plan once the book is in, and again when
  // the exit inputs change. Inputs live in the URL, so a link opens the same run.
  const isPe = assetClass === 'PE';
  const [peParam, setPeParam] = useUrlState('pe');
  const peInputs = useMemo<Partial<PeInputs> | null>(() => { try { return peParam ? JSON.parse(peParam) as Partial<PeInputs> : null; } catch { return null; } }, [peParam]);
  const [pe, setPe] = useState<PeInvestment | null>(null);
  const [peLoading, setPeLoading] = useState(false);
  const [peError, setPeError] = useState<string | null>(null);
  const peRun = useRef(0);
  const runPe = useCallback(async (inputs: Partial<PeInputs> | null) => {
    if (!securityId || !isPe) return;
    const ticket = ++peRun.current;
    setPeLoading(true);
    setPeError(null);
    const r = await loadPe(host, securityId, inputs);
    if (ticket !== peRun.current) return;
    setPeLoading(false);
    if (r.error || !r.pe) { setPeError(r.error || 'Nothing came back.'); return; }
    setPe(r.pe);
  }, [host, securityId, isPe]);
  useEffect(() => { if (book?.security) void runPe(peInputs); }, [book, peInputs]);
  const onRunPe = (inputs: Partial<PeInputs> | null) => {
    const next = inputs && Object.keys(inputs).length ? JSON.stringify(inputs) : null;
    if (next === peParam) void runPe(inputs);
    else setPeParam(next);
  };

  // Saving the valuation shown as a mark. The server runs it again from the inputs in the URL, so what is saved is
  // what is on the screen; the book is then read again, so the mark and fair value show what the preference picked.
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedMark | null>(null);
  const onSaveMark = useCallback(async () => {
    if (!securityId) return;
    setSaving(true);
    setSaved(null);
    const r = await saveValuationMark(host, securityId, assetClass, valInputs);
    setSaving(false);
    setSaved(r);
    if (r.ok) void load();
  }, [host, securityId, assetClass, valInputs, load]);
  // A result belongs to the run it saved: new dates or inputs clear it.
  useEffect(() => { setSaved(null); }, [host.asOfDate, host.knowledgeDate, valParam, securityId]);

  const sec = book?.security ?? null;
  host.useCrumbs([
    { label: 'Securities', href: host.href('/securities') },
    ...(sec ? [{ label: sec.name, href: host.basePath }, { label: info[tab].label }] : []),
  ]);
  host.usePublishFocus(sec && book ? {
    entityId: sec.id, entityName: sec.name, entityCode: sec.code, domainCode: 'SECURITY',
    summary: `${CLASS_LABEL[assetClass]}${book.issuer ? ` issued by ${book.issuer.name}` : ''}, held by ${book.totals.funds} ${book.totals.funds === 1 ? 'fund' : 'funds'}`,
    snapshot: {
      heldFairValue: Math.round(book.totals.fairValue), funds: book.totals.funds,
      ...(book.debt ? { price: book.debt.price, yieldToMaturityPct: book.debt.yieldToMaturity.value, maturity: book.debt.maturity } : {}),
      ...(book.equity ? { price: book.equity.price, ownershipPct: book.equity.ownershipPct } : {}),
      ...(book.fund ? { adjustedNav: book.fund.adjustedNav, unfunded: book.fund.unfunded, tvpi: book.fund.tvpi } : {}),
      ...(abs?.ok ? { nextPaymentToUs: abs.held.nextPayment, sharePct: abs.held.sharePct, vehicle: abs.vehicle?.name ?? null } : {}),
      ...(pe?.ok ? { company: pe.company?.name ?? null, enterpriseValue: pe.company?.enterpriseValueNow ?? null, ourFdPct: pe.ownership.ourFdPct, valueThroughWaterfall: Math.round(pe.ours.valueNow), irrProjected: pe.ours.irrProjected } : {}),
    },
  } : null);
  const published = useMemo(() => buildTabs(assetClass, book, valuation, abs, pe), [assetClass, book, valuation, abs, pe]);
  host.usePublishTabs(published);

  const flagsOn = (key: TabKey) => (book?.flags ?? []).filter((f) => flagTab(assetClass, f.area) === key);

  let body;
  if (!securityId) {
    body = <Empty>This surface opens for one security. Open a security from <a className="x-rec" href={host.href('/securities')}>Securities</a> or from a fund&apos;s positions.</Empty>;
  } else if (loading && !book) body = <Loading text="Reading the security, its positions and its cash flows…" />;
  else if (error && !book) body = <ErrorPanel message={`Could not load the security: ${error}`} onRetry={() => void load()} />;
  else if (!book || !sec) body = <Empty>No security with this id at the As Of date. <a className="x-rec" href={host.href(recordPath.security(securityId))}>Open the record</a>.</Empty>;
  else {
    const fund = book.fund;
    body = (
      <>
        {isAbs ? <AbsRibbon book={book} abs={abs} /> : isPe ? <PeRibbon book={book} pe={pe} /> : <Ribbon book={book} assetClass={assetClass} />}
        <div className="da-tabs x-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={info[t].purpose} onClick={() => goTab(t)}>
              {info[t].label}
            </button>
          ))}
        </div>
        {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
        {book.errors.length > 0 && <p className="x-note" style={{ marginTop: 8 }}>Some figures could not be read: {book.errors.slice(0, 3).join('; ')}</p>}
        {tab === 'overview' && !isAbs && !isPe && <OverviewTab book={book} assetClass={assetClass} flags={flagsOn('overview')} />}
        {tab === 'overview' && isPe && <PeOverviewTab book={book} pe={pe} error={peError} onRun={onRunPe} flags={flagsOn('overview')} />}
        {isPe && tab === 'captable' && <CapTableTab pe={pe} error={peError} onRun={onRunPe} />}
        {isPe && tab === 'equityflows' && <EquityFlowsTab pe={pe} error={peError} onRun={onRunPe} />}
        {isPe && tab === 'exit' && <ExitTab pe={pe} loading={peLoading} error={peError} onRun={onRunPe} />}
        {tab === 'overview' && isAbs && <AbsOverviewTab book={book} abs={abs} loading={absLoading} error={absError} onRun={onRunAbs} flags={flagsOn('overview')} />}
        {isAbs && tab === 'collateral' && <CollateralTab abs={abs} loading={absLoading} error={absError} onRun={onRunAbs} />}
        {isAbs && tab === 'structure' && <StructureTab abs={abs} loading={absLoading} error={absError} onRun={onRunAbs} />}
        {isAbs && tab === 'cashflows' && <CashflowsTab abs={abs} loading={absLoading} error={absError} onRun={onRunAbs} />}
        {tab === 'terms' && <TermsTab book={book} section={section} onSection={setSection} />}
        {tab === 'positions' && <PositionsTab book={book} assetClass={assetClass} flags={flagsOn('positions')} />}
        {tab === 'risk' && <RiskTab book={book} flags={flagsOn('risk')} />}
        {tab === 'performance' && <PerformanceTab book={book} flags={flagsOn('performance')} fund={assetClass === 'FUND'} />}
        {fund && tab === 'statements' && <StatementsTab book={book} f={fund} flags={flagsOn('statements')} />}
        {fund && tab === 'lookthrough' && <LookThroughTab f={fund} flags={flagsOn('lookthrough')} by={by} onBy={setBy} />}
        {fund && tab === 'capital' && <CapitalTab book={book} f={fund} flags={flagsOn('capital')} />}
        {tab === 'valuation' && <ValuationTab book={book} assetClass={assetClass} valuation={valuation} inputs={valInputs} loading={valLoading} error={valError} onRun={onRunValuation} save={{ saving, result: saved, onSave: () => void onSaveMark() }} />}
      </>
    );
  }

  return (
    <div className="view-fade da security">
      <style>{SECURITY_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">{sec ? sec.name : CLASS_LABEL[assetClass]}</span>
          <Badge tone="plain">{CLASS_LABEL[assetClass]}</Badge>{' '}
          {sec && book && (
            <span className="page-meta">
              {book.issuer && <>· <RecordLink path={recordPath.issuer(book.issuer.id)}>{book.issuer.name}</RecordLink> </>}
              {sec.currency && <>· {sec.currency} </>}
              · as of {fmtDay(book.asOfDate)}
            </span>
          )}
        </div>
        <span className="x-headacts">
          {loading && book && <span className="x-note" role="status">Refreshing…</span>}
          {securityId && <a className="btn btn-sm" href={host.href(recordPath.security(securityId))} title="The security's record: every attribute with its sources and conflicts">Open record</a>}
        </span>
      </header>
      {body}
    </div>
  );
}
