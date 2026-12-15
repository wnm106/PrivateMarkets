import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Book, Group, Metrics } from '@surfaces/performance/src/lib/data';
import { contextFor } from '@surfaces/performance/src/lib/view';
import { metricHow } from '@surfaces/performance/src/lib/how';
import { tableText } from './derived-table';

const m = (paidIn: number, distributed: number, closing: number): Metrics => ({
  irr: 0.1, moic: (distributed + closing) / paidIn, dpi: distributed / paidIn, rvpi: closing / paidIn,
  paidIn, distributed, opening: 0, closing, gain: distributed + closing - paidIn, legs: 1, excluded: 0,
});
const g = (dimension: Group['dimension'], key: string, label: string, gross: Metrics, positionIds: string[] = []): Group => ({ dimension, key, label, entityId: key, parentKey: null, gross, net: null, positionIds, accountIds: [] });
const fund = (id: string, name: string, familyId: string) => ({ id, code: id, name, familyId, isFamily: id === familyId, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null });
const position = (id: string, name: string, fundId: string, dealId: string | null, trancheId: string | null) => ({ id, name, fundId, dealId, trancheId, securityId: null, issuerId: null, issuerName: null, sector: null, sectorFrom: null, flows: [], marks: [{ date: '2026-12-14', value: 1 }] });

// Fund family F (Main, Co-Invest) holds Cormorant's term loan in both vehicles and a Linden loan in Main.
const parts = { p1: m(100, 10, 100), p2: m(40, 4, 42), p3: m(60, 6, 50) };
const total = m(200, 20, 192);
const book = {
  asOfDate: '2026-12-14', knowledgeDate: '2026-12-14T23:59:59.999Z', sectors: [], unmeasuredPositions: 0,
  windows: [{
    key: '1Y', label: '1 year', startDate: '2025-12-14', endDate: '2026-12-14', netExcluded: false,
    total: g('TOTAL', 'TOTAL', 'Firm total', total, ['p1', 'p2', 'p3']),
    groups: [
      g('FAMILY', 'F', 'Cascade', total, ['p1', 'p2', 'p3']),
      g('POSITION', 'p1', 'Cormorant TL: Main', parts.p1, ['p1']),
      g('POSITION', 'p2', 'Cormorant TL: Co-Invest', parts.p2, ['p2']),
      g('POSITION', 'p3', 'Linden: Main', parts.p3, ['p3']),
    ],
  }],
  funds: [fund('F', 'Cascade', 'F'), fund('M', 'Main Fund', 'F'), fund('C', 'Co-Invest', 'F')],
  positions: [position('p1', 'Project Cormorant Term Loan: Cascade: Main Fund', 'M', 'D1', 'T1'), position('p2', 'Project Cormorant Term Loan: Cascade: Co-Invest', 'C', 'D1', 'T1'), position('p3', 'Project Linden: Cascade: Main Fund', 'M', 'D2', null)],
  deals: [{ id: 'D1', name: 'Project Cormorant', sector: null }, { id: 'D2', name: 'Project Linden', sector: null }],
  tranches: [{ id: 'T1', name: 'Project Cormorant Term Loan', dealId: 'D1' }],
  investors: [], accounts: [],
} as unknown as Book;
const ctx = contextFor(book, book.windows[0]);
const family = ctx.group('FAMILY', 'F')!;

describe('Gross MOIC worked out deal by deal', () => {
  const how = metricHow(ctx, family, 'gross', 'moic');
  const table = how.table!;

  it('sets in, distributed and value side by side with the multiple', () => {
    assert.deepEqual(table.columns, ['In', 'Distributed', 'Value', 'MOIC']);
    assert.equal(table.label, 'Deal / security');
  });

  it('lists each deal with its securities under it, largest in first, and a total', () => {
    assert.deepEqual(table.rows.map((r) => [r.level ?? 0, r.label, r.sub ?? '']), [
      [0, 'Project Cormorant', ''],
      [1, 'Term Loan', 'Main Fund'],
      [1, 'Term Loan', 'Co-Invest'],
      [0, 'Project Linden', ''],
      [1, 'Project Linden', 'Main Fund'],
      [0, 'Total', ''],
    ]);
    assert.equal(table.rows.at(-1)!.total, true);
  });

  it('adds each deal up from its securities, and the total ties to the figure', () => {
    const cormorant = table.rows[0].cells.map((c) => c.amount);
    assert.deepEqual(cormorant.slice(0, 3), [140, 14, 142]);
    assert.equal(cormorant[3], (14 + 142) / 140);
    const t = table.rows.at(-1)!.cells.map((c) => c.amount);
    assert.deepEqual(t, [200, 20, 192, total.moic]);
    assert.equal(table.rows.at(-1)!.cells[3].value, how.value);
  });

  it('answers right-click on every value', () => {
    for (const row of table.rows) for (const c of row.cells) assert.ok(c.bind || c.how, `${row.label} ${c.value}`);
    assert.equal(table.rows[1].cells[2].bind?.code, 'MARKET_VALUE');
  });

  it('lists the dated cash flows for Excel', () => {
    assert.equal(how.solve, 'MOIC');
    assert.equal(typeof how.load, 'function');
  });

  it('copies with unrounded amounts and securities indented under their deal', () => {
    const lines = tableText(table).split('\r\n');
    assert.equal(lines[0], 'Deal / security\tDetail\tIn\tDistributed\tValue\tMOIC');
    assert.equal(lines[2], '    Term Loan\tMain Fund\t100\t10\t100\t1.1');
    assert.equal(lines.at(-1), `Total\t\t200\t20\t192\t${total.moic}`);
  });

  it('DPI shows its own column', () => {
    assert.deepEqual(metricHow(ctx, family, 'gross', 'dpi').table!.columns, ['In', 'Distributed', 'Value', 'DPI']);
    assert.deepEqual(metricHow(ctx, family, 'gross', 'paidIn').table!.columns, ['In', 'Distributed', 'Value']);
  });
});
