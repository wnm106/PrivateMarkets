'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { graphqlQuery, ME_QUERY } from '@/lib/graphql';
import {
  DASHBOARDS_QUERY,
  NARRATIVES_QUERY,
  type DashboardTemplate,
  type NarrativeTemplate,
} from '@/lib/reporting';
import { usePublishTab } from '@/lib/view-context';
import { DashboardRunner } from './DashboardRunner';
import { NarrativeRunner } from './NarrativeRunner';
import { REPORT_TEMPLATES_QUERY, type ReportTemplateRow } from '@/lib/report-builder';
import { ReportWorkspace, type ReportTab } from '@/components/reports/ReportWorkspace';

interface EntityReportsProps {
  domainCode: string;
  entityId: string;
  asOfDate?: string;
  embedded?: boolean;
}

type Selection = { kind: 'dashboard'; id: string } | { kind: 'narrative'; id: string } | { kind: 'report'; id: string } | null;

/**
 * Shows every active dashboard and narrative attached to this entity's type,
 * rendered for the entity currently being viewed.
 */
/** The Reports tab's name and words, for its own entry and the placeholder of a page that has not opened it. */
export const REPORTS_TAB_INFO = {
  label: 'Reports',
  purpose: 'The reports, dashboards and narratives defined for this type of record, run for the record being viewed.',
  howToRead: 'The figures inside a report, dashboard or narrative are worked out when it runs and are not listed here. read_surface reads a report off its page (the Reports surface); otherwise ask for the underlying data.',
};

export function EntityReports({ domainCode, entityId, asOfDate, embedded = false }: EntityReportsProps) {
  const [dashboards, setDashboards] = useState<DashboardTemplate[]>([]);
  const [narratives, setNarratives] = useState<NarrativeTemplate[]>([]);
  const [reports, setReports] = useState<ReportTemplateRow[]>([]);
  const [reportTab, setReportTab] = useState<ReportTab>('preview');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Selection>(null);
  const [canDesign, setCanDesign] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [d, n, me, r] = await Promise.all([
        graphqlQuery<{ dashboards: DashboardTemplate[] }, any>(DASHBOARDS_QUERY, { domainCode, isActive: true }, 'network-only'),
        graphqlQuery<{ narratives: NarrativeTemplate[] }, any>(NARRATIVES_QUERY, { domainCode, isActive: true }, 'network-only'),
        graphqlQuery<{ me: { isTenantAdmin: boolean } | null }, Record<string, never>>(ME_QUERY, undefined, 'network-only'),
        graphqlQuery<{ reportTemplates: ReportTemplateRow[] }, any>(REPORT_TEMPLATES_QUERY, { domainCode }, 'network-only'),
      ]);
      if (cancelled) return;
      setCanDesign(!!me.data?.me?.isTenantAdmin);
      const ds = d.data?.dashboards || [];
      const ns = n.data?.narratives || [];
      const rs = r.data?.reportTemplates || [];
      setDashboards(ds);
      setNarratives(ns);
      setReports(rs);
      setSelected((prev) => prev ?? (rs[0] ? { kind: 'report', id: rs[0].id } : ds[0] ? { kind: 'dashboard', id: ds[0].id } : ns[0] ? { kind: 'narrative', id: ns[0].id } : null));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [domainCode]);

  const activeDashboard = selected?.kind === 'dashboard' ? dashboards.find((d) => d.id === selected.id) : undefined;
  const activeNarrative = selected?.kind === 'narrative' ? narratives.find((n) => n.id === selected.id) : undefined;
  const activeReport = selected?.kind === 'report' ? reports.find((r) => r.id === selected.id) : undefined;

  usePublishTab('dashboards', {
    ...REPORTS_TAB_INFO,
    data: loading ? null : {
      reports: reports.map((item) => ({ name: item.name, description: item.description || null, version: item.version, open: selected?.kind === 'report' && selected.id === item.id })),
      dashboards: dashboards.map((item) => ({ name: item.dashboardName, description: item.description || null, open: selected?.kind === 'dashboard' && selected.id === item.id })),
      narratives: narratives.map((item) => ({ name: item.narrativeName, description: item.description || null, open: selected?.kind === 'narrative' && selected.id === item.id })),
    },
  });

  if (loading) {
    return embedded ? <div className="value-timeline-empty">Loading dashboards…</div> : null;
  }

  if (dashboards.length === 0 && narratives.length === 0 && reports.length === 0) {
    return (
      <div style={{ marginTop: '28px', padding: '16px 18px', border: '1px dashed var(--line)', fontSize: '12px', color: 'var(--ink-3)' }}>
        No reports, dashboards or narratives are defined for this entity type yet.
        {canDesign && (
          <>
            {' '}
            <Link href="/admin/dashboards" className="crumb-link">Design a dashboard</Link> or{' '}
            <Link href="/admin/narratives" className="crumb-link">create a narrative</Link>.
          </>
        )}
      </div>
    );
  }

  const pill = (active: boolean) => ({
    padding: '6px 12px',
    fontSize: '12px',
    border: '1px solid var(--line)',
    background: active ? 'var(--ink)' : 'white',
    color: active ? 'white' : 'var(--ink-2)',
    cursor: 'pointer',
  });

  return (
    <div style={{ marginTop: embedded ? 0 : '28px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
        <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'none', letterSpacing: 0, color: 'var(--ink-3)', marginRight: '8px' }}>
          Reports, Dashboards &amp; Narratives
        </div>
        {reports.map((r) => (
          <button key={r.id} style={pill(selected?.kind === 'report' && selected.id === r.id)} onClick={() => setSelected({ kind: 'report', id: r.id })}>
            ▤ {r.name}
          </button>
        ))}
        {dashboards.map((d) => (
          <button key={d.id} style={pill(selected?.kind === 'dashboard' && selected.id === d.id)} onClick={() => setSelected({ kind: 'dashboard', id: d.id })}>
            ▦ {d.dashboardName}
          </button>
        ))}
        {narratives.map((n) => (
          <button key={n.id} style={pill(selected?.kind === 'narrative' && selected.id === n.id)} onClick={() => setSelected({ kind: 'narrative', id: n.id })}>
            ✎ {n.narrativeName}
          </button>
        ))}
      </div>

      {activeReport && (
        <div>
          {activeReport.description && <div style={{ fontSize: '12px', color: 'var(--ink-3)', marginBottom: '8px' }}>{activeReport.description}</div>}
          <ReportWorkspace
            key={activeReport.id + entityId}
            template={activeReport}
            entityId={entityId}
            tab={reportTab}
            onTab={setReportTab}
            onTemplateChanged={(t) => setReports((all) => all.map((x) => (x.id === t.id ? t : x)))}
            publish={false}
          />
          <div style={{ marginTop: '6px', fontSize: '12px' }}>
            <Link href={`/reports?template=${activeReport.code}&record=${entityId}`} className="crumb-link">Open in Reports</Link>
          </div>
        </div>
      )}

      {activeDashboard && (
        <div>
          {activeDashboard.description && <div style={{ fontSize: '12px', color: 'var(--ink-3)', marginBottom: '8px' }}>{activeDashboard.description}</div>}
          <DashboardRunner
            key={activeDashboard.id + entityId}
            htmlTemplate={activeDashboard.htmlTemplate}
            dataQueries={activeDashboard.dataQueries}
            parameters={activeDashboard.parameters}
            entityId={entityId}
            asOfDate={asOfDate}
          />
          {canDesign && (
          <div style={{ marginTop: '6px', fontSize: '11px' }}>
            <Link href={`/admin/dashboards/${activeDashboard.dashboardCode}`} className="crumb-link">Edit dashboard</Link>
          </div>
          )}
        </div>
      )}

      {activeNarrative && (
        <div>
          {activeNarrative.description && <div style={{ fontSize: '12px', color: 'var(--ink-3)', marginBottom: '8px' }}>{activeNarrative.description}</div>}
          <NarrativeRunner
            key={activeNarrative.id + entityId}
            narrativeId={activeNarrative.id}
            parameters={activeNarrative.parameters}
            entityId={entityId}
            asOfDate={asOfDate}
          />
          {canDesign && (
          <div style={{ marginTop: '6px', fontSize: '11px' }}>
            <Link href={`/admin/narratives/${activeNarrative.narrativeCode}`} className="crumb-link">Edit narrative</Link>
          </div>
          )}
        </div>
      )}
    </div>
  );
}
