import { useMemo } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { longDate, millions, shortDate, signedMillions, stepTone } from '../lib/format';
import type { TabKey } from '../lib/publish';
import type { BreakSummary, FundRec, RecBind } from '../lib/types';
import { BREAK_KIND, DECISION_WORD, breakFigure, entryStatus, sourcesOf } from './BreakDesk';
import { RecBit, RecCell, RecFact, joinSources } from './RecInspect';

/**
 * The two sign-off points that frame the controller's review: what the agent did before it (point 2) and what the
 * certifier reads after it (point 4). Decisions are recorded on the decision desk only; both tabs link there.
 */

const firstSentence = (text: string) => (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim();
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The notes a reconciliation workflow kept on this close. Read-only here: a new run replaces them. */
function RecNotes({ notes, outcome }: { notes: string; outcome: string }) {
  const host = useSurfaceHost();
  const text = useMemo(() => notes.replace(/^#{4,}\s/gm, '### '), [notes]);
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>The agent&apos;s notes</h2>
        {outcome ? <p>When these were saved: {outcome}</p> : null}
      </div>
      <host.Markdown className="rec-notes" text={text} />
    </section>
  );
}

/** Point 2: what the agent raised, what it suggests, and what it looked behind and found sound. */
export function AgentTab({ rec, summary, onPick }: { rec: FundRec; summary: BreakSummary; onPick: (id: string) => void }) {
  const verified = rec.checks.filter((check) => check.verified);
  const suggested = summary.entries.filter((entry) => entry.kind !== 'finding' && entry.kind !== 'explained' && entry.suggestion && entry.lane !== 'done');
  const findings = summary.entries.filter((entry) => entry.kind === 'finding');
  const { counts } = summary;
  if (!rec.statementId) return <div className="xp-empty">The agent reviews the pack when it is loaded. No administrator pack is on file for {rec.periodLabel}.</div>;
  if (!rec.agentReviewed) {
    return (
      <div className="xp-empty">
        The agent has not been over {rec.periodLabel}. It runs when the pack is loaded through the NAV reconciliation workflow. Until it has, the decision desk shows what the checks found on their own, and nothing has been looked behind.
      </div>
    );
  }
  const lanesHow = () => ({
    title: 'Where the agent left each entry',
    value: `${counts.needs} need you`,
    formula: 'Every break, open item and finding, by who has it now. Confirm in a batch holds entries below materiality whose suggestion a second source confirms and that move nothing in NAV.',
    rows: [
      { label: 'Needs you', value: String(counts.needs) },
      { label: 'Confirm in a batch', value: String(counts.confirm) },
      { label: 'Waiting on the administrator', value: String(counts.waiting) },
      { label: 'Ties verified by the agent', value: String(counts.verified) },
    ],
  });
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Raised beyond the checks</h2>
          <p>What the agent found that no check or review item carries, and the one cause where several entries share it. Each holds certification until a person decides it.</p>
        </div>
        <div className="rec-holdfacts">
          <RecFact className="da-fact" display={String(counts.findings)} how={lanesHow}><span>Findings open</span><strong>{counts.findings}</strong><small>{findings.length - counts.findings} settled</small></RecFact>
          <RecFact className="da-fact" display={String(counts.needs)} how={lanesHow}><span>Needs you</span><strong>{counts.needs}</strong><small>Findings and entries to decide</small></RecFact>
          <RecFact className="da-fact" display={String(counts.confirm)} how={lanesHow}><span>Confirm in a batch</span><strong>{counts.confirm}</strong><small>Below materiality, second source</small></RecFact>
          <RecFact className="da-fact" display={String(counts.verified)} how={lanesHow}><span>Ties verified</span><strong>{counts.verified}</strong><small>of {counts.ties} that tie</small></RecFact>
        </div>
        {findings.length > 0 ? (
          <div className="da-gridwrap">
            <table className="da-grid rec-fit">
              <thead><tr><th>Finding</th><th className="num">At stake ($M)</th><th>Agent suggests</th><th>Where it stands</th><th>Write-up</th></tr></thead>
              <tbody>
                {findings.map((entry) => {
                  const sources = sourcesOf(entry, rec);
                  const status = entryStatus(entry);
                  const stake = entry.difference == null ? '—' : millions(Math.abs(entry.difference));
                  const suggests = DECISION_WORD[entry.suggestion?.decision ?? ''] ?? '—';
                  const text = firstSentence(entry.cause);
                  return (
                    <tr key={entry.id} className={entry.lane === 'done' ? '' : 'flag'}>
                      <RecCell sources={sources} display={entry.title}><button type="button" className="cr-link rec-pick" onClick={() => onPick(entry.id)}>{entry.title}</button></RecCell>
                      <RecCell className="num" sources={sources} display={stake}>{stake}</RecCell>
                      <RecCell sources={sources} display={suggests}>{suggests}</RecCell>
                      <RecCell sources={sources} display={status.label}><span className={`da-st ${status.tone}`}>{entry.lane === 'done' ? 'Settled' : entry.lane === 'waiting' ? 'With admin' : 'Needs you'}</span></RecCell>
                      <RecCell sources={sources} display={text}>{text}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="da-note">The agent raised nothing beyond the checks on this period.</p>}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>Suggested decisions</h2>
          <p>Each break and open item the agent wrote up, with what it suggests. A suggestion decides nothing: choose one to decide it on the decision desk.</p>
        </div>
        {suggested.length > 0 ? (
          <div className="da-gridwrap">
            <table className="da-grid rec-fit">
              <thead><tr><th>Entry</th><th className="num">NAV at stake</th><th>Agent suggests</th><th>Confidence</th><th>Lane</th></tr></thead>
              <tbody>
                {suggested.map((entry) => {
                  const sources = joinSources(entry.suggestion!.sources, sourcesOf(entry, rec));
                  const stake = entry.navEffect != null ? signedMillions(entry.navEffect) : entry.exposure ? millions(entry.exposure) : breakFigure(entry.difference, entry.unit);
                  const suggests = DECISION_WORD[entry.suggestion!.decision] ?? entry.suggestion!.decision;
                  const confidence = entry.suggestion!.confidence ? entry.suggestion!.confidence.toLowerCase() : '—';
                  const lane = entry.held ? 'Held by a fix' : entry.group ? 'Under a finding' : entry.lane === 'confirm' ? 'Confirm in a batch' : entry.lane === 'waiting' ? 'With admin' : 'Needs you';
                  return (
                    <tr key={entry.id}>
                      <RecCell sources={sources} display={entry.title}><button type="button" className="cr-link rec-pick" onClick={() => onPick(entry.id)}>{entry.title}</button><span className="rec-who">{BREAK_KIND[entry.kind]}</span></RecCell>
                      <RecCell className="num" sources={sources} display={stake}>{stake}</RecCell>
                      <RecCell sources={sources} display={suggests}>{suggests}</RecCell>
                      <RecCell sources={sources} display={confidence}>{confidence}</RecCell>
                      <RecCell sources={sources} display={lane}><span className={`da-st ${entry.lane === 'confirm' ? 'ok' : entry.lane === 'needs' && !entry.group ? 'near' : 'na'}`}>{lane}</span></RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="da-note">No suggestion is waiting.</p>}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>Checked and found sound</h2>
          <p>Ties the agent looked behind, and what it compared each with. Nothing is asked of you here: it is what you do not need to check again. {counts.ties - verified.length > 0 ? `${plural(counts.ties - verified.length, 'other check')} tie${counts.ties - verified.length === 1 ? 's' : ''} by the figures alone.` : ''}</p>
        </div>
        {verified.length > 0 ? (
          <div className="da-gridwrap">
            <table className="da-grid rec-fit">
              <thead><tr><th>Check</th><th className="num">Figure ($M)</th><th className="num">Against ($M)</th><th>What the agent compared it with</th></tr></thead>
              <tbody>
                {verified.map((check) => {
                  const both = joinSources(check.aSources, check.bSources);
                  const why = check.verified!.why;
                  return (
                    <tr key={check.id}>
                      <RecCell sources={both} display={check.label}>{check.label}<span className="rec-who"><span className="da-st ok">Verified</span></span></RecCell>
                      <RecCell className="num" sources={check.aSources} display={millions(check.a)}>{millions(check.a)}</RecCell>
                      <RecCell className="num" sources={check.bSources} display={millions(check.b)}>{millions(check.b)}</RecCell>
                      <RecCell sources={joinSources(check.verified!.sources, both)} display={why}>{why}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="da-note">The agent marked no tie as verified. Every tie on this period ties by the figures alone.</p>}
      </section>

      {rec.closeNotes?.notes ? <RecNotes notes={rec.closeNotes.notes} outcome={rec.closeNotes.outcome} /> : null}
    </>
  );
}

interface DecidedRow {
  key: string;
  what: string;
  kind: string;
  decision: string;
  tone: 'ok' | 'near' | 'breach' | 'na';
  effect: number | null;
  note: string;
  sources: RecBind[];
}

/** Everything a certifier should read before certifying: findings, adjustments, material accepts, queries, explained breaks. */
function decidedRows(rec: FundRec, summary: BreakSummary): { rows: DecidedRow[]; minor: { count: number; total: number } } {
  const threshold = summary.materiality.threshold;
  const rows: DecidedRow[] = [];
  for (const finding of rec.findings) {
    const fixed = finding.state === 'resolved' && !finding.decision;
    rows.push({
      key: finding.id, what: finding.title, kind: 'Agent finding',
      decision: finding.state === 'open' ? 'Not decided' : finding.state === 'waiting' ? 'With admin' : fixed ? 'Fixed' : DECISION_WORD[finding.decision ?? ''] ?? 'Decided',
      tone: finding.state === 'open' ? 'breach' : finding.state === 'waiting' ? 'near' : 'ok',
      effect: finding.amount, note: finding.note || (fixed ? 'The entries it explained have cleared.' : firstSentence(finding.why)), sources: finding.sources,
    });
  }
  let minorCount = 0;
  let minorTotal = 0;
  for (const item of rec.items) {
    const material = Math.abs(item.effect) >= threshold;
    if (item.decision === 'ACCEPT' && !material) { minorCount += 1; minorTotal += Math.abs(item.effect); continue; }
    rows.push({
      key: item.id, what: item.title, kind: material ? 'Material item' : 'Review item',
      decision: item.decision ? DECISION_WORD[item.decision] ?? item.decision : 'Not decided',
      tone: item.decision == null ? 'breach' : item.decision === 'QUERY' ? 'near' : 'ok',
      effect: item.unit === 'USD' ? item.effect : null, note: item.note || firstSentence(item.why),
      sources: joinSources(item.decisionSources, item.noteSources, item.effectSources, item.adminSources),
    });
  }
  for (const check of rec.checks) {
    if (check.result !== 'Break') continue;
    const explained = check.explained && !check.explained.lapsed;
    rows.push({
      key: `check:${check.id}`, what: check.label, kind: 'Break',
      decision: explained ? 'Explained' : 'Open', tone: explained ? 'ok' : 'breach',
      effect: check.difference, note: explained ? check.explained!.note : 'Not explained',
      sources: joinSources(check.explained?.sources, check.aSources, check.bSources),
    });
  }
  return { rows, minor: { count: minorCount, total: minorTotal } };
}

/** Point 4: whether the NAV can be certified, what was decided on the way, and the close calendar. */
export function CertifyTab({ rec, summary, viewer, busy, ready, onSubmit, onWithdraw, onCertify, onOpen }: {
  rec: FundRec;
  summary: BreakSummary;
  viewer: string | null;
  busy: boolean;
  /** The certification scope has been read, so certifying can be recorded. */
  ready: boolean;
  onSubmit: () => void;
  onWithdraw: () => void;
  onCertify: () => void;
  onOpen: (tab: TabKey) => void;
}) {
  const { gate } = rec;
  const { rows, minor } = decidedRows(rec, summary);
  const threshold = summary.materiality.threshold;
  const secondPerson = certifyBlockFor(rec, viewer);
  const tabOf: Record<string, TabKey> = { integrity: 'integrity', positions: 'positions', roll: 'roll', val: 'val', fees: 'fees', drift: 'drift' };
  const who = (name: string | null, role: string) => name ?? `${role} not named on the fund`;
  const gateSources = joinSources(rec.sources.progress, rec.sources.certified);
  const stands = rec.certified ? `Certified${rec.certifiedAt ? ` ${longDate(rec.certifiedAt)}` : ''}.`
    : rec.canCertify ? secondPerson ?? 'Ready to certify.'
      : gate.canSubmit ? 'Nothing is left to settle. Submit the review for certification.'
        : `${rec.certifyBlock ?? 'Not ready'}.`;
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Can the NAV be certified</h2>
          <p>What the reconciliation standard asks for before a NAV is certified. The review is submitted by the controller and certified by the approver{gate.twoPerson ? ', who must be a different person on this fund' : ''}.</p>
        </div>
        <RecBit className={`rec-verdict ${rec.certified || rec.canCertify || gate.canSubmit ? 'ok' : 'breach'}`} sources={gateSources} display={stands}>
          <b>{stands}</b>{' '}
          <span>Controller: {who(gate.controller, 'Controller')}. Approver: {who(gate.approver, 'Approver')}.</span>
        </RecBit>
        <div className="da-gridwrap">
          <table className="da-grid rec-fit">
            <thead><tr><th>The standard asks</th><th>Status</th><th>Where it stands</th></tr></thead>
            <tbody>
              {gate.criteria.map((item) => {
                const label = item.met ? 'Met' : item.blocks ? 'Not met' : 'To note';
                return (
                  <tr key={item.key}>
                    <RecCell sources={gateSources} display={item.label}>{item.label}</RecCell>
                    <RecCell sources={gateSources} display={label}><span className={`da-st ${item.met ? 'ok' : item.blocks ? 'breach' : 'near'}`}>{label}</span></RecCell>
                    <RecCell sources={gateSources} display={item.detail}>{item.detail}{!item.met && !item.blocks ? '. It does not hold certification; certify knowing it.' : ''}</RecCell>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rec.certified && (
          <div className="rec-signoff">
            {gate.submitted
              ? <button type="button" className="btn" disabled={busy} onClick={onWithdraw}>Take back the submission</button>
              : <button type="button" className="btn btn-primary" disabled={busy || !gate.canSubmit} onClick={onSubmit}>Submit for certification</button>}
            <button type="button" className="btn btn-primary" disabled={busy || !ready || !rec.canCertify || Boolean(secondPerson)} onClick={onCertify}>
              {rec.adjustments ? 'Certify with proposed adjustments' : 'Certify NAV'}
            </button>
            <span className="da-note">
              {gate.submitted ? (secondPerson ?? `Submitted by ${gate.submitted.by}${gate.submitted.at ? ` on ${shortDate(gate.submitted.at)}` : ''}.`)
                : gate.canSubmit ? 'Submitting records your sign-off. Any decision changed afterwards takes it back.'
                  : `Cannot be submitted yet: ${gate.submitBlock ?? 'not ready'}.`}
            </span>
          </div>
        )}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>What was decided</h2>
          <p>
            What the agent raised, every adjustment, every item at or above materiality (${millions(threshold, 3)}M), every query and every break.{' '}
            {minor.count
              ? <RecBit display={`${minor.count} accepted below materiality`} how={() => ({
                title: 'Accepted below materiality',
                value: `${millions(minor.total, 3)}M`,
                formula: `Review items accepted at the administrator’s figure whose NAV effect is below materiality (${millions(threshold, 3)}M), added up without sign. The standard asks that what is accepted in total stays under materiality.`,
                rows: rec.items.filter((item) => item.decision === 'ACCEPT' && Math.abs(item.effect) < threshold).map((item) => ({ label: item.title, value: signedMillions(item.effect, 3) })),
              })}>
                <b className={minor.total >= threshold ? 'da-late' : ''}>{plural(minor.count, 'item')} accepted below materiality add up to {millions(minor.total, 3)}M{minor.total >= threshold ? ', which is over materiality in total' : ''}.</b>
              </RecBit>
              : 'Nothing was accepted below materiality.'}
          </p>
        </div>
        {rows.length > 0 ? (
          <div className="da-gridwrap">
            <table className="da-grid rec-fit">
              <thead><tr><th>What</th><th>Decision</th><th className="num">NAV effect ($M)</th><th>Note on file</th></tr></thead>
              <tbody>
                {rows.map((row) => {
                  const effect = row.effect == null ? '—' : signedMillions(row.effect);
                  return (
                    <tr key={row.key} className={row.tone === 'breach' ? 'flag' : ''}>
                      <RecCell sources={row.sources} display={row.what}>{row.what}<span className="rec-who">{row.kind}</span></RecCell>
                      <RecCell sources={row.sources} display={row.decision}><span className={`da-st ${row.tone}`}>{row.decision}</span></RecCell>
                      <RecCell className="num" sources={row.sources} display={effect}>{effect}</RecCell>
                      <RecCell sources={row.sources} display={row.note}>{row.note}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="da-note">{rec.statementId ? 'Nothing was raised, adjusted, queried or explained on this period.' : 'Nothing to read until the administrator pack is loaded.'}</p>}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>Close calendar</h2>
          <p>The dates behind the four sign-off points, from the fund&apos;s close lag. Certification target {shortDate(rec.targetDate)}.</p>
        </div>
        <div className="da-gridwrap">
          <table className="da-grid rec-fit">
            <thead><tr><th>Step</th><th>Owner</th><th>Due</th><th>Status</th><th>Detail</th></tr></thead>
            <tbody>
              {rec.steps.map((step) => (
                <tr key={step.key}>
                  <RecCell sources={step.sources} display={step.name}>
                    {step.tab ? <button type="button" className="cr-link rec-pick" onClick={() => onOpen(tabOf[step.tab!] ?? 'integrity')}>{step.name}</button> : step.name}
                  </RecCell>
                  <RecCell sources={step.sources} display={step.owner}>{step.owner}</RecCell>
                  <RecCell sources={step.dueSources} display={shortDate(step.due)}>{shortDate(step.due)}</RecCell>
                  <RecCell sources={step.sources} display={step.state}>
                    <span className={`da-st ${stepTone(step.state)}`}>{step.state}</span>
                    {step.overdue ? <span className="da-st breach da-gap">Overdue</span> : null}
                  </RecCell>
                  <RecCell sources={step.sources} display={step.detail}>{step.detail}</RecCell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/** Why the signed-in person cannot certify though the gate is met: the fund asks for a second person. Null otherwise. */
export function certifyBlockFor(rec: FundRec, viewer: string | null): string | null {
  const submitted = rec.gate.submitted;
  if (!rec.gate.twoPerson || !submitted || !viewer) return null;
  if (submitted.by.trim().toLowerCase() !== viewer.trim().toLowerCase()) return null;
  return `You submitted this review, and this fund asks for a second person to certify${rec.gate.approver ? ` (${rec.gate.approver})` : ''}.`;
}
