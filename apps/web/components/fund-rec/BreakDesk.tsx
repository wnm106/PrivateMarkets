'use client';

import { useEffect, useState } from 'react';
import { longDate, millions, percent, signedMillions, type FundRec, type RecBind } from '@/lib/fund-rec';
import type { DecisionSubject } from '@/lib/fund-rec';
import type { RecTabKey as TabKey } from '@tapestrai/graphql/src/lib/fund-rec-tabs';
import type { BreakEntry, BreakSummary } from '@tapestrai/graphql/src/lib/nav-breaks';
import { RecBit, RecCell, RecFact, RecPress, joinSources } from './RecInspect';

/**
 * The Breaks tab as a work list: every break and open item of one fund's close, largest first, with the agent's
 * write-up beside each, and the panel that clears the one picked. The NAV is already committed with its breaks
 * open; a person explains each break and decides each item here. docs/NAV_REPORTS.md.
 */

export const BREAK_KIND: Record<BreakEntry['kind'], string> = { break: 'Break', item: 'Review item', missing: 'Figure missing', gap: 'Not on file', explained: 'Explained' };
export const ITEM_TAB: Record<string, TabKey> = { fees: 'fees', pos: 'positions', val: 'val', drift: 'drift' };

const DECISION_WORD: Record<string, string> = { ACCEPT: 'Accept', ADJUST: 'Adjust', QUERY: 'Query admin', EXPLAIN: 'Explain' };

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
  if (entry.decision === 'QUERY') return { label: 'With admin', tone: 'near' };
  if (entry.kind === 'missing') return { label: 'Figure missing', tone: 'na' };
  if (entry.kind === 'gap') return { label: 'Not on file', tone: entry.blocking ? 'breach' : 'na' };
  if (entry.suggestion) return { label: `Suggested: ${DECISION_WORD[entry.suggestion.decision] ?? entry.suggestion.decision}`, tone: 'near' };
  if (entry.kind === 'break') return { label: 'Break', tone: 'breach' };
  return entry.material ? { label: 'Material', tone: 'near' } : { label: 'Minor', tone: 'na' };
}

/** Entries a person can clear here: breaks and open items. Gaps and missing figures are cleared by loading what is missing. */
export const clearable = (entry: BreakEntry) => entry.kind === 'break' || entry.kind === 'item' || entry.kind === 'explained';
/** Entries still in the way: not explained and not with the administrator. */
const stillOpen = (entry: BreakEntry) => (entry.kind === 'break' || entry.kind === 'item') && entry.decision !== 'QUERY';

/** The first sentence of a text, for a list cell. */
const firstSentence = (text: string) => (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim();

export function sourcesOf(entry: BreakEntry, rec: FundRec): RecBind[] {
  const own = joinSources(entry.reportedSources, entry.expectedSources);
  if (own.length) return own;
  const readiness = rec.readiness.find((item) => `gap:${item.key}` === entry.id);
  const check = rec.checks.find((item) => item.id === entry.id);
  return joinSources(readiness?.sources, check?.aSources, check?.bSources, rec.sources.period);
}

export function tabOf(entry: BreakEntry, rec: FundRec): TabKey {
  if (entry.component) return 'pack';
  if (entry.kind === 'item') return ITEM_TAB[rec.items.find((item) => item.id === entry.id)?.tab ?? ''] ?? 'close';
  return entry.kind === 'gap' ? 'inputs' : 'integrity';
}

type Filter = 'open' | 'suggested' | 'cleared' | 'all';
const FILTERS: Array<[Filter, string]> = [['open', 'To clear'], ['suggested', 'With a suggestion'], ['cleared', 'Explained or queried'], ['all', 'All']];

export function BreaksTab({ summary, rec, selected, onSelect }: {
  summary: BreakSummary;
  rec: FundRec;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [showTied, setShowTied] = useState(false);
  const [filter, setFilter] = useState<Filter>('open');
  const capitalKeys = new Set(['contributions', 'distributions', 'otherCapital']);
  const capitalSources = joinSources(...rec.pack.bridge.steps.filter((step) => capitalKeys.has(step.key)).map((step) => step.sources));
  const changeSources = joinSources(rec.sources.navReported, rec.sources.navChange);
  const operationsSources = joinSources(changeSources, capitalSources);
  const navSources = rec.sources.navReported;
  const materiality = `$${millions(summary.materiality.threshold, 3)}M`;
  const ready = summary.verdict.startsWith('Ready') || summary.verdict.startsWith('Certified');
  const blockers = summary.entries.filter((entry) => entry.kind === 'break' || (entry.kind === 'item' && entry.material));
  const stepById = new Map(summary.entries.map((entry) => [entry.id, entry]));
  const proposedSources = joinSources(navSources, ...summary.bridge.steps.map((step) => {
    const entry = stepById.get(step.id);
    return entry ? joinSources(entry.reportedSources, entry.expectedSources) : [];
  }));
  const capital = summary.nav.capital;
  const operations = summary.nav.operations;
  const counts = {
    open: summary.entries.filter(stillOpen).length,
    suggested: summary.entries.filter((entry) => stillOpen(entry) && entry.suggestion).length,
    cleared: summary.entries.filter((entry) => entry.kind === 'explained' || entry.decision === 'QUERY').length,
    all: summary.entries.length,
  };
  const shown = summary.entries.filter((entry) => (filter === 'open' ? stillOpen(entry)
    : filter === 'suggested' ? stillOpen(entry) && Boolean(entry.suggestion)
      : filter === 'cleared' ? entry.kind === 'explained' || entry.decision === 'QUERY' : true));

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
          <RecFact className="da-fact" sources={joinSources(...rec.checks.map((check) => joinSources(check.aSources, check.bSources)))} display={`${summary.counts.ties} of ${summary.counts.checks}`}>
            <span>Checks that tie</span><strong>{summary.counts.ties} of {summary.counts.checks}</strong>
            <small>
              {summary.counts.explained ? `${summary.counts.explained} explained. ` : ''}
              <button type="button" className="cr-link" onClick={() => setShowTied((value) => !value)} aria-expanded={showTied}>{showTied ? 'Hide them' : 'List them'}</button>
            </small>
          </RecFact>
        </div>
        {showTied && <p className="da-note">{summary.tied.join('; ')}.</p>}
      </section>

      <section className="da-sec">
        <div className="da-sechead">
          <h2>To clear, largest first</h2>
          <p>
            {counts.open
              ? `${counts.open} to clear, ${counts.suggested} with a write-up and a suggested decision. Pick one to read the write-up and clear it. Material is at or above ${materiality}.`
              : `Nothing left to clear. ${counts.cleared ? `${counts.cleared} explained or with the administrator.` : ''}`}
          </p>
        </div>
        <div className="rec-filter" role="group" aria-label="Show">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className="btn btn-sm" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} {counts[key]}</button>
          ))}
        </div>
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
                  return (
                    <tr key={entry.id} className={`${active ? 'on' : ''} ${entry.kind === 'break' ? 'flag' : ''}`} aria-selected={active}>
                      <RecCell sources={both} display={`${entry.title}. ${status.label}. ${entry.owner}`}>
                        <button type="button" className="cr-link rec-pick" aria-current={active ? 'true' : undefined} onClick={() => onSelect(entry.id)}>{entry.title}</button>
                        <span className="rec-who"><span className={`da-st ${status.tone}`}>{status.label}</span> {BREAK_KIND[entry.kind]} · {entry.owner}</span>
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
        ) : <p className="da-note">Nothing here.</p>}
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
      {run ? <>{run[1]}, in <a href={`/workflows/runs/${run[2]}`}>run {run[2].slice(0, 8)}</a></> : text}. A suggestion decides nothing until you record it.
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
    return picked.kind === 'item' || suggested.decision === 'EXPLAIN' ? suggested.note : '';
  };
  useEffect(() => { setNote(seed(entry)); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!entry) {
    return (
      <aside className="da-panel" aria-label="Break">
        <section>
          <h4>Pick a break</h4>
          <p className="da-note">Pick a break or an item in the list to read its write-up and clear it.</p>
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
  const decisionSources = joinSources(item?.decisionSources, check?.explained?.sources, both);
  const noteSources = joinSources(item?.noteSources, check?.explained?.sources, suggestion?.sources, both);
  const locked = busy || rec.certified;
  const tab = tabOf(entry, rec);
  const choices: Array<['ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN', string]> = entry.kind === 'item'
    ? [['ACCEPT', 'Accept'], ['ADJUST', 'Adjust'], ['QUERY', 'Query admin']]
    : clearable(entry) ? [['EXPLAIN', 'Explain']] : [];
  // Pressing the decision on file again takes it back.
  const decide = (value: 'ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN') => onDecide(entry, entry.decision === value ? '' : value, note);

  return (
    <aside className="da-panel rec-detail" aria-label={`Break: ${entry.title}`}>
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
          <span>{position.index >= 0 ? `${position.index + 1} of ${position.total} to clear` : `${position.total} to clear`}</span>
          <button type="button" className="btn btn-sm" disabled={position.index >= position.total - 1} onClick={() => onStep(1)}>Next</button>
          <button type="button" className="cr-link" onClick={() => onOpen(tab)}>Open on its tab</button>
        </div>
      </section>

      <section>
        <h4>Write-up</h4>
        {suggestion ? (
          <>
            <RecBit className="rec-writeup" sources={joinSources(suggestion.sources, both)} display={suggestion.why}><p>{suggestion.why}</p></RecBit>
            <p className="rec-suggest">
              <b>Suggests:</b> {DECISION_WORD[suggestion.decision] ?? suggestion.decision}
              {suggestion.confidence ? <span className={`da-st ${suggestion.confidence === 'HIGH' ? 'ok' : 'na'}`}>{suggestion.confidence.toLowerCase()} confidence</span> : null}
            </p>
            {suggestion.note && <RecBit sources={suggestion.sources} display={suggestion.note}><p className="rec-suggest-note">{suggestion.note}</p></RecBit>}
            {suggestion.by && <SuggestedBy by={suggestion.by} />}
            {(entry.kind === 'item' || suggestion.decision === 'EXPLAIN') && entry.decision !== suggestion.decision && (
              <RecPress
                className="btn btn-primary btn-sm"
                sources={suggestion.sources}
                display={`Record: ${DECISION_WORD[suggestion.decision]}`}
                disabled={locked || (suggestion.decision !== 'ACCEPT' && !(suggestion.note || note).trim())}
                onClick={() => onDecide(entry, suggestion.decision, suggestion.note || note)}
              >Record the suggestion: {DECISION_WORD[suggestion.decision]}</RecPress>
            )}
          </>
        ) : (
          <p className="da-note">{entry.kind === 'explained' ? 'Explained by a person; the explanation is below.' : 'No write-up yet. The NAV workflow writes one for each break and open item; what the checks say is below.'}</p>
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
        <h4>{entry.kind === 'item' ? 'Decide it' : clearable(entry) ? 'Clear it' : 'What clears it'}</h4>
        {choices.length > 0 ? (
          <>
            <div className="da-decide">
              {choices.map(([value, label]) => (
                <RecPress
                  key={value}
                  disabled={locked || (value !== 'ACCEPT' && entry.decision !== value && !note.trim())}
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
                placeholder={entry.kind === 'item' ? 'Note for the file. For a query, the question to the administrator.' : 'Why it breaks, and why that is acceptable'}
                value={note}
                disabled={rec.certified}
                onChange={(event) => setNote(event.target.value)}
              />
            </RecBit>
            <p className="da-note">
              {entry.kind === 'item'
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
