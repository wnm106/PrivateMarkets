'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { CRM_CSS } from './styles';
import { loadBook, type CrmBook } from './lib/data';
import { buildTabs } from './lib/publish';
import { TAB_INFO, tabsFor, type TabKey } from './lib/tab-info';
import { buildTree, Ctx, NO_OWNER, parseScope, scopeKey, type Filters } from './lib/view';
import { fmtDay } from './lib/format';
import { recordHref } from './lib/routes';
import { ScopeTree } from './components/Tree';
import { Spinner } from './components/common';
import { ActivityTab } from './components/ActivityTab';
import { CoverageTab, TeamTab } from './components/Coverage';
import { CompanyContactsTab, ContactsTab } from './components/Contacts';
import { CompanyDealsTab, DealCommsTab, DealsTab, DealTab } from './components/Deals';
import { FundraisingTab, RaiseInvestorsTab, RaiseTab } from './components/Fundraising';
import { InboxTab, SetupTab } from './components/InboxSetup';
import { CompanyCoverageTab, CompanyHead, OverviewTab } from './components/Company';
import { ProfileTab } from './components/Profile';
import { GlobalSearch } from './components/Search';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  useEffect(() => { setValue(param); }, [param]);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

const KIND_CHIP = { firm: 'Relationships', company: 'Company', contact: 'Person', deal: 'Deal', raise: 'Campaign' } as const;

function Crm() {
  const host = useSurfaceHost();
  const [item, setItem] = useUrlState('item');
  const [tabParam, setTabParam] = useUrlState('tab');
  const [lens, setLens] = useUrlState('lens');
  const [owner, setOwner] = useUrlState('owner');
  const [seat, setSeat] = useUrlState('seat');
  const [, setTag] = host.useQueryParam('tag');
  const [book, setBook] = useState<CrmBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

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
  const reload = useCallback(() => { void load(); }, [load]);

  const ctx = useMemo(() => (book ? new Ctx(book) : null), [book]);
  const scope = useMemo(() => (book ? parseScope(book, item) : { kind: 'firm' as const }), [book, item]);
  const filters: Filters = useMemo(() => ({ lens: lens || null, owner: owner || null }), [lens, owner]);
  const tabs = tabsFor(scope.kind);
  const tab: TabKey = (tabs as string[]).includes(tabParam || '') ? (tabParam as TabKey) : tabs[0];
  const editable = Boolean(book?.canWrite) && host.permissions.includes('entity.write');
  const filterText = ctx ? ctx.filterLabel(filters) : '';

  host.useCrumbs([
    { label: 'CRM', href: host.basePath },
    ...(ctx && scope.kind === 'firm' && filterText ? [{ label: filterText }] : []),
    ...(ctx && scope.kind !== 'firm' ? [{ label: ctx.scopeLabel(scope) }] : []),
    ...(tab !== tabs[0] ? [{ label: TAB_INFO[tab].label }] : []),
  ]);
  host.usePublishFocus(ctx && scope.kind !== 'firm' ? {
    entityId: scope.id,
    entityName: ctx.scopeLabel(scope),
    domainCode: scope.kind === 'company' ? 'COMPANY' : scope.kind === 'contact' ? 'CONTACT' : scope.kind === 'deal' ? 'DEAL' : 'FUNDRAISE',
    summary: 'Selected in the CRM tree.',
  } : null);
  const published = useMemo(() => buildTabs({ book, scope, filters }), [book, scope, filters]);
  host.usePublishTabs(published);

  const tree = useMemo(() => (ctx ? buildTree(ctx) : null), [ctx]);
  /** Choose a tree row: a company opens it; a lens filters the firm's tabs and returns to them. */
  // One tree item is chosen at a time: a lens or a record. Choosing one clears the other; the Internal coverage filter is set above the tabs.
  const select = useCallback((key: string | null) => {
    const m = /^(lens|owner):(.+)$/.exec(key || '');
    if (m) {
      const again = (m[1] === 'lens' ? lens : owner) === m[2];
      setLens(m[1] === 'lens' && !again ? m[2] : null);
      setOwner(m[1] === 'owner' && !again ? m[2] : null);
      if (scope.kind !== 'firm') { setItem(null); setTabParam(null); }
      return;
    }
    setLens(null); setOwner(null);
    if (!key) { setItem(null); setTabParam(null); return; }
    const kind = key.split(':')[0];
    if (kind !== scope.kind) setTabParam(null);
    setItem(key);
  }, [lens, owner, scope.kind, setItem, setLens, setOwner, setTabParam]);
  const onFilter = useCallback((f: Partial<Filters>) => {
    if ('lens' in f) setLens(f.lens ?? null);
    if ('owner' in f) setOwner(f.owner ?? null);
    if (scope.kind !== 'firm') { setItem(null); setTabParam(null); }
  }, [scope.kind, setItem, setLens, setOwner, setTabParam]);
  const openTab = useCallback((t: string, extra?: Record<string, string>) => {
    if (extra && 'seat' in extra) setSeat(extra.seat || null);
    setTabParam(t === tabs[0] ? null : t);
  }, [setSeat, setTabParam, tabs]);
  const openFromSearch = useCallback((nextItem: string | null, nextTab: string | null) => {
    setItem(nextItem);
    setTabParam(nextTab);
  }, [setItem, setTabParam]);

  const selectedKeys: string[] = scope.kind !== 'firm' ? [scopeKey(scope) ?? ''] : lens ? [`lens:${lens}`] : owner ? [`owner:${owner}`] : [];

  let body;
  if (loading && !book) body = <div className="x-empty" role="status"><Spinner /> Reading every company, person and interaction…</div>;
  else if (error && !book) body = <div className="x-error" role="alert">Could not load the CRM: {error} <button className="btn btn-sm" onClick={reload}>Try again</button></div>;
  else if (!ctx || !tree) body = <div className="x-empty">Nothing came back.</div>;
  else {
    const main = scope.kind === 'contact' ? ctx.mainAffiliation(scope.id) : null;
    const id = scope.kind === 'firm' ? '' : scope.id;
    const domain = scope.kind === 'company' ? 'COMPANY' : scope.kind === 'contact' ? 'CONTACT' : scope.kind === 'deal' ? 'DEAL' : 'FUNDRAISE';
    body = (
      <div className="x-layout">
        <ScopeTree root={tree} selected={selectedKeys} onSelect={select} />
        <div className="x-panel">
          <div className="da-stick">
            <header className="x-scopehead">
              <div className="x-scopetitle">
                <span className="da-chip">{KIND_CHIP[scope.kind]}</span>
                <h2>{scope.kind === 'firm' ? (filterText || 'All relationships') : <a href={host.href(recordHref(domain, id))} title="Open the record to change its values">{ctx.scopeLabel(scope)}</a>}</h2>
                {scope.kind === 'contact' && <p>{main ? `${main.values.CRM_AFF_TITLE || ctx.listLabel('CRM_CONTACT_ROLE', main.values.CRM_AFF_ROLE)} at ` : ''}{main?.companyId ? <button type="button" className="x-linkbtn" onClick={() => select(`company:${main.companyId}`)}>{ctx.nameOf(main.companyId)}</button> : 'No company'}</p>}
                {scope.kind === 'deal' && <p>{ctx.dealRow(id).deal.companyIds.map((c) => ctx.nameOf(c)).join(', ') || 'No counterparty yet'}</p>}
                {scope.kind === 'raise' && <p>{ctx.raise.get(id)?.fundName || 'No fund linked'}</p>}
              </div>
            </header>
            {scope.kind === 'company' && <CompanyHead ctx={ctx} companyId={id} editable={editable} onSaved={reload} onTab={openTab} />}
            {scope.kind === 'firm' && (
              <div className="x-toolbar" role="group" aria-label="Filters">
                <label>Internal coverage
                  <select aria-label="Internal coverage" value={owner || ''} onChange={(e) => setOwner(e.target.value || null)}>
                    <option value="">All people</option>
                    <option value={NO_OWNER}>No owner</option>
                    {ctx.team.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                  </select>
                </label>
              </div>
            )}
            {scope.kind === 'firm' && filterText && (
              <div className="x-showing" role="status">
                Showing <b>{filterText}</b>
                <button type="button" className="x-linkbtn" onClick={() => { setLens(null); setOwner(null); }}>Clear filters</button>
              </div>
            )}
            <div className="da-tabs x-tabs" role="tablist">
              {tabs.map((t) => (
                <button key={t} role="tab" className={tab === t ? 'on' : ''} aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === tabs[0] ? null : t)}>
                  {TAB_INFO[t].label}
                </button>
              ))}
            </div>
          </div>
          {error && <div className="x-error" role="alert">Could not refresh: {error}</div>}
          <div className={loading ? 'x-stale' : undefined} aria-busy={loading || undefined} role="tabpanel">
            {tab === 'coverage' && <CoverageTab ctx={ctx} filters={filters} editable={editable} onSaved={reload} onSelect={select} onFilter={onFilter} />}
            {tab === 'team' && <TeamTab ctx={ctx} filters={filters} onSelect={select} onFilter={onFilter} />}
            {tab === 'contacts' && <ContactsTab ctx={ctx} filters={filters} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'activity' && <ActivityTab key={scopeKey(scope) ?? 'firm'} ctx={ctx} scope={scope} filters={filters} editable={editable} onSaved={reload} onSelect={select} plain={scope.kind === 'contact'} />}
            {tab === 'deals' && <DealsTab ctx={ctx} filters={filters} onSelect={select} onActivity={(t) => { setTag(t); setTabParam('activity'); }} />}
            {tab === 'fundraising' && <FundraisingTab ctx={ctx} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'inbox' && <InboxTab ctx={ctx} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'setup' && <SetupTab ctx={ctx} editable={editable} onSaved={reload} />}
            {tab === 'overview' && scope.kind === 'company' && <OverviewTab ctx={ctx} companyId={id} editable={editable} onSaved={reload} onSelect={select} onTab={openTab} />}
            {tab === 'companyCoverage' && scope.kind === 'company' && <CompanyCoverageTab ctx={ctx} companyId={id} editable={editable} onSaved={reload} onSelect={select} onTab={openTab} />}
            {tab === 'companyContacts' && scope.kind === 'company' && <CompanyContactsTab ctx={ctx} companyId={id} seat={seat} onSeat={setSeat} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'companyDeals' && scope.kind === 'company' && <CompanyDealsTab ctx={ctx} companyId={id} onSelect={select} />}
            {tab === 'companyInbox' && scope.kind === 'company' && <InboxTab ctx={ctx} companyId={id} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'profile' && scope.kind === 'contact' && <ProfileTab ctx={ctx} contactId={id} onSelect={select} />}
            {tab === 'deal' && scope.kind === 'deal' && <DealTab ctx={ctx} dealId={id} onSelect={select} />}
            {tab === 'dealComms' && scope.kind === 'deal' && <DealCommsTab ctx={ctx} dealId={id} filters={filters} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'raise' && scope.kind === 'raise' && <RaiseTab ctx={ctx} raiseId={id} />}
            {tab === 'raiseInvestors' && scope.kind === 'raise' && <RaiseInvestorsTab ctx={ctx} raiseId={id} editable={editable} onSaved={reload} onSelect={select} />}
            {tab === 'raiseComms' && scope.kind === 'raise' && <ActivityTab key={`raise:${id}`} ctx={ctx} scope={scope} filters={filters} editable={editable} onSaved={reload} onSelect={select} list={ctx.raiseRow(id).comms} plain tagTo={id} />}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="view-fade da crm">
      <style>{CRM_CSS}</style>
      <header className="page-header x-head">
        <div className="page-title-block">
          <span className="page-title">CRM</span>{' '}
          <span className="page-meta">· Relationships, coverage, deals and campaigns{book ? ` · as of ${fmtDay(book.asOf)}` : ''}</span>
        </div>
        <div className="x-headacts">
          {loading && book && <span className="x-refreshing" role="status"><Spinner />Reading again…</span>}
          {ctx && <GlobalSearch ctx={ctx} onOpen={openFromSearch} />}
        </div>
      </header>
      {body}
    </div>
  );
}

export default defineSurface({ manifest, Component: Crm });
