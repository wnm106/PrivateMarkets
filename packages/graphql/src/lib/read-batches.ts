/**
 * Reading rows for many ids through PostgREST. Ids go in the request's address
 * and a response stops at 1,000 rows without saying so, so both are batched.
 */

/** Ids per request. Each one goes in the request's address, so a fund of several hundred positions is read in batches. */
export const ID_BATCH = 100;
/** PostgREST returns at most this many rows a request, and says nothing when there are more. */
const PAGE = 1000;

/** Pages asked for together once a batch is known to run past one page. */
const PAGES_AT_ONCE = 4;

/**
 * Every row of a query over many ids: the ids in batches, and each batch read
 * page by page until a short page, so a large fund is never cut off at the cap.
 * A batch whose first page is full reads its further pages four at a time.
 */
export async function readInBatches<T>(
  ids: string[],
  query: (batch: string[], from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const unique = [...new Set(ids)].filter(Boolean);
  const out: T[] = [];
  const page = async (batch: string[], from: number) => {
    const { data, error } = await query(batch, from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    return (data || []) as T[];
  };
  for (let index = 0; index < unique.length; index += ID_BATCH) {
    const batch = unique.slice(index, index + ID_BATCH);
    const first = await page(batch, 0);
    out.push(...first);
    if (first.length < PAGE) continue;
    for (let from = PAGE; ; from += PAGE * PAGES_AT_ONCE) {
      const pages = await Promise.all(Array.from({ length: PAGES_AT_ONCE }, (_, i) => page(batch, from + i * PAGE)));
      // Pages come back in order; everything after the first short page is empty.
      for (const rows of pages) out.push(...rows);
      if (pages.some((rows) => rows.length < PAGE)) break;
    }
  }
  return out;
}
