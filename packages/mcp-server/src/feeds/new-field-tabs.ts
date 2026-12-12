import type { NewFieldDetail } from './new-fields';

/**
 * What each tab of a new field on the Import maps page tells, built from the
 * candidate the page draws. The page publishes these (docs/SURFACE_TABS.md) and
 * get_new_field returns the same, so the two never disagree. No React.
 */

export const NEW_FIELD_TABS = ['match', 'files', 'history'] as const;
export type NewFieldTab = (typeof NEW_FIELD_TABS)[number];

export const VERDICT_LABEL: Record<string, string> = {
  alias: 'Alias of an existing field',
  qualified: 'A version of an existing field',
  calculated: 'Worked out from other fields',
  new: 'A new field',
};

export const NEW_FIELD_TAB_INFO: Record<NewFieldTab, { label: string; purpose: string; howToRead?: string }> = {
  match: {
    label: 'Match',
    purpose: 'Whether this wording is a field the catalog already has, and the reviewer\'s decision: an alias of a field, a new field, a figure worked out from others, this file only, or ignore always.',
    howToRead: 'Four tests run: words (names, aliases and the names finance packages use), meaning (how close each field\'s description is), figures (equal to a field beside it in the same file is an alias; equal to a sum or difference of two is worked out) and a model. The model alone never decides and is capped at 75% sure. "This client" keeps the decision for this client only; "Shared" adds it to every client\'s catalog and is for platform staff. "Added from a load" means a person mapped this wording to a field on a load and it was kept as this client\'s alias at once; the reviewer can keep or undo it.',
  },
  files: {
    label: 'Files',
    purpose: 'Every file the wording was seen in: the map, the file\'s As Of date, when it was read, how it was seen, and its sample values.',
    howToRead: 'As Of is the date the file reports. Seen is when it was read, its Known date. "Not loaded" was a column or line no field held; "Renamed" was matched only by another name; "Mapped by a person" and "Placed by the model" were loaded into the field shown. Filling a field from these files loads them again with only that field, at their own As Of and known from the fill.',
  },
  history: {
    label: 'History',
    purpose: 'What happened to the wording, newest first: checks, decisions, undos, fills from past files and making it shared.',
    howToRead: 'An undo retires the alias it added: the alias stays on record with the date it stopped, so a report as Known before the undo still reads the file the same way.',
  },
};

export interface TabStory {
  label: string;
  purpose: string;
  howToRead?: string;
  data: Record<string, unknown> | null;
}

const HOW_LABEL: Record<string, string> = {
  unplaced: 'Not loaded',
  not_in_model: 'Not loaded',
  renamed: 'Renamed',
  person_confirmed: 'Mapped by a person',
  model_only: 'Placed by the model',
};

export const howLabel = (how: string) => HOW_LABEL[how] || how;

const ACTION_LABEL: Record<string, string> = {
  checked: 'Checked',
  added: 'Added from a load',
  alias: 'Kept as an alias',
  new_field: 'Made a new field',
  calculated: 'Marked worked out',
  map_only: 'This file only',
  ignore: 'Ignored',
  undone: 'Decision undone',
  filled: 'Filled from past files',
  shared: 'Made shared',
};

export const actionLabel = (action: string) => ACTION_LABEL[action] || action;

/** Every tab's story for one candidate, the open one or not. A candidate not yet read publishes null data. */
export function newFieldTabs(field: NewFieldDetail | null): Record<NewFieldTab, TabStory> {
  const story = (key: NewFieldTab, data: Record<string, unknown> | null): TabStory => ({ ...NEW_FIELD_TAB_INFO[key], data });
  if (!field) return Object.fromEntries(NEW_FIELD_TABS.map((key) => [key, story(key, null)])) as Record<NewFieldTab, TabStory>;
  const about = { wording: field.wording, recordType: field.domainCode, status: field.statusLabel, seenInFiles: field.sightings };
  const rec = field.recommendation;
  return {
    match: story('match', {
      ...about,
      recommendation: rec
        ? {
            verdict: VERDICT_LABEL[rec.verdict] || rec.verdict,
            field: rec.attributeName,
            formula: rec.formula,
            confidence: rec.confidence,
            reason: rec.reason,
            tests: rec.tests.map((test) => ({ test: test.test, ran: test.ran, finding: test.finding })),
            checked: rec.checkedAt,
          }
        : 'Not checked yet.',
      closestFields: (rec?.neighbours || []).slice(0, 10).map((n) => ({ field: n.attributeName, words: n.how, wordScore: n.words, meaning: n.meaning, figures: n.figures, qualifiers: n.qualifiers })),
      decision: field.status === 'open'
        ? null
        : { status: field.statusLabel, field: field.decidedField, scope: field.scope, reason: field.decidedReason, formula: field.decidedFormula, when: field.decidedAt },
    }),
    files: story('files', {
      ...about,
      files: field.sightingsList.slice(0, 40).map((one) => ({
        file: one.fileName,
        map: one.mapCode,
        asOf: one.fileAsOf,
        seen: one.seenAt,
        how: howLabel(one.how),
        loadedInto: one.mappedField,
        samples: one.samples.slice(0, 5),
      })),
      more: Math.max(0, field.sightingsList.length - 40),
    }),
    history: story('history', {
      ...about,
      events: field.events.slice(0, 40).map((event) => ({ what: actionLabel(event.action), when: event.at, detail: event.detail })),
    }),
  };
}

/** The tree's story: what the New fields list holds, open first. */
export function newFieldsListStory(fields: Array<{ wording: string; domainCode: string; statusLabel: string; sightings: number; suggested: string | null }>): Record<string, unknown> {
  const open = fields.filter((one) => one.statusLabel === 'Open');
  return {
    open: open.length,
    decided: fields.length - open.length,
    openWording: open.slice(0, 40).map((one) => ({ wording: one.wording, recordType: one.domainCode, files: one.sightings, suggested: one.suggested })),
  };
}
