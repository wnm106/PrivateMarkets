/**
 * What the Documents page (/documents) tells the assistant about each of its tabs, open or
 * not (docs/SURFACE_TABS.md): Library (the stored documents, grouped by type, record, date or
 * name) and Ask (the questions asked across them and the passages each answer rests on).
 *
 * One builder for both readers. The page draws its tree, table and ribbon from the functions
 * here and publishes documentsTabs as the screen data; read_surface builds the same tabs on
 * the server from the same query. No React here.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { COMPARE_TAB_INFO, compareStory, readCompareTab } from './document-analysis-tabs';
import type { ComparisonMatrix } from './document-analysis';
import type { SurfaceTab } from './fund-surface-tabs';
import type { RunQuery } from './run-as-caller';

export type DocumentsTabKey = 'library' | 'ask' | 'compare';
export type DocumentsGroupBy = 'type' | 'record' | 'date' | 'name';

export const DOCUMENTS_TAB_INFO: Record<DocumentsTabKey, Omit<SurfaceTab, 'data'>> = {
  library: {
    label: 'Library',
    purpose: 'Which documents are stored, grouped by document type, by the record they are about, by date or by name, and where each stands in being read.',
    howToRead: 'A document is counted once in the totals; under Record it is listed under every record it is linked to, so group counts there can add up to more than the total. Date is the document\'s own date (the date written on it), or the day it was added when it has none. Documents added after the Known date, or dated after the As Of date, are left out and counted under leftOut. Passages are the pieces of text search reads; Waiting means the file has not been read yet.',
  },
  ask: {
    label: 'Ask',
    purpose: 'Questions asked across the documents, each with a short answer and the numbered passages it rests on, quoted in the document\'s own words with the page they are on.',
    howToRead: 'The answer is a model\'s summary; the sources are the document\'s own words and are what to quote. Scope names the documents the question was asked across. Nothing here until a question is asked on the page.',
  },
  compare: COMPARE_TAB_INFO,
};

export const DOCUMENTS_GROUP_LABEL: Record<DocumentsGroupBy, string> = { type: 'Type', record: 'Record', date: 'Date', name: 'Name' };

/** The fields the Library reads. The page's query asks for more (DOCUMENT_FIELDS); this is what both readers share. */
export const DOCUMENTS_LIBRARY_QUERY = `
  query DocumentsLibrary {
    documents(first: 500) {
      id typeCode typeName title fileName status stage message documentDate tags pageCount chunkCount embeddedCount createdAt
      entities { entityId entityName entityCode domainCode role }
    }
  }
`;

export interface LibraryEntity {
  entityId: string;
  entityName: string;
  entityCode?: string | null;
  domainCode?: string | null;
  role: string;
}

export interface LibraryDocument {
  id: string;
  typeCode: string;
  typeName: string;
  title: string;
  fileName: string;
  status: string;
  documentDate: string | null;
  tags: string[];
  pageCount: number | null;
  chunkCount: number;
  embeddedCount: number;
  createdAt: string;
  entities: LibraryEntity[];
}

export interface LibraryDates {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

export interface LibraryShown<T extends LibraryDocument> {
  shown: T[];
  /** Added after the Known date: not known yet at that date. */
  addedAfterKnown: T[];
  /** Dated after the As Of date. */
  datedAfterAsOf: T[];
}

/** The day a document was added, as a UTC day (the Known date is a UTC day too). */
export function addedDay(document: Pick<LibraryDocument, 'createdAt'>): string {
  return String(document.createdAt || '').slice(0, 10);
}

/** The date a document is filed under: its own date, else the day it was added. */
export function filedDate(document: Pick<LibraryDocument, 'documentDate' | 'createdAt'>): { date: string; own: boolean } {
  return document.documentDate ? { date: document.documentDate.slice(0, 10), own: true } : { date: addedDay(document), own: false };
}

/** The documents the user's dates let in. A Known day on or after today is now, so nothing added is left out. */
export function documentsAtDates<T extends LibraryDocument>(documents: readonly T[], dates: LibraryDates): LibraryShown<T> {
  const known = dates.knowledgeDate ? dates.knowledgeDate.slice(0, 10) : null;
  const asOf = dates.asOfDate ? dates.asOfDate.slice(0, 10) : null;
  const out: LibraryShown<T> = { shown: [], addedAfterKnown: [], datedAfterAsOf: [] };
  for (const document of documents) {
    if (known && addedDay(document) > known) out.addedAfterKnown.push(document);
    else if (asOf && document.documentDate && document.documentDate.slice(0, 10) > asOf) out.datedAfterAsOf.push(document);
    else out.shown.push(document);
  }
  return out;
}

/** "FUND_INTEREST" as "Fund interest". */
export function codeWords(code: string | null | undefined): string {
  if (!code) return '';
  const words = code.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A node of the Library tree: a group with documents, and maybe groups under it. */
export interface LibraryGroup {
  /** Stable within a grouping: `type:CREDIT_AGREEMENT`, `record:<id>`, `date:2026-11`. */
  key: string;
  label: string;
  /** A short line under the label: the record's type, the year. */
  sub?: string;
  /** Every document under this group and the groups under it, newest first. */
  documentIds: string[];
  children: LibraryGroup[];
}

function newestFirst<T extends LibraryDocument>(a: T, b: T): number {
  const left = filedDate(a).date;
  const right = filedDate(b).date;
  return left === right ? a.title.localeCompare(b.title) : left < right ? 1 : -1;
}

/** The Library tree for one grouping. Documents in a group are newest first; Name is one level, A to Z. */
export function groupDocuments<T extends LibraryDocument>(documents: readonly T[], by: DocumentsGroupBy): LibraryGroup[] {
  const sorted = [...documents].sort(newestFirst);
  if (by === 'name') {
    return [...documents]
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
      .map((document) => ({ key: `doc:${document.id}`, label: document.title, documentIds: [document.id], children: [] }));
  }
  if (by === 'type') {
    const groups = new Map<string, LibraryGroup>();
    for (const document of sorted) {
      const key = `type:${document.typeCode}`;
      if (!groups.has(key)) groups.set(key, { key, label: document.typeName, documentIds: [], children: [] });
      groups.get(key)!.documentIds.push(document.id);
    }
    return [...groups.values()].sort((a, b) => b.documentIds.length - a.documentIds.length || a.label.localeCompare(b.label));
  }
  if (by === 'record') {
    // Record type, then record. A document about two records is under both.
    const types = new Map<string, { group: LibraryGroup; records: Map<string, LibraryGroup> }>();
    const loose: string[] = [];
    for (const document of sorted) {
      const seen = new Set<string>();
      for (const entity of document.entities) {
        if (seen.has(entity.entityId)) continue;
        seen.add(entity.entityId);
        const typeKey = `rtype:${entity.domainCode || 'OTHER'}`;
        if (!types.has(typeKey)) types.set(typeKey, { group: { key: typeKey, label: codeWords(entity.domainCode) || 'Other records', documentIds: [], children: [] }, records: new Map() });
        const branch = types.get(typeKey)!;
        if (!branch.group.documentIds.includes(document.id)) branch.group.documentIds.push(document.id);
        const recordKey = `record:${entity.entityId}`;
        if (!branch.records.has(recordKey)) branch.records.set(recordKey, { key: recordKey, label: entity.entityName, documentIds: [], children: [] });
        branch.records.get(recordKey)!.documentIds.push(document.id);
      }
      if (seen.size === 0) loose.push(document.id);
    }
    const out = [...types.values()]
      .map(({ group, records }) => ({ ...group, children: [...records.values()].sort((a, b) => a.label.localeCompare(b.label)) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    if (loose.length > 0) out.push({ key: 'rtype:NONE', label: 'Not linked to a record', documentIds: loose, children: [] });
    return out;
  }
  // Date: year, then month, newest first.
  const years = new Map<string, { group: LibraryGroup; months: Map<string, LibraryGroup> }>();
  for (const document of sorted) {
    const { date } = filedDate(document);
    const year = date.slice(0, 4) || 'No date';
    const month = date.slice(0, 7);
    const yearKey = `year:${year}`;
    if (!years.has(yearKey)) years.set(yearKey, { group: { key: yearKey, label: year, documentIds: [], children: [] }, months: new Map() });
    const branch = years.get(yearKey)!;
    branch.group.documentIds.push(document.id);
    const monthKey = `month:${month}`;
    if (!branch.months.has(monthKey)) {
      const index = Number(month.slice(5, 7)) - 1;
      branch.months.set(monthKey, { key: monthKey, label: MONTHS[index] ? `${MONTHS[index]} ${year}` : month, documentIds: [], children: [] });
    }
    branch.months.get(monthKey)!.documentIds.push(document.id);
  }
  return [...years.values()]
    .map(({ group, months }) => ({ ...group, children: [...months.values()] }))
    .sort((a, b) => (a.label < b.label ? 1 : -1));
}

/** The group with this key, anywhere in the tree. */
export function findGroup(groups: readonly LibraryGroup[], key: string): LibraryGroup | null {
  for (const group of groups) {
    if (group.key === key) return group;
    const inner = findGroup(group.children, key);
    if (inner) return inner;
  }
  return null;
}

export interface LibraryTotals {
  documents: number;
  pages: number;
  passages: number;
  /** Not read yet, or being read. */
  waiting: number;
  failed: number;
  types: number;
  records: number;
}

export function libraryTotals(documents: readonly LibraryDocument[]): LibraryTotals {
  const records = new Set<string>();
  const types = new Set<string>();
  let pages = 0;
  let passages = 0;
  let waiting = 0;
  let failed = 0;
  for (const document of documents) {
    pages += document.pageCount || 0;
    passages += document.chunkCount || 0;
    if (document.status === 'RECEIVED' || document.status === 'PROCESSING') waiting += 1;
    if (document.status === 'FAILED') failed += 1;
    types.add(document.typeCode);
    for (const entity of document.entities) records.add(entity.entityId);
  }
  return { documents: documents.length, pages, passages, waiting, failed, types: types.size, records: records.size };
}

export const STATUS_WORDS: Record<string, string> = {
  RECEIVED: 'Waiting to be read',
  PROCESSING: 'Being read',
  READY: 'Ready',
  FAILED: 'Could not be read',
};

/** One document as the assistant reads a row of the Library table. */
function documentLine(document: LibraryDocument) {
  const filed = filedDate(document);
  return {
    title: document.title,
    type: document.typeName,
    date: filed.date,
    dateIs: filed.own ? 'document date' : 'added',
    records: document.entities.map((entity) => `${entity.entityName} (${codeWords(entity.role).toLowerCase()})`),
    status: STATUS_WORDS[document.status] || document.status,
    pages: document.pageCount,
    passages: document.chunkCount,
  };
}

export interface AskSource {
  n: number;
  documentTitle: string;
  section: string;
  page: number | null;
  quote: string;
}

export interface AskTurn {
  question: string;
  scope: string;
  summary: string | null;
  note: string | null;
  sources: AskSource[];
}

export interface DocumentsTabsInput {
  /** Null while the documents load. */
  documents: LibraryDocument[] | null;
  dates: LibraryDates;
  groupBy: DocumentsGroupBy;
  /** The tree item open: a group key, `doc:<id>`, or null for every document. */
  selected?: string | null;
  /** The questions asked on the page, oldest first. Off the page there are none. */
  asked?: AskTurn[];
  /** The Compare tab's comparison. Undefined until the tab is opened and has loaded. */
  compared?: { matrix: ComparisonMatrix | null; problems: string[]; leftOut: string[] } | null;
}

const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/** Every tab of the Documents page. */
export function documentsTabs(input: DocumentsTabsInput): Record<DocumentsTabKey, SurfaceTab> {
  const { documents, dates, groupBy, selected = null, asked = [], compared } = input;
  let library: SurfaceTab['data'] = null;
  if (documents) {
    const { shown, addedAfterKnown, datedAfterAsOf } = documentsAtDates(documents, dates);
    const totals = libraryTotals(shown);
    const groups = groupDocuments(shown, groupBy);
    const byId = new Map(shown.map((document) => [document.id, document]));
    const pick = selected?.startsWith('doc:') ? byId.get(selected.slice(4)) || null : null;
    const group = selected && !pick ? findGroup(groups, selected) : null;
    const listed = pick ? [pick] : (group ? group.documentIds : shown.map((document) => document.id)).map((id) => byId.get(id)!).filter(Boolean);
    library = {
      asOfDate: dates.asOfDate ?? null,
      knowledgeDate: dates.knowledgeDate ?? null,
      totals,
      leftOut: {
        addedAfterKnown: addedAfterKnown.length,
        datedAfterAsOf: datedAfterAsOf.length,
        titles: [...addedAfterKnown, ...datedAfterAsOf].slice(0, 20).map((document) => document.title),
      },
      groupedBy: DOCUMENTS_GROUP_LABEL[groupBy],
      groups: groupBy === 'name' ? [] : groups.slice(0, 40).map((row) => ({
        group: row.label,
        documents: row.documentIds.length,
        ...(row.children.length > 0 ? { under: row.children.slice(0, 20).map((child) => ({ group: child.label, documents: child.documentIds.length })) } : {}),
      })),
      showing: pick ? `The document ${pick.title}` : group ? `${DOCUMENTS_GROUP_LABEL[groupBy]}: ${group.label}` : 'Every document',
      documents: [...listed].sort(newestFirst).slice(0, 80).map(documentLine),
    };
  }
  return {
    library: { ...DOCUMENTS_TAB_INFO.library, data: library },
    ask: {
      ...DOCUMENTS_TAB_INFO.ask,
      data: asked.length === 0
        ? { questions: [], note: 'No question has been asked on the page yet.' }
        : {
          questions: asked.slice(-6).map((turn) => ({
            question: turn.question,
            scope: turn.scope,
            answer: turn.summary,
            note: turn.note,
            sources: turn.sources.slice(0, 8).map((source) => ({ ...source, quote: clip(source.quote, 600) })),
          })),
        },
    },
    compare: { ...COMPARE_TAB_INFO, data: compared === undefined ? null : compareStory(compared) },
  };
}

/**
 * read_surface: the Documents page as it opens with a record chosen under Record. Compare, when asked
 * for by name, sets every analyzed agreement linked to the record side by side.
 */
export async function readDocumentsTabs(
  run: RunQuery, entityId: string, dates: LibraryDates, options: { supabase?: SupabaseClient; requested?: ReadonlySet<string> | null } = {},
): Promise<Record<string, SurfaceTab>> {
  const result = await run<{ documents: LibraryDocument[] }>(DOCUMENTS_LIBRARY_QUERY, {});
  if (result.error) throw new Error(result.error.message);
  const tabs = documentsTabs({ documents: result.data?.documents ?? [], dates, groupBy: 'record', selected: `record:${entityId}` });
  if (options.supabase && options.requested?.has('compare')) tabs.compare = await readCompareTab(options.supabase, run, entityId, dates);
  return tabs;
}

/** Whether a record has a document linked to it. */
export async function coversDocuments(run: RunQuery, entityId: string): Promise<boolean> {
  const result = await run<{ documents: Array<{ id: string }> }>('query($entityId: ID) { documents(entityId: $entityId, first: 1) { id } }', { entityId });
  return (result.data?.documents?.length ?? 0) > 0;
}
