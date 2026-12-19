'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import type { ClauseDraft, ImprovementsView } from '@tapestrai/graphql/src/lib/document-improvement-store';
import { tierRank, type FieldChange, type RankedPrecedent, type Recommendation } from '@tapestrai/graphql/src/lib/document-analysis';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlMutation } from '@/lib/graphql';
import { shortDate } from '@/components/documents/shared';
import { pts, signed } from './analysis-shared';
import { TIER_WORDS } from './ScorecardTab';

const DRAFT = `
  mutation DraftClauseLanguage($documentId: ID!, $criterion: String!, $targetTier: String!, $asOfDate: Date, $knowledgeDate: DateTime) {
    draftClauseLanguage(documentId: $documentId, criterion: $criterion, targetTier: $targetTier, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { draft errors { message } }
  }
`;

const DRAFT_STATUS: Record<string, string> = { QUEUED: 'Queued', RUNNING: 'Being drafted', READY: 'Ready', FAILED: 'Failed' };

const recKey = (rec: Recommendation) => `${rec.criterion}:${rec.toTier}`;
const tierWord = (tier: string | null | undefined) => (tier ? TIER_WORDS[tier] ?? tier : '–');
const busy = (draft: ClauseDraft) => draft.status === 'QUEUED' || draft.status === 'RUNNING';

function kindWords(precedent: RankedPrecedent): string {
  return precedent.kind === 'DEAL' ? 'Your deal' : precedent.shared ? 'Public filing' : 'Your model clause';
}

function gainHow(rec: Recommendation): Derivation {
  return {
    title: `${rec.criterionLabel} to ${tierWord(rec.toTier)}: gain`,
    value: signed(rec.scoreGain),
    formula: 'The changes below are laid over the agreement\'s fields and the whole agreement is scored again. The gain is the score after hard caps less the score now; the raw gain is before caps.',
    rows: [
      { label: 'Score now', value: pts(rec.scoreBefore) },
      { label: 'Score after', value: pts(rec.scoreAfter) },
      { label: 'Gain', sub: 'after hard caps', value: signed(rec.scoreGain) },
      { label: 'Raw gain', sub: 'before hard caps', value: signed(rec.rawGain) },
      { label: 'Caps lifted', value: rec.capsLifted.length ? rec.capsLifted.join(', ') : 'None' },
      { label: 'Downside variance', sub: 'now, then after', value: `${pts(rec.riskBefore)} → ${pts(rec.riskAfter)}` },
      { label: 'Material drift', value: rec.driftCleared ? 'Cleared' : 'No change' },
      { label: 'Tier', sub: rec.toTierLabel, value: `${tierWord(rec.fromTier)} → ${tierWord(rec.toTier)}` },
      { label: 'House tier', value: rec.houseTier ? tierWord(rec.houseTier) : 'No target in the playbook' },
    ],
  };
}

function changeHow(rec: Recommendation, change: FieldChange): Derivation {
  return {
    title: change.label,
    value: `${change.fromText} → ${change.toText}`,
    formula: `What the agreement says now, and the least change to it that passes the rubric's test for ${tierWord(rec.toTier)} on ${rec.criterionLabel}.`,
    rows: [
      { label: 'Now', value: change.fromText },
      { label: 'Change to', value: change.toText },
      { label: 'Field', value: change.field },
    ],
  };
}

function precedentHow(precedent: RankedPrecedent): Derivation {
  return {
    title: precedent.title,
    value: `Rank ${pts(precedent.rank)}`,
    formula: 'Your own deals come first, then your model clauses, then public filings; within that the stronger tier, the clause nearest in wording to this agreement\'s own, and the more recent. One whose terms would not reach the tier here goes last.',
    rows: [
      { label: 'Why', value: precedent.why },
      { label: 'Kind', value: kindWords(precedent) },
      { label: 'Tier where it is from', sub: precedent.tierLabel, value: tierWord(precedent.tier) },
      { label: 'Would read here as', value: precedent.tierHere ? tierWord(precedent.tierHere) : 'Not worked out: it sets no field the criterion reads' },
      { label: 'Similarity', sub: 'share of words in common with this agreement\'s clause', value: `${Math.round(precedent.similarity * 100)}%` },
      { label: 'Rank', value: pts(precedent.rank) },
      ...(precedent.score !== null ? [{ label: 'That deal\'s score', value: pts(precedent.score) }] : []),
      ...(precedent.date ? [{ label: 'Dated', value: shortDate(precedent.date) }] : []),
    ],
  };
}

function verificationHow(draft: ClauseDraft): Derivation {
  const check = draft.verification!;
  return {
    title: 'Draft read back and scored',
    value: check.reaches ? `Reaches ${tierWord(draft.targetTier)}` : `Reads as ${tierWord(check.tierReached)}`,
    formula: 'The draft is read into the framework\'s fields the way the agreement was, laid over the agreement, and the whole agreement is scored again.',
    rows: [
      { label: 'Asked for', value: tierWord(draft.targetTier) },
      { label: 'Tier it reads as', value: tierWord(check.tierReached) },
      { label: 'Score now', value: pts(check.scoreBefore) },
      { label: 'Score with the draft', value: pts(check.scoreAfter) },
      { label: 'Downside variance with the draft', value: pts(check.riskAfter) },
      ...check.fields.map((field, index) => ({
        label: index === 0 ? 'Fields read from it' : '',
        sub: [field.status, field.note].filter(Boolean).join(' · '),
        value: `${field.field}: ${field.value === null || field.value === undefined ? '–' : typeof field.value === 'object' ? JSON.stringify(field.value) : String(field.value)}`,
      })),
    ],
  };
}

function Summary({ improvements }: { improvements: ImprovementsView }) {
  const plan = improvements.plan!;
  const house = plan.toHouse;
  const recs = plan.recommendations;
  return (
    <dl className="dw-facts da-an-facts">
      <div>
        <dt>Score now</dt>
        <dd><Derived name="Score now" how={() => ({
          title: 'Score now', value: pts(plan.scoreBefore),
          formula: `The scorecard's score, after hard caps, of ${improvements.basis.toLowerCase()}. Every recommendation is measured from it.`,
        })}>{pts(plan.scoreBefore)}</Derived></dd>
      </div>
      <div>
        <dt>If every change to the house is made</dt>
        <dd>
          {house ? (
            <>
              <Derived name="Score at the house" how={() => ({
                title: 'Score if every change to the house is made', value: pts(house.scoreAfter),
                formula: 'Every change that brings a criterion up to the house tier, made together and scored on the whole agreement.',
                rows: [
                  { label: 'Changes', value: String(house.changes) },
                  { label: 'Score now', value: pts(plan.scoreBefore) },
                  { label: 'Score after', value: pts(house.scoreAfter) },
                  { label: 'Downside variance after', value: pts(house.riskAfter) },
                  { label: 'Hard caps still binding', value: house.capsLeft.length ? house.capsLeft.join(', ') : 'None' },
                ],
              })}>{pts(house.scoreAfter)}</Derived>
              <small> {signed(house.scoreAfter - plan.scoreBefore)}</small>
            </>
          ) : <small>No change reaches the house</small>}
        </dd>
      </div>
      {house && (
        <div>
          <dt>Downside variance then</dt>
          <dd><Derived name="Downside variance at the house" how={() => ({
            title: 'Downside variance if every change to the house is made', value: pts(house.riskAfter),
            formula: 'House points less deal points where the agreement would still be short of the house, added up.',
          })}>{pts(house.riskAfter)}</Derived></dd>
        </div>
      )}
      {house && (
        <div>
          <dt>Caps left</dt>
          <dd><Derived name="Caps left" how={() => ({
            title: 'Hard caps still binding', value: house.capsLeft.length ? house.capsLeft.join(', ') : 'None',
            formula: 'The hard caps whose test still passes and holds the score down once every change to the house is made.',
            rows: house.capsLeft.map((cap) => ({ label: cap, value: 'Binding' })),
          })}>{house.capsLeft.length ? house.capsLeft.join(', ') : 'None'}</Derived></dd>
        </div>
      )}
      <div>
        <dt>Recommendations</dt>
        <dd><Derived name="Recommendations" how={() => ({
          title: 'Recommendations', value: String(recs.length),
          formula: 'Each way to lift a criterion to a better tier by changing its fields, scored on the whole agreement, most points first.',
          rows: recs.slice(0, 40).map((rec) => ({ label: rec.criterionLabel, sub: `${tierWord(rec.fromTier)} → ${tierWord(rec.toTier)}`, value: signed(rec.scoreGain), how: () => gainHow(rec) })),
          more: Math.max(0, recs.length - 40),
        })}>{recs.length}</Derived></dd>
      </div>
      <div className="da-an-searched">
        <dt>Precedents searched</dt>
        <dd><Derived name="Precedents searched" how={() => ({
          title: 'Precedents searched', value: `${improvements.searched.deals} deals, ${improvements.searched.library} library clauses`,
          formula: 'Your other analyzed agreements of this type outside this one\'s family, each scored on its own reading, and the clause library for this type at your Known date.',
          rows: [{ label: 'Your deals', value: String(improvements.searched.deals) }, { label: 'Library clauses', value: String(improvements.searched.library) }],
        })}>Looked through {improvements.searched.deals} of your deals and {improvements.searched.library} library clauses</Derived></dd>
      </div>
    </dl>
  );
}

function RecommendationList({ recs, selected, onSelect }: { recs: Recommendation[]; selected: string; onSelect: (key: string) => void }) {
  return (
    <ul className="da-an-recs" aria-label="Recommended changes">
      {recs.map((rec) => {
        const key = recKey(rec);
        const on = key === selected;
        return (
          <li key={key} className={on ? 'on' : undefined} onClick={() => onSelect(key)}>
            <button type="button" className="da-an-recpick" aria-pressed={on} onClick={(event) => { event.stopPropagation(); onSelect(key); }}>
              {rec.criterionLabel}
            </button>
            <div className="da-an-recline">
              <span>{tierWord(rec.fromTier)} → <b>{tierWord(rec.toTier)}</b></span>
              {rec.reachesHouse && <span className="da-an-badge fav">Reaches house</span>}
              {rec.driftCleared && <span className="da-an-badge fav">Clears drift</span>}
            </div>
            <div className="dw-meta">{rec.toTierLabel}</div>
            <div className="da-an-recline">
              <span>Score <Derived name={`${rec.criterionLabel} score after`} how={() => gainHow(rec)}>{pts(rec.scoreAfter)}</Derived>{' '}
                (<Derived name={`${rec.criterionLabel} gain`} how={() => gainHow(rec)}>{signed(rec.scoreGain)}</Derived>)</span>
              {rec.capsLifted.length > 0 && (
                <span>Lifts <Derived name={`${rec.criterionLabel} caps lifted`} how={() => gainHow(rec)}>{rec.capsLifted.join(', ')}</Derived></span>
              )}
            </div>
            <ul className="da-an-changes">
              {rec.changes.map((change) => (
                <li key={change.field}>
                  {change.label}: <Derived name={`${change.label} change`} how={() => changeHow(rec, change)}>{change.fromText} → {change.toText}</Derived>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

function OwnClauses({ improvements, criterion, onOpenPassage }: { improvements: ImprovementsView; criterion: string; onOpenPassage: (charStart: number) => void }) {
  const own = improvements.ownClauses[criterion] ?? [];
  if (own.length === 0) return <p className="dw-empty">The reading cites no words of this agreement for this criterion: it may have no such provision.</p>;
  return (
    <>
      {own.map((clause, index) => {
        const place = [clause.section ? `Section ${clause.section}` : null, clause.page ? `page ${clause.page}` : null].filter(Boolean).join(', ') || 'Open the passage';
        const here = clause.documentId === improvements.documentId;
        return (
          <blockquote key={index} className="dw-quote">
            “{clause.quote}”
            <small>
              {clause.charStart === null ? place : here ? (
                <button type="button" className="dw-linkbtn" title="Open the passage" onClick={() => onOpenPassage(clause.charStart as number)}>{place}</button>
              ) : (
                <Link href={`/documents/${clause.documentId}?at=${clause.charStart}`} className="dw-linkbtn" title="Open the passage in the family document that sets it">{place} (another document in the family)</Link>
              )}
            </small>
          </blockquote>
        );
      })}
    </>
  );
}

function Precedents({ improvements, rec }: { improvements: ImprovementsView; rec: Recommendation }) {
  const all = improvements.precedents[rec.criterion] ?? [];
  const list = all.filter((precedent) => tierRank(precedent.tier) >= tierRank(rec.toTier));
  const lower = all.length - list.length;
  if (list.length === 0) {
    return <p className="dw-empty">No clause in your deals or the clause library reaches {tierWord(rec.toTier)} on {rec.criterionLabel}.{lower ? ` ${lower} reach a lower tier; pick that recommendation to see them.` : ''}</p>;
  }
  return (
    <>
      <p className="dw-meta da-an-lead">Reference points, not this agreement: each clause is quoted from where it was taken. Right-click a tier for why it is ranked here.</p>
      <ol className="da-an-precs">
        {list.map((precedent) => (
          <li key={`${precedent.kind}:${precedent.id}`}>
            <div className="da-an-recline">
              <span className={`da-an-badge ${precedent.kind === 'DEAL' ? 'fav' : precedent.shared ? 'exact' : 'minor'}`}>{kindWords(precedent)}</span>
              <b>{precedent.title}</b>
            </div>
            <div className="dw-meta">
              {precedent.source}
              {precedent.date ? ` · ${shortDate(precedent.date)}` : ''}
              {' · '}
              {precedent.kind === 'DEAL' ? (
                <Link href={`/documents/${precedent.documentId}${precedent.charStart !== null ? `?at=${precedent.charStart}` : ''}`} className="dw-linkbtn">Open the deal</Link>
              ) : precedent.sourceUrl ? (
                <a href={precedent.sourceUrl} target="_blank" rel="noopener noreferrer" className="dw-linkbtn">Open the source</a>
              ) : <span>No link</span>}
            </div>
            <div className="da-an-recline">
              <span>Tier there <Derived name={`${precedent.title} tier`} how={() => precedentHow(precedent)}>{tierWord(precedent.tier)}</Derived></span>
              <span>Would read here as <Derived name={`${precedent.title} tier here`} how={() => precedentHow(precedent)}>{precedent.tierHere ? tierWord(precedent.tierHere) : 'not worked out'}</Derived></span>
            </div>
            <div className="dw-meta">{precedent.why}</div>
            <blockquote className="dw-quote da-an-source">
              <small>Words from {precedent.title}</small>
              “{precedent.text}”
            </blockquote>
            {precedent.sets.length > 0 && <div className="dw-meta">Sets: {precedent.sets.join('; ')}</div>}
          </li>
        ))}
      </ol>
      {lower > 0 && <p className="dw-meta">{lower} more reach only a lower tier.</p>}
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-sm" onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setDone(true);
      } catch {
        setDone(false);
      }
    }}>{done ? 'Copied' : 'Copy'}</button>
  );
}

function Drafts({ improvements, rec, asOfDate, knowledgeDate, reload }: {
  improvements: ImprovementsView;
  rec: Recommendation;
  asOfDate: string;
  knowledgeDate: string;
  reload: () => unknown;
}) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const drafts = improvements.drafts
    .filter((draft) => draft.criterion === rec.criterion)
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  const open = drafts.some((draft) => draft.targetTier === rec.toTier && busy(draft));

  const draft = async () => {
    setWorking(true);
    const { data, error } = await graphqlMutation<{ draftClauseLanguage: { draft: unknown; errors: Array<{ message: string }> } }>(DRAFT, {
      documentId: improvements.documentId, criterion: rec.criterion, targetTier: rec.toTier, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null,
    });
    setWorking(false);
    setProblem(error?.message || data?.draftClauseLanguage.errors[0]?.message || '');
    await reload();
  };

  return (
    <>
      <div className="dw-warn">Drafts are written by a model from the changes and precedents above. They are not this agreement&apos;s words; read and check each before using it.</div>
      <div className="dw-toolbar">
        <button type="button" className="btn btn-primary" disabled={working || open} onClick={draft}>{working ? 'Queuing…' : 'Draft language'}</button>
        <span className="dw-meta">{open ? `A draft toward ${tierWord(rec.toTier)} is being written; this updates when it is done.` : `Toward ${tierWord(rec.toTier)} on ${rec.criterionLabel}.`}</span>
      </div>
      {problem && <div role="alert" className="dw-alert">{problem}</div>}
      {drafts.length === 0 ? <p className="dw-empty">No language drafted for this criterion yet.</p> : (
        <ol className="da-an-drafts">
          {drafts.map((item) => (
            <li key={item.id}>
              <div className="da-an-recline">
                <b>Model draft toward {tierWord(item.targetTier)}</b>
                <span className={`da-an-badge ${item.status === 'READY' ? 'exact' : item.status === 'FAILED' ? 'mat' : 'minor'}`}>{DRAFT_STATUS[item.status] ?? item.status}</span>
                <span className="dw-meta">Asked for {shortDate(item.requestedAt)}{item.recordedAt ? `, written ${shortDate(item.recordedAt)}` : ''}{item.model ? ` by ${item.model}` : ''}</span>
              </div>
              {item.status === 'READY' && item.proposedText && (
                <>
                  {item.verification && (
                    <div className="da-an-recline">
                      <Derived name="Draft check" how={() => verificationHow(item)}>
                        {item.verification.reaches
                          ? <span className="da-an-badge fav">Reaches {tierWord(item.targetTier)} — score {pts(item.verification.scoreAfter)}</span>
                          : <span className="da-an-badge minor">Reads as {tierWord(item.verification.tierReached)}; does not reach {tierWord(item.targetTier)}</span>}
                      </Derived>
                      {item.message && <span className="dw-meta">{item.message}</span>}
                    </div>
                  )}
                  <div className="da-an-draft">
                    <div className="da-an-draft-head">
                      <small>Proposed language — a model draft, not in the agreement</small>
                      <CopyButton text={item.proposedText} />
                    </div>
                    <p>{item.proposedText}</p>
                  </div>
                  {item.explanation && <p className="da-an-explain">{item.explanation}</p>}
                </>
              )}
              {item.status === 'FAILED' && <p className="dw-danger">{item.message || 'The draft could not be written.'}</p>}
              {busy(item) && <p className="dw-meta">{item.status === 'QUEUED' ? 'Waiting to be written.' : 'Being written now.'}</p>}
              {item.precedents.length > 0 && (
                <div className="dw-meta">
                  Given: {item.precedents.map((precedent, index) => (
                    <span key={`${precedent.kind}:${precedent.id}`}>
                      {index > 0 ? '; ' : ''}
                      {precedent.sourceUrl ? <a href={precedent.sourceUrl} target="_blank" rel="noopener noreferrer" className="dw-linkbtn">{precedent.title}</a> : precedent.title}
                      {` (${precedent.kind === 'DEAL' ? 'your deal' : 'library'}, ${tierWord(precedent.tier)})`}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function NegotiationTab({ improvements, loading, error, reload, asOfDate, knowledgeDate, onOpenPassage, onOpenScorecard }: {
  improvements: ImprovementsView | null | undefined;
  loading: boolean;
  error: string;
  reload: () => unknown;
  asOfDate: string;
  knowledgeDate: string;
  onOpenPassage: (charStart: number) => void;
  onOpenScorecard: () => void;
}) {
  const search = useSearchParams();
  const pathname = usePathname();
  const asked = search?.get('rec') || '';
  const select = useCallback((key: string) => {
    const query = new URLSearchParams(search?.toString() || '');
    query.set('rec', key);
    window.history.replaceState(null, '', `${pathname}?${query.toString()}`);
  }, [search, pathname]);

  if (improvements === undefined) {
    return (
      <div>
        {error && <div role="alert" className="dw-alert">{error}</div>}
        <div className="dw-empty">{loading || !error ? 'Working out what would strengthen the agreement…' : 'What would strengthen the agreement could not be read.'}</div>
      </div>
    );
  }
  const notAnalyzed = (
    <div className="dw-empty">
      This document has not been analyzed yet, so there is nothing to recommend.{' '}
      <button type="button" className="dw-linkbtn" onClick={onOpenScorecard}>Analyze it on the Scorecard tab</button>, then come back.
    </div>
  );
  if (improvements === null) {
    return (
      <div className="da-an">
        {error && <div role="alert" className="dw-alert">{error}</div>}
        {notAnalyzed}
      </div>
    );
  }
  const plan = improvements.plan;
  const recs = plan?.recommendations ?? [];
  const rec = recs.find((item) => recKey(item) === asked) ?? recs[0] ?? null;

  return (
    <div className="da-an">
      {error && <div role="alert" className="dw-alert">{error}</div>}
      {improvements.problems.length > 0 && (
        <div className="dw-warn" role="alert">Nothing can be recommended until these are settled: {improvements.problems.join(' ')}</div>
      )}
      {!plan ? notAnalyzed : (
        <>
          <div className="dw-meta da-an-basis">Worked out on: {improvements.basis}. Recommendations come from the rubric, not a model.</div>
          <Summary improvements={improvements} />
          {recs.length === 0 ? (
            <section className="dw-sec">
              <h3>Recommended changes</h3>
              <p className="dw-empty">Every criterion is already at its strongest tier.</p>
              {plan.unreachable.length > 0 && <p className="dw-meta">No change to the fields reaches: {plan.unreachable.map((item) => `${item.label} (${tierWord(item.toTier)})`).join(', ')}.</p>}
            </section>
          ) : (
            <div className="da-an-neg">
              <section className="dw-sec">
                <h3>Recommended changes</h3>
                <p className="dw-meta da-an-lead">Most points first. Pick one to see the agreement&apos;s words, precedents and drafts. Right-click a gain or a change for how it is worked out.</p>
                <RecommendationList recs={recs} selected={rec ? recKey(rec) : ''} onSelect={select} />
                {plan.unreachable.length > 0 && (
                  <p className="dw-meta">No change to the fields reaches: {plan.unreachable.map((item) => `${item.label} (${tierWord(item.toTier)})`).join(', ')}. The rubric&apos;s test for it cannot be met by a field value.</p>
                )}
              </section>
              {rec && (
                <div className="da-an-negdetail">
                  <div className="da-an-neghead">
                    <b>{rec.criterionLabel}</b>: {tierWord(rec.fromTier)} → {tierWord(rec.toTier)}
                    <span className="dw-meta"> · {rec.toTierLabel}</span>
                  </div>
                  <section className="dw-sec">
                    <h3>This agreement now</h3>
                    <OwnClauses improvements={improvements} criterion={rec.criterion} onOpenPassage={onOpenPassage} />
                  </section>
                  <section className="dw-sec">
                    <h3>Precedents</h3>
                    <Precedents improvements={improvements} rec={rec} />
                  </section>
                  <section className="dw-sec">
                    <h3>Drafted language</h3>
                    <Drafts improvements={improvements} rec={rec} asOfDate={asOfDate} knowledgeDate={knowledgeDate} reload={reload} />
                  </section>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
