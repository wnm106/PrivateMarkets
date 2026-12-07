'use client';

import type { ICellRendererParams } from 'ag-grid-community';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { usePublishTab, usePublishViewContext } from '@/lib/view-context';
import { DQ_RULES_QUERY, graphqlQuery } from '@/lib/graphql';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { domainLabel } from '@/lib/dq-model';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import {
  dqRuleCounts,
  dqRulesTab,
  filterDqRules,
  inForce,
  NO_DQ_RULE_FILTERS,
  ownerLabel,
  type DqRuleFilters,
  type DqRuleRow,
} from '@/lib/dq-rules-tab';

type DQRule = DqRuleRow;

const RULE_TYPES = ['COMPLETENESS', 'VALIDITY', 'CONSISTENCY', 'TIMELINESS', 'UNIQUENESS'];
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

/** How a count of rules is worked out: the rules it counts. */
export function countHow(title: string, formula: string, rules: readonly DQRule[]): () => Derivation {
  return () => ({
    title,
    value: rules.length.toLocaleString(),
    formula,
    rows: rules.slice(0, 40).map((rule) => ({ label: rule.ruleName, sub: rule.ruleCode, value: ownerLabel(rule) })),
    more: Math.max(0, rules.length - 40),
  });
}

/**
 * The data quality rules in force for the caller's client: shared rules (checking every client's
 * records; tenant admins change them) and the client's own. The Rules tab of the Data quality page
 * (embedded, published as its `dq-rules` tab) and the list at /admin/dq-rules.
 */
export function DqRulesList({ basePath, embedded = false, rules: given, error: givenError }: {
  basePath: string;
  /** On the Data quality page: a tab, without its own page header. */
  embedded?: boolean;
  /** Rules the page already loaded (null while loading). Left out, the list loads them itself. */
  rules?: DQRule[] | null;
  error?: string | null;
}) {
  const router = useRouter();
  const [filters, setFilters] = useState<DqRuleFilters>(NO_DQ_RULE_FILTERS);
  const [loaded, setRules] = useState<DQRule[] | null>(null);
  const [loadError, setError] = useState<string | null>(null);
  const ownLoad = given === undefined;
  const rules = ownLoad ? loaded : given;
  const error = ownLoad ? loadError : givenError ?? null;
  const loading = rules === null;

  useEffect(() => {
    if (!ownLoad) return undefined;
    let cancelled = false;
    graphqlQuery<{ dqRules: DQRule[] }, {}>(DQ_RULES_QUERY, {}, 'network-only')
      .then((result) => {
        if (cancelled) return;
        if (result.error) setError(result.error.message);
        setRules(result.data?.dqRules || []);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setError(err.message || 'Could not load data quality rules.');
        setRules([]);
      });
    return () => { cancelled = true; };
  }, [ownLoad]);

  const all = useMemo(() => rules ?? [], [rules]);
  const filteredRules = useMemo(() => filterDqRules(all, filters), [all, filters]);
  const counts = useMemo(() => dqRuleCounts(all), [all]);
  const setFilter = (key: keyof DqRuleFilters, value: string) => setFilters((current) => ({ ...current, [key]: value }));

  // On the Data quality page the list is a tab, published with the page's other tabs.
  usePublishTab('dq-rules', embedded ? dqRulesTab(rules, filters) : null);
  usePublishViewContext(useMemo(() => (embedded ? null : {
    activity: 'viewing' as const,
    kind: 'dq-rules',
    label: 'Data quality rules',
    summary: `${filteredRules.length} rules shown`,
    snapshot: dqRulesTab(rules, filters).data || {},
  }), [embedded, filteredRules.length, rules, filters]));

  const openRule = (rule: DQRule) => router.push(`${basePath}/${encodeURIComponent(rule.ruleCode)}`);

  // Rules are grouped by the entity type they check; the group column is the rule's name.
  const columns = useMemo<ColDef<DQRule>[]>(() => [
    {
      colId: 'entityType',
      headerName: 'Entity type',
      hide: true,
      rowGroup: true,
      valueGetter: (params) => (params.data ? entityTypeLabel(params.data) : null),
    },
    {
      colId: 'description',
      headerName: 'Description',
      minWidth: 220,
      flex: 1.6,
      autoHeight: true,
      wrapText: true,
      valueGetter: (params) => params.data?.ruleDescription || '',
      cellRenderer: (params: ICellRendererParams<DQRule>) => (
        params.data ? <div style={{ lineHeight: 1.4, padding: '4px 0' }}>{params.data.ruleDescription || <span style={{ color: 'var(--ink-3)' }}>No description</span>}</div> : null
      ),
    },
    {
      field: 'ruleCode',
      headerName: 'Code',
      minWidth: 150,
      flex: 1,
      cellClass: 'mono',
      wrapText: true,
      autoHeight: true,
      cellRenderer: (params: ICellRendererParams<DQRule>) => (params.data ? (
        <div>
          <Code value={String(params.value || '')} />
          {params.data.gatesGolden && <div style={noteText} title="A source value that fails this rule is held back from the golden record and the next source wins">Gates golden values</div>}
        </div>
      ) : null),
    },
    {
      field: 'ruleType',
      headerName: 'Type',
      minWidth: 150,
      width: 150,
      cellRenderer: (params: ICellRendererParams<DQRule>) => params.value ? <span style={typeChip(String(params.value))}>{params.value}</span> : null,
    },
    {
      colId: 'attribute',
      headerName: 'Attribute',
      minWidth: 140,
      flex: 0.9,
      cellClass: 'mono',
      autoHeight: true,
      wrapText: true,
      valueGetter: (params) => (params.data ? params.data.attributeCode || 'Any attribute' : ''),
      cellRenderer: (params: ICellRendererParams<DQRule>) => {
        const rule = params.data;
        if (!rule) return null;
        return rule.attributeCode ? <Code value={rule.attributeCode} /> : <span style={{ color: 'var(--ink-3)' }}>Any attribute</span>;
      },
    },
    {
      field: 'severity',
      headerName: 'Severity',
      minWidth: 104,
      width: 112,
      cellRenderer: (params: ICellRendererParams<DQRule>) => params.value ? (
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: severityColor(String(params.value)), marginRight: 6 }} />
          {params.value}
        </span>
      ) : null,
    },
    {
      colId: 'owner',
      headerName: 'Owner',
      minWidth: 160,
      flex: 1,
      autoHeight: true,
      wrapText: true,
      valueGetter: (params) => params.data ? ownerLabel(params.data) : '',
      cellRenderer: (params: ICellRendererParams<DQRule>) => {
        const rule = params.data;
        if (!rule) return null;
        if (rule.scope === 'CLIENT') {
          return (
            <div>
              <span style={ownChip}>This client</span>
              {rule.forkedFromCode && <div style={noteText}>Copy of <span className="mono">{rule.forkedFromCode}</span></div>}
              {rule.sharedChangedSinceFork && <div style={{ ...noteText, color: 'var(--amber)', fontWeight: 600 }}>Shared rule changed since</div>}
            </div>
          );
        }
        return (
          <div>
            <span style={rule.offForClient ? inactiveChip : sharedChip}>{rule.offForClient ? 'Shared, off here' : 'Shared'}</span>
            {rule.ownCopyCode && <div style={noteText}>Our copy: <span className="mono">{rule.ownCopyCode}</span></div>}
            {rule.offForClient && rule.offReason && <div style={noteText}>{rule.offReason}</div>}
          </div>
        );
      },
    },
    {
      colId: 'status',
      headerName: 'Status',
      minWidth: 96,
      width: 104,
      valueGetter: (params) => params.data ? (params.data.isActive ? 'Active' : 'Inactive') : '',
      cellRenderer: (params: ICellRendererParams<DQRule>) => {
        if (!params.value) return null;
        const active = params.value === 'Active';
        return <span style={active ? activeChip : inactiveChip}>{params.value}</span>;
      },
    },
  ], []);

  const groupColumn = useMemo<ColDef<DQRule>>(() => ({
    headerName: 'Name',
    field: 'ruleName',
    minWidth: 230,
    flex: 1.4,
    pinned: 'left',
    wrapText: true,
    autoHeight: true,
    cellRenderer: 'agGroupCellRenderer',
    cellRendererParams: {
      suppressCount: true,
      innerRenderer: (params: ICellRendererParams<DQRule>) => {
        if (!params.node.group) return <span style={{ fontWeight: 500, lineHeight: 1.4, display: 'inline-block' }}>{params.data?.ruleName}</span>;
        const inGroup = (params.node.allLeafChildren ?? []).map((child) => child.data).filter((rule): rule is DQRule => Boolean(rule));
        return (
          <span>
            <strong>{params.value}</strong>{' '}
            <Derived name={`Rules: ${params.value}`} how={countHow(`Rules: ${params.value}`, 'The rules shown that check this entity type, after the filters above.', inGroup)}>({inGroup.length})</Derived>
          </span>
        );
      },
    },
  }), []);

  const summary = loading ? 'Loading…' : (
    <>
      <Derived name="Rules" how={countHow('Rules', 'Every rule listed for this client: the shared rules and the client\u2019s own, for the entity types it has on.', counts.total)}>{counts.total.length}</Derived> rules ·{' '}
      <Derived name="In force" how={countHow('In force', 'Active rules that check this client\u2019s records: its own active rules, and active shared rules it has not switched off.', counts.inForce)}>{counts.inForce.length}</Derived> in force ·{' '}
      <Derived name="This client's own" how={countHow('This client\u2019s own', 'Rules this client owns, its copies of shared rules included.', counts.own)}>{counts.own.length}</Derived> this client&rsquo;s own ·{' '}
      <Derived name="Shared, off here" how={countHow('Shared, off here', 'Shared rules this client has switched off for its own records, with a reason.', counts.offHere)}>{counts.offHere.length}</Derived> shared switched off here
      {counts.changedSinceCopy.length > 0 && (
        <> · <Derived name="Shared rule changed" how={countHow('Shared rule changed', 'This client\u2019s copies whose shared rule has been changed since the copy was made. A copy does not follow the shared rule.', counts.changedSinceCopy)}>{counts.changedSinceCopy.length}</Derived> {counts.changedSinceCopy.length === 1 ? 'copy' : 'copies'} behind its shared rule</>
      )}
    </>
  );
  const about = 'Shared rules check every client\u2019s records and only a tenant admin changes them. Open a shared rule to switch it off for this client or make your own copy.';
  const newButton = <button className="btn btn-primary" onClick={() => router.push(`${basePath}/new`)}>+ New Rule</button>;

  const body = (
    <>
      {error && <div className="dq-empty" style={{ marginBottom: 16 }}>{error}</div>}

      <div className="filter-bar">
        <div className="filter-label">Filter</div>
        <input
          className="text-input"
          value={filters.search}
          onChange={(event) => setFilter('search', event.target.value)}
          placeholder="Search code, name, or expression"
          style={{ minWidth: 220 }}
        />
        <select className="select" style={selectStyle} value={filters.type} onChange={(event) => setFilter('type', event.target.value)} aria-label="Type">
          <option value="all">All Types</option>
          {RULE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
        </select>
        <select className="select" style={selectStyle} value={filters.severity} onChange={(event) => setFilter('severity', event.target.value)} aria-label="Severity">
          <option value="all">All Severities</option>
          {SEVERITIES.map((severity) => <option key={severity} value={severity}>{severity}</option>)}
        </select>
        <select className="select" style={selectStyle} value={filters.owner} onChange={(event) => setFilter('owner', event.target.value)} aria-label="Owner">
          <option value="all">All Owners</option>
          <option value="own">This client</option>
          <option value="shared">Shared</option>
          <option value="off">Shared, off here</option>
          <option value="changed">Shared rule changed</option>
        </select>
        <select className="select" style={selectStyle} value={filters.status} onChange={(event) => setFilter('status', event.target.value)} aria-label="Status">
          <option value="all">All Status</option>
          <option value="enabled">Active</option>
          <option value="disabled">Inactive</option>
        </select>
        <div className="filter-count">
          Showing <Derived name="Rules shown" how={countHow('Rules shown', 'The rules that pass the filters above.', filteredRules)}><strong>{filteredRules.length}</strong></Derived> of {all.length}
        </div>
      </div>

      <div className={embedded ? 'dq-rules-grid' : 'data-table'}>
        <AppGrid
          rowGroupPanelShow="never"
          autoGroupColumnDef={groupColumn}
          groupDefaultExpanded={-1}
          rows={filteredRules}
          columns={columns}
          getRowId={(rule) => rule.id}
          autoHeight={false}
          height="100%"
          loading={loading}
          emptyMessage="No data quality rules match this selection."
          onRowClicked={openRule}
          getRowClass={(params) => (params.data && !inForce(params.data) ? 'is-inactive' : '')}
        />
      </div>
    </>
  );

  if (embedded) {
    return (
      <section className="da-sec">
        <div className="da-sechead">
          <div>
            <h2>Rules</h2>
            <p>{about} Select a rule to open it.</p>
          </div>
          <div className="page-actions">{newButton}</div>
        </div>
        {body}
      </section>
    );
  }

  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <Link href="/quality" className="crumb-link">Data Quality</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Rules</span>
      </div>

      <div className="page-header">
        <div>
          <div className="page-title">Data Quality Rules</div>
          <div className="page-meta">{summary}. {about}</div>
        </div>
        <div className="page-actions">{newButton}</div>
      </div>
      {body}
    </div>
  );
}

/** The group a rule sits under: the entity type it checks, or every type. */
function entityTypeLabel(rule: DQRule) {
  return rule.domainCode ? domainLabel(rule.domainCode) : 'Every type of record';
}

/** A code that wraps at its underscores, not mid-word. */
function Code({ value }: { value: string }) {
  const parts = value.split('_');
  return (
    <span style={{ lineHeight: 1.4, display: 'inline-block' }}>
      {parts.map((part, index) => (
        <span key={index}>{part}{index < parts.length - 1 ? <>_<wbr /></> : null}</span>
      ))}
    </span>
  );
}

const selectStyle: React.CSSProperties = { padding: '5px 30px 5px 11px', fontSize: '12px' };

const noteText: React.CSSProperties = { fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.4, marginTop: 2 };

const activeChip: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  background: '#e1f1e7',
  color: 'var(--green)',
  fontWeight: 600,
  textTransform: 'none',
  letterSpacing: 0,
};

const sharedChip: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  background: 'var(--bg-alt)',
  color: 'var(--ink-2)',
  fontWeight: 600,
};

const ownChip: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  background: 'var(--badge-info-bg)',
  color: 'var(--badge-info-fg)',
  fontWeight: 600,
};

const inactiveChip: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  background: 'var(--bg-alt)',
  color: 'var(--ink-3)',
  fontWeight: 600,
  textTransform: 'none',
  letterSpacing: 0,
};

function typeChip(type: string): React.CSSProperties {
  const palette: Record<string, { background: string; color: string }> = {
    COMPLETENESS: { background: '#e8eef2', color: 'var(--accent-2)' },
    VALIDITY: { background: '#fde9d7', color: '#c2410c' },
    CONSISTENCY: { background: '#f3eafd', color: '#6d28d9' },
    TIMELINESS: { background: '#e7f3ea', color: '#166534' },
    UNIQUENESS: { background: '#e8f1fb', color: '#1d4ed8' },
  };
  const tone = palette[type] || { background: 'var(--bg-alt)', color: 'var(--ink-2)' };
  return {
    fontSize: 12,
    padding: '3px 8px',
    background: tone.background,
    color: tone.color,
    fontWeight: 600,
    letterSpacing: 0,
    whiteSpace: 'nowrap',
  };
}

function severityColor(severity: string) {
  if (severity === 'CRITICAL' || severity === 'HIGH') return 'var(--red)';
  if (severity === 'MEDIUM') return 'var(--amber)';
  return 'var(--ink-4)';
}
