import { useEffect, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { DecisionSubject } from '../lib/data';
import { longDate, millions, percent, signedMillions } from '../lib/format';
import type { TabKey } from '../lib/publish';
import type { BreakEntry, BreakSummary, FundRec, Lane, RecBind } from '../lib/types';
import { EvidenceList } from './DataAudit';
import { RecBit, RecCell, RecFact, RecPress, joinSources } from './RecInspect';

/**
 * The decision desk: everything of one fund's close that a person decides, in the lane that says who has it now
 * (needs you, confirm in a batch, waiting on the administrator), with the agent's write-up beside each and the
 * panel that decides the one picked. What the agent raised leads; the entries one cause explains sit under it.
 * This is the only place a decision is recorded. docs/NAV_REPORTS.md.
 */

export const BREAK_KIND: Record<BreakEntry['kind'], string> = { break: 'Break', item: 'Review item', missing: 'Figure missing', gap: 'Not on file', explained: 'Explained', finding: 'Agent finding' };
export const ITEM_TAB: Record<string, TabKey> = { fees: 'fees', pos: 'positions', val: 'val', drift: 'drift', roll: 'roll' };

export const DECISION_WORD: Record<string, string> = { ACCEPT: 'Accept', ADJUST: 'Adjust', QUERY: 'Query admin', EXPLAIN: 'Explain', FIX: 'Fix our load', VERIFIED: 'Verified' };

export function breakFigure(value: number | null, unit: BreakEntry['unit']): string {
  if (value == null) return '—';
  if (unit === 'POINTS') return value.toFixed(2);
  if (unit === 'COUNT') return String(value);
  if (unit === 'PCT') return `${value.toFixed(2)}%`;
  return millions(value);
}

function moveTone(value: number | null | undefined, money = true): string {
  if (value == null || !Number.isFinite(value) || value === 0) return '';
  if (money && Math.abs(value) / 1e6 < 0.005) return '';
  return value > 0 ? 'up' : 'dn';
}

/** Where an entry stands, in a word, and its tone. */
export function entryStatus(entry: BreakEntry): { label: string; tone: 'ok' | 'near' | 'breach' | 'na' } {
  if (entry.kind === 'explained') return { label: 'Explained', tone: 'ok' };
  if (entry.lane === 'done') return { label: 'Settled', tone: 'ok' };
  if (entry.decision === 'QUERY') return { label: 'With admin', tone: 'near' };
  if (entry.held) return { label: 'Held by a fix', tone: 'na' };
  if (entry.kind === 'finding') return { label: entry.suggestion ? `Agent suggests: ${DECISION_WORD[entry.suggestion.decision] ?? entry.suggestion.decision}` : 'Agent finding', tone: 'breach' };
  if (entry.lane === 'confirm') return { label: `Confirm: ${DECISION_WORD[entry.suggestion?.decision ?? ''] ?? 'as suggested'}`, tone: 'ok' };
  if (entry.kind === 'missing') return { label: 'Figure missing', tone: 'na' };
  if (entry.kind === 'gap') return { label: 'Not on file', tone: entry.blocking ? 'breach' : 'na' };
  if (entry.suggestion) return { label: `Suggested: ${DECISION_WORD[entry.suggestion.decision] ?? entry.suggestion.decision}`, tone: 'near' };
  if (entry.kind === 'break') return { label: 'Break', tone: 'breach' };
  return entry.material ? { label: 'Material', tone: 'near' } : { label: 'Minor', tone: 'na' };
}

/** Entries a person can clear here: breaks and open items. Gaps and missing figures are cleared by loading what is missing. */
export const clearable = (entry: BreakEntry) => entry.kind === 'break' || entry.kind === 'item' || entry.kind === 'explained' || entry.kind === 'finding';

/** The first sentence of a text, for a list cell. */
const firstSentence = (text: string) => (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim();

export function sourcesOf(entry: BreakEntry, rec: FundRec): RecBind[] {
  const own = joinSources(entry.reportedSources, entry.expectedSources);
  if (own.length) return own;
  const readiness = rec.readiness.find((item) => `gap:${item.key}` === entry.id);
  const check = rec.checks.find((item) => item.id === entry.id);
  const finding = entry.kind === 'finding' ? rec.findings.find((item) => item.id === entry.id) : null;
  return joinSources(finding?.sources, readiness?.sources, check?.aSources, check?.bSources, rec.sources.period);
}

export function tabOf(entry: BreakEntry, rec: FundRec): TabKey {
  if (entry.kind === 'finding') return 'agent';
  if (entry.component) return 'pack';
  if (entry.kind === 'item') return ITEM_TAB[rec.items.find((item) => item.id === entry.id)?.tab ?? ''] ?? 'close';
  return entry.kind === 'gap' ? 'inputs' : 'integrity';
}

type Filter = Lane | 'all';
const FILTERS: Array<[Filter, string]> = [['needs', 'Needs you'], ['confirm', 'Confirm in a batch'], ['waiting', 'Waiting on the administrator'], ['gap', 'Not on file'], ['done', 'Settled'], ['all', 'All']];
const LANE_NOTE: Record<Filter, string> = {
  needs: 'A person decides each of these. What the agent raised comes first, then the largest NAV at stake.',
  confirm: 'Below materiality, with a second source behind the agent\u2019s suggestion. Confirm them together, or open one to decide it yourself.',
  waiting: 'Queried with the administrator. Each holds the close open until it is answered and decided.',
  gap: 'A figure or a document the checks could not run without. Getting it loaded clears it; none of these holds up certification.',
  done: 'Decided, explained or fixed. Open one to change it.',
  all: 'Everything on this period, in every lane.',
};

/** The entries a filter shows, with the entries one cause explains placed under their finding. */
function laneRows(entries: BreakEntry[], filter: Filter): BreakEntry[] {
  const grouped = new Map<string, BreakEntry[]>();
  for (const entry of entries) if (entry.group) grouped.set(entry.group, [...(grouped.get(entry.group) ?? []), entry]);
  const rows: BreakEntry[] = [];
  for (const entry of entries) {
    if (entry.group) continue;
    if (filter !== 'all' && entry.lane !== filter) continue;
    rows.push(entry, ...(grouped.get(entry.id) ?? []));
  }
  return rows;
}

export function BreaksTab({ summary, rec, selected, busy, onSelect, onConfirmBatch }: {
  summary: BreakSummary;
  rec: FundRec;
  selected: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  /** Records each entry of the Confirm lane as the agent suggested. */
  onConfirmBatch: (entries: BreakEntry[]) => void;
}) {
  const [showTied, setShowTied] = useState(false);
  const top = summary.entries.filter((entry) => !entry.group);
  const count = (lane: Filter) => (lane === 'all' ? top.length : top.filter((entry) => entry.lane === lane).length);
  // Opens on the first lane with something in it, so a controller lands on what needs them.
  const first: Filter = (['needs', 'confirm', 'waiting'] as const).find((lane) => count(lane) > 0) ?? 'all';
  const [picked, setFilter] = useState<Filter | null>(null);
  const filter = picked ?? first;
  const capitalKeys = new Set(['contributions', 'distributions', 'otherCapital']);
  const capitalSources = joinSources(...rec.pack.bridge.steps.filter((step) => capitalKeys.has(step.key)).map((step) => step.sources));
  const changeSources = joinSources(rec.sources.navReported, rec.sources.navChange);
  const operationsSources = joinSources(changeSources, capitalSources);
  const navSources = rec.sources.navReported;
  const materiality = `$${millions(summary.materiality.threshold, 3)}M`;
  const ready = summary.verdict.startsWith('Ready') || summary.verdict.startsWith('Certified');
  const blockers = summary.entries.filter((entry) => entry.kind === 'break' || entry.kind === 'finding' || (entry.kind === 'item' && entry.material));
  const stepById = new Map(summary.entries.map((entry) => [entry.id, entry]));
  const proposedSources = joinSources(navSources, ...summary.bridge.steps.map((step) => {
    const entry = stepById.get(step.id);
    return entry ? joinSources(entry.reportedSources, entry.expectedSources) : [];
  }));
  const capital = summary.nav.capital;
  const operations = summary.nav.operations;
  const shown = laneRows(summary.entries, filter);
  const batch = top.filter((entry) => entry.lane === 'confirm' && entry.suggestion);
  const batchTotal = batch.reduce((total, entry) => total + entry.exposure, 0);
  const verifiedHow = () => ({
    title: 'Checks that tie',
    value: `${summary.counts.ties} of ${summary.counts.checks}`,
    formula: 'Checks whose two figures agree within tolerance. A tie the agent looked behind names what it compared it with.',
    rows: rec.checks.filter((check) => check.result === 'Ties').slice(0, 40).map((check) => ({ label: check.label, value: check.verified ? 'Verified by the agent' : 'Ties', sub: check.verified?.why })),
  });

  return (
    <>
      <section className="da-sec">
        <div className="da-sechead"><h2>Verdict</h2><p>{summary.periodLabel}, compared with {longDate(summary.comparedWith)} ({summary.spanMonths} month{summary.spanMonths === 1 ? '' : 's'}).</p></div>
        <RecBit className={`rec-verdict ${ready ? 'ok' : 'breach'}`} sources={joinSources(navSources, ...blockers.map((entry) => joinSources(entry.reportedSources, entry.expectedSources)))} display={summary.verdict}>
          <b>{summary.verdict}</b>{' '}
          <span>Materiality <RecBit sources={navSources} display={materiality}>{materiality}</RecBit>, {summary.materiality.bps} bps of NAV{summary.materiality.fromFund ? ', from the fund' : ', the default'}.</span>
        </RecBit>
        <div className="rec-holdfacts">
          <RecFact className="da-fact" sources={navSources} display={millions(summary.nav.reported)}><span>Reported NAV</span><strong>{millions(summary.nav.reported)}M</strong><small>{percent(summary.nav.changePct, 1, true)} on {millions(summary.nav.prior)}M prior</small></RecFact>
          <RecFact className="da-fact" sources={operationsSources} display={signedMillions(operations)}><span>From operations</span><strong>{operations == null ? '—' : `${signedMillions(operations)}M`}</strong><small>{summary.nav.operationsPct == null ? 'Needs the NAV bridge' : `${percent(summary.nav.operationsPct, 1, true)} of prior NAV, the performance`}</small></RecFact>
          <RecFact className="da-fact" sources={capitalSources} display={signedMillions(capital)}><span>From capital</span><strong>{capital == null ? '—' : `${signedMillions(capital)}M`}</strong><small>Calls, distributions and other capital</small></RecFact>
          <RecFact className="da-fact" display={`${summary.counts.ties} of ${summary.counts.checks}`} how={verifiedHow}>
            <span>Checks that tie</span><strong>{summary.counts.ties} of {summary.counts.checks}</strong>
            <small>
              {summary.counts.verified ? `${summary.counts.verified} verified by the agent. ` : ''}
              {summary.counts.explained ? `${summary.counts.explained} explained. ` : ''}
              <button type="button" className="cr-link" onClick={() => setShowTied((value) => !value)} aria-expanded={showTied}>{showTied ? 'Hide them' : 'List them'}</button>
            </small>
          </RecFact>
        </div>
        {showTied && <p className="da-note">{summary.tied.join('; ')}.</p>}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>{FILTERS.find(([key]) => key === filter)?.[1]}</h2>
          <p>{LANE_NOTE[filter]} Material is at or above {materiality}.</p>
        </div>
        <div className="rec-filter" role="group" aria-label="Show">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className="btn btn-sm" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} {count(key)}</button>
          ))}
        </div>
        {filter === 'confirm' && batch.length > 0 && (
          <div className="rec-batch">
            <RecBit display={`${batch.length} below materiality, ${millions(batchTotal, 3)}M in total`} how={() => ({
              title: 'Confirm in a batch',
              value: `${batch.length}`,
              formula: `Entries below materiality (${materiality}) whose suggestion a second source confirms (high confidence) and that move nothing in NAV: an item to accept at the administrator\u2019s figure, or a break to explain. Each is recorded as its own decision, in your name.`,
              rows: batch.map((entry) => ({ label: entry.title, value: DECISION_WORD[entry.suggestion!.decision] ?? entry.suggestion!.decision, sub: firstSentence(entry.suggestion!.why) })),
            })}>
              <b>{batch.length} below materiality</b>, {millions(batchTotal, 3)}M at stake in total, each confirmed by a second source.
            </RecBit>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || rec.certified} onClick={() => onConfirmBatch(batch)}>Confirm {batch.length} as suggested</button>
          </div>
        )}
        {shown.length > 0 ? (
          <div className="da-gridwrap">
            <table className="da-grid rec-fit rec-worklist">
              <thead><tr><th>What, and where it stands</th><th className="num">Reported</th><th className="num">Expected</th><th className="num">NAV at stake</th><th>Write-up</th></tr></thead>
              <tbody>
                {shown.map((entry) => {
                  const status = entryStatus(entry);
                  const both = sourcesOf(entry, rec);
                  const reported = breakFigure(entry.reported, entry.unit);
                  const expected = breakFigure(entry.expected, entry.unit);
                  const stake = entry.navEffect != null ? signedMillions(entry.navEffect) : entry.exposure ? millions(entry.exposure) : '—';
                  const text = entry.kind === 'explained' ? `Explained: ${entry.note}` : entry.suggestion ? firstSentence(entry.suggestion.why) : firstSentence(entry.cause);
                  const textSources = entry.suggestion ? joinSources(entry.suggestion.sources, both) : both;
                  const active = selected === entry.id;
                  const covers = entry.kind === 'finding' && entry.covers?.length ? ` · explains ${entry.covers.length} below` : '';
                  return (
                    <tr key={entry.id} className={`${active ? 'on' : ''} ${entry.kind === 'break' || entry.kind === 'finding' ? 'flag' : ''} ${entry.group ? 'rec-under' : ''}`} aria-selected={active}>
                      <RecCell sources={both} display={`${entry.title}. ${status.label}. ${entry.owner}`}>
                        <button type="button" className="cr-link rec-pick" aria-current={active ? 'true' : undefined} onClick={() => onSelect(entry.id)}>{entry.title}</button>
                        <span className="rec-who"><span className={`da-st ${status.tone}`}>{status.label}</span> {BREAK_KIND[entry.kind]} · {entry.owner}{covers}</span>
                      </RecCell>
                      <RecCell className="num" sources={entry.reportedSources.length ? entry.reportedSources : both} display={reported}>{reported}</RecCell>
                      <RecCell className="num" sources={entry.expectedSources.length ? entry.expectedSources : both} display={expected}>{expected}</RecCell>
                      <RecCell className={`num ${moveTone(entry.navEffect)}`} sources={both} display={stake}>{stake}</RecCell>
                      <RecCell sources={textSources} display={text}>{entry.suggestion && entry.kind !== 'explained' ? <span className="rec-writeup-tag">Agent</span> : null}{text}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="da-note">{filter === 'needs' ? 'Nothing needs you on this period.' : 'Nothing here.'}</p>}
      </section>

      {summary.bridge.steps.length > 0 && summary.bridge.reported != null && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Reported NAV to proposed</h2><p>What NAV would be with each item at or above materiality booked at our figure. Breaks are not in it: what they do to NAV is known once each is settled.</p></div>
          <div className="da-gridwrap">
            <table className="da-grid rec-bridge">
              <thead><tr><th>Step</th><th className="num">$M</th></tr></thead>
              <tbody>
                <tr className="sub"><RecCell sources={navSources} display={millions(summary.bridge.reported)}>Reported NAV</RecCell><RecCell className="num" sources={navSources} display={millions(summary.bridge.reported)}>{millions(summary.bridge.reported)}</RecCell></tr>
                {summary.bridge.steps.map((step) => {
                  const entry = stepById.get(step.id);
                  const sources = entry ? joinSources(entry.reportedSources, entry.expectedSources) : navSources;
                  return (
                    <tr key={step.id}>
                      <RecCell sources={sources} display={step.title}>{step.title}</RecCell>
                      <RecCell className={`num ${moveTone(step.effect)}`} sources={sources} display={signedMillions(step.effect)}>{signedMillions(step.effect)}</RecCell>
                    </tr>
                  );
                })}
                <tr className="total"><RecCell sources={proposedSources} display={millions(summary.bridge.proposed)}>Proposed, each booked at our figure</RecCell><RecCell className="num" sources={proposedSources} display={millions(summary.bridge.proposed)}>{millions(summary.bridge.proposed)}</RecCell></tr>
              </tbody>
            </table>
          </div>
          {summary.bridge.belowMateriality !== 0 && <p className="da-note">Items below materiality would move it a further {signedMillions(summary.bridge.belowMateriality)}M.</p>}
        </section>
      )}
    </>
  );
}

/** What a decision on an entry is kept on: the review item, or the break's check. */
export function subjectOf(entry: BreakEntry, rec: FundRec): DecisionSubject | null {
  if (entry.kind === 'item') {
    const item = rec.items.find((candidate) => candidate.id === entry.id);
    return item ? { key: item.id, title: item.title, effect: item.effect, dispositionId: item.dispositionId } : null;
  }
  if (entry.kind === 'finding') {
    const finding = rec.findings.find((candidate) => candidate.id === entry.id);
    return finding ? { key: finding.id, title: finding.title, effect: finding.amount, dispositionId: finding.dispositionId } : null;
  }
  if (entry.kind === 'break' || entry.kind === 'explained') {
    const check = rec.checks.find((candidate) => candidate.id === entry.id);
    return check ? { key: `check:${check.id}`, title: check.label, effect: check.difference, dispositionId: check.dispositionId ?? null } : null;
  }
  return null;
}

/**
 * The entry picked on the Breaks tab, beside the list: its figures, the agent's write-up and suggestion, what the
 * rules say causes it, and the controls that clear it. Four sections at most (docs/NAVIGATION.md).
 */
/** Who suggested it, as the worker signs it ("Made by a workflow step for … in workflow run <id>."), with the run as a link. */
function SuggestedBy({ by }: { by: string }) {
  const text = by.trim().replace(/\.+$/, '');
  const run = /^(.*?) in workflow run ([0-9a-f-]{36})$/i.exec(text);
  return (
    <p className="da-note">
      {run ? <>{run[1]}, in <a href={`/workflows/runs/${run[2]}`}>run {run[2].slice(0, 8)}</a></> : text}. It decides nothing until you record a decision.
    </p>
  );
}

export function BreakDetail({ entry, rec, busy, position, onDecide, onOpen, onStep }: {
  entry: BreakEntry | null;
  rec: FundRec;
  busy: boolean;
  /** Where it sits among the entries to clear, for the previous and next buttons. */
  position: { index: number; total: number };
  onDecide: (entry: BreakEntry, decision: 'ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN' | '', note: string) => void;
  onOpen: (tab: TabKey) => void;
  onStep: (by: number) => void;
}) {
  const [note, setNote] = useState('');
  const key = entry ? `${entry.id}|${entry.decision ?? ''}|${entry.note ?? ''}|${entry.suggestion?.note ?? ''}` : '';
  // The note box starts with what is on file, or the suggestion's note when it is for the control below: on a break,
  // only a suggested explanation (a suggested query is a question for the administrator, not an explanation).
  const seed = (picked: BreakEntry | null) => {
    if (!picked) return '';
    if (picked.note) return picked.note;
    const suggested = picked.suggestion;
    if (!suggested?.note) return '';
    return picked.kind === 'item' || picked.kind === 'finding' || suggested.decision === 'EXPLAIN' ? suggested.note : '';
  };
  // The note is seeded when another entry is picked, not on every read of the same one.
  useEffect(() => { setNote(seed(entry)); }, [key]);
  const host = useSurfaceHost();

  if (!entry) {
    return (
      <aside className="da-panel" aria-label="Break">
        <section>
          <h4>Nothing picked</h4>
          <p className="da-note">Pick an entry in the list to read its write-up and decide it.</p>
        </section>
      </aside>
    );
  }

  const both = sourcesOf(entry, rec);
  const status = entryStatus(entry);
  const reported = breakFigure(entry.reported, entry.unit);
  const expected = breakFigure(entry.expected, entry.unit);
  const difference = breakFigure(entry.difference, entry.unit);
  const effect = entry.navEffect == null ? '—' : signedMillions(entry.navEffect);
  const suggestion = entry.kind === 'explained' ? null : entry.suggestion ?? null;
  const check = entry.kind === 'item' ? null : rec.checks.find((candidate) => candidate.id === entry.id) ?? null;
  const item = entry.kind === 'item' ? rec.items.find((candidate) => candidate.id === entry.id) ?? null : null;
  const finding = entry.kind === 'finding' ? rec.findings.find((candidate) => candidate.id === entry.id) ?? null : null;
  const holder = entry.group ? rec.findings.find((candidate) => candidate.id === entry.group) ?? null : null;
  const settled = entry.lane === 'done' && entry.kind === 'finding';
  const decisionSources = joinSources(item?.decisionSources, check?.explained?.sources, both);
  const noteSources = joinSources(item?.noteSources, check?.explained?.sources, suggestion?.sources, both);
  const locked = busy || rec.certified || Boolean(entry.held);
  const tab = tabOf(entry, rec);
  // An input not on file that can be filled in by hand opens straight on its entry form.
  const fillable = entry.kind === 'gap' ? rec.readiness.find((candidate) => `gap:${candidate.key}` === entry.id && candidate.gaps?.length) ?? null : null;
  const openFill = () => fillable && host.navigate(`${host.basePath}?fund=${encodeURIComponent(rec.fundId)}&tab=inputs&fill=${encodeURIComponent(fillable.key)}`);
  const choices: Array<['ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN', string]> = entry.kind === 'item'
    ? [['ACCEPT', 'Accept'], ['ADJUST', 'Adjust'], ['QUERY', 'Query admin']]
    : entry.kind === 'finding' ? [['ACCEPT', finding?.suggested === 'FIX' ? 'Set aside' : 'Accept as noted'], ['ADJUST', 'Adjust'], ['QUERY', 'Query admin']]
      : clearable(entry) ? [['EXPLAIN', 'Explain']] : [];
  // A finding's every decision carries a note: why nothing changes, what is adjusted, or the question.
  const needsNote = (value: string) => entry.kind === 'finding' || value !== 'ACCEPT';
  const recordable = suggestion && (entry.kind === 'item' || suggestion.decision === 'EXPLAIN' || (entry.kind === 'finding' && suggestion.decision !== 'FIX'));
  // Pressing the decision on file again takes it back.
  const decide = (value: 'ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN') => onDecide(entry, entry.decision === value ? '' : value, note);

  return (
    <aside className="da-panel rec-detail" aria-label={`${BREAK_KIND[entry.kind]}: ${entry.title}`}>
      <section>
        <h4>{entry.title}</h4>
        <div className="rec-detail-top">
          <span className={`da-st ${status.tone}`}>{status.label}</span>
          <span className="rec-who">{BREAK_KIND[entry.kind]} · {entry.owner}</span>
        </div>
        <div className="da-qg rec-detail-figures">
          <span>Reported<RecBit sources={entry.reportedSources.length ? entry.reportedSources : both} display={reported}><b>{reported}</b></RecBit></span>
          <span>Expected<RecBit sources={entry.expectedSources.length ? entry.expectedSources : both} display={expected}><b>{expected}</b></RecBit></span>
          <span>Difference<RecBit sources={both} display={difference}><b>{difference}</b></RecBit></span>
          <span>NAV effect<RecBit sources={both} display={effect}><b>{effect}</b></RecBit></span>
        </div>
        <div className="rec-detail-nav">
          <button type="button" className="btn btn-sm" disabled={position.index <= 0} onClick={() => onStep(-1)}>Previous</button>
          <span>{position.index >= 0 ? `${position.index + 1} of ${position.total} to decide` : `${position.total} to decide`}</span>
          <button type="button" className="btn btn-sm" disabled={position.index >= position.total - 1} onClick={() => onStep(1)}>Next</button>
          <button type="button" className="cr-link" onClick={() => onOpen(tab)}>Open on its tab</button>
          {fillable ? <button type="button" className="btn btn-sm primary" onClick={openFill}>Fill in by hand ({fillable.gaps!.length})</button> : null}
        </div>
        {holder && (
          <p className="rec-checknote">
            {entry.held ? 'Held: the cause is in our own load, so it clears when the load is fixed. ' : 'One cause explains this. '}
            Worked under the finding <b>{holder.title}</b>.
          </p>
        )}
        {finding && finding.covers.length > 0 && (
          <RecBit sources={finding.sources} display={`${finding.coversOpen.length} of ${finding.covers.length} still open`}>
            <p className="rec-checknote">Explains {finding.covers.length} {finding.covers.length === 1 ? 'entry' : 'entries'}; {finding.coversOpen.length} still open.</p>
          </RecBit>
        )}
      </section>

      <section>
        <h4>Write-up</h4>
        {suggestion ? (
          <>
            <RecBit className="rec-writeup" sources={joinSources(suggestion.sources, both)} display={suggestion.why}><p>{suggestion.why}</p></RecBit>
            <EvidenceList rec={rec} id={entry.decisionId ?? entry.id} onOpen={onOpen} />
            <p className="rec-suggest">
              <b>Suggests:</b> {DECISION_WORD[suggestion.decision] ?? suggestion.decision}
              {suggestion.confidence ? <span className={`da-st ${suggestion.confidence === 'HIGH' ? 'ok' : 'na'}`}>{suggestion.confidence.toLowerCase()} confidence</span> : null}
            </p>
            {suggestion.note && <RecBit sources={suggestion.sources} display={suggestion.note}><p className="rec-suggest-note">{suggestion.note}</p></RecBit>}
            {suggestion.by && <SuggestedBy by={suggestion.by} />}
            {recordable && !settled && entry.decision !== suggestion.decision && (
              <RecPress
                className="btn btn-primary btn-sm"
                sources={suggestion.sources}
                display={`Record: ${DECISION_WORD[suggestion.decision]}`}
                disabled={locked || (needsNote(suggestion.decision) && !(suggestion.note || note).trim())}
                onClick={() => onDecide(entry, suggestion.decision as 'ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN', suggestion.note || note)}
              >Record the suggestion: {DECISION_WORD[suggestion.decision]}</RecPress>
            )}
          </>
        ) : (
          <p className="da-note">{entry.kind === 'explained' ? 'Explained by a person; the explanation is below.' : 'No write-up yet. The agent writes one for each break and open item when it reviews the pack; what the checks say is below.'}</p>
        )}
      </section>

      <section>
        <h4>Cause and next step</h4>
        <RecBit sources={both} display={entry.cause}><p>{entry.cause}</p></RecBit>
        <RecBit sources={both} display={entry.action}><p className="rec-next"><b>Next:</b> {entry.action}</p></RecBit>
        {check?.explained?.lapsed && (
          <p className="rec-checknote">Explained at a difference of {breakFigure(check.explained.at, entry.unit)}; it has moved since, so it is open again.</p>
        )}
      </section>

      <section>
        <h4>{entry.kind === 'item' || entry.kind === 'finding' ? 'Decide it' : clearable(entry) ? 'Clear it' : 'What clears it'}</h4>
        {choices.length > 0 ? (
          <>
            <div className="da-decide">
              {choices.map(([value, label]) => (
                <RecPress
                  key={value}
                  disabled={locked || (needsNote(value) && entry.decision !== value && !note.trim())}
                  className={`${entry.decision === value ? 'on' : ''} ${value.toLowerCase()}`}
                  sources={decisionSources}
                  display={label}
                  onClick={() => decide(value)}
                >{entry.decision === value ? (value === 'EXPLAIN' ? 'Reopen' : `Undo ${label.toLowerCase()}`) : label}</RecPress>
              ))}
            </div>
            <RecBit className="da-qnote-wrap" sources={noteSources} display={note || 'Note for the file'}>
              <textarea
                className="da-qnote rec-detail-note"
                rows={3}
                aria-label="Note for the file"
                placeholder={entry.kind === 'break' || entry.kind === 'explained' ? 'Why it breaks, and why that is acceptable' : 'Note for the file. For a query, the question to the administrator.'}
                value={note}
                disabled={rec.certified}
                onChange={(event) => setNote(event.target.value)}
              />
            </RecBit>
            <p className="da-note">
              {entry.held
                ? 'Nothing to decide here while the fix stands. If you disagree with the finding, set it aside with a note and this opens again.'
                : entry.kind === 'finding'
                  ? finding?.suggested === 'FIX'
                    ? 'Fix the load and reload: the finding closes itself when the entries it explains have cleared. Set aside releases those entries to be decided one by one. Every decision on a finding needs a note.'
                    : 'A finding holds certification until you decide it. Accept as noted changes nothing; adjust and query work as on an item. Every decision on a finding needs a note.'
                  : entry.kind === 'item'
                ? 'Accept takes the administrator’s figure; adjust books ours; a query holds the close open until answered. Adjust and query need a note.'
                : 'An explained break stops blocking certification until its difference moves. Fixing the figures clears it too. A break you need to ask about goes to the administrator on its review item, or in the notes.'}
            </p>
          </>
        ) : (
          <>
            <p className="da-note">Nothing to decide: it is cleared by getting the missing figure or document on file.</p>
            <button type="button" className="btn btn-sm" onClick={() => onOpen(tab)}>Open on its tab</button>
          </>
        )}
      </section>
    </aside>
  );
}
