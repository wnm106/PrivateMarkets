import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixAndSave } from './narrative-orchestrator';

/** A tiny in-memory stand-in for the three tables a correcting round reads and writes. */
function fakeDb(opts: { review: any; settings?: any; readOnly?: boolean }) {
  const tables: Record<string, any[]> = {
    narrative_runs: [{ id: 'run1', narrative_id: 'n1', status: 'COMPLETED', verification: { review: opts.review } }],
    narrative_templates: [{ id: 'n1', name: 'Borrower narrative', metadata: { review: opts.settings ?? {} }, sections: [] }],
    narrative_run_sections: [
      {
        run_id: 'run1', section_key: 'bottom_line', ord: 0, title: 'Bottom line', status: 'COMPLETED', notes: [], evidence: { revenue: 58.0 },
        verification: { checked: 2, matched: 1, unmatched: [{ block: 'story', figure: '$58.1M' }] },
        blocks: [{ key: 'story', type: 'markdown', text: 'Revenue reached $58.1M and coverage held at 2.77x.' }],
      },
      {
        run_id: 'run1', section_key: 'performance', ord: 1, title: 'Company performance', status: 'COMPLETED', notes: [], evidence: {},
        verification: { checked: 1, matched: 1, unmatched: [] },
        blocks: [{ key: 'p', type: 'markdown', text: 'Interest coverage was 2.81x at quarter end.' }],
      },
    ],
  };
  const writes: Array<{ table: string; patch: any }> = [];
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let patch: any = null;
    const rows = () => tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
      order: () => q,
      update: (p: any) => { patch = p; return q; },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      single: async () => { apply(); return { data: rows()[0], error: null }; },
      then: (resolve: any) => { const data = apply(); return Promise.resolve({ data, error: null }).then(resolve); },
    };
    const apply = () => {
      if (!patch) return rows();
      if (opts.readOnly && table === 'narrative_run_sections') return [];
      const hit = rows();
      hit.forEach((r) => Object.assign(r, patch));
      writes.push({ table, patch });
      patch = null;
      return hit;
    };
    return q;
  };
  return { db: { from }, tables, writes };
}

const firstReview = {
  issues: [
    { severity: 'high', kind: 'inaccurate', sections: ['bottom_line'], quote: '$58.1M', problem: 'Revenue is $58.0M.', checked: 'Revenue LTM $58.0M (get_borrower_financials)' },
    { severity: 'high', kind: 'contradiction', sections: ['bottom_line', 'performance'], quote: 'coverage held at 2.77x', problem: 'Performance says 2.81x.' },
    { severity: 'medium', kind: 'record-mixup', sections: ['performance'], quote: 'Interest coverage was 2.81x', problem: 'May be another record.' },
  ],
  discarded: 0, reviewedAt: '2026-12-07T00:00:00Z', sectionsReviewed: 2, source: 'APP',
  checks: [{ section: 'bottom_line', claim: 'Revenue $58.1M', found: '$58.0M', via: 'get_borrower_financials', verdict: 'differs' }],
};

const models = (confirmIssues: any[] = []) => {
  const calls = { fix: 0, review: 0, reused: null as any };
  return {
    calls,
    models: {
      fix: async () => {
        calls.fix += 1;
        return {
          edits: [
            { issue: 0, section: 'bottom_line', find: '$58.1M', replace: '$58.0M' },
            { issue: 1, section: 'bottom_line', find: 'held at 2.77x', replace: 'held at 2.81x' },
          ],
          skipped: [{ issue: 2, reason: 'Which record the figure belongs to needs a person.' }],
        };
      },
      review: async (args: any) => {
        calls.review += 1;
        calls.reused = args.reuseChecks;
        return { issues: confirmIssues, discarded: 0, reviewedAt: '2026-12-07T00:01:00Z', sectionsReviewed: 2, source: 'APP' as const };
      },
    } as any,
  };
};

describe('fixAndSave', () => {
  it('corrects the report, confirms it without checking figures again, and keeps the record', async () => {
    const { db, tables } = fakeDb({ review: firstReview });
    const m = models();
    const out = await fixAndSave(db, 'run1', undefined, { models: m.models });
    assert.equal(out.corrected, 2);
    const text = tables.narrative_run_sections[0].blocks[0].text;
    assert.equal(text, 'Revenue reached $58.0M and coverage held at 2.81x.');
    // The untraced $58.1M is gone from the section's figure trace.
    assert.deepEqual(tables.narrative_run_sections[0].verification.unmatched, []);
    // The confirming review reused the figure checks, the corrected one marked.
    assert.equal(m.calls.review, 1);
    assert.equal(m.calls.reused[0].corrected, true);
    const review = tables.narrative_runs[0].verification.review;
    assert.equal(review.corrections.length, 2);
    assert.equal(review.fixRounds, 1);
    assert.equal(review.foundAtFirst, 3);
    // The mix-up was not corrected and its words remain: still flagged, with why.
    assert.deepEqual(review.issues.map((i: any) => i.kind), ['record-mixup']);
    assert.match(review.leftForPerson[0].reason, /needs a person/);
    // The one issue left is one the editor said it cannot correct, so another round would not help.
    assert.equal(out.again, false);
  });

  it('takes another round when the confirming review raises something new', async () => {
    const { db } = fakeDb({ review: firstReview });
    const fresh = { severity: 'low', kind: 'language', sections: ['performance'], quote: 'at quarter end', problem: 'Name the quarter.' };
    const out = await fixAndSave(db, 'run1', undefined, { models: models([fresh]).models });
    assert.equal(out.again, true);
  });

  it('stops at the rounds the narrative allows', async () => {
    const { db } = fakeDb({ review: { ...firstReview, fixRounds: 1 }, settings: { fixRounds: 1 } });
    const m = models();
    const out = await fixAndSave(db, 'run1', undefined, { models: m.models });
    assert.equal(out.corrected, 0);
    assert.equal(out.again, false);
    assert.equal(m.calls.fix, 0);
  });

  it('does nothing when the narrative turns correcting off, unless a person asks', async () => {
    const off = fakeDb({ review: firstReview, settings: { autoFix: false } });
    const m = models();
    assert.equal((await fixAndSave(off.db, 'run1', undefined, { models: m.models })).corrected, 0);
    const asked = await fixAndSave(off.db, 'run1', undefined, { models: m.models, manual: true });
    assert.equal(asked.corrected, 2);
    assert.equal(asked.again, false);
  });

  it('changes nothing on a run the caller cannot write', async () => {
    const { db, tables } = fakeDb({ review: firstReview, readOnly: true });
    const out = await fixAndSave(db, 'run1', undefined, { models: models().models });
    assert.equal(out.corrected, 0);
    assert.equal(tables.narrative_runs[0].verification.review.corrections, undefined);
  });
});
