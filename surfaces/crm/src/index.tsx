'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { CRM_CSS } from './styles';
import { loadBook, type CrmBook } from './lib/data';
import { buildTabs } from './lib/publish';
import { TAB_INFO, tabsFor, type TabKey } from './lib/tab-info';
import { buildTree, Ctx, parseScope, scopeKey } from './lib/view';
import { fmtDay } from './lib/format';
import { recordHref } from './lib/routes';
import { ScopeTree } from './components/Tree';
import { Spinner } from './components/common';
import { ActivityTab } from './components/ActivityTab';
import { ContactsTab, CoverageTab, SetupTab, StagedTab } from './components/FirmTabs';
import { OverviewTab, PeopleTab, ProfileTab } from './components/RecordTabs';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

const KIND_CHIP = { firm: 'Firm', company: 'Company', contact: 'Person' } as const;

function Crm() {
  const host = useSurfaceHost();
  const [item, setItem] = useUrlState('item');
  const [tabParam, setTabParam] = useUrlState('tab');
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

  const ctx = useMemo(() => (book ? new Ctx(book) : null), [book]);
  const scope = useMemo(() => (book ? parseScope(book, item) : { kind: 'firm' as const }), [book, item]);
  const tabs = tabsFor(scope.kind);
  const tab: TabKey = (tabs as string[]).includes(tabParam || '') ? (tabParam as TabKey) : tabs[0];
  const editable = Boolean(book?.canWrite) && host.permissions.includes('entity.write');

  host.useCrumbs([{ label: 'CRM', href: host.basePath }, ...(ctx && scope.kind !== 'firm' ? [{ label: ctx.scopeLabel(scope) }] : []), ...(tab !== tabs[0] ? [{ label: TAB_INFO[tab].label }] : [])]);
  host.usePublishFocus(ctx && scope.kind !== 'firm' ? {
    entityId: scope.id,
    entityName: ctx.scopeLabel(scope),
    domainCode: scope.kind === 'company' ? 'COMPANY' : 'CONTACT',
    summary: 'Selected in the CRM tree.',
  } : null);
  const published = useMemo(() => buildTabs({ book, scope }), [book, scope]);
  host.usePublishTabs(published);

  const tree = useMemo(() => (ctx ? buildTree(ctx) : null), [ctx]);
  const select = (key: string | null) => {
    const kind = (key || '').split(':')[0] || 'firm';
    if (kind !== scope.kind) setTabParam(null);
    setItem(key);
  };

  let body;
  if (loading && !book) body = <div className="x-empty" role="status"><Spinner /> Reading every company, person and interaction…</div>;
  else if (error && !book) body = <div className="x-error" role="alert">Could not load the CRM: {error} <button className="btn btn-sm" onClick={() => void load()}>Try again</button></div>;
  else if (!ctx || !tree) body = <div className="x-empty">Nothing came back.</div>;
  else {
    const main = scope.kind === 'contact' ? ctx.mainAffiliation(scope.id) : null;
    body = (
      <div className="x-layout">
        <ScopeTree root={tree} selected={scopeKey(scope)} onSelect={select} />
        <div className="x-panel">
          <div className="da-stick">
            <header className="x-scopehead">
              <div>
                <span className="da-chip">{KIND_CHIP[scope.kind]}</span>
                <h2>{scope.kind === 'firm' ? 'All companies' : <a href={host.href(recordHref(scope.kind === 'company' ? 'COMPANY' : 'CONTACT', scope.id))} title="Open the record to change its values">{ctx.scopeLabel(scope)}</a>}</h2>
                {scope.kind === 'company' && <p>{ctx.roleLabels(scope.id) || 'No role yet'}</p>}
                {scope.kind === 'contact' && <p>{main ? `${main.values.CRM_AFF_TITLE || ctx.listLabel('CRM_CONTACT_ROLE', main.values.CRM_AFF_ROLE)} at ` : ''}{main?.companyId ? <button type="button" className="x-linkbtn" onClick={() => select(`company:${main.companyId}`)}>{ctx.nameOf(main.companyId)}</button> : 'No company'}</p>}
                {scope.kind === 'firm' && <p>{ctx.book.companies.length} companies · {ctx.book.contacts.length} people · {ctx.book.staged.filter((s) => s.status === 'OPEN').length} addresses to review</p>}
              </div>
            </header>
            <div className="da-tabs x-tabs" role="tablist">
              {tabs.map((t) => (
                <button key={t} role="tab" className={tab === t ? 'on' : ''} aria-selected={tab === t} title={TAB_INFO[t].purpose} onClick={() => setTabParam(t === tabs[0] ? null : t)}>
                  {TAB_INFO[t].label}{t === 'staged' && ctx.book.staged.some((s) => s.status === 'OPEN') ? ` (${ctx.book.staged.filter((s) => s.status === 'OPEN').length})` : ''}
                </button>
              ))}
            </div>
          </div>
          {error && <div className="x-error" role="alert">Could not refresh: {error}</div>}
          <div className={loading ? 'x-stale' : undefined} aria-busy={loading || undefined} role="tabpanel">
            {tab === 'coverage' && <CoverageTab ctx={ctx} onSelect={select} />}
            {tab === 'contacts' && <ContactsTab ctx={ctx} editable={editable} onSaved={() => void load()} onSelect={select} />}
            {tab === 'activity' && <ActivityTab key={scopeKey(scope) ?? 'firm'} ctx={ctx} scope={scope} editable={editable} onSaved={() => void load()} onSelect={select} />}
            {tab === 'staged' && <StagedTab ctx={ctx} editable={editable} onSaved={() => void load()} onSelect={select} />}
            {tab === 'setup' && <SetupTab ctx={ctx} editable={editable} onSaved={() => void load()} />}
            {tab === 'overview' && scope.kind === 'company' && <OverviewTab ctx={ctx} companyId={scope.id} editable={editable} onSaved={() => void load()} />}
            {tab === 'people' && scope.kind === 'company' && <PeopleTab ctx={ctx} companyId={scope.id} editable={editable} onSaved={() => void load()} onSelect={select} />}
            {tab === 'profile' && scope.kind === 'contact' && <ProfileTab ctx={ctx} contactId={scope.id} onSelect={select} />}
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
          <span className="page-meta">· Companies, people and every interaction with them{book ? ` · as of ${fmtDay(book.asOf)}` : ''}</span>
        </div>
        <div className="x-headacts">
          {loading && book && <span className="x-refreshing" role="status"><Spinner />Reading again…</span>}
        </div>
      </header>
      {body}
    </div>
  );
}

export default defineSurface({ manifest, Component: Crm });
