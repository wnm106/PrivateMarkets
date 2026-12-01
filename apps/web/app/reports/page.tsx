'use client';

/**
 * Reports: pick a template from the tree (entity type > template), pick a record
 * of that type, and preview, check and run the report for it. The selected
 * template, record, tab and the Design tab's selected block are in the URL. See docs/REPORT_BUILDER.md.
 */
import Link from 'next/link';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { usePublishViewContext } from '@/lib/view-context';
import { RECORDS_QUERY, REPORT_TEMPLATES_QUERY, type ReportTemplateRow } from '@/lib/report-builder';
import { REPORT_TABS, ReportWorkspace, type ReportTab } from '@/components/reports/ReportWorkspace';
import { NewTemplateDialog } from '@/components/reports/NewTemplate';

interface RecordRow {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

function ReportsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [templates, setTemplates] = useState<ReportTemplateRow[] | null>(null);
  const [records, setRecords] = useState<RecordRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [making, setMaking] = useState(false);

  const code = params.get('template');
  const recordId = params.get('record');
  const tabParam = params.get('tab');
  const tab: ReportTab = REPORT_TABS.some((t) => t.key === tabParam) ? (tabParam as ReportTab) : 'preview';
  const setParams = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) (v == null ? p.delete(k) : p.set(k, v));
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };

  useEffect(() => {
    graphqlQuery<{ reportTemplates: ReportTemplateRow[] }>(REPORT_TEMPLATES_QUERY, {}, 'network-only').then((r) => {
      if (r.error) setError(r.error.message);
      setTemplates(r.data?.reportTemplates ?? []);
    });
  }, []);

  const template = templates?.find((t) => t.code === code) ?? templates?.[0] ?? null;
  const domains = template ? [template.domainCode, ...template.exposedDomains] : [];

  useEffect(() => {
    if (!template) return;
    setRecords(null);
    Promise.all(
      domains.map((domainCode) =>
        graphqlQuery<{ entities: { edges: Array<{ node: RecordRow }> } }>(RECORDS_QUERY, { filter: { domainCode, isActive: true }, pagination: { first: 500 } }, 'network-only'),
      ),
    ).then((results) => setRecords(results.flatMap((r) => r.data?.entities.edges.map((e) => e.node) ?? []).sort((a, b) => a.entityName.localeCompare(b.entityName))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template?.id]);

  const record = records?.find((r) => r.id === recordId) ?? null;
  const shownRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (records ?? []).filter((r) => !q || r.entityName.toLowerCase().includes(q) || r.entityCode.toLowerCase().includes(q)).slice(0, 300);
  }, [records, search]);

  const byDomain = useMemo(() => {
    const groups = new Map<string, ReportTemplateRow[]>();
    for (const t of templates ?? []) groups.set(t.domainCode, [...(groups.get(t.domainCode) ?? []), t]);
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [templates]);

  usePublishViewContext(
    template
      ? {
          kind: 'report',
          label: `${template.name}${record ? `: ${record.entityName}` : ''}`,
          summary: record ? `The ${template.name} report for ${record.entityName}, laid out as it prints.` : `The ${template.name} report; no record chosen yet.`,
          id: template.id,
          entityId: record?.id,
          entityCode: record?.entityCode,
          domainCode: record?.domainCode ?? template.domainCode,
        }
      : null,
  );

  return (
    <div>
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Reports</span>
      </div>
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Reports</div>
            <div className="page-meta">Pick a report and a record, and see the report exactly as it prints. Right-click any figure for its sources; run it to keep the PDF.</div>
          </div>
        </div>
      </div>
      {error && <p className="rpt-error">{error}</p>}
      {templates && templates.length === 0 && (
        <p className="rpt-quiet">
          No report templates are set up yet.{' '}
          <button className="btn" onClick={() => setMaking(true)}>
            New template
          </button>
        </p>
      )}
      {making && (
        <NewTemplateDialog
          onClose={() => setMaking(false)}
          onCreated={(t) => {
            setMaking(false);
            setTemplates((all) => [...(all ?? []), t]);
            setParams({ template: t.code, record: null, tab: 'design', band: null });
          }}
        />
      )}
      {templates && template && (
        <div className="rpt-layout" style={{ marginTop: 16 }}>
          <nav className="rpt-tree" role="tree" aria-label="Report templates">
            {byDomain.map(([domain, items]) => (
              <div key={domain} role="group">
                <div className="rpt-tree-group" role="treeitem" aria-expanded="true" aria-selected="false">
                  {domain} ({items.length})
                </div>
                {items.map((t) => (
                  <button
                    key={t.id}
                    className="rpt-tree-item"
                    role="treeitem"
                    aria-selected={t.id === template.id}
                    onClick={() => setParams({ template: t.code, record: null })}
                  >
                    {t.name}
                    <small>
                      v{t.version}
                      {t.draft ? ' · draft' : ''}
                    </small>
                  </button>
                ))}
              </div>
            ))}
            <div className="rpt-tree-foot">
              <button className="btn" onClick={() => setMaking(true)}>
                New template
              </button>
            </div>
          </nav>
          <section>
            <div className="rpt-head">
              <h2>{template.name}</h2>
              {template.description && <p>{template.description}</p>}
            </div>
            <div className="rpt-picker">
              <label htmlFor="rpt-search">Record</label>
              <input id="rpt-search" type="search" placeholder={`Find a ${domains.join(' or ').toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} />
              <select aria-label="Record" value={record?.id ?? ''} onChange={(e) => setParams({ record: e.target.value || null })}>
                <option value="">{records ? `Choose one of ${records.length}` : 'Loading records…'}</option>
                {shownRecords.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.entityName} ({r.entityCode})
                  </option>
                ))}
              </select>
            </div>
            <ReportWorkspace
              key={`${template.id}:${record?.id ?? ''}`}
              template={template}
              entityId={record?.id ?? null}
              tab={tab}
              onTab={(t) => setParams({ tab: t === 'preview' ? null : t })}
              band={params.get('band')}
              onBand={(b) => setParams({ band: b })}
              onTemplateChanged={(t) => setTemplates((all) => (all ?? []).map((x) => (x.id === t.id ? t : x)))}
            />
          </section>
        </div>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ReportsPage />
    </Suspense>
  );
}
