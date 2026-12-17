'use client';

import Link from 'next/link';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { InspectValue } from '@/components/detail/InspectValue';
import { StoredValueText } from '@/components/detail/StoredValueText';
import { ruleDisplayName } from '@tapestrai/graphql/src/lib/rule-names';
import { valueBind } from '@/lib/dq-derivations';
import {
  EMPTY_INDEX,
  RULE_KIND_WORD,
  SAME_REASON,
  confidenceWord,
  groupDecisions,
  markLabel,
  RULE_NOUN,
  undecided,
  type MarkNoun,
  type OpenReview,
  type Suggestion,
  type SuggestionIndex,
  type SuggestionType,
} from '@/lib/dq-suggestions';

/**
 * The reviewer's open suggestions where they belong on the data quality screen:
 * a marker on each attribute, rule or record row that has one, and the
 * suggestion itself beside the record it would change, with Approve and Reject.
 * A choice is saved on the run's review, which the run page reads too; nothing
 * is applied until the review is finished.
 */

export interface SuggestionsApi {
  index: SuggestionIndex;
  reviews: Map<string, OpenReview>;
  /** Saves a choice on the review (null clears it). */
  choose: (item: Suggestion, choice: Suggestion['choice']) => void;
  /** Saves the same choice on many changes at once, one save per review. */
  chooseMany: (items: readonly Suggestion[], choice: Suggestion['choice']) => void;
  /** Changes being saved, by review and change id. */
  saving: Set<string>;
  asOf: string;
}

const SuggestionsContext = createContext<SuggestionsApi>({ index: EMPTY_INDEX, reviews: new Map(), choose: () => undefined, chooseMany: () => undefined, saving: new Set(), asOf: '' });

export function SuggestionsProvider({ value, children }: { value: SuggestionsApi; children: ReactNode }) {
  return <SuggestionsContext.Provider value={value}>{children}</SuggestionsContext.Provider>;
}

export function useSuggestions() {
  return useContext(SuggestionsContext);
}

export function itemKey(item: Pick<Suggestion, 'reviewId' | 'itemId'>): string {
  return `${item.reviewId}:${item.itemId}`;
}

function runHref(item: Pick<Suggestion, 'runId'>) {
  return `/workflows/runs/${item.runId}?decision=review`;
}

/** How a marker's count is worked out, for right-click. */
function markHow(title: string, items: readonly Suggestion[], noun?: MarkNoun): () => Derivation {
  return () => ({
    title,
    value: markLabel(items, noun),
    formula: 'Changes the data quality reviewer proposed in a review still waiting for a person, for this row. "Need you" counts the ones it flagged for a closer look.',
    rows: items.slice(0, 20).map((item) => ({
      label: item.kind === 'RULE' ? ruleDisplayName(item.ruleCode, item.ruleName) : item.entityName || item.summary,
      sub: item.summary,
      value: item.choice === 'APPROVE' ? 'Approved' : item.choice === 'REJECT' ? 'Rejected' : item.needsReview ? 'Needs you' : confidenceWord(item.confidence),
    })),
    more: Math.max(0, items.length - 20),
  });
}

/** The marker on a row that has open suggestions. Renders nothing when it has none. */
export function SuggestionMark({ items, title, noun }: { items: readonly Suggestion[]; title: string; noun?: MarkNoun }) {
  if (items.length === 0) return null;
  const open = undecided(items).length;
  return (
    <Derived name="Reviewer suggestions" className={`dqs-mark ${open === 0 ? 'is-decided' : ''}`} how={markHow(title, items, noun)}>
      <span aria-hidden>✦</span> {markLabel(items, noun)}
    </Derived>
  );
}

/** The suggestions for one record and attribute, beside the record, with Approve and Reject. */
export function SuggestionLines({ items, why, underHeading = false }: {
  items: readonly Suggestion[];
  /** The reason the heading above already gives, so a line under it does not repeat it. */
  why?: string | null;
  /** Under a heading that already names the value, confidence and reason: the line keeps only what is the record's own and its choice. */
  underHeading?: boolean;
}) {
  if (items.length === 0) return null;
  const inline = underHeading && onlyChoices(items, why);
  return (
    <div className={`dqs-lines ${inline ? 'is-inline' : ''}`}>
      {items.map((item) => <SuggestionLine key={itemKey(item)} item={item} groupWhy={why ?? null} underHeading={underHeading} />)}
    </div>
  );
}

function reasonHow(item: Suggestion): () => Derivation {
  return () => ({
    title: item.summary || 'Reviewer suggestion',
    value: confidenceWord(item.confidence),
    formula: [item.reason ? `Reason: ${item.reason}.` : '', item.rationale || (item.reason ? '' : 'The reviewer gave no reason.')].filter(Boolean).join(' '),
    rows: item.evidence.map((line, index) => ({ label: `Evidence ${index + 1}`, value: line })),
  });
}

/** Under a heading, whether these lines say nothing of their own, so only their choice sits beside the record. */
export function onlyChoices(items: readonly Suggestion[], why: string | null | undefined): boolean {
  return items.length > 0 && !items.some((item) => ownWords(item, why ?? null));
}

/** Whether a line's own rationale adds to the reason its heading gives: only when the reviewer gave a short reason and said more. */
function ownWords(item: Suggestion, groupWhy: string | null): string | null {
  if (!item.rationale) return null;
  if (!groupWhy) return item.rationale;
  return item.reason && item.rationale.trim() !== item.reason.trim() ? item.rationale : null;
}

function SuggestionLine({ item, groupWhy, underHeading }: { item: Suggestion; groupWhy: string | null; underHeading: boolean }) {
  const { reviews, choose, saving, asOf } = useSuggestions();
  const review = reviews.get(item.reviewId);
  const blocker = review && !review.canReview ? review.blocker || 'You cannot decide this review.' : null;
  const busy = saving.has(itemKey(item));
  const bind = item.entityId && item.attributeCode
    ? valueBind({ id: item.entityId, entityName: item.entityName || '', domainCode: item.domainCode || '' }, item.attributeCode, item.attributeCode, asOf)
    : null;
  return (
    <div className={`dqs-line ${item.choice ? `is-${item.choice.toLowerCase()}` : ''} ${underHeading ? 'is-under-heading' : ''}`}>
      {underHeading ? (
        ownWords(item, groupWhy) && (
          <div className="dqs-text">
            <Derived name="Why" how={reasonHow(item)}><span className="dqs-why">{ownWords(item, groupWhy)}</span></Derived>
          </div>
        )
      ) : (
      <div className="dqs-text">
        <span className="dqs-tag">✦ Reviewer suggests</span>{' '}
        {item.value !== null && bind
          ? <InspectValue bind={bind} value={item.value}><strong><StoredValueText attributeCode={item.attributeCode} value={item.value} /></strong></InspectValue>
          : <strong>{item.summary}</strong>}
        {' · '}
        <Derived name="Why" how={reasonHow(item)}>
          {confidenceWord(item.confidence)}{item.needsReview ? ' · flagged for a closer look' : ''}
        </Derived>
        {ownWords(item, groupWhy) && <span className="dqs-why">{ownWords(item, groupWhy)}</span>}
      </div>
      )}
      <div className="dqs-actions">
        {item.choice ? (
          <>
            <span className="dqs-chosen">{item.choice === 'APPROVE' ? 'Approved' : 'Rejected'}</span>
            <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, null)}>Undo</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-sm btn-primary dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, 'APPROVE')}>Approve</button>
            <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, 'REJECT')}>Reject</button>
          </>
        )}
        <Link className="dqs-link" href={runHref(item)}>Open in run</Link>
      </div>
    </div>
  );
}

/**
 * The rule changes the reviewer proposed, at the top of Quality. Each is chosen
 * here or in its run; a suggestion for a shared rule is then filed for a tenant
 * admin when the review is finished.
 */
export function RuleSuggestionsStrip({ filed }: { filed: number }) {
  const { index, reviews, choose, saving } = useSuggestions();
  if (index.rules.length === 0 && filed === 0) return null;
  return (
    <div className="dqs-strip" aria-label="Rule suggestions">
      <div className="dqs-strip-head">
        <strong>Rule suggestions</strong>
        <span className="dqr-quiet">
          {index.rules.length > 0 && <SuggestionMark items={index.rules} title="Rule changes waiting for a person" noun={RULE_NOUN} />}
          {filed > 0 && <> {filed} filed for a tenant admin, in the reviewer card</>}
        </span>
      </div>
      {index.rules.map((item) => {
        const review = reviews.get(item.reviewId);
        const blocker = review && !review.canReview ? review.blocker || 'You cannot decide this review.' : null;
        const busy = saving.has(itemKey(item));
        const preview = item.wouldFail !== null
          ? `fails ${item.wouldFail.toLocaleString()}${item.sampled !== null ? ` of ${item.sampled.toLocaleString()}` : ''} records today`
          : 'not previewed';
        return (
          <div className={`dqs-rule ${item.choice ? `is-${item.choice.toLowerCase()}` : ''}`} key={itemKey(item)}>
            <div className="dqs-text">
              <span className="dqs-tag">{RULE_KIND_WORD[item.ruleKind || ''] || 'Rule change'}</span>{' '}
              <strong>{item.ruleCode ? ruleDisplayName(item.ruleCode, item.ruleName) : item.summary}</strong>
              {' · '}
              <Derived name="Preview" how={() => ({ title: ruleDisplayName(item.ruleCode, item.ruleName), value: preview, formula: `The reviewer tried the rule${item.ruleExpression ? ` (${item.ruleExpression})` : ''} on the records it checks. ${item.rationale || ''}`.trim(), rows: item.evidence.map((line, i) => ({ label: `Evidence ${i + 1}`, value: line })) })}>
                {preview}
              </Derived>
              {item.rationale && <span className="dqs-why">{item.rationale}</span>}
            </div>
            <div className="dqs-actions">
              {item.choice ? (
                <>
                  <span className="dqs-chosen">{item.choice === 'APPROVE' ? 'Approved' : 'Rejected'}</span>
                  <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, null)}>Undo</button>
                </>
              ) : (
                <>
                  <button type="button" className="btn btn-sm btn-primary dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, 'APPROVE')}>Approve</button>
                  <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => choose(item, 'REJECT')}>Reject</button>
                </>
              )}
              <Link className="dqs-link" href={runHref(item)}>Open in run</Link>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The decisions behind grouped changes, at the top of the list they belong to:
 * one line per decision, with how many records it covers and how many are still
 * to choose, and Approve all or Reject all. Each record's change stays listed
 * beside it, to be changed one by one.
 */
export function GroupDecisions({ items, records }: {
  items: readonly Suggestion[];
  /** The records one decision covers, drawn under its line when it is opened. */
  records?: (items: Suggestion[]) => ReactNode;
}) {
  const { reviews, chooseMany, saving } = useSuggestions();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const groups = groupDecisions(items);
  if (groups.length === 0) return null;
  const toggle = (key: string) => setOpened((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <div className="dqs-groups">
      {groups.map((group) => {
        const first = group.items[0];
        const review = reviews.get(first.reviewId);
        const blocker = review && !review.canReview ? review.blocker || 'You cannot decide this review.' : null;
        const open = undecided(group.items);
        const approved = group.items.filter((item) => item.choice === 'APPROVE').length;
        const busy = group.items.some((item) => saving.has(itemKey(item)));
        const isOpen = opened.has(group.key);
        return (
          <div className="dqs-group-block" key={group.key}>
          <div className="dqs-rule dqs-group">
            <div className="dqs-text">
              <span className="dqs-tag">✦ One decision for {group.items.length.toLocaleString()} records</span>{' '}
              <strong>{group.label}</strong>
              {' · '}
              <Derived
                name="Group decision"
                how={() => ({
                  title: group.label,
                  value: `${group.items.length} records`,
                  formula: first.rationale || 'The reviewer decided this once for the whole group.',
                  rows: group.items.slice(0, 20).map((item) => ({ label: item.entityName || item.summary, sub: item.summary, value: item.choice === 'APPROVE' ? 'Approved' : item.choice === 'REJECT' ? 'Rejected' : 'To choose' })),
                  more: Math.max(0, group.items.length - 20),
                })}
              >
                {confidenceWord(first.confidence)} · {open.length === 0 ? `all chosen (${approved} approved)` : `${open.length.toLocaleString()} to choose`}
              </Derived>
              {first.rationale && <span className="dqs-why">{first.rationale}</span>}
            </div>
            <div className="dqs-actions">
              <button type="button" className="btn btn-sm btn-primary dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker) || open.length === 0} onClick={() => chooseMany(open, 'APPROVE')}>
                Approve all {open.length > 0 ? open.length.toLocaleString() : ''}
              </button>
              <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker) || open.length === 0} onClick={() => chooseMany(open, 'REJECT')}>Reject all</button>
              {open.length < group.items.length && (
                <button type="button" className="btn btn-sm dq-cta" title={blocker || undefined} disabled={busy || Boolean(blocker)} onClick={() => chooseMany(group.items, null)}>Undo</button>
              )}
              {records && (
                <button type="button" className="btn btn-sm dq-cta" aria-expanded={isOpen} onClick={() => toggle(group.key)}>{isOpen ? 'Hide records' : 'Show records'}</button>
              )}
              <Link className="dqs-link" href={runHref(first)}>Open in run</Link>
            </div>
          </div>
          {records && isOpen && <div className="dqs-group-records">{records(group.items)}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** The reason a kind of change gives, and each record's own words behind it, for right-click. */
function whyHow(type: SuggestionType): () => Derivation {
  const formula = type.whyFrom === 'REASON'
    ? 'The reviewer gave this reason, word for word, for every change under this heading. Each record\'s own words follow.'
    : type.whyFrom === 'WORDING'
      ? `This run gave no short reason, so these were put together because their rationales say the same thing: at least ${Math.round(SAME_REASON * 100)}% of the meaning words of the shorter one appear in the other. The reason shown is the wording most of them give. Each record's own words follow.`
      : 'The reviewer gave no reason for these changes.';
  return () => ({
    title: type.why || 'No reason given',
    value: `${type.items.length} records`,
    formula,
    rows: type.items.slice(0, 20).map((item) => ({ label: item.entityName || item.summary, sub: item.rationale || undefined, value: confidenceWord(item.confidence), how: reasonHow(item) })),
    more: Math.max(0, type.items.length - 20),
  });
}

/** Whether the person may decide this change; the review's rule says why not. */
function decidable(reviews: Map<string, OpenReview>, item: Suggestion): boolean {
  return reviews.get(item.reviewId)?.canReview !== false;
}

/**
 * The heading over one kind of change in a record list: what the reviewer
 * proposes, on how many records, a box that selects them all, and Approve or
 * Reject for the selected ones. The records follow it, each with its own line.
 */
export function SuggestionTypeHead({ type, selected, onSelect }: {
  type: SuggestionType;
  /** Selected record ids in the list. */
  selected: ReadonlySet<string>;
  /** Selects (true) or clears (false) these records. */
  onSelect: (entityIds: string[], on: boolean) => void;
}) {
  const { reviews, chooseMany, saving } = useSuggestions();
  const entityIds = [...new Set(type.items.map((item) => item.entityId).filter((id): id is string => Boolean(id)))];
  const allSelected = entityIds.length > 0 && entityIds.every((id) => selected.has(id));
  const picked = type.items.filter((item) => item.entityId && selected.has(item.entityId));
  const allowed = picked.filter((item) => decidable(reviews, item));
  const toChoose = undecided(allowed);
  const toUndo = allowed.filter((item) => item.choice);
  const blocked = picked.find((item) => !decidable(reviews, item));
  const blocker = blocked && allowed.length === 0 ? reviews.get(blocked.reviewId)?.blocker || 'You cannot decide this review.' : undefined;
  const busy = type.items.some((item) => saving.has(itemKey(item)));
  const open = undecided(type.items).length;
  const approved = type.items.filter((item) => item.choice === 'APPROVE').length;
  const first = type.items[0];
  const decide = (items: Suggestion[], choice: Suggestion['choice']) => {
    chooseMany(items, choice);
    onSelect(entityIds, false);
  };
  return (
    <div className="dqs-type-head">
      <label className="dq-bulk-all">
        <input type="checkbox" checked={allSelected} onChange={() => onSelect(entityIds, !allSelected)} aria-label={`Select all ${entityIds.length} records for this suggestion`} />
        <span>Select all {entityIds.length.toLocaleString()}</span>
      </label>
      <div className="dqs-text">
        <span className="dqs-tag">✦ {type.label ? type.label : type.value !== null ? 'Set to' : 'No value found'}</span>{' '}
        {!type.label && type.value !== null && <strong><StoredValueText attributeCode={type.attributeCode} value={type.value} /></strong>}
        {' · '}
        <Derived
          name="Suggestion type"
          how={() => ({
            title: type.label || (type.value !== null ? `Set to ${type.value}` : 'No value found'),
            value: `${type.items.length} records`,
            formula: `Changes the reviewer proposed that set the same value on this attribute, with the same confidence (${confidenceWord(type.confidence)}), for the same reason. ${open} still to choose, ${approved} approved.`,
            rows: type.items.slice(0, 20).map((item) => ({ label: item.entityName || item.summary, sub: item.summary, value: item.choice === 'APPROVE' ? 'Approved' : item.choice === 'REJECT' ? 'Rejected' : 'To choose' })),
            more: Math.max(0, type.items.length - 20),
          })}
        >
          {type.items.length.toLocaleString()} record{type.items.length === 1 ? '' : 's'} · {confidenceWord(type.confidence)}{type.needsReview ? ' · flagged for a closer look' : ''} · {open === 0 ? `all chosen (${approved} approved)` : `${open.toLocaleString()} to choose`}
        </Derived>
        <span className="dqs-type-why">
          <span className="dqs-type-why-tag">Why</span>{' '}
          <Derived name="Reviewer's reason" how={whyHow(type)}>
            {type.why || 'The reviewer gave no reason for these.'}
          </Derived>
          {type.whyFrom === 'WORDING' && type.wordings > 1 && <span className="dqs-type-why-note"> (the reviewer worded this {type.wordings} ways; right-click for each)</span>}
        </span>
      </div>
      <div className="dqs-actions">
        <button type="button" className="btn btn-sm btn-primary dq-cta" title={blocker} disabled={busy || toChoose.length === 0} onClick={() => decide(toChoose, 'APPROVE')}>
          {toChoose.length > 0 ? `Approve ${toChoose.length.toLocaleString()} selected` : 'Approve selected'}
        </button>
        <button type="button" className="btn btn-sm dq-cta" title={blocker} disabled={busy || toChoose.length === 0} onClick={() => decide(toChoose, 'REJECT')}>Reject selected</button>
        {toUndo.length > 0 && (
          <button type="button" className="btn btn-sm dq-cta" disabled={busy} onClick={() => decide(toUndo, null)}>Undo {toUndo.length.toLocaleString()}</button>
        )}
        <Link className="dqs-link" href={runHref(first)}>Open in run</Link>
      </div>
    </div>
  );
}
