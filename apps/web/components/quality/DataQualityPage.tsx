'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { DataQualityDashboard, unopenedQualityTabs } from '@/components/quality/DataQualityDashboard';
import { DqRulesList, countHow } from '@/components/quality/DqRulesList';
import { DqPatternsPanel } from '@/components/quality/DqPatternsPanel';
import { Derived } from '@/components/detail/DerivedValue';
import { DQ_RULES_QUERY, graphqlQuery } from '@/lib/graphql';
import { dqRuleCounts, type DqRuleRow } from '@/lib/dq-rules-tab';
import { usePublishTabs } from '@/lib/view-context';

type PageTab = 'dashboard' | 'rules' | 'patterns';
const PAGE_TABS: PageTab[] = ['dashboard', 'rules', 'patterns'];

/**
 * The Data quality page, laid out as Compliance is: Dashboard (how the records stand) and
 * Rules (the rules that check them, shared and the client's own), and Patterns (what looks wrong
 * in data no rule measures yet, from the latest data profile). The open tab is in the URL
 * (?tab=rules, ?tab=patterns). The dashboard is read only once its tab is opened, and stays mounted after;
 * the rules list is light, so it loads at once and publishes its tab whether or not it is open.
 */
export function DataQualityPage() {
  const pathname = usePathname();
  const params = useSearchParams();
  const asked = params.get('tab') as PageTab | null;
  const tab: PageTab = asked && PAGE_TABS.includes(asked) ? asked : 'dashboard';
  const [dashboardOpened, setDashboardOpened] = useState(tab === 'dashboard');

  useEffect(() => {
    if (tab === 'dashboard') setDashboardOpened(true);
  }, [tab]);

  // The rules are light: read once for the ribbon and the Rules tab, whichever is open.
  const [rules, setRules] = useState<DqRuleRow[] | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{ dqRules: DqRuleRow[] }, {}>(DQ_RULES_QUERY, {}, 'network-only')
      .then((result) => {
        if (cancelled) return;
        if (result.error) setRulesError(result.error.message);
        setRules(result.data?.dqRules || []);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setRulesError(err?.message || 'Could not load data quality rules.');
        setRules([]);
      });
    return () => { cancelled = true; };
  }, []);
  const counts = useMemo(() => (rules ? dqRuleCounts(rules) : null), [rules]);

  const choose = (next: PageTab) => {
    const query = new URLSearchParams(params.toString());
    if (next === 'dashboard') query.delete('tab');
    else query.set('tab', next);
    if (next !== 'patterns') query.delete('pattern');
    const search = query.toString();
    // History API, not router.replace: the server page would be rendered again first (seconds on
    // the hosted Worker) and the tab would look reloaded. Passed null, Next updates useSearchParams.
    window.history.replaceState(null, '', search ? `${pathname}?${search}` : pathname);
  };

  // Until the dashboard is opened, its tabs are published with their purpose and a note.
  usePublishTabs(dashboardOpened ? {} : unopenedQualityTabs({ domainCode: '' }));

  return (
    <div className="view-fade da dq-page">
      <div className="da-stick">
        <header className="da-ribbon">
          <div className="da-title">
            <span className="da-chip">Checks</span>
            <h1>Data quality</h1>
            <p>How complete and correct the records are, and the rules that check them.</p>
          </div>
          <div className="da-facts">
            <div className="da-fact big">
              <span>Rules in force</span>
              <strong>{counts ? <Derived name="Rules in force" how={countHow('Rules in force', 'Active rules that check this client\u2019s records: its own active rules, and active shared rules it has not switched off.', counts.inForce)}>{counts.inForce.length}</Derived> : '—'}</strong>
              <small>{counts ? <>of <Derived name="Rules" how={countHow('Rules', 'Every rule listed for this client: the shared rules and the client\u2019s own, for the entity types it has on.', counts.total)}>{counts.total.length}</Derived> listed</> : ''}</small>
            </div>
            <div className="da-fact">
              <span>This client&rsquo;s own</span>
              <strong>{counts ? <Derived name="This client's own" how={countHow('This client\u2019s own', 'Rules this client owns, its copies of shared rules included.', counts.own)}>{counts.own.length}</Derived> : '—'}</strong>
              <small>{counts ? <><Derived name="Copies" how={countHow('Copies', 'This client\u2019s rules made from a shared rule with Make our own copy.', counts.copies)}>{counts.copies.length}</Derived> {counts.copies.length === 1 ? 'is a copy' : 'are copies'}</> : ''}</small>
            </div>
            <div className="da-fact">
              <span>Shared, off here</span>
              <strong>{counts ? <Derived name="Shared, off here" how={countHow('Shared, off here', 'Shared rules this client has switched off for its own records, with a reason.', counts.offHere)}>{counts.offHere.length}</Derived> : '—'}</strong>
            </div>
            <div className="da-fact">
              <span>Shared rule changed</span>
              <strong className={counts?.changedSinceCopy.length ? 'dn' : ''}>{counts ? <Derived name="Shared rule changed" how={countHow('Shared rule changed', 'This client\u2019s copies whose shared rule has been changed since the copy was made. A copy does not follow the shared rule.', counts.changedSinceCopy)}>{counts.changedSinceCopy.length}</Derived> : '—'}</strong>
              <small>copies behind their shared rule</small>
            </div>
          </div>
        </header>
        <div className="da-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'dashboard'} className={tab === 'dashboard' ? 'on' : ''} onClick={() => choose('dashboard')}>Dashboard</button>
          <button type="button" role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'on' : ''} onClick={() => choose('rules')}>Rules</button>
          <button type="button" role="tab" aria-selected={tab === 'patterns'} className={tab === 'patterns' ? 'on' : ''} onClick={() => choose('patterns')}>Patterns</button>
        </div>
      </div>

      {dashboardOpened && (
        <div hidden={tab !== 'dashboard'}>
          <DataQualityDashboard active={tab === 'dashboard'} rulesLink={false} />
        </div>
      )}
      <div hidden={tab !== 'rules'}>
        <DqRulesList basePath="/quality/rules" embedded rules={rules} error={rulesError} />
      </div>
      <DqPatternsPanel active={tab === 'patterns'} />
    </div>
  );
}
