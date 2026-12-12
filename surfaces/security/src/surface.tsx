'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { SECURITY_CSS } from './styles';
import { loadSecurity, type AssetClass, type SecurityBook } from './lib/data';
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

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

const CLASS_LABEL: Record<AssetClass, string> = { LOAN: 'Loan', BOND: 'Bond', EQUITY: 'Equity', FUND: 'Fund interest' };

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
    },
  } : null);
  const published = useMemo(() => buildTabs(assetClass, book), [assetClass, book]);
  host.usePublishTabs(published);

  const flagsOn = (key: TabKey) => (book?.flags ?? []).filter((f) => flagTab(assetClass, f.area) === key);
  const counts: Partial<Record<TabKey, number>> = {};
  for (const f of book?.flags ?? []) if (f.severity !== 'INFO') { const k = flagTab(assetClass, f.area); counts[k] = (counts[k] ?? 0) + 1; }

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
        <Ribbon book={book} assetClass={assetClass} />
        <div className="da-tabs x-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={info[t].purpose} onClick={() => goTab(t)}>
              {info[t].label}
              {counts[t] ? <span className="x-count" title="Flags to watch on this tab">{counts[t]}</span> : null}
            </button>
          ))}
        </div>
        {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
        {book.errors.length > 0 && <p className="x-note" style={{ marginTop: 8 }}>Some figures could not be read: {book.errors.slice(0, 3).join('; ')}</p>}
        {tab === 'overview' && <OverviewTab book={book} assetClass={assetClass} flags={flagsOn('overview')} />}
        {tab === 'terms' && <TermsTab book={book} section={section} onSection={setSection} />}
        {tab === 'positions' && <PositionsTab book={book} assetClass={assetClass} flags={flagsOn('positions')} />}
        {tab === 'risk' && <RiskTab book={book} flags={flagsOn('risk')} />}
        {tab === 'performance' && <PerformanceTab book={book} flags={flagsOn('performance')} fund={assetClass === 'FUND'} />}
        {fund && tab === 'statements' && <StatementsTab book={book} f={fund} flags={flagsOn('statements')} />}
        {fund && tab === 'lookthrough' && <LookThroughTab f={fund} flags={flagsOn('lookthrough')} by={by} onBy={setBy} />}
        {fund && tab === 'capital' && <CapitalTab book={book} f={fund} flags={flagsOn('capital')} />}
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
