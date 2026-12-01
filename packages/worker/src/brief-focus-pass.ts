import { comparisonDates, materialMoves, moveLine, type FocusChoice, type FocusCompare, type StoryMove } from '@tapestrai/graphql/src/lib/brief-focus';
import {
  DEFAULT_MIN_NAV_BPS,
  LEVEL_ORDER,
  LEVEL_TITLE,
  fundBasis,
  issuersHeld,
  judgeRows,
  levelOf,
  type BriefLevel,
  type RolledUp,
} from '@tapestrai/graphql/src/lib/brief-hierarchy';
import type { Actor } from './workflow/engine';

/**
 * The material moves on the surfaces of the records a person follows, top down.
 *
 * For each followed record that has a surface, the tabs the focus areas name are
 * read with read_surface (the builders the pages publish) now and at each
 * comparison date:
 *   WINDOW   the same as-of date, as known when the window opened (what was recorded since)
 *   QUARTER  as of the last quarter-end
 *   YEAR     as of the same quarter-end a year earlier
 * and compared figure by figure. Each move is placed at its level (fund summary,
 * positions, limits...; see brief-hierarchy.ts). A position is kept only when its
 * dollar move is at least DEFAULT_MIN_NAV_BPS of the fund's NAV; the rest are
 * rolled into one line per fund.
 */

export interface FocusTools {
  run(name: string, args: Record<string, unknown>, actor: Actor, need: 'read'): Promise<unknown>;
}

export interface FocusRecord {
  id: string;
  label: string;
  /** The followed record this one sits under (a feeder under its fund), when there is one. */
  parentId?: string | null;
}

export interface LevelFinding {
  area: string;
  tab: string;
  compare: FocusCompare;
  moves: StoryMove[];
}

export interface RecordFindings {
  id: string;
  record: string;
  parentId: string | null;
  surface: string;
  /** The fund's NAV (or par, for a CLO), from its own tabs. */
  basis: number | null;
  levels: Partial<Record<BriefLevel, LevelFinding[]>>;
  /** Position moves too small for the fund, by comparison. */
  rolledUp: Partial<Record<FocusCompare, RolledUp>>;
  /** Issuer names the fund holds, with the amount, from its exposure and positions. */
  issuers: Map<string, number>;
}

export interface FocusPass {
  records: RecordFindings[];
  /** Pinned areas with nothing material on any record, so the analyst still says where they stand. */
  quietPinned: string[];
  /** Records whose surface could not be read, and why. */
  unread: Array<{ record: string; note: string }>;
  dates: { window: string; quarterEnd: string; yearEarlier: string };
  minNavBps: number;
}

interface SurfaceResult {
  found?: boolean;
  surface?: string;
  note?: string;
  available?: Array<{ key: string; label: string }>;
  tabs?: Record<string, { label?: string; data?: unknown }>;
}

const CONCURRENCY = 3;

async function inTurns<T>(jobs: Array<() => Promise<T>>, size = CONCURRENCY): Promise<T[]> {
  const out: T[] = [];
  for (let index = 0; index < jobs.length; index += size) out.push(...(await Promise.all(jobs.slice(index, index + size).map((job) => job()))));
  return out;
}

export async function focusPass(
  tools: FocusTools,
  actor: Actor,
  records: FocusRecord[],
  choices: FocusChoice[],
  since: Date,
  now: Date,
  minNavBps = DEFAULT_MIN_NAV_BPS,
): Promise<FocusPass> {
  const { quarterEnd, yearEarlier } = comparisonDates(now);
  const pass: FocusPass = { records: [], quietPinned: [], unread: [], dates: { window: since.toISOString(), quarterEnd, yearEarlier }, minNavBps };
  const areas = choices.filter((choice) => choice.enabled && choice.area.surfaceTabs.length > 0);
  const creditOn = choices.some((choice) => choice.enabled && choice.area.passes.includes('BORROWER_FINANCIALS'));
  if ((areas.length === 0 && !creditOn) || records.length === 0) {
    pass.quietPinned = choices.filter((choice) => choice.enabled && choice.pinned).map((choice) => choice.area.name);
    return pass;
  }
  const read = (entityId: string, tabs: string[], dates: Record<string, string>) =>
    tools.run('read_surface', { entityId, tabs, ...dates }, actor, 'read').then(
      (result) => (result || {}) as SurfaceResult,
      (error) => ({ found: false, note: error instanceof Error ? error.message : String(error) }) as SurfaceResult,
    );

  const found = await inTurns(
    records.map((record) => async (): Promise<RecordFindings | null> => {
      // Which tabs this record's surface has.
      const first = await read(record.id, [], {});
      if (first.found === false || !first.available) {
        pass.unread.push({ record: record.label, note: first.note || 'No surface.' });
        return null;
      }
      const available = new Set(first.available.map((tab) => tab.key));
      // The fund's size and what it holds are read with the figures: NAV, exposure.
      const always = ['nav', 'exposure', 'kpis', 'collateral'].filter((key) => available.has(key));
      const wanted = [...new Set([...areas.flatMap((choice) => choice.area.surfaceTabs), ...always].filter((key) => available.has(key)))];
      const compares = new Set(areas.filter((choice) => choice.area.surfaceTabs.some((key) => available.has(key))).flatMap((choice) => choice.area.compare));
      const datesFor: Record<FocusCompare, Record<string, string>> = {
        WINDOW: { knowledgeDate: since.toISOString() },
        QUARTER: { asOfDate: quarterEnd },
        YEAR: { asOfDate: yearEarlier },
      };
      const [current, ...earlier] = await Promise.all([read(record.id, wanted, {}), ...[...compares].map((compare) => read(record.id, wanted, datesFor[compare]))]);
      const byCompare = new Map([...compares].map((compare, index) => [compare, earlier[index]]));
      const tabs = current.tabs || {};
      const findings: RecordFindings = {
        id: record.id,
        record: record.label,
        parentId: record.parentId ?? null,
        surface: current.surface || first.surface || 'surface',
        basis: fundBasis(tabs),
        levels: {},
        rolledUp: {},
        issuers: issuersHeld(tabs),
      };
      for (const choice of areas) {
        for (const tab of choice.area.surfaceTabs.filter((key) => available.has(key))) {
          for (const compare of choice.area.compare) {
            const before = byCompare.get(compare)?.tabs?.[tab]?.data;
            const after = tabs[tab]?.data;
            if (before === undefined || after === undefined || before === null || after === null) continue;
            const raw = materialMoves(before, after, choice, 40);
            const { kept, rolledUp } = judgeRows(raw, before, after, findings.basis, minNavBps);
            if (rolledUp.count > 0) {
              const total = findings.rolledUp[compare] || { count: 0, net: 0 };
              findings.rolledUp[compare] = { count: total.count + rolledUp.count, net: total.net + rolledUp.net };
            }
            for (const move of kept) {
              const level = levelOf(choice.area.code, move);
              const list = (findings.levels[level] ||= []);
              let finding = list.find((item) => item.area === choice.area.name && item.tab === (tabs[tab]?.label || tab) && item.compare === compare);
              if (!finding) {
                finding = { area: choice.area.name, tab: tabs[tab]?.label || tab, compare, moves: [] };
                list.push(finding);
              }
              if (finding.moves.length < 12) finding.moves.push(move);
            }
          }
        }
      }
      return findings;
    }),
  );
  pass.records = found.filter((item): item is RecordFindings => item !== null);
  const moved = new Set(pass.records.flatMap((record) => Object.values(record.levels).flatMap((list) => (list || []).map((finding) => finding.area))));
  pass.quietPinned = choices.filter((choice) => choice.enabled && choice.pinned && !moved.has(choice.area.name)).map((choice) => choice.area.name);
  return pass;
}

const COMPARE_LABEL: Record<FocusCompare, string> = { WINDOW: 'since the window opened', QUARTER: 'against the last quarter-end', YEAR: 'against the same quarter a year earlier' };
const money = (value: number) => {
  const size = Math.abs(value);
  return `${value < 0 ? '-' : ''}$${size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)}m` : `${Math.round(size / 1_000)}k`}`;
};

/** The pass as the analyst reads it: each record, then each level, top down. */
export function focusText(pass: FocusPass): string {
  const lines = [
    `# Your funds, top down (quarter-end ${pass.dates.quarterEnd}, a year earlier ${pass.dates.yearEarlier})`,
    `For each followed record, the figures on its own surface tabs that moved past the reader's thresholds, placed at their level. A position is listed only when its move is at least ${pass.minNavBps} bps of its fund's NAV; smaller moves are rolled up. Paths are the tab's own fields; [..] is a row by its label.`,
  ];
  if (pass.records.length === 0) lines.push('No followed record has a surface that could be read.');
  const ids = new Set(pass.records.map((record) => record.id));
  const ordered = [
    ...pass.records.filter((record) => !record.parentId || !ids.has(record.parentId)),
  ].flatMap((parent) => [parent, ...pass.records.filter((child) => child.parentId === parent.id)]);
  for (const record of ordered) {
    const under = record.parentId && ids.has(record.parentId) ? ` (under ${pass.records.find((item) => item.id === record.parentId)?.record})` : '';
    lines.push('', `## ${record.record}${under}: ${record.surface}${record.basis ? `, NAV or par ${money(record.basis)}` : ''}`);
    let any = false;
    for (const level of LEVEL_ORDER) {
      const list = record.levels[level];
      if (!list || list.length === 0) continue;
      any = true;
      lines.push(`### ${LEVEL_TITLE[level]}`);
      for (const finding of list) {
        lines.push(`${finding.area}, ${finding.tab}, ${COMPARE_LABEL[finding.compare]}:`);
        for (const move of finding.moves) lines.push(`- ${moveLine(move)}`);
      }
    }
    for (const [compare, rolled] of Object.entries(record.rolledUp)) {
      if (rolled && rolled.count > 0) lines.push(`Rolled up ${COMPARE_LABEL[compare as FocusCompare]}: ${rolled.count} smaller position moves, net ${money(rolled.net)}.`);
    }
    if (!any) lines.push('Nothing on its surface moved past the thresholds.');
  }
  if (pass.quietPinned.length > 0) lines.push('', `Pinned with nothing material on any fund: ${pass.quietPinned.join(', ')}. Say so in the fund summaries.`);
  for (const item of pass.unread) lines.push(`- ${item.record}: surface not read (${item.note})`);
  return lines.join('\n');
}
