/**
 * A record's Narrative tab: its query, load and story, shared by the tab (components/reporting/
 * EntityNarratives.tsx) and the assistant's surface reader. Entity-agnostic: any record page mounts
 * it with the record's id and type, and gets every narrative offered on that type, the report each
 * one last wrote for the record, and its schedules.
 *
 * Server-safe: no React and no '@/' imports, so lib/deal-surface-reader.ts reads it off the page.
 * See docs/SURFACE_TABS.md and docs/NARRATIVES.md.
 */
import { blocksToMarkdown, type NarrativeBlock } from '@tapestrai/graphql/src/lib/narrative-spec';
import { outcome, type Loaded, type Run, type SurfaceTab } from './deal-tabs/common';
import { ageOf, chooseRun } from './narrative-runs';
import { describeSchedule } from './narrative-schedule';

/** What the Narrative tab is, for the assistant. A page publishes it before the tab has loaded. */
export const NARRATIVE_TAB = {
  label: 'Narrative',
  purpose: 'The written reports (narratives) for this record: each one\'s latest report, section by section, who wrote it and as of when, and when it next runs on a schedule.',
};

export const NARRATIVE_HOW_TO_READ =
  'Each narrative is a report written by an analyst model from this record\'s data, in the voice and sections its design sets (an IC update, a portfolio review). '
  + 'report is the one a reader sees: the published run for the As Of date, else the newest for that date, else the newest on another date (sameDate false). '
  + 'Sections hold the report\'s own words, cut to fit; quote them as the report\'s view, not as data. untracedFigures counts figures the check could not trace to the data. '
  + 'review is the second reader\'s verdict. A narrative with no report has not been run for this record. schedules say when it runs on its own; origin SCHEDULE marks a report a schedule wrote.';

const NARRATIVES_QUERY = `
  query NarrativeTabNarratives($domainCode: String) {
    narratives(domainCode: $domainCode, isActive: true) {
      id narrativeCode narrativeName description domainCode sections parameters
    }
  }
`;

const SCHEDULES_QUERY = `
  query NarrativeTabSchedules($entityId: ID!) {
    narrativeSchedules(entityId: $entityId) {
      id narrativeId entityId asOf cronExpression timezone isActive nextRunAt lastRunAt lastRunStatus lastRunError createdByLabel mine canChange
    }
  }
`;

const RUNS_QUERY = `
  query NarrativeTabRuns($narrativeId: ID!, $entityId: ID) {
    narrativeRuns(narrativeId: $narrativeId, entityId: $entityId, first: 25, statuses: ["COMPLETED", "PARTIAL"]) {
      id narrativeId status asOfDate createdAt origin createdByLabel publishedAt publishedByLabel publishedLabel errorMessage
    }
  }
`;

const RUN_QUERY = `
  query NarrativeTabRun($id: ID!) {
    narrativeRun(id: $id) {
      id status asOfDate createdAt origin createdByLabel publishedAt publishedLabel verification
      sections { sectionKey ord title status blocks verification notes }
    }
  }
`;

export interface NarrativeDef {
  id: string;
  narrativeCode: string;
  narrativeName: string;
  description: string | null;
  sectionCount: number;
  parameters: any[];
}

export interface NarrativeSchedule {
  id: string;
  narrativeId: string;
  entityId: string;
  asOf: string;
  cronExpression: string;
  timezone: string;
  isActive: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastRunError: string | null;
  createdByLabel: string | null;
  mine: boolean;
  canChange: boolean;
}

export interface RunSummary {
  id: string;
  status: string;
  asOfDate: string | null;
  createdAt: string;
  origin: string;
  createdByLabel: string | null;
  publishedAt: string | null;
  publishedLabel?: string | null;
}

export interface RunSection {
  sectionKey: string;
  ord: number;
  title: string | null;
  status: string;
  blocks: NarrativeBlock[];
  verification?: { checked?: number; matched?: number; unmatched?: Array<{ figure: string }> } | null;
  notes?: string[] | null;
}

export interface RunDetail extends RunSummary {
  verification?: { review?: { issues?: Array<{ severity: string }>; sectionsReviewed?: number } } | null;
  sections: RunSection[];
}

export interface NarrativeEntry {
  narrative: NarrativeDef;
  runs: RunSummary[];
  /** The run a reader sees, with its sections; null when the narrative has not been run here. */
  shown: RunDetail | null;
  sameDate: boolean;
  schedules: NarrativeSchedule[];
}

export interface NarrativeBook {
  entityId: string;
  asOfDate: string;
  entries: NarrativeEntry[];
}

/**
 * Every narrative on the record's type, the report a reader sees for each, and their schedules.
 * One request for the list, one for the schedules, then two per narrative.
 */
export async function loadNarrativeBook(
  run: Run,
  input: { entityId: string; domainCode: string; asOfDate?: string | null },
): Promise<Loaded<NarrativeBook>> {
  const asOfDate = (input.asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const [listed, scheduled] = await Promise.all([
    run<{ narratives: any[] }>(NARRATIVES_QUERY, { domainCode: input.domainCode }),
    run<{ narrativeSchedules: NarrativeSchedule[] }>(SCHEDULES_QUERY, { entityId: input.entityId }),
  ]);
  if (listed.aborted || scheduled.aborted) return { aborted: true };
  if (listed.error) return { error: listed.error.message || 'The narratives could not be read.' };
  // Schedules are a convenience: a reader the schedule functions refuse still sees the reports.
  const schedules = scheduled.error ? [] : scheduled.data?.narrativeSchedules ?? [];
  const narratives: NarrativeDef[] = (listed.data?.narratives ?? []).map((n) => ({
    id: n.id,
    narrativeCode: n.narrativeCode,
    narrativeName: n.narrativeName,
    description: n.description ?? null,
    sectionCount: Array.isArray(n.sections) && n.sections.length ? n.sections.length : 1,
    parameters: Array.isArray(n.parameters) ? n.parameters : [],
  }));
  const entries = await Promise.all(narratives.map(async (narrative): Promise<NarrativeEntry | { aborted: true }> => {
    const listedRuns = await run<{ narrativeRuns: RunSummary[] }>(RUNS_QUERY, { narrativeId: narrative.id, entityId: input.entityId });
    if (listedRuns.aborted) return { aborted: true };
    const runs = listedRuns.data?.narrativeRuns ?? [];
    const chosen = chooseRun(runs, asOfDate);
    let shown: RunDetail | null = null;
    if (chosen.run) {
      const detail = await run<{ narrativeRun: RunDetail | null }>(RUN_QUERY, { id: chosen.run.id });
      if (detail.aborted) return { aborted: true };
      shown = detail.data?.narrativeRun ?? null;
    }
    return { narrative, runs, shown, sameDate: chosen.sameDate, schedules: schedules.filter((s) => s.narrativeId === narrative.id) };
  }));
  if (entries.some((e) => 'aborted' in e)) return { aborted: true };
  return outcome({}, () => ({ entityId: input.entityId, asOfDate, entries: entries as NarrativeEntry[] }));
}

/** At most this much of each section's text goes to the assistant; the rest is on the page. */
const SECTION_CHARS = 1600;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()} …` : text);

/** A run's sections in reading order, as text. */
export function sectionsText(run: RunDetail, max = SECTION_CHARS) {
  return [...run.sections].sort((a, b) => a.ord - b.ord).map((s) => ({
    title: s.title ?? s.sectionKey,
    status: s.status,
    ...(s.status === 'COMPLETED' ? { text: clip(blocksToMarkdown(s.blocks ?? []), max) } : {}),
    ...((s.notes?.length ?? 0) > 0 ? { gaps: s.notes!.slice(0, 5) } : {}),
  }));
}

/** Who wrote a run, in words: a person, an outside assistant, or a schedule for a person. */
export function writtenBy(run: Pick<RunSummary, 'origin' | 'createdByLabel'>): string {
  const who = run.createdByLabel || 'unknown';
  if (run.origin === 'MCP') return `${who}, through an outside assistant`;
  if (run.origin === 'SCHEDULE') return who.endsWith('(scheduled)') ? `a schedule for ${who.replace(/\s*\(scheduled\)$/, '')}` : `a schedule (${who})`;
  return who;
}

/**
 * The tab's story: every narrative, the report a reader sees with its sections, and the schedules.
 * `viewing` is the report on screen for the open narrative when the reader picked another run.
 */
export function narrativeTab(
  book: NarrativeBook,
  open: string | null = null,
  now: number = Date.now(),
  viewing: { run: RunDetail | null; sameDate: boolean } | null = null,
): SurfaceTab {
  const shownCode = open ?? book.entries[0]?.narrative.narrativeCode ?? null;
  const entries = book.entries.map((entry) => (
    viewing && entry.narrative.narrativeCode === shownCode ? { ...entry, shown: viewing.run, sameDate: viewing.sameDate } : entry
  ));
  return {
    ...NARRATIVE_TAB,
    howToRead: NARRATIVE_HOW_TO_READ,
    data: {
      asOfDate: book.asOfDate,
      narratives: entries.length,
      written: entries.filter((e) => e.shown).length,
      scheduled: entries.filter((e) => e.schedules.some((s) => s.isActive)).length,
      ...(entries.length === 0 ? { note: 'No narrative is designed for this type of record yet. A tenant admin designs one under Admin, Narratives.' } : {}),
      list: entries.map((entry) => {
        const { narrative, shown } = entry;
        const untraced = shown ? shown.sections.reduce((n, s) => n + (s.verification?.unmatched?.length ?? 0), 0) : 0;
        const issues = shown?.verification?.review?.issues ?? null;
        return {
          name: narrative.narrativeName,
          description: narrative.description,
          sections: narrative.sectionCount,
          open: narrative.narrativeCode === shownCode,
          report: shown
            ? {
                asOfDate: (shown.asOfDate ?? '').slice(0, 10) || null,
                sameDate: entry.sameDate,
                writtenBy: writtenBy(shown),
                origin: shown.origin,
                age: ageOf(shown.createdAt, now).text,
                status: shown.status,
                published: shown.publishedAt ? (shown.publishedLabel || true) : false,
                untracedFigures: untraced,
                review: issues ? { issues: issues.length, high: issues.filter((i) => i.severity === 'high').length } : null,
                // The open narrative's sections in full (cut to fit); the others by title.
                sections: narrative.narrativeCode === shownCode
                  ? sectionsText(shown)
                  : [...shown.sections].sort((a, b) => a.ord - b.ord).map((s) => ({ title: s.title ?? s.sectionKey, status: s.status })),
              }
            : null,
          earlierReports: Math.max(0, entry.runs.length - (shown ? 1 : 0)),
          schedules: entry.schedules.map((s) => ({
            when: describeSchedule(s.cronExpression, s.timezone, s.asOf),
            active: s.isActive,
            nextRunAt: s.isActive ? s.nextRunAt : null,
            lastRun: s.lastRunAt ? { at: s.lastRunAt, status: s.lastRunStatus, ...(s.lastRunError ? { error: clip(s.lastRunError, 200) } : {}) } : null,
            madeBy: s.createdByLabel,
          })),
        };
      }),
    },
  };
}
