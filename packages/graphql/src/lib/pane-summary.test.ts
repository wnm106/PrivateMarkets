import { describe, expect, it } from 'vitest';
import { ENTITY_COMPLIANCE_PANE } from './compliance-tabs';
import { headlineFacts, paneTabs, summaryFacts, valueAt } from './pane-summary';

describe('pane summary', () => {
  it('reads dotted paths, list positions included', () => {
    expect(valueAt({ deal: { stage: 'DILIGENCE' } }, 'deal.stage')).toBe('DILIGENCE');
    expect(valueAt({ rows: [{ name: 'A' }] }, 'rows.0.name')).toBe('A');
    expect(valueAt({ deal: null }, 'deal.stage')).toBeUndefined();
  });

  it('keeps the declared fields in order and leaves out empty ones', () => {
    const facts = summaryFacts({ a: 1, b: null, c: '', d: 'x', e: false }, [
      { label: 'D', path: 'd' }, { label: 'A', path: 'a', format: 'amount' }, { label: 'B', path: 'b' }, { label: 'C', path: 'c' }, { label: 'E', path: 'e', format: 'yesNo' },
    ]);
    expect(facts).toEqual([{ label: 'D', value: 'x' }, { label: 'A', value: 1, format: 'amount' }, { label: 'E', value: false, format: 'yesNo' }]);
  });

  it('expands rows fields and survives a value that throws', () => {
    const facts = summaryFacts({ heads: [{ name: 'Revenue', value: 10 }, { name: 'EBITDA', value: null }] }, [
      { label: 'x', rows: (data) => (data.heads as Array<{ name: string; value: unknown }>).map((row) => ({ label: row.name, value: row.value })) },
      { label: 'Broken', value: () => { throw new Error('no'); } },
    ]);
    expect(facts).toEqual([{ label: 'Revenue', value: 10 }]);
  });

  it('puts summary tabs first, in the summary order, then the rest at their first figures', () => {
    const tabs = {
      narrative: { label: 'Narrative', data: { reports: [1, 2] } },
      compliance: { label: 'Compliance', data: { testsTotal: 3, entities: [{ hardBreaches: 1, warnings: 0, notScored: 0 }] } },
      capital: { label: 'Allocation', data: { deal: { stage: 'DILIGENCE' } } },
      empty: { label: 'Empty', data: null },
    };
    const pane = paneTabs(tabs, { capital: [{ label: 'Stage', path: 'deal.stage', format: 'label' }], compliance: ENTITY_COMPLIANCE_PANE, missing: [] });
    expect(pane.map((tab) => tab.key)).toEqual(['capital', 'compliance', 'narrative']);
    expect(pane[0]).toEqual({ key: 'capital', label: 'Allocation', summary: true, facts: [{ label: 'Stage', value: 'DILIGENCE', format: 'label' }] });
    expect(pane[1].facts[0]).toEqual({ label: 'Status', value: '1 hard breach' });
    expect(pane[2]).toEqual({ key: 'narrative', label: 'Narrative', summary: false, facts: [{ label: 'Reports', value: '2 listed' }] });
  });

  it('falls back to the first figures with no summary at all', () => {
    expect(headlineFacts({ asOf: '2026-01-01', a: 1, group: { b: 2, rows: 'x' }, list: [] })).toEqual([
      { label: 'A', value: 1 }, { label: 'Group: b', value: 2 }, { label: 'Group: rows', value: 'x' },
    ]);
    expect(paneTabs({ t: { label: 'T', data: { a: 1 } } }).map((tab) => tab.summary)).toEqual([false]);
  });

  it('writes the compliance standing from every test, not the listed ones', () => {
    const data = { proForma: true, nothingSaved: false, testsTotal: 240, asOfDate: '2026-12-16', entities: [
      { hardBreaches: 0, warnings: 2, notScored: 1 }, { hardBreaches: 0, warnings: 1, notScored: 0 },
    ] };
    expect(summaryFacts(data, ENTITY_COMPLIANCE_PANE).map((fact) => [fact.label, fact.value])).toEqual([
      ['Status', '3 warnings'], ['Hard breaches', 0], ['Warnings', 3], ['Not scored', 1], ['Tests', 240], ['Funds tested', 2],
      ['With this deal', 'Yes, the saved allocation'], ['Results as of', '2026-12-16'],
    ]);
    const clean = summaryFacts({ testsTotal: 5, entities: [{ hardBreaches: 0, warnings: 0, notScored: 0 }] }, ENTITY_COMPLIANCE_PANE);
    expect(clean[0]).toEqual({ label: 'Status', value: 'Within every limit' });
    expect(clean.find((fact) => fact.label === 'With this deal')).toBeUndefined();
  });
});
