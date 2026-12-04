'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { fetchRecInsights, type RecInsight } from '@/lib/fund-rec-insights';
import { markdownToHtml } from '@/lib/markdown';
import { useTemporalStore } from '@/lib/store';
import { useSurfaceNav } from '@/lib/surface-nav';
import { usePublishTabs } from '@/lib/view-context';
import { REC_TABS as TABS, REC_TAB_LABEL as TAB_LABEL, pendingRecTabs, recTabs, type RecTabKey as TabKey } from '@tapestrai/graphql/src/lib/fund-rec-tabs';
import {
  CLOSE_PROCESS, FUND_REC_QUERY, HEALTH_LABEL, certify, healthTone, longDate, millions, percent, recFigures, recordDecision, recordSubjectDecision, reopen,
  setSignoff, shortDate, signedMillions, stepTone,
  type FundRec, type RecBind,
} from '@/lib/fund-rec';
import { certifyBlockedBy } from '@/lib/certification';
import { CertifiedBanner, ReopenButton, useCertification } from '@/components/certification/CertificationScope';
import {
  saveCashAdjustment, saveCashMatch, saveCashRules, unmatchCash,
  type CashRec, type CashRule,
} from '@/lib/cash-rec';
import { summarizeBreaks, type BreakEntry } from '@tapestrai/graphql/src/lib/nav-breaks';
import { currentStage, recStages, stageOfCheck, stageOfTab, type RecStage, type StageKey, type StageState } from '@tapestrai/graphql/src/lib/rec-stages';
import { BreakDetail, BreaksTab, clearable, subjectOf } from './BreakDesk';
import { CashRecTab } from './CashRecTab';
import { FundRecTree } from './FundRecTree';
import { NavPackTab } from './NavPackTab';
import { RecBit, RecCell, RecFact, RecInspectProvider, RecLabel, RecPress, joinSources } from './RecInspect';

const STAGE_TONE: Record<StageState, 'ok' | 'near' | 'breach' | 'na'> = { done: 'ok', ready: 'ok', open: 'near', blocked: 'breach', waiting: 'na' };
const STAGE_WORD: Record<StageState, string> = { done: 'Done', ready: 'Ready to certify', open: 'To settle', blocked: 'With admin', waiting: 'Not on file' };

const SIGNOFF = [['NOT_STARTED', 'Not started'], ['IN_PROGRESS', 'In progress'], ['BLOCKED', 'Blocked'], ['DONE', 'Done']] as const;

/** Green when the movement is up, red when it is down. Blank when the cell prints as a dash. */
function moveTone(value: number | null | undefined, money = true): string {
  if (value == null || !Number.isFinite(value) || value === 0) return '';
  if (money && Math.abs(value) / 1e6 < 0.005) return '';
  return value > 0 ? 'up' : 'dn';
}
const SIGNOFF_BY_LABEL: Record<string, string> = { 'Not started': 'NOT_STARTED', 'In progress': 'IN_PROGRESS', Blocked: 'BLOCKED', Done: 'DONE' };

const head = <T,>(rows: T[], limit: number) => rows.slice(0, limit);

/**
 * One fund's close beside the funds in the close: pick a fund in the tree, clear its breaks on the Breaks tab,
 * pick the next. The fund is in the path; the open tab and the break picked are in the URL. docs/NAVIGATION.md.
 */
export function FundRecWorkspace({ fundId, initialTab, initialItem }: { fundId: string; initialTab?: string | null; initialItem?: string | null }) {
  const router = useRouter();
  const [version, setVersion] = useState(0);
  return (
    <div className="rec-shell">
      <FundRecTree fundId={fundId} version={version} onSelect={(id) => { if (id !== fundId) router.push(`/fund-rec/${id}?tab=breaks`); }} />
      <FundRecPanel key={fundId} fundId={fundId} initialTab={initialTab} initialItem={initialItem} onChanged={() => setVersion((value) => value + 1)} />
    </div>
  );
}

function FundRecPanel({ fundId, initialTab, initialItem, onChanged }: { fundId: string; initialTab?: string | null; initialItem?: string | null; onChanged: () => void }) {
  const pathname = usePathname();
  const userAsOf = useTemporalStore((state) => state.asOfDate);
  const userKnowledge = useTemporalStore((state) => state.knowledgeDate);
  const [rec, setRec] = useState<FundRec | null>(null);
  const [cash, setCash] = useState<CashRec | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(10);
  const askedTab = TABS.some(([key]) => key === initialTab) ? (initialTab as TabKey) : null;
  const [tab, setOpenTab] = useState<TabKey>(askedTab ?? 'close');
  const [picked, setPicked] = useState<string | null>(initialItem ?? null);
  // The open tab and the break picked are in the URL (?tab=breaks&item=fee), so a link or a reload returns to them.
  // History API, not router.replace: Next keeps useSearchParams in sync without loading the page again.
  const writeUrl = useCallback((next: { tab?: TabKey; item?: string | null }) => {
    const params = new URLSearchParams(window.location.search);
    if (next.tab) params.set('tab', next.tab);
    if (next.item !== undefined) { if (next.item) params.set('item', next.item); else params.delete('item'); }
    const text = params.toString();
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);
  const setTab = useCallback((next: TabKey) => { setOpenTab(next); writeUrl({ tab: next }); }, [writeUrl]);
  const pick = useCallback((id: string | null) => { setPicked(id); writeUrl({ item: id }); }, [writeUrl]);
  // Until the person picks a stage, the page follows the close to its first stage with something to settle.
  const [stageKey, setStageKey] = useState<StageKey | null>(askedTab ? stageOfTab(askedTab) : null);
  const [allItems, setAllItems] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [insights, setInsights] = useState<RecInsight[] | null>(null);
  const [insightError, setInsightError] = useState<string | null>(null);
  const [insightTry, setInsightTry] = useState(0);

  // A certified close reads at its certification: the As Of date and the
  // knowledge instant it was certified at. docs/CERTIFICATION.md.
  const scope = useCertification({ processCode: CLOSE_PROCESS, subjectEntityId: rec?.closeEntityId, periodEnd: rec?.periodEnd });
  // Choosing another period reads it at the user's dates until its own certification is read.
  const standing = scope.certification ?? scope.reopened;
  const certFits = !period || standing?.periodEnd === period;
  const dates = certFits ? scope.dates : { asOfDate: userAsOf, knowledgeDate: userKnowledge, pinnedBy: null, asOfKeptBy: null };
  const asOfDate = dates.asOfDate;
  // Pinned or being re-certified, the period is the certification's.
  const pinnedPeriod = certFits && (scope.pinned || dates.asOfKeptBy) ? standing?.periodEnd ?? null : null;

  const load = useCallback(async () => {
    const result = await graphqlQuery<{ fundRec: FundRec; cashRec: CashRec }, Record<string, unknown>>(
      FUND_REC_QUERY,
      { fundId, periodEnd: period ?? pinnedPeriod, asOfDate, knowledgeDate: dates.knowledgeDate, driftThresholdPct: threshold },
      'network-only',
    );
    if (result.error) { setError(result.error.message || 'Could not load the close'); return; }
    setRec(result.data?.fundRec ?? null);
    setCash(result.data?.cashRec ?? null);
    setError(null);
  }, [fundId, period, pinnedPeriod, asOfDate, dates.knowledgeDate, threshold]);

  useEffect(() => { void load(); }, [load]);

  const insightStamp = rec ? `${rec.fundId}|${rec.periodEnd}|${rec.drift.map((row) => `${row.id}:${row.flagged}`).join(',')}|${insightTry}` : '';
  useEffect(() => {
    if (!rec) return;
    const controller = new AbortController();
    setInsights(null);
    setInsightError(null);
    fetchRecInsights(rec, controller.signal)
      .then((points) => { if (!controller.signal.aborted) setInsights(points); })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setInsightError(caught instanceof Error ? caught.message : 'Could not read this period');
        setInsights([]);
      });
    return () => controller.abort();
    // The stamp already names the period and the drift the model should see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insightStamp]);

  useSurfaceNav(rec
    ? [{ label: 'Reconciliation', href: '/fund-rec' }, { label: rec.fundName }, { label: `${rec.periodLabel} close` }]
    : [{ label: 'Reconciliation', href: '/fund-rec' }]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); await load(); onChanged(); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save'); } finally { setBusy(false); }
  };

  const breaks = useMemo(() => (rec ? summarizeBreaks(rec) : null), [rec]);
  const stages = useMemo(() => (rec ? recStages(rec, cash ? cash.summary : null) : []), [rec, cash]);
  const certification = certFits ? scope.certification ?? null : null;
  const reopened = certFits ? scope.reopened : null;
  const publishedTabs = useMemo(
    () => (rec && breaks && scope.ready ? recTabs(rec, cash, insights, breaks, certification, scope.view, reopened, stages) : pendingRecTabs()),
    [rec, breaks, scope.ready, cash, insights, certification, scope.view, reopened, stages],
  );
  usePublishTabs(publishedTabs);

  if (!rec) return error ? <div className="xp-error">{error}</div> : <div className="xp-empty">Loading close…</div>;

  const ctx = { rec, asOfDate };
  const figures = recFigures(rec, cash);
  // Closes certified before certifications were recorded, or whose record failed, are not pinned.
  const unpinned = rec.certified && scope.ready && !scope.error && !certification && !reopened;
  // The prior period's certification this close compared against, so a later re-certification of it shows here.
  const dependsOn = rec.priorCertification ? [rec.priorCertification.id] : [];
  const onCertify = () => run(async () => {
    const blocked = certifyBlockedBy(userKnowledge);
    if (blocked) throw new Error(blocked);
    // What the person saw is what is certified. The records are marked first,
    // so the instant the certification stamps already knows the close is certified.
    const seen = recFigures(rec, cash);
    const closeId = await certify(ctx);
    await scope.certify(seen, { subjectEntityId: closeId, dependsOn });
  });
  const onPin = () => run(async () => {
    const blocked = certifyBlockedBy(userKnowledge);
    if (blocked) throw new Error(blocked);
    if (!rec.closeEntityId) throw new Error('This close has no close record to certify on.');
    await scope.certify(figures, { note: 'Recorded after certification, as known when recorded.', subjectEntityId: rec.closeEntityId, dependsOn });
  });
  const onReopen = (reason: string) => run(async () => {
    await scope.reopen(reason);
    await reopen(ctx);
  });
  const tabCount = (key: TabKey) => (key === 'val' || key === 'fees' || key === 'drift' || key === 'positions'
    ? rec.items.filter((item) => item.tab === (key === 'positions' ? 'pos' : key) && item.decision == null).length
    : key === 'breaks' ? (breaks ? breaks.counts.breaks + breaks.counts.items : 0)
    : key === 'pack' ? rec.pack.components.filter((part) => part.status === 'Breaks' || (part.required && part.status === 'Not on file')).length
    : key === 'integrity' ? rec.breaks : key === 'roll' && rec.roll.present && !rec.roll.tied ? 1 : key === 'inputs' ? rec.readiness.filter((item) => item.required && !item.ok).length : key === 'cash' && cash ? cash.summary.openFlowCount + cash.summary.openTxnCount : 0);

  const stage = stages.find((entry) => entry.key === stageKey) ?? currentStage(stages);
  const stageTabs = stage.tabs as TabKey[];
  const shownTab: TabKey = stageTabs.includes(tab) ? tab : stageTabs.find((key) => tabCount(key) > 0) ?? stageTabs[0];
  const goStage = (next: RecStage) => {
    setStageKey(next.key);
    const tabs = next.tabs as TabKey[];
    setTab(tabs.find((key) => tabCount(key) > 0) ?? tabs[0]);
    setAllItems(false);
  };
  const openTab = (key: TabKey) => { setStageKey(stageOfTab(key)); setTab(key); };
  const before = stages[stage.number - 2] ?? null;
  const after = stages[stage.number] ?? null;
  // The review queue shows the stage's items; sign-off and the stages without items show every item.
  const queueAll = allItems || !stage.itemTabs.length;
  const materialAt = breaks?.materiality.threshold ?? 0;
  const queue = (queueAll ? rec.items : rec.items.filter((item) => stage.itemTabs.includes(item.tab)))
    .slice().sort((left, right) => Number(left.decision != null) - Number(right.decision != null) || Math.abs(right.effect) - Math.abs(left.effect));
  const queueOpen = queue.filter((item) => item.decision == null).length;
  const stageSources = (entry: RecStage): RecBind[] => joinSources(
    ...rec.items.filter((item) => entry.itemTabs.includes(item.tab)).flatMap((item) => [item.adminSources, item.oursSources]),
    ...rec.steps.filter((step) => entry.tabs.includes(step.tab ?? '') || (entry.key === 'signoff' && (step.key === 'signoff' || step.key === 'certify'))).map((step) => step.sources),
    ...rec.checks.filter((check) => entry.key !== 'signoff' && entry.key !== 'inputs' && stageOfCheck(check.id) === entry.key).flatMap((check) => [check.aSources, check.bSources]),
    ...(entry.key === 'inputs' ? rec.readiness.map((item) => item.sources) : []),
    ...(entry.key === 'positions' ? [rec.holdings.totalSources.admin, rec.holdings.totalSources.ours] : []),
    ...(entry.key === 'signoff' ? [rec.sources.progress, rec.sources.certified] : []),
  );

  // The Breaks tab's work list: what can be cleared here, in the summary's order (largest first). With nothing
  // picked, the first still open is shown, so arriving from the tree goes straight to work.
  const toClear = (breaks?.entries ?? []).filter((candidate) => clearable(candidate) && candidate.kind !== 'explained' && candidate.decision !== 'QUERY');
  const entry: BreakEntry | null = (breaks?.entries ?? []).find((candidate) => candidate.id === picked) ?? toClear[0] ?? null;

  const proposed = millions(rec.navProposed);
  const reported = millions(rec.navReported);
  return (
    <RecInspectProvider onChanged={() => { void load(); }}>
    <div className="view-fade da fund-rec">
      <header className="da-ribbon">
        <div className="da-title">
          <RecBit className={`da-st ${healthTone(rec.health, rec.atRisk)}`} sources={rec.sources.health} display={HEALTH_LABEL[rec.health]}>{HEALTH_LABEL[rec.health]}</RecBit>
          <h1>{rec.fundName}</h1>
          <p>NAV review for <RecBit sources={rec.sources.period} display={longDate(rec.periodEnd)}>{longDate(rec.periodEnd)}</RecBit>. {rec.healthNote}.</p>
        </div>
        <div className="da-facts five">
          <RecFact className="da-fact big" sources={rec.sources.navReported} display={reported}><span>NAV as reported</span><strong>{reported}M</strong></RecFact>
          <RecFact className="da-fact" sources={rec.sources.navProposed} display={proposed}><span>Proposed NAV</span><strong>{proposed}M</strong><small>{rec.adjustments ? `${rec.adjustments} adjustment${rec.adjustments === 1 ? '' : 's'}` : 'No adjustments'}</small></RecFact>
          <RecFact className="da-fact" sources={rec.sources.navChange} display={percent(rec.navChangePct, 1, true)}><span>Change on prior</span><strong>{percent(rec.navChangePct, 1, true)}</strong><small>Prior {millions(rec.navPrior)}M</small></RecFact>
          <RecFact className="da-fact" sources={rec.sources.netIrr} display={rec.netIrr == null ? '—' : percent(rec.netIrr)}><span>Net IRR</span><strong>{rec.netIrr == null ? '—' : percent(rec.netIrr)}</strong></RecFact>
          <RecFact className="da-fact" sources={rec.sources.target} display={shortDate(rec.targetDate)}><span>Certify by</span><strong>{shortDate(rec.targetDate)}</strong><small>{rec.certified ? 'Certified' : rec.daysToTarget >= 0 ? `${rec.daysToTarget} days left` : `${-rec.daysToTarget} days late`}</small></RecFact>
        </div>
        <RecFact className="da-holdbox" sources={rec.sources.progress} display={`${rec.stepsDone} of ${rec.steps.length}`}>
          <div className="da-holdtop"><span>Close progress</span><b>{rec.stepsDone} of {rec.steps.length}</b></div>
          <div className="da-bar"><i style={{ width: `${(rec.stepsDone / rec.steps.length) * 100}%` }} /></div>
          <p>{rec.certified ? `NAV certified ${rec.certifiedAt ? longDate(rec.certifiedAt) : ''}.` : rec.certifyBlock || 'Every check ties and every item is decided.'}</p>
          {rec.certified
            ? <ReopenButton disabled={busy || !scope.ready} onReopen={onReopen} />
            : <button type="button" className="btn btn-primary" disabled={busy || !rec.canCertify || !scope.ready} onClick={onCertify}>
              {reopened
                ? `Re-certify as of ${longDate(reopened.asOfDate)}`
                : rec.adjustments ? 'Certify with proposed adjustments' : 'Certify NAV'}
            </button>}
        </RecFact>
      </header>

      <div className="da-toolbar">
        <RecLabel sources={rec.sources.period} display={longDate(rec.periodEnd)}>Period
          <select value={period ?? rec.periods[0]} onChange={(event) => setPeriod(event.target.value === rec.periods[0] ? null : event.target.value)}>
            {rec.periods.map((end) => <option key={end} value={end}>{longDate(end)}</option>)}
          </select>
        </RecLabel>
        <Link href="/fund-rec" className="btn">Close board</Link>
        <Link href={`/funds/${rec.fundId}/overview`} className="btn">Fund record</Link>
      </div>
      {error && <div className="xp-error">{error}</div>}
      {certFits && scope.ready && <CertifiedBanner scope={scope} figures={figures} />}
      {unpinned && (
        <div className="cert-banner cert-warn cert-banner-head">
          <span><strong>Certified, but not pinned.</strong> This close was certified before certifications were recorded, so it shows current data and can still change. Recording it now pins it to what is known now.</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onPin}>Record certification</button>
        </div>
      )}

      <nav className="rec-stages" aria-label="Close stages">
        <ol>
          {stages.map((entry) => (
            <li key={entry.key}>
              <RecPress
                className={`rec-stage ${entry.key === stage.key ? 'on' : ''} ${entry.state}`}
                sources={stageSources(entry)}
                display={`${entry.label}: ${entry.detail}`}
                onClick={() => goStage(entry)}
                ariaCurrent={entry.key === stage.key ? 'step' : undefined}
              >
                <span className="rec-stage-num">{entry.state === 'done' || entry.state === 'ready' ? '\u2713' : entry.number}</span>
                <span className="rec-stage-text">
                  <b>{entry.label}</b>
                  <span className={`da-st ${STAGE_TONE[entry.state]}`}>{entry.open && entry.state !== 'waiting' ? `${entry.open} ${STAGE_WORD[entry.state].toLowerCase()}` : STAGE_WORD[entry.state]}</span>
                </span>
              </RecPress>
            </li>
          ))}
        </ol>
      </nav>

      <section className="rec-stagehead" aria-label={`Stage ${stage.number}: ${stage.label}`}>
        <div>
          <span className="rec-stagekicker">Step {stage.number} of {stages.length}{stage.key === currentStage(stages).key ? ' \u00b7 start here' : ''}</span>
          <h2>{stage.question}</h2>
          <p>{stage.guide}</p>
          <RecBit className="rec-stagedetail" sources={stageSources(stage)} display={stage.detail}>
            <span className={`da-st ${STAGE_TONE[stage.state]}`}>{STAGE_WORD[stage.state]}</span> {stage.detail}.
          </RecBit>
        </div>
        <div className="rec-stagenav">
          {before && <button type="button" className="btn" onClick={() => goStage(before)}>Back: {before.label}</button>}
          {after && <button type="button" className={`btn ${stage.state === 'done' ? 'btn-primary' : ''}`} onClick={() => goStage(after)}>Next: {after.label}</button>}
        </div>
      </section>

      <div className="da-tabs" role="tablist" aria-label={`${stage.label} tabs`}>
        {stageTabs.map((key) => {
          const count = tabCount(key);
          return (
            <button key={key} type="button" role="tab" aria-selected={shownTab === key} className={shownTab === key ? 'on' : ''} onClick={() => setTab(key)}>
              {TAB_LABEL[key]}{count ? <i className="da-count">{count}</i> : null}
            </button>
          );
        })}
      </div>

      <div className={shownTab === 'cash' ? 'da-main solo' : 'da-main'}>
        <div>
          {shownTab === 'close' && <CloseTab rec={rec} onOpen={openTab} onSignoff={(label) => run(() => setSignoff(ctx, SIGNOFF_BY_LABEL[label]))} />}
          {shownTab === 'breaks' && breaks && <BreaksTab summary={breaks} rec={rec} selected={entry?.id ?? null} onSelect={pick} />}
          {shownTab === 'pack' && <NavPackTab pack={rec.pack} checks={rec.checks} />}
          {shownTab === 'stmt' && <StatementTab rec={rec} />}
          {shownTab === 'roll' && <RollTab rec={rec} />}
          {shownTab === 'cash' && (cash
            ? <CashRecTab
                cash={cash}
                busy={busy}
                onApprove={(bankTxnId) => run(async () => {
                  const txn = cash.transactions.find((row) => row.id === bankTxnId);
                  if (!txn) return;
                  await saveCashMatch(cash, bankTxnId, txn.flowIds, txn.ruleKind || 'MANUAL', 100, txn.variance ?? 0, asOfDate);
                })}
                onPair={(bankTxnId, flowIds) => run(async () => {
                  const flows = cash.flows.filter((row) => flowIds.includes(row.id));
                  const txn = cash.transactions.find((row) => row.id === bankTxnId);
                  const variance = (txn?.amount ?? 0) - flows.reduce((total, row) => total + row.amount, 0);
                  await saveCashMatch(cash, bankTxnId, flowIds, 'MANUAL', 100, variance, asOfDate);
                })}
                onUnmatch={(matchId) => run(() => unmatchCash(matchId, asOfDate))}
                onAdjust={(amount, side, reason) => run(() => saveCashAdjustment(cash, amount, side, reason, asOfDate))}
                onRules={(rules: CashRule[]) => run(() => saveCashRules(cash, rules, asOfDate))}
              />
            : <div className="xp-empty">Cash reconciliation is not available for this close.</div>)}
          {shownTab === 'integrity' && <IntegrityTab rec={rec} />}
          {shownTab === 'fees' && <FeesTab rec={rec} />}
          {shownTab === 'val' && <MarksTab rec={rec} />}
          {shownTab === 'drift' && <DriftTab rec={rec} threshold={threshold} onThreshold={setThreshold} />}
          {shownTab === 'positions' && <PositionsTab rec={rec} />}
          {shownTab === 'inputs' && <InputsTab rec={rec} />}
        </div>

        {shownTab === 'breaks' && (
          <BreakDetail
            entry={entry}
            rec={rec}
            busy={busy}
            position={{ index: toClear.findIndex((candidate) => candidate.id === entry?.id), total: toClear.length }}
            onDecide={(chosen, decision, note) => {
              const subject = subjectOf(chosen, rec);
              if (!subject) return;
              void run(() => recordSubjectDecision(ctx, subject, decision, note));
            }}
            onOpen={openTab}
            onStep={(by) => {
              const at = toClear.findIndex((candidate) => candidate.id === entry?.id);
              const next = toClear[Math.max(0, Math.min(toClear.length - 1, at + by))];
              if (next) pick(next.id);
            }}
          />
        )}
        {shownTab !== 'cash' && shownTab !== 'breaks' && <aside className="da-panel" aria-label="Review queue">
          <section>
            <h2>{queueAll ? 'Review queue' : `${stage.label} review queue`}</h2>
            <p className="da-note">
              {queue.length - queueOpen} of {queue.length} items decided, largest NAV effect first. Material is at or above ${millions(materialAt, 3)}M. Accept, propose an adjustment, or query the admin.{' '}
              {stage.itemTabs.length > 0 && (
                <button type="button" className="cr-link" onClick={() => setAllItems((value) => !value)}>
                  {queueAll ? `Show ${stage.label.toLowerCase()} items only` : `Show all ${rec.items.length}`}
                </button>
              )}
            </p>
            <div className="da-bar"><i style={{ width: `${queue.length ? ((queue.length - queueOpen) / queue.length) * 100 : 100}%` }} /></div>
            {queue.map((item) => {
              const note = notes[item.id] ?? item.note;
              const adminText = item.unit === 'POINTS' ? item.admin.toFixed(1) : millions(item.admin);
              const oursText = item.unit === 'POINTS' ? item.ours.toFixed(1) : millions(item.ours);
              const effectText = item.effect ? signedMillions(item.effect) : '—';
              const decisionSources = item.decisionSources.length ? item.decisionSources : item.adminSources;
              const noteSources = item.noteSources.length ? item.noteSources : item.adminSources;
              return (
                <div key={item.id} className="da-q">
                  <div className="da-qhead">
                    <RecBit sources={item.adminSources} display={item.title}><b>{item.title}</b></RecBit>
                    {item.decision == null
                      ? <RecBit sources={item.effectSources} display={Math.abs(item.effect) >= materialAt ? 'Above materiality' : 'Below materiality'}><span className={`da-st ${Math.abs(item.effect) >= materialAt ? 'near' : 'na'}`}>{Math.abs(item.effect) >= materialAt ? 'Material' : 'Minor'}</span></RecBit>
                      : <span className="da-st ok">Decided</span>}
                  </div>
                  <div className="da-qg">
                    <span>Admin<RecBit sources={item.adminSources} display={adminText}><b>{adminText}</b></RecBit></span>
                    <span>{item.drift ? 'Prior' : 'Ours'}<RecBit sources={item.oursSources} display={oursText}><b>{oursText}</b></RecBit></span>
                    <span>NAV effect<RecBit sources={item.effectSources} display={effectText}><b>{effectText}</b></RecBit></span>
                  </div>
                  <p>{item.why}</p>
                  {item.next ? <p className="rec-next"><b>Next:</b> {item.next}</p> : null}
                  <div className="da-decide">
                    {([['ACCEPT', 'Accept'], ['ADJUST', 'Adjust'], ['QUERY', 'Query admin']] as const).map(([value, label]) => (
                      <RecPress
                        key={value}
                        disabled={busy || rec.certified}
                        className={`${item.decision === value ? 'on' : ''} ${value.toLowerCase()}`}
                        sources={decisionSources}
                        display={label}
                        onClick={() => run(() => recordDecision(ctx, item, item.decision === value ? '' : value, note))}
                      >{label}</RecPress>
                    ))}
                  </div>
                  <RecNote
                    sources={noteSources}
                    display={note}
                    value={note}
                    disabled={rec.certified}
                    onChange={(value) => setNotes((current) => ({ ...current, [item.id]: value }))}
                    onBlur={() => {
                      if (item.dispositionId && item.decision && note !== item.note) void run(() => recordDecision(ctx, item, item.decision!, note));
                    }}
                  />
                </div>
              );
            })}
            {!queue.length && rec.items.length > 0 && <p className="da-note">Nothing to decide in this stage.</p>}
            {!rec.items.length && <p className="da-note">{rec.steps[0].state === 'Done' ? 'Nothing to review for this period.' : 'The review queue fills when the administrator pack is loaded.'}</p>}
          </section>
          <section className="da-ai">
            <h3>From the model</h3>
            <p className="da-note">Written from this period&apos;s reconciliation. These points do not decide the close.</p>
            {insights == null && !insightError && <p className="da-note">Reading this period…</p>}
            {insightError && (
              <div className="da-note">
                <p>{insightError}</p>
                <button type="button" className="btn btn-sm" onClick={() => setInsightTry((tryCount) => tryCount + 1)}>Try again</button>
              </div>
            )}
            {insights?.map((point) => (
              <div key={point.title} className="da-q">
                <div className="da-qhead">
                  <b>{point.title}</b>
                  <span className={`da-st ${point.severity === 'break' ? 'breach' : point.severity === 'watch' ? 'near' : 'ok'}`}>
                    {point.severity === 'break' ? 'Break' : point.severity === 'watch' ? 'Watch' : 'Note'}
                  </span>
                </div>
                <p>{point.detail}</p>
              </div>
            ))}
            {insights?.length === 0 && !insightError && <p className="da-note">Nothing further beyond the rules.</p>}
          </section>
        </aside>}
      </div>
    </div>
    </RecInspectProvider>
  );
}

function RecNote({
  sources, display, value, disabled, onChange, onBlur,
}: {
  sources: RecBind[];
  display: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  return (
    <RecBit className="da-qnote-wrap" sources={sources} display={display || 'Note for the file'}>
      <input
        className="da-qnote"
        placeholder="Note for the file"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </RecBit>
  );
}

/** The notes a reconciliation workflow kept on this close. Read-only here: a new run replaces them. */
function RecNotes({ notes, outcome }: { notes: string; outcome: string }) {
  const html = useMemo(() => markdownToHtml(notes.replace(/^#{4,}\s/gm, '### ')), [notes]);
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Reconciliation notes</h2>
        {outcome ? <p>When these were saved: {outcome}</p> : null}
      </div>
      <div className="markdown-content" style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.55, maxWidth: 900, padding: '4px 16px 16px' }} dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}

function CloseTab({ rec, onOpen, onSignoff }: { rec: FundRec; onOpen: (tab: TabKey) => void; onSignoff: (label: string) => void }) {
  const next = rec.steps.find((step) => step.state !== 'Done');
  const tabOf: Record<string, TabKey> = { integrity: 'integrity', positions: 'positions', roll: 'roll', val: 'val', fees: 'fees', drift: 'drift' };
  return (
    <>
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Status to close</h2>
        <p>{rec.stepsDone} of {rec.steps.length} steps complete. Certification target {shortDate(rec.targetDate)}. {next ? `Next up: ${next.name.toLowerCase()}.` : 'Ready to certify.'}</p>
      </div>
      <div className="da-gridwrap">
        <table className="da-grid">
          <thead><tr><th>Step</th><th>Owner</th><th>Due</th><th>Status</th><th>Detail</th><th /></tr></thead>
          <tbody>
            {rec.steps.map((step) => (
              <tr key={step.key}>
                <RecCell sources={step.sources} display={step.name}>{step.name}</RecCell>
                <td>{step.owner}</td>
                <RecCell sources={step.dueSources} display={shortDate(step.due)}>{shortDate(step.due)}</RecCell>
                <RecCell sources={step.sources} display={step.state}>
                  <span className={`da-st ${stepTone(step.state)}`}>{step.state}</span>
                  {step.overdue ? <span className="da-st breach da-gap">Overdue</span> : null}
                </RecCell>
                <RecCell sources={step.sources} display={step.detail}>{step.detail}</RecCell>
                <td>
                  {step.manual
                    ? (
                      <RecBit sources={step.sources} display={step.state}>
                        <select value={step.state} disabled={rec.certified} onChange={(event) => onSignoff(event.target.value)}>{SIGNOFF.map(([, label]) => <option key={label}>{label}</option>)}</select>
                      </RecBit>
                    )
                    : step.tab ? <button type="button" className="btn" onClick={() => onOpen(tabOf[step.tab!] ?? 'integrity')}>Open</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
    {rec.closeNotes?.notes ? <RecNotes notes={rec.closeNotes.notes} outcome={rec.closeNotes.outcome} /> : null}
    </>
  );
}

/** A statement figure: $ millions, or a share count, or dollars a share. */
function lineAmount(value: number | null, unit?: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (unit === 'SHARES') return Math.round(value).toLocaleString('en-US');
  if (unit === 'PER_SHARE') return `$${value.toFixed(2)}`;
  return millions(value);
}

function StatementTab({ rec }: { rec: FundRec }) {
  if (!rec.statements.length) return <div className="xp-empty">No administrator statement for this period yet.</div>;
  return (
    <>
      {rec.statements.map((statement) => (
        <section className="da-sec" key={statement.kind}>
          <div className="da-sechead"><h2>{statement.title}</h2><p>{statement.kind === 'CHANGES' ? 'Fund administrator and internal sources for this period, $M.' : `Fund administrator against internal, and against the fund administrator source as of ${longDate(rec.priorPeriodEnd)}. $M.`}</p></div>
          <div className="da-gridwrap">
            <table className="da-grid da-roll">
              <thead><tr><th>$ millions</th><th className="num">Fund admin</th><th className="num">Internal</th><th className="num">Variance</th><th className="num">Prior</th><th className="num">Change</th><th className="num">%</th></tr></thead>
              <tbody>
                {statement.lines.map((line) => {
                  const cls = line.role === 'HEADER' ? 'band' : line.role === 'SUBTOTAL' ? 'sub' : line.role === 'TOTAL' ? 'total' : line.indent ? 'indent' : '';
                  const headerLike = line.role === 'HEADER' || line.role === 'NOTE';
                  const both = joinSources(line.currentSources, line.internalSources, line.priorSources);
                  const format = (value: number | null) => lineAmount(value, line.unit);
                  const signedFormat = (value: number) => (line.unit && line.unit !== 'AMOUNT' ? `${value < 0 ? '−' : '+'}${lineAmount(Math.abs(value), line.unit)}` : signedMillions(value));
                  const adminText = headerLike ? '' : format(line.current);
                  const internalText = headerLike ? '' : format(line.internal);
                  const varianceText = headerLike || line.variance == null ? '' : signedFormat(line.variance);
                  const priorText = headerLike ? '' : format(line.prior);
                  const changeText = line.change == null ? '' : signedFormat(line.change);
                  const pctText = line.changePct == null ? '' : percent(line.changePct, 1, true);
                  return (
                    <tr key={line.id} className={`${cls} ${line.flagged || line.varianceFlagged ? 'flag' : ''}`}>
                      <RecCell sources={both.length ? both : line.currentSources} display={line.label}>{line.label}{line.flagged ? <span className="da-st near da-gap">Unexplained drift</span> : null}{line.varianceFlagged ? <span className="da-st near da-gap">Source variance</span> : null}</RecCell>
                      <RecCell className="num" sources={line.currentSources} display={adminText}>{adminText}</RecCell>
                      <RecCell className="num" sources={line.internalSources} display={internalText}>{internalText}</RecCell>
                      <RecCell className={`num ${moveTone(line.variance)}`} sources={joinSources(line.currentSources, line.internalSources)} display={varianceText}>{varianceText}</RecCell>
                      <RecCell className="num" sources={line.priorSources} display={priorText}>{priorText}</RecCell>
                      <RecCell className={`num ${moveTone(line.change)}`} sources={joinSources(line.currentSources, line.priorSources)} display={changeText}>{changeText}</RecCell>
                      <RecCell className={`num ${moveTone(line.changePct, false)}`} sources={joinSources(line.currentSources, line.priorSources)} display={pctText}>{pctText}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

function RollTab({ rec }: { rec: FundRec }) {
  const { roll } = rec;
  if (!roll.present) return <div className="xp-empty">No position cash flows are loaded for this period. Each purchase, repayment, sale, interest, fee, and PIK flow rolls into its bucket.</div>;
  const groups: Array<{ label: string; span: number }> = [];
  for (const column of roll.columns) {
    const last = groups[groups.length - 1];
    if (last && last.label === column.group) last.span += 1; else groups.push({ label: column.group, span: 1 });
  }
  const bad = roll.statement.some((value, index) => value != null && roll.columns[index].key !== 'diff' && Math.abs(roll.total[index] - value) >= 5000);
  const diffIndex = roll.columns.findIndex((column) => column.key === 'diff');
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Position roll-forward</h2>
          <p>Opening value plus cash flows plus every P&amp;L driver equals ending value, $M. Value is fair value plus accrued interest.</p>
        </div>
        <p><RecBit className={`da-st ${bad || !roll.tied ? 'breach' : 'ok'}`} sources={joinSources(roll.totalSources[diffIndex], roll.statementSources[diffIndex])} display={bad || !roll.tied ? 'Does not tie' : 'Ties to statements'}>{bad || !roll.tied ? 'Does not tie' : 'Ties to statements'}</RecBit></p>
        <div className="da-gridwrap">
          <table className="da-grid da-roll">
            <thead>
              <tr><th />{groups.map((group) => <th key={group.label} colSpan={group.span} className="num">{group.label}</th>)}</tr>
              <tr><th>Position</th>{roll.columns.map((column) => <th key={column.key} className="num">{column.label}</th>)}</tr>
            </thead>
            <tbody>
              {roll.rows.map((row) => (
                <tr key={row.id} className={row.header ? 'sub' : 'indent'}>
                  <RecCell sources={row.sources[12] || row.sources[0]} display={row.name}>{row.name}</RecCell>
                  {row.values.map((value, index) => {
                    const text = Math.abs(value) < 5000 ? '—' : millions(value);
                    return <RecCell key={index} className={`num ${value < 0 ? 'neg' : ''}`} sources={row.sources[index]} display={text}>{text}</RecCell>;
                  })}
                </tr>
              ))}
              <tr className="net">
                <td>Total fund</td>
                {roll.total.map((value, index) => {
                  const text = Math.abs(value) < 5000 ? '—' : millions(value);
                  return <RecCell key={index} className="num" sources={roll.totalSources[index]} display={text}>{text}</RecCell>;
                })}
              </tr>
              <tr className="sub">
                <td>Per statements</td>
                {roll.statement.map((value, index) => {
                  const text = value == null ? '' : millions(value);
                  return <RecCell key={index} className="num" sources={roll.statementSources[index]} display={text}>{text}</RecCell>;
                })}
              </tr>
              <tr className="total">
                <td>Difference</td>
                {roll.statement.map((value, index) => {
                  const text = index === diffIndex
                    ? (Math.abs(roll.total[index]) < 5000 ? 'Ties' : millions(roll.total[index]))
                    : value == null ? '' : Math.abs(roll.total[index] - value) < 5000 ? 'Ties' : millions(roll.total[index] - value);
                  const tone = text === 'Ties' ? 'ok' : text ? 'breach' : '';
                  return (
                    <RecCell key={index} className="num" sources={joinSources(roll.totalSources[index], roll.statementSources[index])} display={text}>
                      {text === '' ? '' : <span className={`da-st ${tone}`}>{text}</span>}
                    </RecCell>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>Ties to the statements</h2><p>Roll-forward totals against the reported figures.</p></div>
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead><tr><th>Line</th><th className="num">Roll-forward</th><th className="num">Statement</th><th className="num">Result</th></tr></thead>
            <tbody>
              {roll.ties.map((tie) => {
                const both = joinSources(tie.rollSources, tie.statementSources);
                const result = tie.result === 'Missing' ? 'No statement line' : tie.result;
                return (
                  <tr key={tie.line}>
                    <RecCell sources={both} display={tie.line}>{tie.line}</RecCell>
                    <RecCell className="num" sources={tie.rollSources} display={millions(tie.rollforward)}>{millions(tie.rollforward)}</RecCell>
                    <RecCell className="num" sources={tie.statementSources} display={millions(tie.statement)}>{millions(tie.statement)}</RecCell>
                    <RecCell className="num" sources={both} display={result}><span className={`da-st ${tie.result === 'Ties' ? 'ok' : tie.result === 'Break' ? 'breach' : 'na'}`}>{result}</span></RecCell>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function IntegrityTab({ rec }: { rec: FundRec }) {
  return (
    <section className="da-sec">
      <div className="da-sechead"><h2>Statement integrity</h2><p>Every statement must agree with the others and with outside evidence before any judgement is needed.</p></div>
      <div className="da-gridwrap">
        <table className="da-grid">
          <thead><tr><th>Check</th><th>Compared</th><th className="num">A</th><th className="num">B</th><th className="num">Difference</th><th className="num">Result</th></tr></thead>
          <tbody>
            {rec.checks.map((check) => {
              // A check the report makes of itself reads figures from the stored report, not attributes: it opens the statement they loaded into.
              const own = joinSources(check.aSources, check.bSources);
              const both = own.length ? own : rec.sources.navReported;
              const aSources = check.aSources.length ? check.aSources : both;
              const bSources = check.bSources.length ? check.bSources : both;
              const result = check.result === 'Missing' ? 'Evidence missing' : check.result === 'Break' ? 'Break' : 'Ties';
              // A tie within tolerance still shows what it is off by.
              const diff = check.difference == null || Math.abs(check.difference) < 0.5 ? '—' : millions(check.difference);
              return (
                <tr key={check.id} className={check.result === 'Break' ? 'flag' : ''}>
                  <RecCell sources={both} display={check.note ? `${check.label}. ${check.note}` : check.label}>{check.label}{check.note ? <small className="rec-checknote">{check.note}</small> : null}</RecCell>
                  <RecCell sources={both} display={check.compared}>{check.compared}</RecCell>
                  <RecCell className="num" sources={aSources} display={millions(check.a)}>{millions(check.a)}</RecCell>
                  <RecCell className="num" sources={bSources} display={millions(check.b)}>{millions(check.b)}</RecCell>
                  <RecCell className={`num ${check.result === 'Ties' ? '' : moveTone(check.difference)}`} sources={both} display={diff}>{diff}</RecCell>
                  <RecCell className="num" sources={both} display={result}><span className={`da-st ${check.result === 'Ties' ? 'ok' : check.result === 'Break' ? 'breach' : 'na'}`}>{result}</span></RecCell>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FeesTab({ rec }: { rec: FundRec }) {
  const fee = rec.mgmtFee;
  const perf = rec.perfFee;
  const row = (label: string, value: string, sources: RecBind[], tone = '') => (
    <tr key={label}>
      <RecCell sources={sources} display={label}>{label}</RecCell>
      <RecCell className={`num ${tone}`} sources={sources} display={value}>{value}</RecCell>
    </tr>
  );
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead"><h2>Management fee</h2><p>Recomputed from fund terms: {fee.rate == null ? 'no rate on file' : <><RecBit sources={fee.sources.rate} display={`${fee.rate}%`}>{fee.rate}%</RecBit> of <RecBit sources={fee.sources.base} display={millions(fee.base, 0)}>{millions(fee.base, 0)}M</RecBit> {fee.basis === 'NET_ASSETS' ? 'average net assets' : fee.basis === 'TOTAL_ASSETS' ? 'average total assets' : 'commitments'}, {(fee.share * 100).toFixed(1)}% of a year</>}. Edit terms on the <Link href={`/funds/${rec.fundId}/overview`}>fund record</Link>.</p></div>
        <div className="da-gridwrap"><table className="da-grid"><thead><tr><th>Item</th><th className="num">$M</th></tr></thead><tbody>
          {row('Recalculated fee', millions(fee.recalculated, 3), fee.sources.recalculated)}
          {row('Administrator accrual', millions(fee.admin, 3), fee.sources.admin)}
          {row('Difference', fee.difference == null ? '—' : `${signedMillions(fee.difference, 3)} (${percent(fee.differencePct, 1, true)})`, fee.sources.difference, moveTone(fee.difference, false))}
          {row('Fee base implied by admin', fee.impliedBase == null ? '—' : `$${millions(fee.impliedBase, 1)}M`, fee.sources.impliedBase)}
        </tbody></table></div>
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>{perf.basis === 'INCOME' ? 'Incentive fee on income' : 'Performance fee'}</h2><p>{!perf.ready ? 'Preferred return and carry are not set on the fund, so no estimate is possible.' : perf.basis === 'INCOME' ? 'Recalculated on pre-incentive net investment income over the hurdle for the months the statement covers. The adviser\'s quarterly calculation governs.' : 'Reasonableness estimate from NAV, distributions and capital calls. The admin waterfall governs.'}</p></div>
        <div className="da-gridwrap"><table className="da-grid"><thead><tr><th>Item</th><th className="num">$M</th></tr></thead><tbody>
          {perf.basis === 'INCOME' ? <>
            {row('Pre-incentive net investment income', millions(perf.profit), perf.sources.profit)}
            {row(`Hurdle (${perf.prefPct}% a year on opening net assets of ${millions(perf.nav, 0)}M)`, millions(perf.hurdle), perf.sources.hurdle)}
            {row('Income above the hurdle', millions(perf.excess), perf.sources.excess)}
            {row(`Recalculated fee (${perf.carryPct}% with ${perf.catchUpPct}% catch-up)`, millions(perf.carry), joinSources(perf.sources.carry, perf.sources.carryRate, perf.sources.catchUp))}
            {row('In the statements', millions(perf.admin), perf.sources.admin, perf.ready && Math.abs(perf.carry - perf.admin) > 50000 ? 'neg' : '')}
          </> : <>
          {row('Net asset value plus distributions to date', millions(perf.nav + perf.distributions), joinSources(perf.sources.nav, perf.sources.distributions))}
          {row('Less contributions', millions(-perf.contributions), perf.sources.contributions)}
          {row('Profit to date', millions(perf.profit), perf.sources.profit)}
          {row(`Preferred return hurdle (${perf.prefPct}% on each call)`, millions(perf.hurdle), perf.sources.hurdle)}
          {row('Profit above hurdle', millions(perf.excess), perf.sources.excess)}
          {row(`Estimated carry accrual (${perf.carryPct}% carry, ${perf.catchUpPct}% catch-up)`, millions(perf.carry), joinSources(perf.sources.carry, perf.sources.carryRate, perf.sources.catchUp))}
          {row('Administrator accrual', millions(perf.admin), perf.sources.admin, perf.ready && Math.abs(perf.carry - perf.admin) > 50000 ? 'neg' : '')}
          </>}
        </tbody></table></div>
      </section>
    </>
  );
}

function MarksTab({ rec }: { rec: FundRec }) {
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead"><h2>Position marks</h2><p>Administrator mark against valuation agent price. Differences over one point need a decision.</p></div>
        <div className="da-gridwrap"><table className="da-grid">
          <thead><tr><th>Position</th><th className="num">Admin</th><th className="num">Agent</th><th className="num">Difference</th><th className="num">NAV effect at agent price</th><th className="num">Result</th></tr></thead>
          <tbody>
            {rec.marks.map((mark) => {
              const both = joinSources(mark.adminSources, mark.agentSources);
              const admin = mark.admin.toFixed(1);
              const agent = mark.agent.toFixed(1);
              const diff = mark.difference ? `${mark.difference < 0 ? '−' : '+'}${Math.abs(mark.difference).toFixed(1)}` : '0.0';
              const effect = mark.effect ? signedMillions(mark.effect) : '0.00';
              const result = mark.flagged ? 'Review' : 'Within';
              return (
                <tr key={mark.id} className={mark.flagged ? 'flag' : ''}>
                  <RecCell sources={both} display={mark.name}>{mark.name}</RecCell>
                  <RecCell className="num" sources={mark.adminSources} display={admin}>{admin}</RecCell>
                  <RecCell className="num" sources={mark.agentSources} display={agent}>{agent}</RecCell>
                  <RecCell className={`num ${moveTone(mark.difference, false)}`} sources={both} display={diff}>{diff}</RecCell>
                  <RecCell className={`num ${moveTone(mark.effect)}`} sources={mark.effectSources} display={effect}>{effect}</RecCell>
                  <RecCell className="num" sources={both} display={result}><span className={`da-st ${mark.flagged ? 'near' : 'ok'}`}>{result}</span></RecCell>
                </tr>
              );
            })}
            {!rec.marks.length && <tr><td colSpan={6}>No positions carry both an administrator mark and an agent price.</td></tr>}
          </tbody>
        </table></div>
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>Accrual spot check</h2><p>Administrator interest receivable against our loan-level accrual.</p></div>
        <div className="da-gridwrap"><table className="da-grid">
          <thead><tr><th>Position</th><th className="num">Admin</th><th className="num">Our accrual</th><th className="num">Difference</th><th className="num">Result</th></tr></thead>
          <tbody>
            {rec.accruals.map((accrual) => {
              const off = Math.abs(accrual.difference) >= 5000;
              const both = joinSources(accrual.adminSources, accrual.oursSources);
              const diff = off ? millions(accrual.difference) : '—';
              const result = off ? 'Review' : 'Within';
              return (
                <tr key={accrual.id} className={off ? 'flag' : ''}>
                  <RecCell sources={both} display={accrual.name}>{accrual.name}</RecCell>
                  <RecCell className="num" sources={accrual.adminSources} display={millions(accrual.admin)}>{millions(accrual.admin)}</RecCell>
                  <RecCell className="num" sources={accrual.oursSources} display={millions(accrual.ours)}>{millions(accrual.ours)}</RecCell>
                  <RecCell className={`num ${off ? moveTone(accrual.difference) : ''}`} sources={both} display={diff}>{diff}</RecCell>
                  <RecCell className="num" sources={both} display={result}><span className={`da-st ${off ? 'near' : 'ok'}`}>{result}</span></RecCell>
                </tr>
              );
            })}
            {!rec.accruals.length && <tr><td colSpan={5}>No loan-level accrual is loaded.</td></tr>}
          </tbody>
        </table></div>
      </section>
      <IncomeSection rec={rec} />
    </>
  );
}

const ratePct = (value: number | null | undefined) => (value == null ? '' : `${(value * 100).toFixed(2)}%`);
const DAY_COUNT_LABEL: Record<string, string> = { ACT_360: 'Act/360', ACT_365F: 'Act/365', THIRTY_360: '30/360', ACT_ACT_ISDA: 'Act/Act' };
const TERMS_FROM_LABEL: Record<string, string> = { BOOK: 'Our coupon', ADMINISTRATOR: 'Administrator', SECURITY: 'Security', CONTRACT: 'Contract' };

/** What the positions should have earned at their own par and terms, against the interest and PIK the statement reports. */
function IncomeSection({ rec }: { rec: FundRec }) {
  const income = rec.income;
  if (!income) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>Income from positions</h2><p>No position has par on file for the period, so the income cannot be worked out from the book.</p></div>
      </section>
    );
  }
  const rows = income.rows;
  const lines: Array<{ key: string; label: string; expected: number; reported: number | null; difference: number | null; pct: number | null; expectedSources: RecBind[]; reportedSources: RecBind[] }> = [
    { key: 'cash', label: 'Interest income', expected: income.expectedCash, reported: income.reportedCash, difference: income.cashDifference, pct: income.cashDifferencePct, expectedSources: income.sources.expectedCash, reportedSources: income.sources.reportedCash },
    { key: 'pik', label: 'PIK income', expected: income.expectedPik, reported: income.reportedPik, difference: income.pikDifference, pct: income.pikDifferencePct, expectedSources: income.sources.expectedPik, reportedSources: income.sources.reportedPik },
  ];
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Income from positions</h2>
        <p>
          What each position should have earned over the period at its own par and coupon, against the statement of operations.
          A difference over {income.tolerancePct}% goes to the review queue.
        </p>
      </div>
      <div className="da-gridwrap"><table className="da-grid">
        <thead><tr><th>Income</th><th className="num">From positions</th><th className="num">Statement</th><th className="num">Difference</th><th className="num">%</th><th className="num">Result</th></tr></thead>
        <tbody>
          {lines.map((line) => {
            const both = joinSources(line.reportedSources, line.expectedSources);
            const off = line.difference != null && line.pct != null && Math.abs(line.difference) >= 5000 && Math.abs(line.pct) > income.tolerancePct;
            const reported = line.reported == null ? 'Not reported' : millions(line.reported);
            const difference = line.difference == null ? '' : signedMillions(line.difference);
            const pct = line.pct == null ? '' : `${line.pct < 0 ? '\u2212' : '+'}${Math.abs(line.pct).toFixed(1)}%`;
            const result = line.difference == null ? 'Not compared' : off ? 'Review' : 'Within';
            return (
              <tr key={line.key} className={off ? 'flag' : ''}>
                <RecCell sources={both} display={line.label}>{line.label}</RecCell>
                <RecCell className="num" sources={line.expectedSources} display={millions(line.expected)}>{millions(line.expected)}</RecCell>
                <RecCell className="num" sources={line.reportedSources} display={reported}>{reported}</RecCell>
                <RecCell className={`num ${line.difference != null ? moveTone(line.difference) : ''}`} sources={both} display={difference}>{difference}</RecCell>
                <RecCell className="num" sources={both} display={pct}>{pct}</RecCell>
                <RecCell className="num" sources={both} display={result}><span className={`da-st ${off ? 'near' : 'ok'}`}>{result}</span></RecCell>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      <div className="da-gridwrap"><table className="da-grid">
        <thead><tr><th>Position</th><th className="num">Average par</th><th className="num">Rate</th><th className="num">Index</th><th>Day count</th><th className="num">Interest</th><th className="num">PIK</th><th>Terms from</th></tr></thead>
        <tbody>
          {rows.map((row) => {
            const index = row.index == null ? '' : `${ratePct(row.index)}${row.indexFrom === 'IMPLIED' ? ' implied' : ''}`;
            const cash = row.expectedCash == null ? (row.note || '') : millions(row.expectedCash);
            const pik = row.expectedPik == null || row.expectedPik === 0 ? '' : millions(row.expectedPik);
            const dayCount = row.dayCount ? (DAY_COUNT_LABEL[row.dayCount] || row.dayCount) : '';
            const terms = row.termsFrom ? TERMS_FROM_LABEL[row.termsFrom] : '';
            return (
              <tr key={row.id} className={row.expectedCash == null ? 'flag' : ''}>
                <RecCell sources={row.sources.expected} display={row.name}>{row.name}</RecCell>
                <RecCell className="num" sources={row.sources.par} display={millions(row.averagePar)}>{millions(row.averagePar)}</RecCell>
                <RecCell className="num" sources={row.sources.rate} display={ratePct(row.rate)}>{ratePct(row.rate)}</RecCell>
                <RecCell className="num" sources={row.sources.rate} display={index}>{index}</RecCell>
                <RecCell sources={row.sources.rate} display={dayCount}>{dayCount}</RecCell>
                <RecCell className="num" sources={row.sources.expected} display={cash}>{cash}</RecCell>
                <RecCell className="num" sources={row.sources.expected} display={pik}>{pik}</RecCell>
                <RecCell sources={row.sources.rate} display={terms}>{terms}</RecCell>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {income.assumptions.map((line) => <p key={line} className="da-note">{line}</p>)}
    </section>
  );
}

function DriftTab({ rec, threshold, onThreshold }: { rec: FundRec; threshold: number; onThreshold: (value: number) => void }) {
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Prior period to current period</h2>
        <p>
          Each movement should be explained by a flow in the pack. Unexplained moves above{' '}
          <select value={threshold} onChange={(event) => onThreshold(Number(event.target.value))}>{[5, 10, 15, 25].map((value) => <option key={value} value={value}>{value}%</option>)}</select>{' '}
          go to the review queue.
        </p>
      </div>
      <div className="da-gridwrap"><table className="da-grid">
        <thead><tr><th>Line</th><th className="num">Prior</th><th className="num">Current</th><th className="num">Change</th><th className="num">%</th><th>Explained by</th></tr></thead>
        <tbody>
          {rec.drift.map((row) => {
            const digits = 2;
            const fmt = (value: number) => (row.ratio ? value.toFixed(digits) : millions(value));
            const both = joinSources(row.currentSources, row.priorSources);
            const change = row.ratio ? `${row.change < 0 ? '−' : '+'}${Math.abs(row.change).toFixed(digits)}` : signedMillions(row.change);
            const pct = row.changePct == null ? '—' : percent(row.changePct, 1, true);
            const explained = row.explained || (row.flagged ? 'Unexplained' : 'Within threshold');
            return (
              <tr key={row.id} className={row.flagged ? 'flag' : ''}>
                <RecCell sources={both} display={row.label}>{row.label}</RecCell>
                <RecCell className="num" sources={row.priorSources} display={fmt(row.prior)}>{fmt(row.prior)}</RecCell>
                <RecCell className="num" sources={row.currentSources} display={fmt(row.current)}>{fmt(row.current)}</RecCell>
                <RecCell className={`num ${moveTone(row.change, !row.ratio)}`} sources={both} display={change}>{change}</RecCell>
                <RecCell className={`num ${moveTone(row.changePct, false)}`} sources={both} display={pct}>{pct}</RecCell>
                <RecCell sources={both} display={explained}>{row.explained || (row.flagged ? <span className="da-st near">Unexplained</span> : 'Within threshold')}</RecCell>
              </tr>
            );
          })}
          {!rec.drift.length && <tr><td colSpan={6}>No prior period amounts to compare against.</td></tr>}
        </tbody>
      </table></div>
    </section>
  );
}

/** Our book against the administrator's schedule of investments, position by position. */
function PositionsTab({ rec }: { rec: FundRec }) {
  const { holdings } = rec;
  const [differencesOnly, setDifferencesOnly] = useState(holdings.bookOnFile && holdings.totals.ties < holdings.totals.count);
  if (!holdings.present) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>Positions vs administrator</h2></div>
        <div className="xp-empty">{holdings.note} Load the administrator&apos;s schedule of investments (market value from the fund administrator, dated {longDate(rec.periodEnd)}) to compare each position.</div>
      </section>
    );
  }
  const rows = differencesOnly ? holdings.rows.filter((row) => row.result !== 'Ties') : holdings.rows;
  const { totals } = holdings;
  const both = joinSources(holdings.totalSources.admin, holdings.totalSources.ours);
  const tone = (result: string) => (result === 'Ties' ? 'ok' : result === 'Break' ? 'breach' : 'near');
  const decisionOf = new Map(rec.items.filter((item) => item.tab === 'pos').map((item) => [item.id.slice('hold:'.length), item]));
  const said = (value: number | null) => (value == null ? '—' : millions(value));
  const differ = [totals.breaks ? `${totals.breaks} differ` : '', totals.adminOnly ? `${totals.adminOnly} admin only` : '', totals.oursOnly ? `${totals.oursOnly} ours only` : ''].filter(Boolean).join(', ');
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Positions vs administrator</h2>
          <p>Our book against the administrator&apos;s schedule of investments at {longDate(rec.periodEnd)}, $M. A position ties within ${(holdings.tolerance / 1000).toFixed(0)}k.</p>
        </div>
        <div className="rec-holdfacts">
          <RecFact className="da-fact" sources={holdings.totalSources.admin} display={millions(totals.admin)}><span>Administrator</span><strong>{millions(totals.admin)}M</strong><small>{totals.count - totals.oursOnly} positions</small></RecFact>
          <RecFact className="da-fact" sources={holdings.totalSources.ours} display={millions(totals.ours)}><span>Our book</span><strong>{millions(totals.ours)}M</strong><small>{totals.count - totals.adminOnly} positions</small></RecFact>
          <RecFact className="da-fact" sources={both} display={signedMillions(totals.difference)}><span>Difference</span><strong>{signedMillions(totals.difference)}</strong><small>Administrator less ours</small></RecFact>
          <RecFact className="da-fact" sources={both} display={`${totals.ties} of ${totals.count}`}><span>Agree</span><strong>{totals.ties} of {totals.count}</strong><small>{differ || 'Every position agrees'}</small></RecFact>
        </div>
        <p className="da-note">
          {holdings.note}
          {holdings.bookOnFile && totals.ties < totals.count ? ' Each difference is in the review queue: accept the administrator\'s value, adjust to ours, or query the administrator.' : ''}
        </p>
      </section>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>{differencesOnly ? 'Differences' : 'Every position'}</h2>
          <p>
            {rows.length} of {holdings.rows.length} shown.{' '}
            <button type="button" className="cr-link" onClick={() => setDifferencesOnly((value) => !value)}>{differencesOnly ? 'Show every position' : 'Show differences only'}</button>
          </p>
        </div>
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead>
              <tr>
                <th>Position</th><th>Strategy</th><th className="num">Administrator</th><th className="num">Our book</th>
                <th className="num">Difference</th><th className="num">Admin cost</th><th className="num">Result</th><th>Decision</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const pair = joinSources(row.adminSources, row.oursSources);
                const diff = row.difference == null || row.result === 'Ties' ? '—' : signedMillions(row.difference);
                const item = decisionOf.get(row.id);
                const decision = item?.decision === 'ACCEPT' ? 'Accepted' : item?.decision === 'ADJUST' ? 'Adjust to ours' : item?.decision === 'QUERY' ? 'With admin' : item ? 'To decide' : 'None needed';
                const decisionSources = item?.decisionSources.length ? item.decisionSources : pair;
                return (
                  <tr key={row.id} className={row.result === 'Ties' ? '' : 'flag'}>
                    <RecCell sources={pair} display={row.name}>{row.name}</RecCell>
                    <RecCell sources={pair} display={row.group}>{row.group}</RecCell>
                    <RecCell className="num" sources={row.adminSources} display={said(row.admin)}>{said(row.admin)}</RecCell>
                    <RecCell className="num" sources={row.oursSources} display={said(row.ours)}>{said(row.ours)}</RecCell>
                    <RecCell className={`num ${row.result === 'Ties' ? '' : moveTone(row.difference)}`} sources={pair} display={diff}>{diff}</RecCell>
                    <RecCell className="num" sources={row.adminSources} display={said(row.adminCost)}>{said(row.adminCost)}</RecCell>
                    <RecCell className="num" sources={pair} display={row.result}><span className={`da-st ${tone(row.result)}`}>{row.result}</span></RecCell>
                    <RecCell sources={decisionSources} display={decision}>{decision}</RecCell>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={8}>Every position agrees with the administrator.</td></tr>}
              <tr className="total">
                <td colSpan={2}>Total</td>
                <RecCell className="num" sources={holdings.totalSources.admin} display={millions(totals.admin)}>{millions(totals.admin)}</RecCell>
                <RecCell className="num" sources={holdings.totalSources.ours} display={millions(totals.ours)}>{millions(totals.ours)}</RecCell>
                <RecCell className={`num ${moveTone(totals.difference)}`} sources={both} display={signedMillions(totals.difference)}>{signedMillions(totals.difference)}</RecCell>
                <td colSpan={3} />
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function InputsTab({ rec }: { rec: FundRec }) {
  return (
    <section className="da-sec">
      <div className="da-sechead"><h2>Reconciliation inputs</h2><p>What this close reads for {rec.periodLabel}. Comparisons use the values on file at the prior certification.</p></div>
      <div className="da-gridwrap"><table className="da-grid">
        <thead><tr><th>Input</th><th>On file</th><th className="num">Status</th></tr></thead>
        <tbody>
          {rec.readiness.map((item) => {
            const status = item.ok ? 'On file' : item.required ? 'Missing' : 'Not needed';
            return (
              <tr key={item.key}>
                <RecCell sources={item.sources} display={item.label}>{item.label}</RecCell>
                <RecCell sources={item.sources} display={item.detail}>{item.detail}</RecCell>
                <RecCell className="num" sources={item.sources} display={status}><span className={`da-st ${item.ok ? 'ok' : item.required ? 'near' : 'na'}`}>{status}</span></RecCell>
              </tr>
            );
          })}
        </tbody>
      </table></div>
    </section>
  );
}
