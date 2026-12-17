import type { ImportMapDetail } from './import-maps';
import type { AbsencePolicy } from './absence';
import type { ColumnState } from './map-compare';
import { targetKey, type ColumnAssignment, type MappingTarget } from './suggest';

/**
 * What each tab of the Import maps page tells, built from the map the page
 * draws. The page publishes these to the assistant (docs/SURFACE_TABS.md) and
 * get_import_map returns the same, so the two never disagree. No React here.
 */

export const IMPORT_MAP_TABS = ['columns', 'values', 'completeness', 'files', 'history'] as const;
export type ImportMapTab = (typeof IMPORT_MAP_TABS)[number];

export const IMPORT_MAP_TAB_INFO: Record<ImportMapTab, { label: string; purpose: string; howToRead?: string }> = {
  columns: {
    label: 'Columns',
    purpose: 'Where each column of this file shape goes: the field it is stored on, how it is cleaned up, and which rows it keeps.',
    howToRead: 'A file uses this map when it has every one of the map\'s core columns. "Not loaded" columns are read and ignored. Changing a column changes every later load of a file of this shape, not the files already loaded. A shared map is read by every client; a client changes its own copy.',
  },
  values: {
    label: 'Values',
    purpose: 'How the values in each list field are read: the map\'s own translations, and the values in the latest file that matched nothing.',
    howToRead: 'A translation turns a value as the file writes it into a list value before it is stored. A value with no translation is matched to the list by its code, label or other spellings; a value that matches none of them is stored as typed.',
  },
  completeness: {
    label: 'Completeness',
    purpose: 'What a file read with this map is complete for, what a record left out of it means, and what the latest loads closed or held.',
    howToRead: '"Complete for each fund in the file" means a record of that type under a fund the file names, holding a value from this map\'s source, that the file leaves out is closed as of the file\'s As Of: its amounts set to zero or its link to the parent ended, as the record type\'s absence rule says. A fund the file does not name is left alone. Closures are known from the load, so a report as known before it is unchanged, and reverting the load takes them back. Held means a check (too many closures, a much shorter file, an older file) kept them for a person; the rows in the file still loaded.',
  },
  files: {
    label: 'Files',
    purpose: 'Which files were loaded with this map, when, with which version of it, and what each load did.',
    howToRead: 'Version is the map version the latest load of the file was read with. "This file only" means the person kept that file\'s column choices off the saved map.',
  },
  history: {
    label: 'History',
    purpose: 'How the map changed: each version, who made it and why, and the columns it changed.',
    howToRead: 'A version with no person was saved by a load on its own, for example when a file added a column. Restoring a version writes it back as a new version; nothing is removed.',
  },
};

export interface TabStory {
  label: string;
  purpose: string;
  howToRead?: string;
  data: Record<string, unknown> | null;
}

type ListCatalog = { listCode: string; values: { code: string; label: string; synonyms?: string[] | null }[] }[];

/** The field a column goes to, in the words the screen uses. */
export function placeLabel(state: Pick<ColumnState, 'key'> | null, targets: MappingTarget[]): string {
  if (!state) return 'Not on the map';
  if (state.key === 'ignore') return 'Not loaded';
  return targets.find((target) => target.key === state.key)?.label || state.key;
}

export function columnLabel(column: ColumnAssignment, targets: MappingTarget[]): string {
  if (column.role === 'ignore') return 'Not loaded';
  return targets.find((target) => target.key === targetKey(column))?.label || targetKey(column);
}

/** The list a column's field is drawn from, if any. */
export function listOf(column: ColumnAssignment, targets: MappingTarget[], lists: ListCatalog) {
  const code = targets.find((target) => target.key === targetKey(column))?.referenceListCode;
  return code ? lists.find((list) => list.listCode === code) || null : null;
}

/** Whether a file value finds a list value with no translation: by code, label or another spelling. */
export function matchesList(value: string, list: ListCatalog[number]): boolean {
  const needle = value.trim().toLowerCase();
  return list.values.some((item) => item.code.toLowerCase() === needle
    || item.label.toLowerCase() === needle
    || (item.synonyms || []).some((word) => word.toLowerCase() === needle));
}

/** A list column's values in the latest file: those with no translation that match nothing come first. */
export function valueRows(map: ImportMapDetail, column: ColumnAssignment, list: ListCatalog[number] | null) {
  const translations = column.transform.values || [];
  const seen = map.latestValues[column.sourceColumn] || [];
  return seen.map((item) => {
    const translated = translations.find((entry) => entry.from === item.value)?.to || null;
    const matched = !translated && list ? matchesList(item.value, list) : false;
    return { value: item.value, count: item.count, translatedTo: translated, matchedList: matched, unmatched: Boolean(list) && !translated && !matched };
  }).sort((left, right) => Number(right.unmatched) - Number(left.unmatched) || right.count - left.count);
}

export function importMapTabs(map: ImportMapDetail | null, targets: MappingTarget[] | null, lists: ListCatalog | null): Record<ImportMapTab, TabStory> {
  const story = (key: ImportMapTab, data: Record<string, unknown> | null): TabStory => ({ ...IMPORT_MAP_TAB_INFO[key], data });
  if (!map || !targets || !lists) {
    return { columns: story('columns', null), values: story('values', null), completeness: story('completeness', null), files: story('files', null), history: story('history', null) };
  }
  const placed = map.columns.filter((column) => column.role !== 'ignore');
  const listColumns = map.columns.filter((column) => column.role !== 'ignore' && listOf(column, targets, lists));
  const loads = map.files;
  return {
    columns: story('columns', {
      map: map.name,
      kind: map.kindLabel,
      source: map.sourceName,
      shared: map.shared,
      version: map.version,
      columns: map.columns.length,
      loaded: placed.length,
      notLoaded: map.columns.length - placed.length,
      coreColumns: map.coreHeaders,
      placement: map.columns.slice(0, 120).map((column) => ({
        column: column.sourceColumn,
        goesTo: columnLabel(column, targets),
        cleanup: column.transform.kind,
        ...(column.filterEquals ? { keepsRowsEqualTo: column.filterEquals } : {}),
        ...(column.transform.values?.length ? { translations: column.transform.values.length } : {}),
      })),
    }),
    values: story('values', {
      listColumns: listColumns.length,
      latestFile: map.latestFile?.fileName || null,
      columns: listColumns.slice(0, 40).map((column) => {
        const list = listOf(column, targets, lists)!;
        const rows = valueRows(map, column, list);
        return {
          column: column.sourceColumn,
          field: columnLabel(column, targets),
          list: list.listCode,
          translations: (column.transform.values || []).map((entry) => ({ from: entry.from, to: list.values.find((item) => item.code === entry.to)?.label || entry.to })),
          unmatchedInLatestFile: rows.filter((row) => row.unmatched).slice(0, 40).map((row) => ({ value: row.value, count: row.count })),
        };
      }),
    }),
    completeness: story('completeness', completenessStory(map)),
    files: story('files', {
      files: loads.length,
      loadedWithAnEarlierVersion: loads.filter((file) => file.mapVersion !== null && file.mapVersion < map.version).length,
      keptOffTheMap: loads.filter((file) => file.mapChoice === 'FILE').length,
      latest: loads.slice(0, 60).map((file) => ({
        file: file.fileName,
        received: file.receivedAt.slice(0, 10),
        asOf: file.asOfDate,
        status: file.status,
        mapVersion: file.mapVersion,
        ...(file.mapChoice === 'FILE' ? { thisFileOnly: true } : {}),
        created: file.created,
        matched: file.matched,
        failed: file.failed,
      })),
    }),
    history: story('history', {
      version: map.version,
      lastChangedBy: map.changedBy,
      lastReason: map.changeReason,
      versions: map.versions.slice(0, 40).map((item) => ({
        version: item.version,
        when: item.changedAt.slice(0, 10),
        by: item.changedBy || 'Saved by a load',
        reason: item.reason,
        changed: item.changes.slice(0, 20).map((change) => ({
          column: change.column,
          before: placeLabel(change.before, targets),
          after: placeLabel(change.after, targets),
          ...(change.before && change.after && change.before.key === change.after.key ? { what: 'cleanup, filter or translations' } : {}),
        })),
      })),
    }),
  };
}

/** What absence does for a record type, in the words the screen uses. */
export function policyWords(policy: AbsencePolicy | null): string {
  if (!policy) return 'No absence rule: a record left out changes nothing.';
  const parts = [
    policy.zeroAttributes.length ? `${policy.zeroAttributes.join(', ')} set to zero` : '',
    policy.endAttributes.length ? `${policy.endAttributes.join(', ')} ended` : '',
    policy.endLinks.length ? `${policy.endLinks.join(', ')} link ended` : '',
    policy.status ? `${policy.status.attributeCode} set to ${policy.status.closedValue}` : '',
  ].filter(Boolean);
  if (parts.length === 0) return 'The absence rule changes nothing.';
  return `${parts.join('; ')}${policy.clientId ? ' (this client\'s rule)' : ' (shared rule)'}.`;
}

export function completenessStory(map: ImportMapDetail): Record<string, unknown> {
  const { scope, limits, recordTypes, loads } = map.completeness;
  return {
    completeFor: scope ? scope.domains.map((item) => `${item.domainCode}, for each ${item.partitionDomain} in the file`) : 'Nothing: a record left out of a file changes nothing.',
    limits: scope ? { holdAboveShareOfAPartition: limits.maxShare, holdAboveRecordsInAPartition: limits.maxCount, holdWhenRowsDropBy: limits.maxRowDrop } : null,
    recordTypes: recordTypes.map((type) => ({
      recordType: type.domainCode,
      canBePartitionedBy: type.parentTypes,
      whenLeftOut: policyWords(type.policy),
    })),
    latestLoads: loads.slice(0, 12).map((load) => ({
      file: load.fileName,
      asOf: load.asOfDate,
      status: load.status,
      leftOut: load.absent,
      closed: load.closed,
      keptOpen: load.kept,
      held: load.held,
      reverted: load.reverted,
      ...(load.guardrails.length ? { heldBecause: load.guardrails } : {}),
    })),
  };
}
