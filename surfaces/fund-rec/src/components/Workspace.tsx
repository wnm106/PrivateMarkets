import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import {
  CLOSE_PROCESS, DEFAULT_DRIFT_THRESHOLD, certify, loadClose, recFigures, recordSubjectDecision, reopen, submitReview, withdrawReview,
} from '../lib/data';
import { HEALTH_LABEL, healthTone, longDate, millions, percent, shortDate, signedMillions } from '../lib/format';
import { TABS, TAB_LABEL, pendingRecTabs, recTabs, type TabKey } from '../lib/publish';
import type { BreakEntry, FundRec, FundRecClose, RecBind, RecRollPartKey, RecStage, StageKey, StageState } from '../lib/types';
import { BreakDetail, BreaksTab, clearable, subjectOf } from './BreakDesk';
import { FundRecTree } from './FundRecTree';
import { NavPackTab } from './NavPackTab';
import { AgentTab, CertifyTab, certifyBlockFor } from './SignoffTabs';
import { RollCompareSection, RowFlags } from './DataAudit';
import { PackIntakeSection, usePackIntake, type PackIntakeState } from './PackIntake';
import { InputFillPanel } from './InputFills';
import { RecBit, RecCell, RecFact, RecInspectProvider, RecLabel, RecPress, joinSources, useRecLink } from './RecInspect';
import { rollWorking, type RollSide } from './roll-working';

const STAGE_TONE: Record<StageState, 'ok' | 'near' | 'breach' | 'na'> = { done: 'ok', ready: 'ok', open: 'near', blocked: 'breach', waiting: 'na' };
const STAGE_WORD: Record<StageState, string> = { done: 'Done', ready: 'Ready', open: 'To do', blocked: 'With admin', waiting: 'Waiting' };

/** Green when the movement is up, red when it is down. Blank when the cell prints as a dash. */
function moveTone(value: number | null | undefined, money = true): string {
  if (value == null || !Number.isFinite(value) || value === 0) return '';
  if (money && Math.abs(value) / 1e6 < 0.005) return '';
  return value > 0 ? 'up' : 'dn';
}

const head = <T,>(rows: T[], limit: number) => rows.slice(0, limit);

/**
 * One fund's close beside the funds in the close: pick a fund in the tree, clear its breaks on the Breaks tab,
 * pick the next. The fund, the open tab and the break picked are in the address (?fund=, ?tab=, ?item=). docs/NAVIGATION.md.
 */
export function FundRecWorkspace({ fundId }: { fundId: string }) {
  const host = useSurfaceHost();
  const [version, setVersion] = useState(0);
  const open = (id: string) => {
    if (id !== fundId) host.navigate(`${host.basePath}?fund=${encodeURIComponent(id)}`);
  };
  return (
    <div className="rec-shell">
      <FundRecTree fundId={fundId} version={version} onSelect={open} />
      <FundRecPanel key={fundId} fundId={fundId} onChanged={() => setVersion((value) => value + 1)} />
    </div>
  );
}

function FundRecPanel({ fundId, onChanged }: { fundId: string; onChanged: () => void }) {
  const host = useSurfaceHost();
  const userAsOf = host.asOfDate;
  const userKnowledge = host.knowledgeDate;
  const [close, setClose] = useState<FundRecClose | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(DEFAULT_DRIFT_THRESHOLD);
  // The open tab and the break picked are in the address (?tab=breaks&item=fee), so a link or a reload returns to them.
  const [tabParam, setTabParam] = host.useQueryParam('tab');
  const [itemParam, setItemParam] = host.useQueryParam('item');
  const askedTab = TABS.some(([key]) => key === tabParam) ? (tabParam as TabKey) : null;
  const tab: TabKey = askedTab ?? 'close';
  const picked = itemParam;
  const setTab = setTabParam;
  const pick = setItemParam;
  // Until the person picks a stage, the page follows the close to its first stage with something to settle.
  const [stageKey, setStageKey] = useState<StageKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rec = close?.rec ?? null;

  // A certified close reads at its certification: the As Of date and the
  // knowledge instant it was certified at. docs/CERTIFICATION.md.
  const scope = host.useCertification({ processCode: CLOSE_PROCESS, subjectEntityId: rec?.closeEntityId, periodEnd: rec?.periodEnd });
  // Choosing another period reads it at the user's dates until its own certification is read.
  const standing = scope.certification ?? scope.reopened;
  const certFits = !period || standing?.periodEnd === period;
  const dates = certFits ? scope.dates : { asOfDate: userAsOf, knowledgeDate: userKnowledge, pinnedBy: null, asOfKeptBy: null };
  const asOfDate = dates.asOfDate;
  // Pinned or being re-certified, the period is the certification's.
  const pinnedPeriod = certFits && (scope.pinned || dates.asOfKeptBy) ? standing?.periodEnd ?? null : null;

  const load = useCallback(async () => {
    const result = await loadClose(host, { fundId, periodEnd: period ?? pinnedPeriod, asOfDate, knowledgeDate: dates.knowledgeDate, driftThresholdPct: threshold });
    if (result.error) { setError(result.error); return; }
    setClose(result.close);
    setError(null);
    // The host object changes with the user's dates; the dates this close reads at are listed.
  }, [fundId, period, pinnedPeriod, asOfDate, dates.knowledgeDate, threshold]);

  useEffect(() => { void load(); }, [load]);

  host.useCrumbs(rec
    ? [{ label: 'Reconciliation', href: host.basePath }, { label: rec.fundName }, { label: `${rec.periodLabel} close` }]
    : [{ label: 'Reconciliation', href: host.basePath }]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); await load(); onChanged(); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save'); } finally { setBusy(false); }
  };

  const breaks = close?.breaks ?? null;
  const stages = useMemo(() => close?.stages ?? [], [close]);
  const certification = certFits ? scope.certification ?? null : null;
  const reopened = certFits ? scope.reopened : null;
  // What a submitted pack starts and how the fund's review runs stand: read once Pack in is open, and the close is read again when a run ends.
  const packOpen = Boolean(close) && (stageKey === 'pack' || tabParam === 'inputs' || (!stageKey && !askedTab && close?.current === 'pack'));
  const packIntake = usePackIntake(fundId, packOpen, () => { void load(); onChanged(); });
  const publishedTabs = useMemo(
    () => (close && scope.ready ? recTabs({ close, certification, view: scope.view, reopened, intake: packIntake.intake }) : pendingRecTabs()),
    [close, scope.ready, certification, scope.view, reopened, packIntake.intake],
  );
  host.usePublishTabs(publishedTabs);
  host.usePublishFocus(rec ? {
    entityId: rec.fundId,
    entityName: rec.fundName,
    entityCode: rec.fundCode,
    domainCode: 'FUND',
    summary: `${rec.periodLabel} NAV close: ${HEALTH_LABEL[rec.health] ?? rec.health}`,
    snapshot: { period: rec.periodLabel, health: rec.health, navReported: rec.navReported, navProposed: rec.navProposed, certified: rec.certified },
  } : null);

  if (!rec) return error ? <div className="xp-error">{error}</div> : <div className="xp-empty">Loading close…</div>;

  const ctx = { host, rec, asOfDate };
  const figures = recFigures(rec);
  // Closes certified before certifications were recorded, or whose record failed, are not pinned.
  const unpinned = rec.certified && scope.ready && !scope.error && !certification && !reopened;
  // The prior period's certification this close compared against, so a later re-certification of it shows here.
  const dependsOn = rec.priorCertification ? [rec.priorCertification.id] : [];
  const viewer = close?.viewer ?? null;
  const secondPerson = certifyBlockFor(rec, viewer);
  const onSubmit = () => run(() => submitReview(ctx));
  const onWithdraw = () => run(() => withdrawReview(ctx));
  // Each entry of the batch is its own decision, recorded as the signed-in person, in the order shown.
  const onConfirmBatch = (entries: BreakEntry[]) => run(async () => {
    for (const chosen of entries) {
      const subject = subjectOf(chosen, rec);
      const suggested = chosen.suggestion;
      if (!subject || !suggested || (suggested.decision !== 'ACCEPT' && suggested.decision !== 'EXPLAIN')) continue;
      await recordSubjectDecision(ctx, subject, suggested.decision, suggested.note || suggested.why);
    }
  });
  const onCertify = () => run(async () => {
    if (scope.blockedBy) throw new Error(scope.blockedBy);
    if (secondPerson) throw new Error(secondPerson);
    // What the person saw is what is certified. The records are marked first,
    // so the instant the certification stamps already knows the close is certified.
    const seen = recFigures(rec);
    const closeId = await certify(ctx);
    await scope.certify(seen, { subjectEntityId: closeId, dependsOn });
  });
  const onPin = () => run(async () => {
    if (scope.blockedBy) throw new Error(scope.blockedBy);
    if (!rec.closeEntityId) throw new Error('This close has no close record to certify on.');
    await scope.certify(figures, { note: 'Recorded after certification, as known when recorded.', subjectEntityId: rec.closeEntityId, dependsOn });
  });
  const onReopen = (reason: string) => run(async () => {
    await scope.reopen(reason);
    await reopen(ctx);
  });
  const tabCount = (key: TabKey) => (key === 'val' || key === 'fees' || key === 'drift' || key === 'positions'
    ? rec.items.filter((item) => item.tab === (key === 'positions' ? 'pos' : key) && item.decision == null).length
    : key === 'breaks' ? (breaks ? breaks.counts.needs + breaks.counts.confirm : 0)
    : key === 'agent' ? (breaks?.counts.findings ?? 0)
    : key === 'pack' ? rec.pack.components.filter((part) => part.status === 'Breaks' || (part.required && part.status === 'Not on file')).length
    : key === 'integrity' ? rec.breaks : key === 'roll' ? (rec.roll.present && !rec.roll.tied ? 1 : 0) + (rec.rollCompare?.counts.differs ?? 0) : key === 'inputs' ? rec.readiness.filter((item) => item.required && !item.ok).length : 0);

  const current = stages.find((entry) => entry.key === close!.current) ?? stages[stages.length - 1];
  const stageOfTab = (key: TabKey): StageKey | null => stages.find((entry) => entry.tabs.includes(key))?.key ?? null;
  // A tab asked for in the address opens its stage until the person picks another.
  const stage = stages.find((entry) => entry.key === (stageKey ?? (askedTab ? stageOfTab(askedTab) : null))) ?? current;
  const stageTabs = stage.tabs as TabKey[];
  const shownTab: TabKey = stageTabs.includes(tab) ? tab : stageTabs.find((key) => tabCount(key) > 0) ?? stageTabs[0];
  const goStage = (next: RecStage) => {
    setStageKey(next.key);
    const tabs = next.tabs as TabKey[];
    setTab(tabs.find((key) => tabCount(key) > 0) ?? tabs[0]);
  };
  const openTab = (key: TabKey) => { setStageKey(stageOfTab(key)); setTab(key); };
  const before = stages[stage.number - 2] ?? null;
  const after = stages[stage.number] ?? null;
  const stageSources = (entry: RecStage): RecBind[] => joinSources(
    ...rec.steps.filter((step) => (entry.key === 'pack' && step.key === 'pack') || (entry.key === 'certify' && (step.key === 'signoff' || step.key === 'certify'))).map((step) => step.sources),
    ...(entry.key === 'pack' ? rec.readiness.map((item) => item.sources) : []),
    ...(entry.key === 'agent' ? [...rec.findings.map((finding) => finding.sources), ...rec.checks.map((check) => check.verified?.sources)] : []),
    ...(entry.key === 'review' ? [
      ...rec.items.flatMap((item) => [item.adminSources, item.oursSources]),
      ...rec.checks.filter((check) => check.result !== 'Ties').flatMap((check) => [check.aSources, check.bSources]),
    ] : []),
    ...(entry.key === 'certify' ? [rec.sources.progress, rec.sources.certified] : []),
    // Every point reads the period it is for, so a point with nothing behind it yet still answers right-click.
    rec.sources.period,
  );
  const pointsDone = stages.filter((entry) => entry.state === 'done').length;

  // The decision desk's work list: what a person decides here, findings first and then the largest. With nothing
  // picked, the first is shown, so arriving from the queue goes straight to work.
  const toClear = (breaks?.entries ?? []).filter((candidate) => clearable(candidate) && !candidate.held && (candidate.lane === 'needs' || candidate.lane === 'confirm'));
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
          <p>NAV close for <RecBit sources={rec.sources.period} display={longDate(rec.periodEnd)}>{longDate(rec.periodEnd)}</RecBit>. {rec.healthNote}.</p>
        </div>
        <div className="da-facts five">
          <RecFact className="da-fact big" sources={rec.sources.navReported} display={reported}><span>NAV as reported</span><strong>{reported === '—' ? reported : `${reported}M`}</strong></RecFact>
          <RecFact className="da-fact" sources={rec.sources.navProposed} display={proposed}><span>Proposed NAV</span><strong>{proposed === '—' ? proposed : `${proposed}M`}</strong><small>{rec.adjustments ? `${rec.adjustments} adjustment${rec.adjustments === 1 ? '' : 's'}` : 'No adjustments'}</small></RecFact>
          <RecFact className="da-fact" sources={rec.sources.navChange} display={percent(rec.navChangePct, 1, true)}><span>Change on prior</span><strong>{percent(rec.navChangePct, 1, true)}</strong><small>{rec.navPrior == null ? 'No prior NAV' : `Prior ${millions(rec.navPrior)}M`}</small></RecFact>
          <RecFact className="da-fact" sources={rec.sources.netIrr} display={rec.netIrr == null ? '—' : percent(rec.netIrr)}><span>Net IRR</span><strong>{rec.netIrr == null ? '—' : percent(rec.netIrr)}</strong></RecFact>
          <RecFact className="da-fact" sources={rec.sources.target} display={shortDate(rec.targetDate)}><span>Certify by</span><strong>{shortDate(rec.targetDate)}</strong><small>{rec.certified ? 'Certified' : rec.daysToTarget >= 0 ? `${rec.daysToTarget} days left` : `${-rec.daysToTarget} days late`}</small></RecFact>
        </div>
        <RecFact className="da-holdbox" sources={rec.sources.progress} display={`${pointsDone} of ${stages.length}`}>
          <div className="da-holdtop"><span>Sign-off points</span><b>{pointsDone} of {stages.length}</b></div>
          <div className="da-bar"><i style={{ width: `${(pointsDone / stages.length) * 100}%` }} /></div>
          <p>
            {rec.certified ? `NAV certified ${rec.certifiedAt ? longDate(rec.certifiedAt) : ''}.`
              : rec.canCertify ? secondPerson ?? `Submitted by ${rec.gate.submitted?.by ?? 'the reviewer'}. Ready to certify.`
                : rec.gate.canSubmit ? 'Nothing is left to settle.'
                  : `Cannot be certified yet: ${rec.certifyBlock ?? 'not ready'}.`}
          </p>
          {rec.certified
            ? <host.ReopenButton disabled={busy || !scope.ready} onReopen={onReopen} />
            : rec.gate.canSubmit
              ? <button type="button" className="btn btn-primary" disabled={busy} onClick={onSubmit}>Submit for certification</button>
              : (
                <button type="button" className="btn btn-primary" disabled={busy || !rec.canCertify || !scope.ready || Boolean(secondPerson)} onClick={onCertify}>
                  {reopened
                    ? `Re-certify as of ${longDate(reopened.asOfDate)}`
                    : rec.adjustments ? 'Certify with proposed adjustments' : 'Certify NAV'}
                </button>
              )}
        </RecFact>
      </header>

      <div className="da-toolbar">
        <RecLabel sources={rec.sources.period} display={longDate(rec.periodEnd)}>Period
          <select value={period ?? rec.periods[0]} onChange={(event) => setPeriod(event.target.value === rec.periods[0] ? null : event.target.value)}>
            {rec.periods.map((end) => <option key={end} value={end}>{longDate(end)}</option>)}
          </select>
        </RecLabel>
        <SurfaceLink href={host.basePath} className="btn">Work queue</SurfaceLink>
        <SurfaceLink href={`/funds/${rec.fundId}/overview?view=fund`} className="btn">Fund record</SurfaceLink>
      </div>
      {error && <div className="xp-error">{error}</div>}
      {certFits && scope.ready && <host.CertifiedBanner scope={scope} figures={figures} />}
      {unpinned && (
        <div className="cert-banner cert-warn cert-banner-head">
          <span><strong>Certified, but not pinned.</strong> This close was certified before certifications were recorded, so it shows current data and can still change. Recording it now pins it to what is known now.</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onPin}>Record certification</button>
        </div>
      )}

      <nav className="rec-stages" aria-label="Sign-off points">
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
                  <small>{entry.owner} · due {shortDate(entry.due)}{entry.overdue ? ', late' : ''}</small>
                </span>
              </RecPress>
            </li>
          ))}
        </ol>
      </nav>

      <section className="rec-stagehead" aria-label={`Point ${stage.number}: ${stage.label}`}>
        <div>
          <span className="rec-stagekicker">Point {stage.number} of {stages.length} · {stage.who === 'Agent' ? 'done by the agent' : `a person: ${stage.owner}`}{stage.key === current.key ? ' · the close is here' : ''}</span>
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

      <div className={`da-main${shownTab === 'breaks' ? '' : ' solo'}`}>
        <div>
          {shownTab === 'close' && breaks && <CertifyTab rec={rec} summary={breaks} viewer={viewer} busy={busy} ready={scope.ready} onSubmit={onSubmit} onWithdraw={onWithdraw} onCertify={onCertify} onOpen={openTab} />}
          {shownTab === 'agent' && breaks && <AgentTab rec={rec} summary={breaks} onPick={(id) => { setStageKey('review'); host.navigate(`${host.basePath}?fund=${encodeURIComponent(rec.fundId)}&tab=breaks&item=${encodeURIComponent(id)}`); }} />}
          {shownTab === 'breaks' && breaks && <BreaksTab summary={breaks} rec={rec} selected={entry?.id ?? null} busy={busy} onSelect={pick} onConfirmBatch={onConfirmBatch} />}
          {shownTab === 'pack' && <NavPackTab pack={rec.pack} checks={rec.checks} />}
          {shownTab === 'stmt' && <StatementTab rec={rec} onOpen={openTab} />}
          {shownTab === 'roll' && <RollTab rec={rec} onOpen={openTab} />}
          {shownTab === 'integrity' && <IntegrityTab rec={rec} onOpen={openTab} />}
          {shownTab === 'fees' && <FeesTab rec={rec} />}
          {shownTab === 'val' && <MarksTab rec={rec} onOpen={openTab} />}
          {shownTab === 'drift' && <DriftTab rec={rec} threshold={threshold} onThreshold={setThreshold} />}
          {shownTab === 'positions' && <PositionsTab rec={rec} onOpen={openTab} />}
          {shownTab === 'inputs' && <InputsTab rec={rec} intake={packIntake} knowledgeDate={dates.knowledgeDate} locked={rec.certified || scope.pinned} onSaved={async () => { await load(); onChanged(); }} />}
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
      </div>
    </div>
    </RecInspectProvider>
  );
}

/** A statement figure: $ millions, or a share count, or dollars a share. */
function lineAmount(value: number | null, unit?: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (unit === 'SHARES') return Math.round(value).toLocaleString('en-US');
  if (unit === 'PER_SHARE') return `$${value.toFixed(2)}`;
  return millions(value);
}

function StatementTab({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
  if (!rec.statements.length) return <div className="xp-empty">No administrator statement for this period yet.</div>;
  return (
    <>
      {rec.statements.map((statement) => (
        <section className="da-sec" key={statement.kind}>
          <div className="da-sechead"><h2>{statement.title}</h2><p>{statement.kind === 'CHANGES' ? 'Fund administrator and internal sources for this period, $M.' : `Fund administrator against internal, and against the fund administrator source as of ${longDate(rec.priorPeriodEnd)}. $M.`}</p></div>
          <div className="da-gridwrap">
            <table className="da-grid da-roll rec-stmt">
              <StatementCols />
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
                      <RecCell sources={both.length ? both : line.currentSources} display={line.label}>{line.label}<RowFlags rec={rec} row={`line:${line.id}`} onOpen={onOpen} />{line.flagged ? <span className="da-st near da-gap">Unexplained drift</span> : null}{line.varianceFlagged ? <span className="da-st near da-gap">Source variance</span> : null}</RecCell>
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

/**
 * One column grid for every table on the NAV statement tab, so Fund admin, Internal, Variance,
 * Prior, Change and % sit at the same place from one statement to the next. The tables lay out
 * from these widths (table-layout: fixed), not from their own figures; the line column takes the rest.
 */
function StatementCols() {
  return (
    <colgroup>
      <col className="rec-stmt-line" />
      <col className="rec-stmt-amount" />
      <col className="rec-stmt-amount" />
      <col className="rec-stmt-diff" />
      <col className="rec-stmt-amount" />
      <col className="rec-stmt-diff" />
      <col className="rec-stmt-pct" />
    </colgroup>
  );
}

/** The roll-forward parts each statement tie line adds up; Total investment P&L is the P&L column. */
const TIE_PARTS: Record<string, RecRollPartKey[] | undefined> = {
  'Beginning fair value': ['begin'],
  Purchases: ['purchases'],
  'Proceeds from sales and repayments': ['repayments', 'sales', 'realized'],
  'Realized gain': ['realized'],
  'PIK capitalized': ['pik'],
  'Net change in unrealized': ['unrealizedChg'],
  'Ending fair value': ['endFv'],
  'Interest receivable, beginning': ['beginAccrued'],
  'Interest receivable, ending': ['endAccrued'],
  'Interest earned (cash pay)': ['interest'],
  'Fees and other income': ['fees'],
};

function RollTab({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
  const { roll } = rec;
  const link = useRecLink();
  if (!roll.present) return <RollCompareSection rec={rec} onOpen={onOpen} />;
  const keys = roll.columns.map((column) => column.key);
  const labels = roll.columns.map((column) => column.label);
  // A position's roll-forward as the statement ties work it, for its worked-out panels.
  const sideOf = (row: FundRec['roll']['rows'][number]): RollSide => {
    const side: RollSide = {
      name: row.name, side: 'as the roll-forward to the statements works it', keys, labels, values: row.values, sources: row.sources, parts: row.parts,
    };
    side.checks = [
      { label: labels[12], value: row.values[12], sources: row.sources[12], how: (() => { const how = rollWorking(side, 'reported', link); return how ? () => how : undefined; })() },
      { label: labels[13], value: row.values[13], difference: true, how: () => rollWorking(side, 'diff', link)! },
    ];
    return side;
  };
  const positionHow = (row: FundRec['roll']['rows'][number], index: number) => (row.header ? null : rollWorking(sideOf(row), keys[index], link));
  // A tie line's roll-forward figure, position by position, each opening where it comes from.
  const tieHow = (line: string, total: number) => {
    const fields = TIE_PARTS[line];
    const positions = roll.rows.filter((row) => !row.header);
    return {
      title: `${line}: roll-forward`,
      value: millions(total),
      formula: 'The roll-forward\'s figure for this line, added up over every position.',
      rows: positions.map((row) => {
        if (!fields || !row.parts) {
          return { label: row.name, value: millions(row.values[10]), ...(fields ? {} : (() => { const how = positionHow(row, 10); return how ? { how: () => how } : {}; })()) };
        }
        const parts = fields.map((field) => row.parts![field]).filter((part): part is NonNullable<typeof part> => Boolean(part));
        const amount = parts.reduce((sum, part) => sum + (part.value ?? 0), 0);
        return { label: row.name, value: millions(amount), ...link(parts.flatMap((part) => part.sources), millions(amount), `${row.name}: ${line}`) };
      }),
    };
  };
  const groups: Array<{ label: string; span: number }> = [];
  for (const column of roll.columns) {
    const last = groups[groups.length - 1];
    if (last && last.label === column.group) last.span += 1; else groups.push({ label: column.group, span: 1 });
  }
  const bad = roll.statement.some((value, index) => value != null && roll.columns[index].key !== 'diff' && Math.abs(roll.total[index] - value) >= 5000);
  const diffIndex = roll.columns.findIndex((column) => column.key === 'diff');
  return (
    <>
      <RollCompareSection rec={rec} onOpen={onOpen} />
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Roll-forward to the statements</h2>
          <p>The roll-forward the statement ties are run on, $M: opening value plus cash flows plus every P&amp;L driver equals ending value. Value is fair value plus accrued interest.</p>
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
                    // A group's row adds up the positions in it, so it opens them.
                    const how = row.header ? () => {
                      const members = roll.rows.filter((other) => !other.header && other.group === row.group);
                      return {
                        title: `${row.name}: ${roll.columns[index]?.label ?? ''}`,
                        value: text,
                        formula: `The sum of the ${members.length} position${members.length === 1 ? '' : 's'} in ${row.name}.`,
                        rows: members.map((member) => {
                          const how = positionHow(member, index);
                          return { label: member.name, value: millions(member.values[index]), ...(how ? { how: () => how } : link(member.sources[index], millions(member.values[index]), `${member.name}: ${roll.columns[index]?.label ?? ''}`)) };
                        }),
                      };
                    } : () => positionHow(row, index) ?? ({
                      // A figure with no record behind it (an opening value read before the position had one on file) still says what it is.
                      title: `${row.name}: ${roll.columns[index]?.label ?? ''}`,
                      value: text,
                      formula: index === 0 ? 'Fair value plus accrued interest at the prior certification. No value of the position\'s own was on file on that date.' : 'No record of the position carries this figure for the period.',
                      rows: [],
                    });
                    return <RecCell key={index} className={`num ${value < 0 ? 'neg' : ''}`} sources={row.sources[index]} display={text} how={how}>{text}</RecCell>;
                  })}
                </tr>
              ))}
              <tr className="net">
                <td>Total fund</td>
                {roll.total.map((value, index) => {
                  const text = Math.abs(value) < 5000 ? '—' : millions(value);
                  return (
                    <RecCell
                      key={index} className="num" sources={roll.totalSources[index]} display={text}
                      how={() => ({
                        title: `Total fund: ${roll.columns[index]?.label ?? ''}`, value: text, formula: 'The sum of every position in the roll-forward, group by group.',
                        rows: roll.rows.filter((row) => row.header).map((row) => {
                          const members = roll.rows.filter((other) => !other.header && other.group === row.group);
                          return {
                            label: row.name, value: millions(row.values[index]),
                            how: () => ({
                              title: `${row.name}: ${roll.columns[index]?.label ?? ''}`, value: millions(row.values[index]), formula: `The sum of the positions in ${row.name}.`,
                              rows: members.map((member) => {
                                const how = positionHow(member, index);
                                return { label: member.name, value: millions(member.values[index]), ...(how ? { how: () => how } : link(member.sources[index], millions(member.values[index]))) };
                              }),
                            }),
                          };
                        }),
                      })}
                    >
                      {text}
                    </RecCell>
                  );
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
                    <RecCell className="num" sources={tie.rollSources} display={millions(tie.rollforward)} how={() => tieHow(tie.line, tie.rollforward)}>{millions(tie.rollforward)}</RecCell>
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

function IntegrityTab({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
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
                  <RecCell sources={both} display={check.note ? `${check.label}. ${check.note}` : check.label}>{check.label}<RowFlags rec={rec} row={`check:${check.id}`} onOpen={onOpen} />{check.note ? <small className="rec-checknote">{check.note}</small> : null}</RecCell>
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
        <div className="da-sechead"><h2>Management fee</h2><p>Recomputed from fund terms: {fee.rate == null ? 'no rate on file' : <><RecBit sources={fee.sources.rate} display={`${fee.rate}%`}>{fee.rate}%</RecBit> of <RecBit sources={fee.sources.base} display={millions(fee.base, 0)}>{millions(fee.base, 0)}M</RecBit> {fee.basis === 'NET_ASSETS' ? 'average net assets' : fee.basis === 'TOTAL_ASSETS' ? 'average total assets' : 'commitments'}, {(fee.share * 100).toFixed(1)}% of a year</>}. Edit terms on the <SurfaceLink href={`/funds/${rec.fundId}/overview?view=fund`}>fund record</SurfaceLink>.</p></div>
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

function MarksTab({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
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
                  <RecCell sources={both} display={mark.name}>{mark.name}<RowFlags rec={rec} row={`position:${mark.id}`} onOpen={onOpen} /></RecCell>
                  <RecCell className="num" sources={mark.adminSources} display={mark.adminByHand ? `${admin}, entered by hand` : admin}>{mark.adminByHand ? <i className="rec-byhand">by hand</i> : null}{admin}</RecCell>
                  <RecCell className="num" sources={mark.agentSources} display={mark.agentByHand ? `${agent}, entered by hand` : agent}>{mark.agentByHand ? <i className="rec-byhand">by hand</i> : null}{agent}</RecCell>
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
function PositionsTab({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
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
                    <RecCell sources={pair} display={row.name}>{row.name}<RowFlags rec={rec} row={`position:${row.id}`} onOpen={onOpen} /></RecCell>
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

function InputsTab({ rec, intake, knowledgeDate, locked, onSaved }: { rec: FundRec; intake: PackIntakeState; knowledgeDate: string; locked: boolean; onSaved: () => Promise<void> }) {
  // The input open for entering what the pack left out, in the address (?fill=marks) so the Pack in to-do can link to it.
  const host = useSurfaceHost();
  const [fillParam, setFill] = host.useQueryParam('fill');
  const open = rec.readiness.find((item) => item.key === fillParam) ?? null;
  return (
    <>
    <PackIntakeSection rec={rec} state={intake} />
    <section className="da-sec">
      <div className="da-sechead"><h2>Reconciliation inputs</h2><p>What this close reads for {rec.periodLabel}. Comparisons use the values on file at the prior certification. Where the pack left a value out, fill it in by hand.</p></div>
      <div className="da-gridwrap"><table className="da-grid rec-inputs">
        <thead><tr><th>Input</th><th>On file</th><th className="num">Status</th><th /></tr></thead>
        <tbody>
          {rec.readiness.map((item) => {
            const inUse = (item.fills ?? []).filter((fill) => fill.replacedBy == null).length;
            const status = item.ok ? (inUse ? 'On file, by hand' : 'On file') : item.required ? 'Missing' : 'Not needed';
            const gaps = item.gaps?.length ?? 0;
            const fills = item.fills?.length ?? 0;
            const isOpen = open?.key === item.key;
            const action = gaps ? `Fill in ${gaps}` : fills ? `${fills} entered by hand` : null;
            return (
              <Fragment key={item.key}>
                <tr className={isOpen ? 'on' : ''}>
                  <RecCell sources={item.sources} display={item.label}>{item.label}</RecCell>
                  <RecCell sources={item.sources} display={item.detail}>{item.detail}</RecCell>
                  <RecCell className="num" sources={item.sources} display={status}><span className={`da-st ${item.ok ? 'ok' : item.required ? 'near' : 'na'}`}>{status}</span></RecCell>
                  <td className="num">
                    {action ? (
                      <button type="button" className={`btn${gaps && !item.ok ? ' primary' : ''}`} aria-expanded={isOpen} onClick={() => setFill(isOpen ? null : item.key)}>
                        {isOpen ? 'Close' : action}
                      </button>
                    ) : null}
                  </td>
                </tr>
                {isOpen ? (
                  <tr className="rec-fill-row">
                    <td colSpan={4}>
                      <InputFillPanel rec={rec} item={item} knowledgeDate={knowledgeDate} locked={locked} onSaved={onSaved} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table></div>
    </section>
    </>
  );
}
