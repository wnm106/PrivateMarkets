import { describe, expect, it } from 'vitest';
import { readInBatches } from './read-batches';

/** A fake table of `total` rows per id batch, served a page at a time like PostgREST. */
const served = (total: number) => {
  const asked: number[] = [];
  const query = async (_batch: string[], from: number, to: number) => {
    asked.push(from);
    const rows = Array.from({ length: Math.max(0, Math.min(total, to + 1) - from) }, (_, i) => ({ n: from + i }));
    return { data: rows, error: null };
  };
  return { asked, query };
};

describe('readInBatches', () => {
  it('reads a short batch in one page', async () => {
    const t = served(10);
    expect((await readInBatches<{ n: number }>(['a'], t.query)).length).toBe(10);
    expect(t.asked).toEqual([0]);
  });

  it('reads every row of a long batch once, in order', async () => {
    const t = served(6500);
    const rows = await readInBatches<{ n: number }>(['a'], t.query);
    expect(rows.map((r) => r.n)).toEqual(Array.from({ length: 6500 }, (_, i) => i));
  });

  it('stops after an exact multiple of the page size', async () => {
    const t = served(2000);
    expect((await readInBatches<{ n: number }>(['a'], t.query)).length).toBe(2000);
  });
});
