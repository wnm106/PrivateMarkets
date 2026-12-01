import { describe, expect, it } from 'vitest';
import { applyCellEdits, batchesMissing, planDrift, resultDigest } from './load-batch-store';
import type { SupabaseClient } from '@supabase/supabase-js';
import { QUALITY_PAUSES_MS, batchQuality, clearStagedRows, dedupeRecords, mergeQuality, promoteBlockers, unchangedRecordCount, valuesToStage, type BatchQuality, type QualityFailure } from './load-batches';
import type { FeedLoadResult } from './types';

function result(overrides: Partial<FeedLoadResult> = {}): FeedLoadResult {
  return {
    mapCode: 'M',
    sourceCode: 'S',
    asOfDate: '2026-09-30',
    fileName: 'f.csv',
    rowCount: 3,
    loadWaves: [['ISSUER']],
    domains: [{ domainCode: 'ISSUER', distinctEntities: 3, created: 1, matched: 2, failed: 0, errors: [] }],
    relationships: { created: 0, matched: 0, failed: 0 },
    attributes: { created: 5, updated: 1, unchanged: 4 },
    normalizations: [],
    warnings: [],
    errors: [],
    resolutions: [],
    ...overrides,
  };
}

function quality(blocking: number): BatchQuality {
  return {
    batchId: 'b',
    asOf: '2026-09-30',
    recordCount: 3,
    ruleCount: 2,
    summary: { newFailures: blocking, existingFailures: 0, cleared: 0, missingRequired: 0, blocking, outranked: 0 },
    failures: [],
    cleared: [],
    missing: [],
    outranked: [],
  };
}

describe('applyCellEdits', () => {
  const rows = [{ Name: 'Acme', Revenue: '1O0' }, { Name: 'Beta', Revenue: '200' }];

  it('lays a correction over one cell and leaves the stored rows alone', () => {
    const edited = applyCellEdits(rows, [{ row: 0, column: 'Revenue', value: '100' }]);
    expect(edited[0].Revenue).toBe('100');
    expect(edited[1]).toBe(rows[1]);
    expect(rows[0].Revenue).toBe('1O0');
  });

  it('returns the same rows when there is nothing to correct', () => {
    expect(applyCellEdits(rows, [])).toBe(rows);
    expect(applyCellEdits(rows, undefined)).toBe(rows);
  });

  it('ignores a correction for a row the file does not have', () => {
    expect(applyCellEdits(rows, [{ row: 9, column: 'Revenue', value: '1' }])).toEqual(rows);
  });
});

describe('planDrift', () => {
  it('is empty when the promote wrote what was staged', () => {
    expect(planDrift(resultDigest(result()), resultDigest(result()))).toEqual([]);
  });

  it('names each count that changed between staging and promoting', () => {
    const written = result({
      domains: [{ domainCode: 'ISSUER', distinctEntities: 3, created: 0, matched: 3, failed: 0, errors: [] }],
      attributes: { created: 4, updated: 1, unchanged: 5 },
    });
    expect(planDrift(resultDigest(result()), resultDigest(written))).toEqual([
      'ISSUER records created: 1 staged, 0 written',
      'ISSUER records matched: 2 staged, 3 written',
      'Values added: 5 staged, 4 written',
    ]);
  });

  it('says nothing when either side is missing', () => {
    expect(planDrift(null, resultDigest(result()))).toEqual([]);
    expect(planDrift(resultDigest(result()), null)).toEqual([]);
  });
});

describe('promoteBlockers', () => {
  it('lets a staged batch with no critical failure through', () => {
    expect(promoteBlockers('STAGED', quality(0))).toEqual([]);
  });

  it('holds a batch that brings a critical failure', () => {
    expect(promoteBlockers('STAGED', quality(2))[0]).toMatch(/2 critical checks fail/);
  });

  it('lets it through when a person gives a reason', () => {
    expect(promoteBlockers('STAGED', quality(2), 'Confirmed with the administrator')).toEqual([]);
    expect(promoteBlockers('STAGED', quality(2), '   ')).toHaveLength(1);
  });

  it('refuses a batch that is not staged, whatever the reason', () => {
    expect(promoteBlockers('PROMOTED', quality(0), 'again')[0]).toMatch(/Only a staged batch/);
  });
});

describe('dedupeRecords', () => {
  it('keeps the first mention of a record', () => {
    const kept = dedupeRecords([
      { domainCode: 'ISSUER', fileCode: 'A', name: 'Acme', action: 'MATCH', entityId: 'e1', templateId: null },
      { domainCode: 'ISSUER', fileCode: 'A', name: 'Acme Inc', action: 'CREATE', entityId: null, templateId: null },
      { domainCode: 'FUND', fileCode: 'A', name: 'Fund A', action: 'CREATE', entityId: null, templateId: null },
    ]);
    expect(kept.map((item) => `${item.domainCode}:${item.action}`)).toEqual(['ISSUER:MATCH', 'FUND:CREATE']);
  });
});

describe('batchesMissing', () => {
  it('recognises a database without the batch tables', () => {
    expect(batchesMissing({ code: '42P01', message: 'relation does not exist' })).toBe(true);
    expect(batchesMissing({ code: 'PGRST205', message: 'Could not find the table' })).toBe(true);
    expect(batchesMissing({ message: 'Could not find the function public.load_batch_quality' })).toBe(true);
  });

  it('does not mistake another failure for it', () => {
    expect(batchesMissing({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(batchesMissing(null)).toBe(false);
  });
});

function failure(entityName: string, state: 'NEW' | 'EXISTING', severity: string): QualityFailure {
  return {
    recordId: `r-${entityName}`, entityId: null, domainCode: 'ISSUER', fileCode: entityName, entityName, recordAction: 'CREATE',
    ruleCode: 'R1', ruleName: 'Rule', severity, attributeCode: null, attributeName: null, message: null, actualValue: null,
    state, valueId: null, editable: false, stagedValue: null,
  };
}

function part(records: number, last: string | null, failures: QualityFailure[], unchanged = 0) {
  const blocking = failures.filter((item) => item.state === 'NEW' && item.severity === 'CRITICAL').length;
  return {
    ...quality(0),
    recordCount: records,
    unchangedRecords: unchanged,
    lastRecordId: last,
    summary: { newFailures: failures.filter((item) => item.state === 'NEW').length, existingFailures: failures.filter((item) => item.state === 'EXISTING').length, cleared: 0, missingRequired: 1, blocking, outranked: 0 },
    failures,
  };
}

describe('mergeQuality', () => {
  it('adds up the chunks, so a critical failure in any chunk still blocks promote', () => {
    const merged = mergeQuality([
      part(250, 'r-250', [failure('Beta', 'EXISTING', 'LOW')], 4000),
      part(80, 'r-330', [failure('Alpha', 'NEW', 'CRITICAL'), failure('Gamma', 'NEW', 'LOW')]),
    ]);
    expect(merged).toMatchObject({ recordCount: 330, unchangedRecords: 4000, ruleCount: 2 });
    expect(merged.summary).toMatchObject({ newFailures: 2, existingFailures: 1, blocking: 1, missingRequired: 2 });
    expect(promoteBlockers('STAGED', merged)).toHaveLength(1);
    // New failures first, the critical one ahead, as one call orders them.
    expect(merged.failures.map((item) => item.entityName)).toEqual(['Alpha', 'Gamma', 'Beta']);
  });

  it('keeps the lists to the length one call gives', () => {
    const many = Array.from({ length: 400 }, (_, n) => failure(`E${String(n).padStart(3, '0')}`, 'NEW', 'LOW'));
    const merged = mergeQuality([part(250, 'a', many), part(250, 'b', many), part(10, 'c', [])]);
    expect(merged.summary.newFailures).toBe(800);
    expect(merged.failures).toHaveLength(500);
  });
});

describe('batchQuality', () => {
  it('checks a chunk at a time, each starting after the last record of the one before', async () => {
    const calls: Record<string, unknown>[] = [];
    const answers = [part(200, 'r-250', []), part(200, 'r-500', []), part(12, 'r-512', [])];
    const client = {
      supabaseUrl: 'http://127.0.0.1:54321',
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, ...args });
        return { data: answers[calls.length - 1], error: null };
      },
    } as unknown as SupabaseClient;

    const checked = await batchQuality('b', 'c', client);

    expect(calls.map((call) => [call.fn, call.p_after, call.p_limit])).toEqual([
      ['load_batch_quality', null, 200],
      ['load_batch_quality', 'r-250', 200],
      ['load_batch_quality', 'r-500', 200],
    ]);
    expect(checked.recordCount).toBe(412);
  });

  it('asks the check not to count unchanged records when staging already counted them', async () => {
    const calls: Record<string, unknown>[] = [];
    const client = {
      supabaseUrl: 'http://127.0.0.1:54321',
      rpc: async (fn: string, args: Record<string, unknown>) => { calls.push(args); return { data: part(3, 'r-3', []), error: null }; },
    } as unknown as SupabaseClient;
    const told = await batchQuality('b', 'c', client, { unchangedRecords: 4717 });
    const counted = await batchQuality('b', 'c', client);
    expect(calls.map((call) => call.p_count_unchanged)).toEqual([false, true]);
    expect(told.unchangedRecords).toBe(4717);
    expect(counted.unchangedRecords).toBe(0);
  });

  it('tries a chunk cut off by the statement limit again with half as many records', async () => {
    const calls: Record<string, unknown>[] = [];
    const client = {
      supabaseUrl: 'http://127.0.0.1:54321',
      rpc: async (fn: string, args: Record<string, any>) => {
        calls.push({ fn, ...args });
        if (args.p_limit > 50) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        return { data: part(args.p_after ? 10 : 50, args.p_after ? 'r-60' : 'r-50', []), error: null };
      },
    } as unknown as SupabaseClient;

    const checked = await batchQuality('b', 'c', client);

    expect(calls.map((call) => [call.p_after, call.p_limit])).toEqual([[null, 200], [null, 100], [null, 50], ['r-50', 50]]);
    expect(checked.recordCount).toBe(60);
  });

  it('waits and tries the smallest chunk again while the database is busy, then carries on', async () => {
    let busy = 7;
    const waited: number[] = [];
    const client = {
      supabaseUrl: 'http://127.0.0.1:54321',
      rpc: async (fn: string, args: Record<string, any>) => (busy-- > 0
        ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
        : { data: part(10, 'r-10', []), error: null }),
    } as unknown as SupabaseClient;
    const checked = await batchQuality('b', 'c', client, {}, async (ms) => { waited.push(ms); });
    // 200, 100 and 50 are cut off; 25 is cut off four times, each followed by a pause; then it answers.
    expect(waited).toEqual(QUALITY_PAUSES_MS.slice(0, 4));
    expect(checked.recordCount).toBe(10);
  });

  it('gives up when the smallest chunk is still cut off after every pause', async () => {
    const waited: number[] = [];
    const client = {
      supabaseUrl: 'http://127.0.0.1:54321',
      rpc: async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }),
    } as unknown as SupabaseClient;
    await expect(batchQuality('b', 'c', client, {}, async (ms) => { waited.push(ms); })).rejects.toThrow(/statement timeout/);
    expect(waited).toEqual(QUALITY_PAUSES_MS);
  });
});

describe('valuesToStage', () => {
  const record = (fileCode: string, action: 'CREATE' | 'MATCH') => ({ domainCode: 'POSITION', fileCode, name: fileCode, action, entityId: action === 'MATCH' ? `id-${fileCode}` : null, templateId: null }) as any;
  const value = (fileCode: string, attributeCode: string, action: 'INSERT' | 'UPDATE' | 'UNCHANGED') => ({ domainCode: 'POSITION', fileCode, attributeCode, action }) as any;

  it('keeps every value of a record that is new or changes, and none of a record that stays as it is', () => {
    const kept = valuesToStage(
      [record('NEW', 'CREATE'), record('MOVED', 'MATCH'), record('SAME', 'MATCH')],
      [
        value('NEW', 'QTY', 'INSERT'),
        value('MOVED', 'QTY', 'UPDATE'), value('MOVED', 'CCY', 'UNCHANGED'),
        value('SAME', 'QTY', 'UNCHANGED'), value('SAME', 'CCY', 'UNCHANGED'),
      ],
    );
    expect(kept.map((item) => `${item.fileCode} ${item.attributeCode}`)).toEqual(['NEW QTY', 'MOVED QTY', 'MOVED CCY']);
  });

  it('counts the matched records the batch leaves as they are', () => {
    const records = [record('NEW', 'CREATE'), record('MOVED', 'MATCH'), record('SAME', 'MATCH'), record('EMPTY', 'MATCH')];
    const values = [value('NEW', 'QTY', 'INSERT'), value('MOVED', 'QTY', 'UPDATE'), value('SAME', 'QTY', 'UNCHANGED')];
    expect(unchangedRecordCount(records, values)).toBe(2);
  });
});

describe('clearStagedRows', () => {
  function database(left: number[]) {
    const calls: { kind: string; detail?: unknown }[] = [];
    const counting = () => {
      const builder: any = {
        select() { return builder; }, eq() { return builder; }, not() { return builder; },
        update(patch: unknown) { calls.push({ kind: 'update', detail: patch }); return builder; },
        then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: null, count: 3, error: null }).then(resolve); },
      };
      return builder;
    };
    const client = {
      schema: () => ({
        from: counting,
        rpc: async (fn: string, args: unknown) => { calls.push({ kind: fn, detail: args }); return { data: left.shift() ?? 0, error: null }; },
      }),
    } as unknown as SupabaseClient;
    return { client, calls };
  }

  it('keeps the counts on the batch, then clears a chunk at a time until nothing is left', async () => {
    const db = database([5000, 5000, 120, 0]);
    await clearStagedRows(db.client, { id: 'b1', origin: 'STAGED', scope_id: null, staged_summary: null, plan: null });
    const updates = db.calls.filter((call) => call.kind === 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].detail).toMatchObject({ staged_summary: { records: { created: 3, matched: 3 }, values: { added: 3, changed: 3, unchanged: 3, edited: 3 } } });
    expect(db.calls.filter((call) => call.kind === 'clear_load_batch_rows')).toHaveLength(4);
  });

  it('leaves a batch held by a provisional scope, and a direct load, as they are', async () => {
    const held = database([5000]);
    await clearStagedRows(held.client, { id: 'b1', origin: 'STAGED', scope_id: 's1' });
    const direct = database([5000]);
    await clearStagedRows(direct.client, { id: 'b2', origin: 'DIRECT', scope_id: null });
    expect([...held.calls, ...direct.calls]).toEqual([]);
  });
});
