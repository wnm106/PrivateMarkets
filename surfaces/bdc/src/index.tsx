'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { BDC_CSS } from './styles';
import { loadBook, loadPortfolio, type Book, type Portfolio } from './lib/data';
import { buildTabs, TAB_INFO, TABS, type TabKey } from './lib/publish';
import { onFund, recordPath } from './lib/binds';
import { fmtDay } from './lib/format';
import { Bound, Empty, ErrorPanel, Loading } from './components/common';
import { Ribbon } from './components/Ribbon';
import { QuarterTab } from './components/QuarterTab';
import { EarningsTab } from './components/EarningsTab';
import { DividendsTab } from './components/DividendsTab';
import { TaxTab } from './components/TaxTab';
import { CapitalTab } from './components/CapitalTab';
import { ReturnsTab } from './components/ReturnsTab';
import { ExposureTab } from './components/ExposureTab';
import { LiquidityTab } from './components/LiquidityTab';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

function BdcSurface() {
  const host = useSurfaceHost();
  const [tabParam, setTabParam] = useUrlState('tab');
  const tab: TabKey = (TABS as readonly string[]).includes(tabParam || '') ? (tabParam as TabKey) : TABS[0];
  // The fund this surface is mounted for: a BDC's fund page hands the fund to it.
  const fundId = host.subject?.domainCode === 'FUND' ? host.subject.entityId : null;

  const [book, setBook] = useState<Book | null>(null);
  const [loading, setLoading] = useState(Boolean(fundId));
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  const load = useCallback(async () => {
    if (!fundId) return;
    const ticket = ++run.current;
    setError(null);
    setLoading(true);
    const r = await loadBook(host, fundId);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.book) { setError(r.error || 'Nothing came back.'); return; }
    setBook(r.book);
  }, [host, fundId]);

  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate, fundId]);

  // The fund's positions, limits and cash forecast, read the way the fund page reads them. Loaded
  // with the book, so the Returns, Exposure and Liquidity tabs publish whether or not they are open.
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [pfLoading, setPfLoading] = useState(false);
  const [pfError, setPfError] = useState<string | null>(null);
  const pfRun = useRef(0);
  const loadPf = useCallback(async () => {
    if (!fundId) return;
    const ticket = ++pfRun.current;
    setPfError(null);
    setPfLoading(true);
    const r = await loadPortfolio(host, fundId);
    if (ticket !== pfRun.current) return;
    setPfLoading(false);
    if (r.error || !r.portfolio) { setPfError(r.error || 'Nothing came back.'); return; }
    setPortfolio(r.portfolio);
  }, [host, fundId]);
  useEffect(() => { void loadPf(); }, [host.asOfDate, host.knowledgeDate, fundId]);

  const fund = book?.fund ?? null;
  const q = book?.latest ?? null;
  const ready = Boolean(fund?.isBdc && q);

  host.useCrumbs([
    { label: 'Fund surface', href: host.href('/fund-surface') },
    ...(fund ? [{ label: fund.name, href: host.basePath }, { label: TAB_INFO[tab].label }] : []),
  ]);
  host.usePublishFocus(fund && q ? {
    entityId: fund.id, entityName: fund.name, entityCode: fund.code, domainCode: 'FUND',
    summary: `Business development company${fund.ticker ? ` (${fund.ticker})` : ''}${fund.adviser ? ` advised by ${fund.adviser}` : ''}, latest quarter ${q.label}`,
    snapshot: {
      navPerShare: q.perShare.nav, niiPerShare: q.perShare.nii, baseCoveragePct: q.coverage.base, niiReturnOnEquityPct: q.yields.niiOnNav,
      dividendYieldOnNavPct: q.yields.dividendOnNav, debtToEquity: book?.capital?.debtToEquity ?? null, assetCoveragePct: book?.capital?.assetCoverage ?? null,
    },
  } : null);
  // Compliance is Tools > Compliance's Results for the BDC and the funds under it (its sleeves).
  const compliance = host.useComplianceResults({ domainCode: 'FUND', entityIds: fundId ? [fundId] : [], includeDescendants: true, entityId: fundId, enabled: Boolean(fundId) });
  const tabs = useMemo(() => buildTabs({ book, portfolio, compliance: compliance.tab }), [book, portfolio, compliance.tab]);
  host.usePublishTabs(tabs);

  let body;
  if (!fundId) {
    body = (
      <Empty>
        This surface opens for one BDC. Open a business development company from the <a className="x-rec" href={host.href('/fund-surface')}>fund list</a>: a fund whose structure is Public BDC opens here.
      </Empty>
    );
  } else if (loading && !book) body = <Loading text="Reading the BDC's filed quarters and its financing…" />;
  else if (error && !book) body = <ErrorPanel message={`Could not load the BDC: ${error}`} onRetry={() => void load()} />;
  else if (!book || !fund || !ready) {
    body = (
      <Empty>
        {fund && !fund.isBdc
          ? 'This fund is not set up as a business development company, so there is nothing to show here. '
          : 'This BDC has no filed quarter on or before the As Of date, so there is nothing to show yet. '}
        <a className="x-rec" href={host.href(recordPath.fund(fundId))}>Open the fund page</a>.
      </Empty>
    );
  } else {
    body = (
      <>
        <div className="da-stick">
          <Ribbon book={book} />
          <div className="da-tabs x-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === TABS[0] ? null : t)}>
                {TAB_INFO[t].label}
              </button>
            ))}
          </div>
        </div>
        {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
        {book.errors.length > 0 && <p className="x-note">{book.errors.slice(0, 3).join('; ')}</p>}
        {tab === 'quarter' && <QuarterTab book={book} onTab={(t) => setTabParam(t === TABS[0] ? null : t)} />}
        {tab === 'earnings' && <EarningsTab book={book} />}
        {tab === 'dividends' && <DividendsTab book={book} />}
        {tab === 'returns' && <ReturnsTab book={book} portfolio={portfolio} loading={pfLoading} error={pfError} onRetry={() => void loadPf()} />}
        {tab === 'exposure' && <ExposureTab book={book} portfolio={portfolio} loading={pfLoading} error={pfError} onRetry={() => void loadPf()} />}
        {tab === 'liquidity' && <LiquidityTab book={book} portfolio={portfolio} />}
        {tab === 'tax' && <TaxTab book={book} />}
        {tab === 'capital' && <CapitalTab book={book} />}
        {tab === 'compliance' && (
          <host.ComplianceResults
            results={compliance}
            intro={`Every compliance rule ${fund.name} and the funds under it are scored for, RIC and BDC tests included. It is the Results grid from Tools > Compliance, at your As Of and Knowledge dates.`}
          />
        )}
      </>
    );
  }

  return (
    <div className="view-fade da bdc">
      <style>{BDC_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">{fund ? fund.name : 'BDC'}</span>{' '}
          {fund && (
            <span className="page-meta">
              {fund.ticker && <>· <Bound {...onFund(fund, 'ticker', 'Ticker')} value={fund.ticker}>{fund.exchange ? `${fund.exchange}: ` : ''}{fund.ticker}</Bound> </>}
              · BDC{fund.adviser && <> · advised by <Bound {...onFund(fund, 'adviser', 'Investment adviser')} value={fund.adviser}>{fund.adviser}</Bound></>}
              {book && ` · as of ${fmtDay(book.asOfDate)}`}
            </span>
          )}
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

export default defineSurface({ manifest, Component: BdcSurface });
