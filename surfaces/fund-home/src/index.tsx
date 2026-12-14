'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { HOME_CSS } from './styles';
import { loadHome, type Home } from './lib/data';
import { buildTabs, TAB_INFO, TABS, type TabKey } from './lib/publish';
import { buildTree, FUND_KEY, pathTo, select, type TreeNode } from './lib/tree';
import { navShareHow, sumHow } from './lib/how';
import { fmtDay } from './lib/format';
import { Empty, ErrorPanel, Loading } from './components/common';
import { Tree } from './components/Tree';
import { Overview } from './components/Overview';
import { Holdings } from './components/Holdings';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

const fundPage = (id: string) => `/funds/${id}/overview?view=fund`;

function FundHome() {
  const host = useSurfaceHost();
  const [tabParam, setTabParam] = useUrlState('tab');
  const [nodeParam, setNodeParam] = useUrlState('node');
  const tab: TabKey = (TABS as readonly string[]).includes(tabParam || '') ? (tabParam as TabKey) : TABS[0];
  // The fund this surface is mounted for: a fund's page hands the fund to it.
  const fundId = host.subject?.domainCode === 'FUND' ? host.subject.entityId : null;

  const [home, setHome] = useState<Home | null>(null);
  const [loading, setLoading] = useState(Boolean(fundId));
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  // The whole book is one load: choosing any level in the tree is instant, with no read of its own.
  const load = useCallback(async () => {
    if (!fundId) return;
    const ticket = ++run.current;
    setError(null);
    setLoading(true);
    const r = await loadHome(host, fundId);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.home) { setError(r.error || 'Nothing came back.'); return; }
    setHome(r.home);
  }, [host, fundId]);
  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate, fundId]);

  const nodes = useMemo(() => (home ? buildTree(home) : []), [home]);
  const at = useMemo(() => (home ? select(home, nodeParam) : null), [home, nodeParam]);
  const choose = useCallback((key: string) => setNodeParam(key === FUND_KEY ? null : key), [setNodeParam]);
  const path = at ? pathTo(nodes, at.key) : [];

  host.useCrumbs([
    { label: 'Fund surface', href: host.href('/fund-surface') },
    ...(home ? [{ label: home.fund.name, href: host.basePath }, ...(at && at.kind !== 'fund' ? [{ label: at.label }] : []), { label: TAB_INFO[tab].label }] : []),
  ]);
  host.usePublishFocus(home ? {
    entityId: home.fund.id, entityName: home.fund.name, entityCode: home.fund.code, domainCode: 'FUND',
    summary: `${home.levels.strategy ? `Fund holding ${home.strategies.filter((s) => s.code).length} strategies` : `Single-strategy fund (${home.strategies.find((s) => s.code)?.label ?? 'no deals on file'})`}, ${home.deals.length} deals, ${home.positions.length} positions${at && at.kind !== 'fund' ? `; ${at.kind} open: ${at.label}` : ''}`,
    snapshot: { nav: home.fund.nav, marketValue: home.total.marketValue, navSharePct: home.total.navShare, grossIrrPct: home.total.grossIrr, hasStrategyLevel: home.levels.strategy },
  } : null);
  // Compliance is Tools > Compliance's Results for the fund and the funds under it.
  const compliance = host.useComplianceResults({ domainCode: 'FUND', entityIds: fundId ? [fundId] : [], includeDescendants: true, entityId: fundId, enabled: Boolean(fundId) });
  const tabs = useMemo(() => buildTabs({ home, node: nodeParam, compliance: compliance.tab }), [home, nodeParam, compliance.tab]);
  host.usePublishTabs(tabs);

  const howOf = useCallback((node: TreeNode, figure: 'marketValue' | 'navShare') => {
    const scoped = home ? select(home, node.key) : null;
    if (!home || !scoped) return { title: node.label, formula: '' };
    return figure === 'navShare'
      ? navShareHow(home, node.label, node.marketValue ?? 0, node.navShare)
      : sumHow(node.label, 'marketValue', node.marketValue ?? 0, scoped.positions);
  }, [home]);

  let body;
  if (!fundId) {
    body = <Empty>This page opens for one fund. Open a fund from the <a className="x-link" href={host.href('/fund-surface')}>fund list</a>.</Empty>;
  } else if (loading && !home) body = <Loading text="Reading the fund's positions, deals and strategies…" />;
  else if (error && !home) body = <ErrorPanel message={`Could not load the fund: ${error}`} onRetry={() => void load()} />;
  else if (!home || !at) body = <Empty>Nothing came back for this fund.</Empty>;
  else if (!home.positions.length) {
    body = <Empty>This fund holds no positions on the As Of date. <a className="x-link" href={host.href(fundPage(home.fund.id))}>Open the fund page</a>.</Empty>;
  } else {
    body = (
      <div className="x-layout">
        <Tree nodes={nodes} selected={at.key} onSelect={choose} howOf={howOf} />
        <div className="x-panel">
          {path.length > 1 && <nav className="x-path" aria-label="Where this sits in the fund">
            {path.map((node, index) => (
              <span key={node.key}>
                {index > 0 && <span aria-hidden="true">› </span>}
                {index === path.length - 1
                  ? <span className="cur" aria-current="page">{node.label}</span>
                  : <button type="button" onClick={() => choose(node.key)}>{node.label}</button>}
              </span>
            ))}
          </nav>}
          <h2 className="x-paneltitle">{at.label}</h2>
          <div className="da-tabs x-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === TABS[0] ? null : t)}>
                {TAB_INFO[t].label}
              </button>
            ))}
          </div>
          {error && <ErrorPanel message={`Could not refresh: ${error}`} onRetry={() => void load()} />}
          {tab === 'overview' && <Overview home={home} at={at} onSelect={choose} />}
          {tab === 'holdings' && <div className="x-gridwrap"><Holdings home={home} at={at} onSelect={choose} /></div>}
          {tab === 'compliance' && (
            <host.ComplianceResults
              results={compliance}
              intro={`Compliance is scored on ${home.fund.name} and the funds under it, so this tab is the same at every level of the tree. It is the Results grid from Tools > Compliance, at your As Of and Knowledge dates.`}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="view-fade da fhome">
      <style>{HOME_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">{home ? home.fund.name : 'Fund home'}</span>{' '}
          {home && (
            <span className="page-meta">
              · {home.levels.strategy ? `${home.strategies.filter((s) => s.code).length} strategies` : home.strategies.find((s) => s.code)?.label ?? 'No deals on file'}
              {' '}· {home.deals.length} deals · {home.positions.length} positions · as of {fmtDay(home.asOfDate)}
            </span>
          )}
        </div>
        {fundId && (
          <a className="btn btn-sm" href={host.href(fundPage(fundId))} title="The fund page: NAV, investors, capital activity and certification">
            Open fund page
          </a>
        )}
        {loading && home && <span className="x-note" role="status">Refreshing…</span>}
      </header>
      {body}
    </div>
  );
}

export default defineSurface({ manifest, Component: FundHome });
