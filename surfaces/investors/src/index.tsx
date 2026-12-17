'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { INVESTOR_CSS } from './styles';
import { loadDocuments, loadInvestor, loadKyc, loadLists, loadOwners, loadPipeline, loadQueue, loadRegister, writeAttribute, type ProfileLists } from './lib/data';
import type { InvestorKyc, KycQueue, KycRegister } from './lib/kyc-types';
import { money, multiple, pct } from './lib/format';
import { PROFILE_ATTR } from './lib/how';
import { buildTabs, TAB_INFO } from './lib/publish';
import { KYC_TABS, KYC_VIEW_LABEL, ROW_KEYS, TAB_KEYS, type DocumentRow, type Investor, type Pipeline, type PipelineRow, type Profile, type TabKey } from './lib/types';
import { ErrorPanel, Loading } from './components/common';
import { CapitalTab, InvestmentsTab, LookthroughTab, Ribbon, StatementsTab, StructureTab, type ProfileEdit } from './components/Detail';
import { PipelineView } from './components/Pipeline';
import { HoldBanner, KycFacts, KycTab, PartiesTab } from './components/Kyc';
import { AlertsTab } from './components/Alerts';
import { ReviewQueue } from './components/ReviewQueue';
import { KycRegisterView } from './components/Register';
import { CampaignsTab } from './components/Campaigns';
import { WaterfallTab } from './components/Waterfall';
import { loadCampaigns, loadWaterfall, type InvestorCampaigns, type InvestorWaterfall } from './lib/campaigns';

/** URL state: read once from the query string, then kept locally and mirrored to the URL. */
function useUrlState(name: string): [string | null, (value: string | null) => void] {
  const host = useSurfaceHost();
  const [param, setParam] = host.useQueryParam(name);
  const [value, setValue] = useState<string | null>(param);
  useEffect(() => { setValue(param); }, [param]);
  const set = useCallback((next: string | null) => { setValue(next); setParam(next); }, [setParam]);
  return [value, set];
}

/** What a profile edit changes on the screen's copy, so the new value shows before the write returns. */
function patchProfile(profile: Profile, edit: ProfileEdit): Profile {
  switch (edit.key) {
    case 'type': return { ...profile, typeCode: edit.value, typeLabel: edit.label };
    case 'domicile': return { ...profile, domicileCode: edit.value, domicileLabel: edit.label };
    case 'tax': return { ...profile, taxStatusCode: edit.value, taxStatusLabel: edit.label };
    case 'kyc': return { ...profile, kycStatusCode: edit.value, kycStatusLabel: edit.label };
    case 'aum': return { ...profile, aum: Number(edit.value) };
    case 'pmTarget': return { ...profile, pmTargetPct: Number(edit.value) };
    case 'since': return { ...profile, since: edit.value };
    default: return { ...profile, consultant: edit.value };
  }
}

/** The stored value and its label for one profile field, as they stand now. */
function currentValue(profile: Profile, key: ProfileEdit['key']): { value: string; label: string } {
  const text = (value: string | number | null | undefined) => (value == null ? '' : String(value));
  switch (key) {
    case 'type': return { value: text(profile.typeCode), label: text(profile.typeLabel) };
    case 'domicile': return { value: text(profile.domicileCode), label: text(profile.domicileLabel) };
    case 'tax': return { value: text(profile.taxStatusCode), label: text(profile.taxStatusLabel) };
    case 'kyc': return { value: text(profile.kycStatusCode), label: text(profile.kycStatusLabel) };
    case 'aum': return { value: text(profile.aum), label: money(profile.aum) };
    case 'pmTarget': return { value: text(profile.pmTargetPct), label: pct(profile.pmTargetPct) };
    case 'since': return { value: text(profile.since), label: text(profile.since) };
    default: return { value: text(profile.consultant), label: text(profile.consultant) };
  }
}

interface UndoEntry { investorId: string; edit: ProfileEdit; name: string }

function InvestorSurface() {
  const host = useSurfaceHost();
  const [investorParam, setInvestorParam] = useUrlState('investor');
  const [tabParam, setTabParam] = useUrlState('tab');
  const [strategyParam, setStrategyParam] = useUrlState('strategy');
  const [caseParam, setCaseParam] = useUrlState('case');
  const [partyParam, setPartyParam] = useUrlState('party');
  const [hitParam, setHitParam] = useUrlState('hit');
  const [viewParam, setViewParam] = useUrlState('view');
  const [raiseParam, setRaiseParam] = useUrlState('campaign');
  const [wfundParam, setWfundParam] = useUrlState('wfund');
  // KYC records are restricted: the KYC and Parties tabs exist only for someone who may read them.
  const kycReader = host.permissions.includes('kyc.read');
  const tabKeys = kycReader ? TAB_KEYS : TAB_KEYS.filter((key) => !KYC_TABS.includes(key));
  const tab: TabKey = (tabKeys as string[]).includes(tabParam || '') ? (tabParam as TabKey) : 'investments';
  const rowKeys = ROW_KEYS.filter((key) => tabKeys.includes(key));
  // With no investor open: the pipeline, or (for KYC readers) everything waiting on a KYC decision, or the KYC register.
  const view: 'pipeline' | 'review' | 'register' = kycReader && (viewParam === 'review' || viewParam === 'register') ? viewParam : 'pipeline';

  const [pipeline, setPipeline] = useState<Pipeline | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [shown, setShown] = useState<PipelineRow[] | null>(null);
  const [investor, setInvestor] = useState<Investor | null>(null);
  const [investorError, setInvestorError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [lists, setLists] = useState<ProfileLists | null>(null);
  const [kyc, setKyc] = useState<InvestorKyc | null>(null);
  const [kycError, setKycError] = useState<string | null>(null);
  const [queue, setQueue] = useState<KycQueue | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [register, setRegister] = useState<KycRegister | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [campaigns, setCampaigns] = useState<InvestorCampaigns | null>(null);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);
  const [waterfall, setWaterfall] = useState<InvestorWaterfall | null>(null);
  const [waterfallError, setWaterfallError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const [undoCount, setUndoCount] = useState(0);
  const undo = useRef<UndoEntry[]>([]);
  const wanted = useRef<string | null>(null);
  const editable = host.permissions.includes('entity.write');

  // The host object is made again when the shell around the surface draws again (a drawer opening,
  // say). Reads go through the latest one, and run again only when the dates or the investor change.
  const live = useRef(host);
  live.current = host;

  const refreshPipeline = useCallback(async () => {
    const result = await loadPipeline(live.current);
    setPipeline(result.data);
    setPipelineError(result.error);
  }, []);

  const refreshInvestor = useCallback(async (id: string) => {
    wanted.current = id;
    setInvestorError(null);
    const [result, docs] = await Promise.all([loadInvestor(live.current, id), loadDocuments(live.current, id)]);
    // A slower answer for an investor that is no longer the one open is dropped.
    if (wanted.current !== id) return;
    setInvestor(result.data);
    setInvestorError(result.error);
    setDocuments(docs.documents);
    setDocumentsError(docs.error);
  }, []);

  const refreshKyc = useCallback(async (id: string) => {
    setKycError(null);
    const result = await loadKyc(live.current, id);
    if (wanted.current !== id) return;
    setKyc(result.data);
    setKycError(result.error);
  }, []);

  // Campaigns and the waterfall each have their own read, warmed with the investor so every tab publishes whether open or not.
  const refreshCampaigns = useCallback(async (id: string) => {
    setCampaignsError(null);
    const result = await loadCampaigns(live.current, id);
    if (wanted.current !== id) return;
    setCampaigns(result.data);
    setCampaignsError(result.error);
  }, []);

  const refreshWaterfall = useCallback(async (id: string) => {
    setWaterfallError(null);
    const result = await loadWaterfall(live.current, id);
    if (wanted.current !== id) return;
    setWaterfall(result.data);
    setWaterfallError(result.error);
  }, []);

  const refreshQueue = useCallback(async () => {
    setQueueError(null);
    const result = await loadQueue(live.current);
    setQueue(result.data);
    setQueueError(result.error);
  }, []);

  useEffect(() => { setPipeline(null); void refreshPipeline(); }, [refreshPipeline, host.asOfDate, host.knowledgeDate]);
  // The queue is read for KYC readers whether or not it is open, so the assistant can answer from it.
  useEffect(() => { setQueue(null); if (kycReader) void refreshQueue(); }, [refreshQueue, kycReader, host.asOfDate, host.knowledgeDate]);

  const refreshRegister = useCallback(async () => {
    setRegisterError(null);
    const result = await loadRegister(live.current);
    setRegister(result.data);
    setRegisterError(result.error);
  }, []);
  // The register is warmed for KYC readers too, so the assistant can answer from it while another view is open.
  useEffect(() => { setRegister(null); if (kycReader) void refreshRegister(); }, [refreshRegister, kycReader, host.asOfDate, host.knowledgeDate]);
  useEffect(() => {
    setInvestor(null);
    setDocuments(null);
    setKyc(null);
    setKycError(null);
    setCampaigns(null);
    setCampaignsError(null);
    setWaterfall(null);
    setWaterfallError(null);
    setSaveError(null);
    if (investorParam) {
      void refreshInvestor(investorParam);
      if (kycReader) void refreshKyc(investorParam);
      void refreshCampaigns(investorParam);
      void refreshWaterfall(investorParam);
    } else wanted.current = null;
  }, [investorParam, refreshInvestor, refreshKyc, refreshCampaigns, refreshWaterfall, kycReader, host.asOfDate, host.knowledgeDate]);
  useEffect(() => {
    void loadOwners(live.current).then(setOwners);
    void loadLists(live.current).then(setLists);
  }, []);

  const open = investor && investor.profile.id === investorParam ? investor : null;
  const openKyc = kyc && kyc.investorId === investorParam ? kyc : null;
  const openCampaigns = campaigns && campaigns.investorId === investorParam ? campaigns : null;
  const openWaterfall = waterfall && waterfall.investorId === investorParam ? waterfall : null;
  const openParty = useCallback((id: string | null) => { setPartyParam(id); setTabParam('parties'); }, [setPartyParam, setTabParam]);
  const openName = open?.profile.name || pipeline?.investors.find((row) => row.profile.id === investorParam)?.profile.name || null;

  host.useCrumbs(investorParam
    ? [{ label: 'Investor pipeline', href: host.basePath }, { label: openName || 'Investor' }]
    : [{ label: TAB_INFO[view].label }]);

  host.usePublishFocus(open ? {
    entityId: open.profile.id,
    entityName: open.profile.name,
    entityCode: open.profile.code,
    domainCode: 'INVESTOR',
    summary: [open.profile.typeLabel, open.profile.domicileLabel].filter(Boolean).join(', ') || 'Investor',
    snapshot: {
      commitment: money(open.totals.commitment),
      called: money(open.totals.called),
      distributed: money(open.totals.distributed),
      nav: money(open.totals.nav),
      tvpi: multiple(open.totals.tvpi),
      investments: open.totals.investments,
      strategies: open.byStrategy.map((group) => group.label),
      estimatedInvestments: open.totals.estimatedInvestments,
      openTab: TAB_INFO[tab].label,
      ...(openKyc ? { kycStanding: openKyc.standing?.standing.label || null, kycRisk: openKyc.profile.rating.label || null } : {}),
    },
  } : null);

  const tabs = useMemo(
    () => buildTabs({
      pipeline, shown: investorParam ? null : shown, owners, investor: open, investorChosen: !!investorParam && !investorError, documents,
      kyc: kycReader ? { data: openKyc, failed: kycError } : null,
      queue: kycReader ? { data: queue, failed: queueError } : null,
      register: kycReader ? { data: register, failed: registerError } : null,
      campaigns: { data: openCampaigns, failed: campaignsError },
      waterfall: { data: openWaterfall, failed: waterfallError },
    }),
    [pipeline, shown, owners, open, investorParam, investorError, documents, kycReader, openKyc, kycError, queue, queueError, register, registerError, openCampaigns, campaignsError, openWaterfall, waterfallError],
  );
  host.usePublishTabs(tabs);

  /**
   * Show the change at once, then store it as a manual entry from the As Of date. A refused
   * write puts the old value back and says why. A change can be undone when there was a value
   * before it; a first entry has nothing to go back to.
   */
  const applyEdit = useCallback(async (edit: ProfileEdit, record = true) => {
    const target = investor;
    if (!target) return;
    const before = currentValue(target.profile, edit.key);
    const [code, name] = PROFILE_ATTR[edit.key];
    setInvestor((current) => (current && current.profile.id === target.profile.id ? { ...current, profile: patchProfile(current.profile, edit) } : current));
    setSaveError(null);
    setSaving((n) => n + 1);
    const failed = await writeAttribute(live.current, target.profile.id, code, edit.value, `Investor surface: ${name} set to ${edit.label}`);
    setSaving((n) => n - 1);
    if (failed) {
      setInvestor((current) => (current && current.profile.id === target.profile.id ? { ...current, profile: patchProfile(current.profile, { key: edit.key, ...before }) } : current));
      setSaveError(`${name} was not saved: ${failed}`);
      return;
    }
    if (record && before.value) {
      undo.current.push({ investorId: target.profile.id, edit: { key: edit.key, ...before }, name });
      if (undo.current.length > 40) undo.current.shift();
    }
    setUndoCount(undo.current.filter((entry) => entry.investorId === target.profile.id).length);
    void refreshPipeline();
  }, [investor, refreshPipeline]);

  const undoLast = useCallback(() => {
    const index = undo.current.map((entry) => entry.investorId).lastIndexOf(investor?.profile.id || '');
    if (index < 0) return;
    const [entry] = undo.current.splice(index, 1);
    void applyEdit(entry.edit, false);
  }, [applyEdit, investor]);

  useEffect(() => { setUndoCount(undo.current.filter((entry) => entry.investorId === investorParam).length); }, [investorParam]);

  let body;
  if (!investorParam && view === 'review') {
    if (queueError && !queue) body = <ErrorPanel message={`The review queue could not be read: ${queueError}`} onRetry={() => void refreshQueue()} />;
    else if (!queue) body = <Loading text="Gathering open matches, cases, reviews and expiring evidence…" />;
    else body = <ReviewQueue queue={queue} noticeDays={null} />;
  } else if (!investorParam && view === 'register') {
    if (registerError && !register) body = <ErrorPanel message={`The KYC register could not be read: ${registerError}`} onRetry={() => void refreshRegister()} />;
    else if (!register) body = <Loading text="Reading every investor's KYC standing…" />;
    else body = <KycRegisterView register={register} />;
  } else if (!investorParam) {
    if (pipelineError && !pipeline) body = <ErrorPanel message={`The investors could not be read: ${pipelineError}`} onRetry={() => void refreshPipeline()} />;
    else if (!pipeline) body = <Loading text="Loading investors, commitments and statements…" />;
    else if (!pipeline.investors.length) body = <div className="xp-empty">No investors yet. An investor appears here once its record exists; its capital appears once it has a commitment to a fund.</div>;
    else body = <PipelineView pipeline={pipeline} owners={owners} strategy={strategyParam || 'all'} onStrategy={(code) => setStrategyParam(code === 'all' ? null : code)} onShown={setShown} />;
  } else if (investorError && !open) {
    body = <ErrorPanel message={`The investor could not be read: ${investorError}`} onRetry={() => void refreshInvestor(investorParam)} />;
  } else if (!open) {
    body = <Loading text={`Loading ${openName || 'the investor'}: investments, statements and look-through…`} />;
  } else {
    body = (
      <>
        <div className="da-stick">
          <Ribbon investor={open} owner={owners[open.profile.id] || null} lists={lists} editable={editable} onEdit={(edit) => void applyEdit(edit)} kycFacts={openKyc ? <KycFacts kyc={openKyc} /> : undefined} />
          {openKyc && <HoldBanner kyc={openKyc} onOpenParty={(id) => openParty(id)} />}
          <div className="x-tabrow">
            <div className="da-tabs x-tabs" role="tablist">
              {rowKeys.map((key) => {
                const on = tab === key || (key === 'kyc' && KYC_TABS.includes(tab));
                return (
                <button key={key} className={on ? 'on' : ''} role="tab" aria-selected={on} title={TAB_INFO[key].purpose} onClick={() => setTabParam(key === 'investments' ? null : key)}>
                  {TAB_INFO[key].label}
                </button>
                );
              })}
            </div>
            <div className="x-tabacts">
              {saving > 0 && <span className="da-note" role="status">Saving…</span>}
              {!editable && <span className="da-note" title="You can view this investor. Changing its profile needs permission to edit records.">View only</span>}
              <button className="btn btn-sm" title="Undo the last profile change" disabled={!undoCount || !editable} onClick={undoLast}>Undo</button>
              <a className="btn btn-sm" href={host.href(`/investors/${open.profile.id}`)}>Open the record</a>
            </div>
          </div>
        </div>
        {saveError && <ErrorPanel message={saveError} />}
        {tab === 'investments' && <InvestmentsTab investor={open} />}
        {tab === 'capital' && <CapitalTab investor={open} />}
        {tab === 'lookthrough' && <LookthroughTab investor={open} />}
        {tab === 'statements' && <StatementsTab investor={open} documents={documents} documentsError={documentsError} />}
        {tab === 'structure' && <StructureTab investor={open} />}
        {tab === 'campaigns' && (
          campaignsError && !openCampaigns ? <ErrorPanel message={`The campaigns could not be read: ${campaignsError}`} onRetry={() => void refreshCampaigns(open.profile.id)} />
            : !openCampaigns ? <Loading text="Loading the campaigns the investor is in and their activity…" />
              : <CampaignsTab data={openCampaigns} raiseId={raiseParam} onRaise={setRaiseParam} />
        )}
        {tab === 'waterfall' && (
          waterfallError && !openWaterfall ? <ErrorPanel message={`The waterfall could not be run: ${waterfallError}`} onRetry={() => void refreshWaterfall(open.profile.id)} />
            : !openWaterfall ? <Loading text="Running each fund's waterfall for the investor…" />
              : <WaterfallTab data={openWaterfall} fundId={wfundParam} onFund={setWfundParam} />
        )}
        {KYC_TABS.includes(tab) && (
          kycError && !openKyc ? <ErrorPanel message={`The KYC records could not be read: ${kycError}`} onRetry={() => void refreshKyc(open.profile.id)} />
            : !openKyc ? <Loading text="Loading KYC cases, parties and screening…" />
              : <>
                <div className="x-subtabs" role="tablist" aria-label="KYC views">
                  {(['kyc', 'alerts', 'parties'] as const).map((key) => (
                    <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} title={TAB_INFO[key].purpose} onClick={() => setTabParam(key)}>{KYC_VIEW_LABEL[key]}</button>
                  ))}
                </div>
                {tab === 'kyc' ? <KycTab kyc={openKyc} caseId={caseParam} onCase={setCaseParam} />
                : tab === 'alerts' ? <AlertsTab kyc={openKyc} hitId={hitParam} onHit={setHitParam} onChanged={() => { void refreshKyc(open.profile.id); void refreshQueue(); }} />
                  : <PartiesTab kyc={openKyc} partyId={partyParam} onParty={setPartyParam} />}
              </>
        )}
      </>
    );
  }

  return (
    <div className="view-fade da inv">
      <style>{INVESTOR_CSS}</style>
      <>
        {!investorParam && kycReader && (
          <div className="x-tabrow">
            <div className="da-tabs x-tabs" role="tablist">
              <button className={view === 'pipeline' ? 'on' : ''} role="tab" aria-selected={view === 'pipeline'} title={TAB_INFO.pipeline.purpose} onClick={() => setViewParam(null)}>{TAB_INFO.pipeline.label}</button>
              <button className={view === 'review' ? 'on' : ''} role="tab" aria-selected={view === 'review'} title={TAB_INFO.review.purpose} onClick={() => setViewParam('review')}>{TAB_INFO.review.label}</button>
              <button className={view === 'register' ? 'on' : ''} role="tab" aria-selected={view === 'register'} title={TAB_INFO.register.purpose} onClick={() => setViewParam('register')}>{TAB_INFO.register.label}</button>
            </div>
          </div>
        )}
        {body}
      </>
    </div>
  );
}

export default defineSurface({ manifest, Component: InvestorSurface });
