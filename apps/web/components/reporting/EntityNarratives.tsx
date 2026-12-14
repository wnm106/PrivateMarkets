'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { graphqlMutation } from '@/lib/graphql';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { useLatestRequest } from '@/lib/use-latest-request';
import { usePublishTab } from '@/lib/view-context';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { ageOf } from '@/lib/narrative-runs';
import {
  AS_OF_LABEL,
  cronFor,
  DEFAULT_AS_OF,
  describeSchedule,
  FREQUENCY_LABEL,
  WEEKDAYS,
  type Frequency,
  type ScheduledAsOf,
} from '@/lib/narrative-schedule';
import {
  loadNarrativeBook,
  NARRATIVE_TAB,
  narrativeTab,
  writtenBy,
  type NarrativeBook,
  type NarrativeEntry,
  type NarrativeSchedule,
  type RunDetail,
} from '@/lib/narrative-tab';
import type { NarrativeRunRecord, NarrativeRunSectionRecord } from '@/lib/reporting';
import { NarrativeRunner } from './NarrativeRunner';
import { scrollUnderStick } from '@/components/layout/StickHeight';

export { NARRATIVE_TAB };

const SAVE_SCHEDULE = `
  mutation SaveNarrativeSchedule($input: SaveNarrativeScheduleInput!) {
    saveNarrativeSchedule(input: $input) { schedule { id } errors { message } }
  }
`;

const DELETE_SCHEDULE = `
  mutation DeleteNarrativeSchedule($id: ID!) {
    deleteNarrativeSchedule(id: $id) { success errors { message } }
  }
`;

const SECTION_ID = 'nar-';

const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : '');
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

/**
 * A record's Narrative tab: every narrative designed for the record's type, each written as a report
 * on this record. Pick a narrative on the left; its latest report reads like a memo on the right, and
 * runs again on demand or on a schedule. Mounted by any record page with the record's id and type.
 */
export function EntityNarratives({
  entityId,
  domainCode,
  recordName,
  tabKey = 'narrative',
}: {
  entityId: string;
  domainCode: string;
  recordName?: string | null;
  /** The key the page publishes the tab under. */
  tabKey?: string;
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const targetAsOf = (asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const [book, setBook] = useState<NarrativeBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewing, setViewing] = useState<{ code: string; run: RunDetail | null; sameDate: boolean } | null>(null);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  // The open narrative is in the URL (?narrative=CODE), beside the page's own ?tab=.
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const asked = searchParams.get('narrative');
  const [openCode, setOpenCode] = useState<string | null>(asked);
  const choose = useCallback((code: string) => {
    setOpenCode(code);
    setViewing(null);
    setActiveSection(null);
    const params = new URLSearchParams(window.location.search);
    params.set('narrative', code);
    // The hash is kept: a page that names its open tab there (the fund page) stays on this tab.
    window.history.replaceState(window.history.state, '', `${pathname}?${params.toString()}${window.location.hash}`);
  }, [pathname]);

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    const result = await loadNarrativeBook(pageRun(request.signal), { entityId, domainCode, asOfDate: targetAsOf });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      setLoading(false);
      return;
    }
    setError(null);
    setBook(result.value);
    setLoading(false);
  }, [latest, entityId, domainCode, targetAsOf]);

  useEffect(() => { void load(); }, [load, knowledgeDate]);

  const entries = book?.entries ?? [];
  const entry: NarrativeEntry | null = entries.find((e) => e.narrative.narrativeCode === openCode) ?? entries[0] ?? null;
  const code = entry?.narrative.narrativeCode ?? null;

  const onOpen = useCallback((run: NarrativeRunRecord | null, sections: NarrativeRunSectionRecord[], sameDate: boolean) => {
    if (!code) return;
    const detail: RunDetail | null = run?.id
      ? {
          id: run.id,
          status: run.status,
          asOfDate: run.asOfDate ?? null,
          createdAt: run.createdAt,
          origin: run.origin ?? 'APP',
          createdByLabel: run.createdByLabel ?? null,
          publishedAt: run.publishedAt ?? null,
          publishedLabel: run.publishedLabel ?? null,
          verification: (run.verification as RunDetail['verification']) ?? null,
          sections: sections.map((s) => ({
            sectionKey: s.sectionKey,
            ord: s.ord,
            title: s.title ?? null,
            status: s.status,
            blocks: s.blocks ?? [],
            verification: (s.verification as any) ?? null,
            notes: (s.notes as string[] | undefined) ?? null,
          })),
        }
      : null;
    setViewing({ code, run: detail, sameDate });
  }, [code]);

  // Every narrative is published, not only the open one; the open one with the report on screen.
  usePublishTab(tabKey, useMemo(() => {
    if (!book) return { ...NARRATIVE_TAB, data: null };
    const shown = viewing && viewing.code === code ? { run: viewing.run, sameDate: viewing.sameDate } : null;
    return narrativeTab(book, code, Date.now(), shown);
  }, [book, code, viewing]));

  // The left rail follows the report: the open narrative's sections, as on screen.
  const sectionList = useMemo(() => {
    const run = viewing && viewing.code === code ? viewing.run : entry?.shown ?? null;
    return run ? [...run.sections].sort((a, b) => a.ord - b.ord).map((s) => ({ key: s.sectionKey, title: s.title ?? s.sectionKey })) : [];
  }, [viewing, code, entry]);

  const jump = (key: string) => {
    setActiveSection(key);
    scrollUnderStick(document.getElementById(`${SECTION_ID}${key}`));
  };

  if (loading && !book) return <div className="xp-empty">Loading narratives…</div>;
  if (error && !book) return <div className="xp-error">{error}</div>;
  if (!entry) {
    return (
      <div className="xp-empty">
        No narrative is designed for this type of record yet. A tenant admin designs one under Admin, Narratives, and it appears here for every record of this type.
      </div>
    );
  }

  const shownRun = viewing && viewing.code === code ? viewing.run : entry.shown;
  const shownSameDate = viewing && viewing.code === code ? viewing.sameDate : entry.sameDate;
  const active = entry.schedules.filter((s) => s.isActive);

  return (
    <div className="icm nar">
      <nav className="icm-nav" aria-label="Narratives">
        <p className="nar-navhead">Narratives</p>
        {entries.map((e) => {
          const open = e.narrative.narrativeCode === code;
          return (
            <div key={e.narrative.id} className="nar-navitem">
              <button
                type="button"
                className={open ? 'on' : ''}
                aria-expanded={open && sectionList.length > 0 ? true : undefined}
                onClick={() => choose(e.narrative.narrativeCode)}
              >
                {e.narrative.narrativeName}
                <span className="nar-navsub">
                  {e.shown ? `${day(e.shown.asOfDate) || 'no date'}${e.shown.publishedAt ? ' · published' : ''}` : 'Not written yet'}
                  {e.schedules.some((s) => s.isActive) ? ' · scheduled' : ''}
                </span>
              </button>
              {/* The open narrative's sections sit beneath it, as the next level of the tree. */}
              {open && sectionList.length > 0 && (
                <div className="nar-navsecs" role="group" aria-label={`${e.narrative.narrativeName} sections`}>
                  {sectionList.map((s) => (
                    <button key={s.key} type="button" className={`nar-navsec${activeSection === s.key ? ' on' : ''}`} onClick={() => jump(s.key)}>
                      {s.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <article className="icm-paper">
        {error && <div className="xp-error">{error}</div>}
        <p className="icm-kicker">{entry.narrative.narrativeName}</p>
        <h1>{recordName || 'This record'}</h1>
        <p className="icm-meta">
          {shownRun ? (
            <>
              <span>As of <Derived name="Report as of" how={() => asOfHow(shownRun, shownSameDate, targetAsOf)}>{day(shownRun.asOfDate) || 'no date'}</Derived></span>
              <span>Written by <Derived name="Written by" how={() => writerHow(shownRun)}>{writtenBy(shownRun)}</Derived></span>
              <span><Derived name="Report age" how={() => ageHow(shownRun)}>{ageOf(shownRun.createdAt).text}</Derived></span>
              {shownRun.publishedAt && <span className="nar-pub">Published{shownRun.publishedLabel ? `: ${shownRun.publishedLabel}` : ''}</span>}
            </>
          ) : (
            <span>Not written for this record yet.</span>
          )}
          <span>
            <Derived name="Schedule" how={() => scheduleHow(entry.schedules)}>
              {active.length ? describeSchedule(active[0].cronExpression, active[0].timezone, active[0].asOf) : 'Runs on demand'}
            </Derived>
            {active.length > 1 ? ` and ${active.length - 1} more` : ''}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setScheduleOpen((o) => !o)} aria-expanded={scheduleOpen}>
            {scheduleOpen ? 'Close schedule' : 'Schedule'}
          </button>
        </p>
        {entry.narrative.description && <p className="icm-note">{entry.narrative.description}</p>}

        {scheduleOpen && (
          <SchedulePanel
            narrativeId={entry.narrative.id}
            entityId={entityId}
            schedules={entry.schedules}
            onChanged={() => { void load(); }}
          />
        )}

        <NarrativeRunner
          key={`${entry.narrative.id}|${entityId}`}
          narrativeId={entry.narrative.id}
          parameters={entry.narrative.parameters}
          entityId={entityId}
          asOfDate={targetAsOf}
          sectionIdPrefix={SECTION_ID}
          onOpen={onOpen}
          onChanged={() => { void load(); }}
        />
      </article>
    </div>
  );
}

function asOfHow(run: RunDetail, sameDate: boolean, target: string): Derivation {
  return {
    title: 'Report as of',
    value: day(run.asOfDate),
    formula: sameDate
      ? 'The As Of date the report was written for. The report shown is the published one for this date, else the newest written for it.'
      : `No report has been written for ${target}, so the nearest report on another date is shown. Use Run again to write one for ${target}.`,
    rows: [
      { label: 'Selected As Of', value: target },
      { label: 'Report As Of', value: day(run.asOfDate) || 'none' },
      { label: 'Status', value: run.status === 'PARTIAL' ? 'Some sections incomplete' : 'Complete' },
    ],
  };
}

function writerHow(run: RunDetail): Derivation {
  return {
    title: 'Written by',
    value: writtenBy(run),
    formula: run.origin === 'SCHEDULE'
      ? 'A schedule wrote this report for the person who made the schedule, from the data that person can see.'
      : run.origin === 'MCP'
        ? 'An outside assistant composed this report through the app\'s tools, signed in as this person.'
        : 'The person who ran the narrative from this tab.',
    rows: [
      { label: 'Origin', value: run.origin },
      { label: 'Run at', value: when(run.createdAt) },
    ],
  };
}

function ageHow(run: RunDetail): Derivation {
  return {
    title: 'Report age',
    value: ageOf(run.createdAt).text,
    formula: 'The time since the report was written. The data behind it may have changed since; Run again writes it afresh.',
    rows: [{ label: 'Written', value: when(run.createdAt) }],
  };
}

function scheduleHow(schedules: NarrativeSchedule[]): Derivation {
  return {
    title: 'Schedule',
    formula: schedules.length
      ? 'Each schedule writes the narrative for this record when it is due, as of the date it names, and keeps the report with the record.'
      : 'No schedule: the narrative is written when someone runs it from this tab.',
    rows: schedules.map((s) => ({
      label: describeSchedule(s.cronExpression, s.timezone, s.asOf),
      sub: s.createdByLabel ? `Made by ${s.createdByLabel}` : undefined,
      value: !s.isActive ? 'Paused' : s.nextRunAt ? `Next ${when(s.nextRunAt)}` : 'Active',
    })),
  };
}

/** The narrative's schedules for this record, and a form to add one. */
function SchedulePanel({
  narrativeId,
  entityId,
  schedules,
  onChanged,
}: {
  narrativeId: string;
  entityId: string;
  schedules: NarrativeSchedule[];
  onChanged: () => void;
}) {
  const zone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', []);
  const [frequency, setFrequency] = useState<Frequency>('quarterly');
  const [hour, setHour] = useState(7);
  const [weekday, setWeekday] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(5);
  const [asOf, setAsOf] = useState<ScheduledAsOf>(DEFAULT_AS_OF.quarterly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cron = cronFor({ frequency, hour, weekday, day: dayOfMonth });

  const save = async (input: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const result = await graphqlMutation<{ saveNarrativeSchedule: { errors: Array<{ message: string }> } }>(SAVE_SCHEDULE, { input });
    setBusy(false);
    const message = result.error?.message || result.data?.saveNarrativeSchedule?.errors?.[0]?.message;
    if (message) setError(message);
    else onChanged();
  };

  const remove = async (id: string) => {
    if (!window.confirm('Remove this schedule? Reports it has written stay with the record.')) return;
    setBusy(true);
    setError(null);
    const result = await graphqlMutation<{ deleteNarrativeSchedule: { errors: Array<{ message: string }> } }>(DELETE_SCHEDULE, { id });
    setBusy(false);
    const message = result.error?.message || result.data?.deleteNarrativeSchedule?.errors?.[0]?.message;
    if (message) setError(message);
    else onChanged();
  };

  return (
    <section className="nar-sec nar-schedule">
      <h2><span>Schedule</span></h2>
      {error && <div className="xp-error">{error}</div>}
      {schedules.length > 0 ? (
        <table className="icm-table">
          <thead><tr><th>Runs</th><th>Next run</th><th>Last run</th><th>Made by</th><th /></tr></thead>
          <tbody>
            {schedules.map((s) => (
              <tr key={s.id}>
                <td>{describeSchedule(s.cronExpression, s.timezone, s.asOf)}{s.isActive ? '' : ' (paused)'}</td>
                <td>{s.isActive && s.nextRunAt ? when(s.nextRunAt) : 'Not due'}</td>
                <td>
                  {s.lastRunAt ? `${when(s.lastRunAt)}${s.lastRunStatus ? `, ${s.lastRunStatus.toLowerCase()}` : ''}` : 'Not yet run'}
                  {s.lastRunError && <div className="icm-note">{s.lastRunError}</div>}
                </td>
                <td>{s.createdByLabel || ''}</td>
                <td className="num">
                  {s.canChange && (
                    <span className="nar-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => save({ id: s.id, narrativeId, entityId, cronExpression: s.cronExpression, timezone: s.timezone, asOf: s.asOf, isActive: !s.isActive })}
                      >
                        {s.isActive ? 'Pause' : 'Resume'}
                      </button>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => remove(s.id)}>Remove</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="icm-note">Not scheduled. Add a schedule to have the report written for this record on its own; each run is kept here with the others.</p>
      )}

      <div className="nar-form">
        <label>
          <span>Runs</span>
          <select
            className="select"
            value={frequency}
            onChange={(e) => {
              const next = e.target.value as Frequency;
              setFrequency(next);
              setAsOf(DEFAULT_AS_OF[next]);
            }}
          >
            {(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((f) => <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>)}
          </select>
        </label>
        {frequency === 'weekly' && (
          <label>
            <span>On</span>
            <select className="select" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </select>
          </label>
        )}
        {(frequency === 'monthly' || frequency === 'quarterly') && (
          <label>
            <span>{frequency === 'quarterly' ? 'Day of the quarter\'s first month' : 'Day of the month'}</span>
            <select className="select" value={dayOfMonth} onChange={(e) => setDayOfMonth(Number(e.target.value))}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
        )}
        <label>
          <span>At</span>
          <select className="select" value={hour} onChange={(e) => setHour(Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => h).map((h) => <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>)}
          </select>
        </label>
        <label>
          <span>As of</span>
          <select className="select" value={asOf} onChange={(e) => setAsOf(e.target.value as ScheduledAsOf)}>
            {(Object.keys(AS_OF_LABEL) as ScheduledAsOf[]).map((a) => <option key={a} value={a}>{AS_OF_LABEL[a]}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy}
          onClick={() => save({ narrativeId, entityId, cronExpression: cron, timezone: zone, asOf, isActive: true })}
        >
          {busy ? 'Saving…' : 'Add schedule'}
        </button>
      </div>
      <p className="icm-note">{describeSchedule(cron, zone, asOf)}. Runs as you, from the data you can see; it stops if you lose access to this record.</p>
    </section>
  );
}
