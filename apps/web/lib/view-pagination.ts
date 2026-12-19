/**
 * Paging controls shared by the saved view grids. A page holds 100 rows unless
 * the person picks another size; the choice is kept in this browser.
 */

export const VIEW_PAGE_SIZE_DEFAULT = 100;
/** The last choice is every loaded row, up to the grid's 10,000 row limit. */
export const VIEW_PAGE_SIZE_ALL = 10000;
export const VIEW_PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000, VIEW_PAGE_SIZE_ALL] as const;
export const VIEW_PAGE_SIZE_STORAGE_KEY = 'tapestrai.entityViews.pageSize.v2';

export interface PageSizeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** A stored or chosen size, falling back to 100 when it is not one of the offered sizes. */
export function normalizePageSize(value: unknown): number {
  const size = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return (VIEW_PAGE_SIZE_OPTIONS as readonly number[]).includes(size) ? size : VIEW_PAGE_SIZE_DEFAULT;
}

export function pageSizeLabel(size: number): string {
  if (size >= VIEW_PAGE_SIZE_ALL) return 'All';
  return size.toLocaleString('en-US');
}

export function readStoredPageSize(storage: PageSizeStorage | null | undefined): number {
  if (!storage) return VIEW_PAGE_SIZE_DEFAULT;
  try {
    return normalizePageSize(storage.getItem(VIEW_PAGE_SIZE_STORAGE_KEY));
  } catch {
    return VIEW_PAGE_SIZE_DEFAULT;
  }
}

export function storePageSize(size: number, storage: PageSizeStorage | null | undefined): number {
  const normalized = normalizePageSize(size);
  try {
    storage?.setItem(VIEW_PAGE_SIZE_STORAGE_KEY, String(normalized));
  } catch {
    // A browser with storage turned off still pages; only the remembered choice is lost.
  }
  return normalized;
}

/** The 1-based page of rows shown now, clamped to the rows that exist. */
export function pageRange(page: number, pageSize: number, total: number): { start: number; end: number; pages: number } {
  const size = Math.max(1, Math.floor(pageSize) || VIEW_PAGE_SIZE_DEFAULT);
  const rows = Math.max(0, Math.floor(total) || 0);
  const pages = Math.max(1, Math.ceil(rows / size));
  const current = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  if (!rows) return { start: 0, end: 0, pages };
  const start = (current - 1) * size + 1;
  return { start, end: Math.min(rows, current * size), pages };
}

/** One page of records, counting only records and not row group headers. */
export function pageSlice<T>(rows: ReadonlyArray<T>, page: number, pageSize: number): T[] {
  if (!rows.length) return [];
  const size = Math.max(1, Math.floor(pageSize) || VIEW_PAGE_SIZE_DEFAULT);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  return rows.slice((current - 1) * size, current * size);
}
