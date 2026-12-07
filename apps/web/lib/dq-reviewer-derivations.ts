/**
 * How each figure on the data quality reviewer card is worked out, and what is behind it.
 * Every function reads what the card already drew, so a pop-up agrees with the figure that
 * opened it. A value on a record is bound to its attribute; a count is explained in turn.
 * Records a run names by id only are read when their pop-up opens, with the reader passed in.
 */
import type { Derivation, DerivationRow } from '@/components/detail/DerivedValue';
import { ruleDisplayName } from '@tapestrai/graphql/src/lib/rule-names';
import { DERIVATION_ROWS, valueBind } from './dq-derivations';
import { displayValue, domainLabel } from './dq-model';
import { KIND_LABEL, type ReviewScope, type ReviewerItem, type ReviewerRun, type RuleSuggestion } from './dq-reviewer';
import type { EntityRef } from './entity-reference';

export type ReadRecords = (ids: string[]) => Promise<Map<string, EntityRef>>;

export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? word : many}`;
}

function stated(title: string, value: string | undefined, formula: string): () => Derivation {
  return () => ({ title, value, formula });
}

function beyond(total: number, rows: DerivationRow[]) {
  return Math.max(0, total - rows.length);
}

function itemRow(item: ReviewerItem, records: Map<string, EntityRef>): DerivationRow {
  const record = item.entityId ? records.get(item.entityId) : undefined;
  const label = record?.entityName || item.target || item.summary;
  const confidence = item.confidence ? ` (${item.confidence.toLowerCase()} confidence${item.needsReview ? ', flagged for a closer look' : ''})` : '';
  const sub = `${item.summary}${confidence}`;
  if (record && item.attributeCode) {
    return { label, sub, value: displayValue(item.value), bind: valueBind(record, item.attributeCode, item.attributeCode) };
  }
  const value = displayValue(item.value);
  return { label, sub, value, how: stated(label, value, sub) };
}

/** Some of a run's proposed changes, each with the value it would set. */
function proposed(title: string, formula: string, items: ReviewerItem[], total: number, read: ReadRecords): Derivation {
  return {
    title,
    value: total.toLocaleString(),
    formula,
    load: async () => {
      const shown = items.slice(0, DERIVATION_ROWS);
      const records = await read(shown.flatMap((item) => (item.entityId ? [item.entityId] : [])));
      const rows = shown.map((item) => itemRow(item, records));
      return { rows, more: beyond(total, rows) };
    },
  };
}

export function reviewerFigures(read: ReadRecords, typeNames?: Record<string, string>) {
  const fixes = (run: ReviewerRun) => (): Derivation => proposed(
    'Fixes proposed',
    'The changes this run proposed to records. Each shows the value it would set; right-click a value for its sources.',
    run.items.filter((item) => item.kind === 'FIX'), run.remediations, read,
  );

  const confidentFixes = (run: ReviewerRun) => (): Derivation => proposed(
    'Confident fixes',
    'Fixes the reviewer rated HIGH, meaning two independent sources agree, and did not flag for a closer look.',
    run.items.filter((item) => item.kind === 'FIX' && item.confidence === 'HIGH' && !item.needsReview), run.confident, read,
  );

  const ruleChanges = (run: ReviewerRun) => (): Derivation => proposed(
    'Rule changes proposed',
    'Changes to this client’s own rules, shared rules switched off for this client, and suggestions for shared rules.',
    run.items.filter((item) => item.kind === 'RULE'), run.ruleSuggestions, read,
  );

  const recordsReviewed = (run: ReviewerRun) => (): Derivation => {
    const total = run.recordCount ?? run.entityIds.length;
    return {
      title: 'Records reviewed',
      value: total.toLocaleString(),
      formula: 'The records this run was started on.',
      load: async () => {
        const ids = run.entityIds.slice(0, DERIVATION_ROWS);
        const records = await read(ids);
        const rows = ids.map((id): DerivationRow => {
          const record = records.get(id);
          const label = record?.entityName || 'A record you cannot open';
          const value = domainLabel(record?.domainCode, typeNames);
          return { label, value, how: stated(label, value, 'One of the records this run was started on.') };
        });
        return { rows, more: beyond(total, rows) };
      },
    };
  };

  const waitingReviews = (runs: ReviewerRun[]) => (): Derivation => ({
    title: 'Reviews waiting',
    value: runs.length.toLocaleString(),
    formula: 'Runs of the reviewer whose proposals wait for a person to approve or reject them.',
    rows: runs.slice(0, DERIVATION_ROWS).map((run) => {
      const label = run.focus || `Review started ${run.createdAt.slice(0, 10)}`;
      const value = `${plural(run.remediations, 'fix', 'fixes')}, ${plural(run.ruleSuggestions, 'rule change')}`;
      return {
        label,
        sub: `Started ${run.createdAt.slice(0, 10)}`,
        value,
        how: (): Derivation => ({
          title: label,
          value,
          formula: 'What this run proposed.',
          rows: [
            { label: 'Fixes', value: run.remediations.toLocaleString(), how: fixes(run) },
            { label: 'Rule changes', value: run.ruleSuggestions.toLocaleString(), how: ruleChanges(run) },
          ],
        }),
      };
    }),
    more: Math.max(0, runs.length - DERIVATION_ROWS),
  });

  /** What the rule is called for a reader, so no pop-up shows its code. */
  const named = (item: RuleSuggestion) => ruleDisplayName(item.ruleCode, item.ruleName, item.current?.ruleName);

  /** A shared rule as it stands today, for one figure of it. */
  const asSaved = (item: RuleSuggestion, value: string) => stated('The rule as saved', value, `${named(item)} as it is today, shared by every client.`);

  /** What the reviewer suggests, for one figure of it. */
  const asSuggested = (item: RuleSuggestion, value: string) => stated('As suggested', value, `What the reviewer suggests for ${named(item)}, with its reasoning: ${item.rationale}`);

  const openSuggestions = (items: RuleSuggestion[]) => (): Derivation => ({
    title: 'Suggestions for shared rules',
    value: items.length.toLocaleString(),
    formula: 'Changes to shared rules a reviewer in this client approved filing. Shared rules check every client, so a tenant admin accepts or declines each.',
    rows: items.slice(0, DERIVATION_ROWS).map((item) => ({
      label: `${KIND_LABEL[item.kind]}: ${named(item)}`,
      sub: item.rationale,
      value: item.severity ?? (item.kind === 'RETIRE_RULE' ? 'Switch off' : ''),
      how: asSuggested(item, item.severity ?? KIND_LABEL[item.kind]),
    })),
    more: Math.max(0, items.length - DERIVATION_ROWS),
  });

  /** How many records an expression was tried on, or how many of them fail it. The evidence says which. */
  const trial = (item: RuleSuggestion, which: 'sampled' | 'wouldFail') => (): Derivation => ({
    title: which === 'sampled' ? 'Records the expression was tried on' : 'Records that would fail',
    value: (item[which] ?? 0).toLocaleString(),
    formula: which === 'sampled'
      ? 'The reviewer tried the expression on every record of the type it could read, or on a random sample when that took too long. Its evidence says which.'
      : 'How many of the records it was tried on the expression marks as failing. The reviewer names them in its evidence.',
    rows: item.evidence.map((line) => ({ label: line, value: '' })),
  });

  /** The records the next run would cover. */
  const scopeRecords = (scope: ReviewScope, on: { entityId?: string | null; ruleName?: string | null; domainCode?: string | null }) => (): Derivation => {
    const why = on.entityId
      ? 'The record on screen.'
      : on.ruleName
        ? `The records failing ${on.ruleName}, up to 25.`
        : 'The records failing a rule in scope, most severe rule first, up to 25.';
    const rows = scope.records.slice(0, DERIVATION_ROWS).map((record): DerivationRow => {
      const label = record.entityName || record.entityCode || 'This record';
      const domainCode = record.domainCode || on.domainCode || '';
      if (record.attributeCode && domainCode) {
        const name = record.attributeName || record.attributeCode;
        return { label, sub: name, value: displayValue(record.actualValue), bind: valueBind({ id: record.id, entityName: label, domainCode }, record.attributeCode, name) };
      }
      if (record.actualValue == null || record.actualValue === '') return { label, value: '' };
      return { label, value: record.actualValue, how: stated(label, record.actualValue, 'This rule reads more than one attribute, so the value shown comes from the rule check itself.') };
    });
    return {
      title: 'Records it will review',
      value: scope.records.length.toLocaleString(),
      formula: scope.leftOut > 0 ? `${why} ${plural(scope.leftOut, 'more record')} wait for the next run.` : why,
      rows,
      more: beyond(scope.records.length, rows),
    };
  };

  return { fixes, confidentFixes, ruleChanges, recordsReviewed, waitingReviews, openSuggestions, asSaved, asSuggested, trial, scopeRecords };
}
