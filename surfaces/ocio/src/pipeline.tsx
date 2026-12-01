'use client';

/**
 * Commitment Pipeline (/s/ocio-pipeline): the deal list, and each deal's own page with its
 * allocation across mandate sleeves. Each client's targets are kept on Client Management
 * (/s/ocio); both read the same records through ./lib/data.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { pipelineManifest } from './pipeline-manifest';
import { OCIO_CSS } from './styles';
import type { OcioData } from './lib/types';
import { loadOcio } from './lib/data';
import { buildTrees } from './lib/tree';
import { buildPipelineTabs } from './lib/publish';
import { parseDay, fmtUsd } from './lib/format';
import { PipelineView, type OpenDealSummary } from './components/PipelineView';
import { ErrorPanel, Loading } from './components/common';
import { EmptyBook, useUrlState } from './shared';

function CommitmentPipeline() {
  const host = useSurfaceHost();
  const [dealParam] = useUrlState('deal');

  const [data, setData] = useState<OcioData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // What the open deal's page shows, published with the Pipeline tab.
  const [dealSummary, setDealSummary] = useState<OpenDealSummary | null>(null);
  const asOf = useMemo(() => parseDay(host.asOfDate) ?? new Date(), [host.asOfDate]);
  const editable = host.permissions.includes('entity.write');

  const load = useCallback(async () => {
    setError(null);
    const r = await loadOcio(host);
    setLoading(false);
    if (r.error || !r.data) { setError(r.error || 'Nothing came back.'); return; }
    setData(r.data);
  }, [host]);

  useEffect(() => { setLoading(true); void load(); }, [host.asOfDate, host.knowledgeDate]);

  const trees = useMemo(() => (data ? buildTrees(data.taxonomy) : null), [data]);

  /**
   * A deal's page (or the list, for null), as a URL. Opening a deal goes there with
   * host.navigate, so it is a page of its own in the browser's history, as on Deal Pipeline.
   */
  const dealHref = useCallback((id: string | null) => {
    const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    params.delete('view');
    if (id) params.set('deal', id);
    else params.delete('deal');
    const query = params.toString();
    return query ? `${host.basePath}?${query}` : host.basePath;
  }, [host.basePath]);
  const openDeal = dealParam ? data?.deals.find((d) => d.id === dealParam) ?? null : null;

  host.useCrumbs([
    { label: 'Commitment Pipeline', href: host.basePath },
    ...(openDeal ? [{ label: openDeal.name }] : []),
  ]);

  host.usePublishFocus(openDeal ? {
    entityId: openDeal.id,
    entityName: openDeal.name,
    entityCode: openDeal.code,
    domainCode: 'DEAL',
    summary: 'Deal open for allocation across mandate sleeves',
    snapshot: { stage: openDeal.stage, close: openDeal.close, dealSize: fmtUsd(openDeal.size) || null },
  } : null);

  const tabs = useMemo(() => buildPipelineTabs({ data, asOf, openDeal: dealSummary }), [data, asOf, dealSummary]);
  host.usePublishTabs(tabs);

  let body;
  if (loading && !data) body = <Loading text="Loading the pipeline, client programs and sleeves…" />;
  else if (error && !data) body = <ErrorPanel message={error} onRetry={() => { setLoading(true); void load(); }} />;
  else if (!data || !trees || !data.funds.length) body = <EmptyBook manifest={pipelineManifest} empty="No client programs yet, so no deal can be allocated. A fund appears once it has a target percent basis." />;
  else body = <PipelineView data={data} trees={trees} asOf={asOf} editable={editable} selected={dealParam} dealHref={dealHref} onReload={load} onSummary={setDealSummary} />;

  return (
    <div className="view-fade da ocio">
      <style>{OCIO_CSS}</style>
      <header className="page-header">
        <div className="page-title-block">
          <div><span className="page-title">Commitment Pipeline</span> <span className="page-meta">· Fund-of-Funds &amp; Directs</span></div>
        </div>
      </header>
      {!editable && data && <p className="da-note">You can view the pipeline. Allocating a deal needs permission to edit records.</p>}
      {body}
    </div>
  );
}

export default defineSurface({ manifest: pipelineManifest, Component: CommitmentPipeline });
