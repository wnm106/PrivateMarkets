import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  VIEW_PAGE_SIZE_ALL,
  VIEW_PAGE_SIZE_DEFAULT,
  VIEW_PAGE_SIZE_OPTIONS,
  VIEW_PAGE_SIZE_STORAGE_KEY,
  normalizePageSize,
  pageRange,
  pageSizeLabel,
  pageSlice,
  readStoredPageSize,
  storePageSize,
  type PageSizeStorage,
} from './view-pagination';

function memoryStorage(initial: Record<string, string> = {}): PageSizeStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = value; },
  };
}

describe('view pagination', () => {
  it('starts at 100 rows a page and offers a range of sizes, including all loaded rows', () => {
    assert.equal(VIEW_PAGE_SIZE_DEFAULT, 100);
    assert.ok(VIEW_PAGE_SIZE_OPTIONS.includes(100));
    assert.ok(VIEW_PAGE_SIZE_OPTIONS.includes(500));
    assert.equal(VIEW_PAGE_SIZE_OPTIONS[VIEW_PAGE_SIZE_OPTIONS.length - 1], VIEW_PAGE_SIZE_ALL);
    assert.equal(pageSizeLabel(10000), 'All');
    assert.equal(pageSizeLabel(100), '100');
  });

  it('keeps only an offered page size and otherwise falls back to 100', () => {
    assert.equal(normalizePageSize(250), 250);
    assert.equal(normalizePageSize('50'), 50);
    assert.equal(normalizePageSize(75), 100);
    assert.equal(normalizePageSize(null), 100);
    assert.equal(normalizePageSize('nonsense'), 100);
  });

  it('remembers the chosen size in the browser and survives storage errors', () => {
    const storage = memoryStorage();
    assert.equal(readStoredPageSize(storage), 100);
    storePageSize(250, storage);
    assert.equal(storage.data[VIEW_PAGE_SIZE_STORAGE_KEY], '250');
    assert.equal(readStoredPageSize(storage), 250);
    assert.equal(readStoredPageSize(memoryStorage({ [VIEW_PAGE_SIZE_STORAGE_KEY]: '9999' })), 100);
    const broken: PageSizeStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    assert.equal(readStoredPageSize(broken), 100);
    assert.equal(storePageSize(250, broken), 250);
    assert.equal(readStoredPageSize(null), 100);
  });

  it('works out the row range of a page and clamps to the rows that exist', () => {
    assert.deepEqual(pageRange(1, 100, 1072), { start: 1, end: 100, pages: 11 });
    assert.deepEqual(pageRange(2, 100, 1072), { start: 101, end: 200, pages: 11 });
    assert.deepEqual(pageRange(11, 100, 1072), { start: 1001, end: 1072, pages: 11 });
    assert.deepEqual(pageRange(99, 100, 1072), { start: 1001, end: 1072, pages: 11 });
    assert.deepEqual(pageRange(1, 100, 0), { start: 0, end: 0, pages: 1 });
    assert.deepEqual(pageRange(1, 100, 40), { start: 1, end: 40, pages: 1 });
  });

  it('slices a page of records without counting group rows', () => {
    const records = Array.from({ length: 100 }, (_, index) => index + 1);
    assert.deepEqual(pageSlice(records, 1, 25), records.slice(0, 25));
    assert.deepEqual(pageSlice(records, 2, 25), records.slice(25, 50));
    assert.deepEqual(pageSlice(records, 9, 25), records.slice(75, 100));
    assert.deepEqual(pageSlice(records, 99, 25), records.slice(75, 100));
    assert.deepEqual(pageSlice(records, 1, 100), records);
    assert.deepEqual(pageSlice([], 1, 25), []);
  });
});
