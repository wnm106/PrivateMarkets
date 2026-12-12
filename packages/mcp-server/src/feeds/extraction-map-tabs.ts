import type { ExtractionMapDetail } from './extraction-maps';

/**
 * What each tab of an extraction map on the Import maps page tells, built from
 * the map the page draws. The page publishes these (docs/SURFACE_TABS.md) and
 * get_extraction_map returns the same, so the two never disagree. No React.
 */

export const EXTRACTION_MAP_TABS = ['extraction', 'lines', 'periods', 'files', 'history'] as const;
export type ExtractionMapTab = (typeof EXTRACTION_MAP_TABS)[number];

export const EXTRACTION_MAP_TAB_INFO: Record<ExtractionMapTab, { label: string; purpose: string; howToRead?: string }> = {
  extraction: {
    label: 'Extraction',
    purpose: 'The path each figure takes from the file to the record: the page and box it is printed in, the table, the column (its period and basis), the line, the field, and the borrower\'s statement for that quarter.',
    howToRead: 'Read left to right: file, table, column, line, field, statement. "How" says how the line found its field: its name, a stored alias, another name finance packages use for it, nearly the same words, or the extraction map (a person\'s choice). A calculated field (EBITDA, gross profit) is kept as the borrower reported it beside the platform\'s own calculation, which is the value in use.',
  },
  lines: {
    label: 'Lines',
    purpose: 'Every line the file prints, the field it goes to, how it matched and how sure the reader was, with the lines no field holds first. A person can send a line to another field, leave it out on purpose, or flip its sign.',
    howToRead: 'A line with no field is not loaded and is a question for a person. "Left out" is a person\'s choice that the line is not needed; it is no longer reported. A change applies to every later file of this layout, not to files already loaded.',
  },
  periods: {
    label: 'Periods',
    purpose: 'Each table the file holds (which statement it is, its scale) and each column (the period it covers, actual, budget or forecast, and whether it is loaded, used as a check or skipped).',
    howToRead: 'Only quarter columns and quarter-end balances load. Year to date, last twelve months and full years are checks against the sum of the quarters. A change, a variance or a month is skipped. A column is known by its place in its table, because a heading that is only a year says nothing on its own.',
  },
  files: {
    label: 'Files',
    purpose: 'Which files were read with this map, when, and with which version.',
    howToRead: 'A file read with an earlier version was read before the latest change; its figures stay as they were loaded.',
  },
  history: {
    label: 'History',
    purpose: 'How the map changed: each version, who made it, why, and what it changed.',
    howToRead: 'Version 1 is the reader\'s own reading of the first file. Restoring a version writes it back as a new version; nothing is removed.',
  },
};

export interface TabStory {
  label: string;
  purpose: string;
  howToRead?: string;
  data: Record<string, unknown> | null;
}

const money = (value: number) => (Math.abs(value) >= 1e6 ? `${(value / 1e6).toFixed(2)}m` : Math.abs(value) >= 1e3 ? `${(value / 1e3).toFixed(1)}k` : String(Math.round(value * 1000) / 1000));

/** Every tab's story for one map, the open one or not. A map not yet read publishes null data. */
export function extractionMapTabs(map: ExtractionMapDetail | null): Record<ExtractionMapTab, TabStory> {
  const story = (key: ExtractionMapTab, data: Record<string, unknown> | null): TabStory => ({ ...EXTRACTION_MAP_TAB_INFO[key], data });
  if (!map) return Object.fromEntries(EXTRACTION_MAP_TABS.map((key) => [key, story(key, null)])) as Record<ExtractionMapTab, TabStory>;
  const reading = map.reading;
  const about = { map: map.name, borrower: map.issuer?.name ?? null, kind: map.fileKind, version: map.version, overrides: map.overrides, lastFile: reading?.fileName ?? null };
  const paths = reading?.paths || [];
  const statements = [...new Set(paths.map((path) => `${path.statementEnd} ${path.basis}`))];
  const lines = reading?.lines || [];
  return {
    extraction: story('extraction', reading ? {
      ...about,
      headline: `${paths.length} figures from ${reading.fileName || 'the file'} load onto ${statements.length} statement${statements.length === 1 ? '' : 's'} of ${map.issuer?.name || 'the borrower'}.`,
      statements,
      figures: paths.slice(0, 60).map((path) => ({
        page: path.page,
        table: path.tableTitle,
        column: path.column,
        line: path.line,
        field: path.name,
        how: path.how,
        statement: `${path.statementEnd} ${path.basis.toLowerCase()}`,
        value: money(path.value),
        calculated: path.calculated,
      })),
      more: Math.max(0, paths.length - 60),
    } : null),
    lines: story('lines', reading ? {
      ...about,
      counts: reading.counts,
      noField: lines.filter((line) => !line.code && !line.leftOut).map((line) => ({ line: line.clean, page: line.page })).slice(0, 40),
      leftOut: lines.filter((line) => line.leftOut).map((line) => line.clean).slice(0, 40),
      byMap: lines.filter((line) => line.overridden).map((line) => ({ line: line.clean, field: line.name || 'left out' })),
      renamed: lines.filter((line) => line.how === 'synonym' || line.how === 'similar').map((line) => ({ line: line.clean, field: line.name, how: line.how, confidence: line.confidence })).slice(0, 40),
    } : null),
    periods: story('periods', reading ? {
      ...about,
      tables: reading.tables.map((table) => ({ title: table.title, page: table.page, statement: table.kind, scale: table.scale, lines: table.lines, skipped: table.skipped, byMap: table.overridden })),
      columns: reading.columns.map((column) => ({ table: column.table, column: column.label, end: column.end, measure: column.measure, basis: column.basis, use: column.use, why: column.why, byMap: column.overridden })).slice(0, 80),
    } : null),
    files: story('files', { ...about, files: map.files.slice(0, 40).map((file) => ({ file: file.fileName, received: file.receivedAt, version: file.version, status: file.status })), count: map.files.length }),
    history: story('history', { ...about, versions: map.versions.slice(0, 20).map((version) => ({ version: version.version, when: version.changedAt, who: version.changedBy, why: version.reason, changes: version.changes })) }),
  };
}
