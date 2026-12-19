import { describe, expect, it } from 'vitest';
import { documentsAtDates, documentsTabs, findGroup, groupDocuments, libraryTotals, type LibraryDocument } from './documents-tabs';

const doc = (over: Partial<LibraryDocument> & { id: string }): LibraryDocument => ({
  typeCode: 'NAV_STATEMENT', typeName: 'NAV statement', title: over.id, fileName: `${over.id}.pdf`, status: 'READY',
  documentDate: null, tags: [], pageCount: 10, chunkCount: 20, embeddedCount: 20, createdAt: '2026-12-01T10:00:00Z', entities: [], ...over,
});

const fund = { entityId: 'f1', entityName: 'Halyard Senior Credit Fund II', domainCode: 'FUND', role: 'FUND' };
const borrower = { entityId: 'b1', entityName: 'Cormorant Supply', domainCode: 'ISSUER', role: 'BORROWER' };
const docs = [
  doc({ id: 'q3', title: 'Q3 NAV pack', documentDate: '2026-09-30', entities: [fund] }),
  doc({ id: 'q2', title: 'Q2 NAV pack', documentDate: '2026-06-30', entities: [fund] }),
  doc({ id: 'cert', title: 'Compliance certificate', typeCode: 'COMPLIANCE_CERTIFICATE', typeName: 'Compliance certificate', entities: [borrower, fund], status: 'PROCESSING' }),
  doc({ id: 'loose', title: 'activity.xlsx', typeCode: 'DATA_FILE', typeName: 'Data file', createdAt: '2026-11-24T09:00:00Z', pageCount: null }),
];

describe('documents library', () => {
  it('leaves out what the dates have not reached', () => {
    const at = documentsAtDates(docs, { asOfDate: '2026-07-31', knowledgeDate: '2026-11-30' });
    expect(at.addedAfterKnown.map((d) => d.id)).toEqual(['q3', 'q2', 'cert']);
    expect(at.shown.map((d) => d.id)).toEqual(['loose']);
    const later = documentsAtDates(docs, { asOfDate: '2026-07-31', knowledgeDate: '2026-12-14' });
    expect(later.datedAfterAsOf.map((d) => d.id)).toEqual(['q3']);
  });

  it('groups by type, largest first', () => {
    const groups = groupDocuments(docs, 'type');
    expect(groups[0]).toMatchObject({ label: 'NAV statement', documentIds: ['q3', 'q2'] });
  });

  it('lists a document under every record it is about, and the unlinked apart', () => {
    const groups = groupDocuments(docs, 'record');
    expect(findGroup(groups, 'record:f1')?.documentIds).toEqual(['cert', 'q3', 'q2']);
    expect(findGroup(groups, 'record:b1')?.documentIds).toEqual(['cert']);
    expect(groups.at(-1)).toMatchObject({ key: 'rtype:NONE', documentIds: ['loose'] });
  });

  it('files by the document date, else the day added', () => {
    const groups = groupDocuments(docs, 'date');
    expect(groups[0].label).toBe('2026');
    expect(groups[0].children.map((g) => g.label)).toEqual(['December 2026', 'November 2026', 'September 2026', 'June 2026']);
  });

  it('counts the totals', () => {
    expect(libraryTotals(docs)).toMatchObject({ documents: 4, pages: 30, passages: 80, waiting: 1, types: 3, records: 2 });
  });

  it('publishes every tab, null while loading', () => {
    const loading = documentsTabs({ documents: null, dates: {}, groupBy: 'type' });
    expect(Object.keys(loading)).toEqual(['library', 'ask', 'compare']);
    expect(loading.library.data).toBeNull();
    // Compare loads only once it is opened.
    expect(loading.compare.data).toBeNull();
    const tabs = documentsTabs({ documents: docs, dates: { knowledgeDate: '2026-12-14' }, groupBy: 'record', selected: 'record:f1' });
    const data = tabs.library.data as { showing: string; documents: Array<{ title: string }> };
    expect(data.showing).toBe('Record: Halyard Senior Credit Fund II');
    expect(data.documents.map((d) => d.title)).toEqual(['Compliance certificate', 'Q3 NAV pack', 'Q2 NAV pack']);
  });
});
