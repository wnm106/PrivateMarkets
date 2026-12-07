import assert from 'node:assert/strict';
import test from 'node:test';
import type { SchemaLink, SchemaModel, SchemaTable } from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { BOX_WIDTH, boxRows, erdLayout, markerPath, markersFor, type ErdLayout } from './erd-layout';

function table(name: string, extra: SchemaTable['columns'] = []): SchemaTable {
  return {
    name, kind: 'entity', title: name.toUpperCase(), groupName: 'Group', color: '#2563eb', summary: '', rows: 10, moreColumns: 3, domainCode: name.toUpperCase(),
    columns: [
      { name: `${name}_id`, type: 'uuid', key: 'PK' }, { name: 'entity_code', type: 'text' }, { name: 'entity_name', type: 'text' },
      ...extra,
      { name: 'updated_at', type: 'timestamptz' },
    ],
  };
}

function link(code: string, parent: string, child: string, cardinality = 'MANY_TO_ONE'): SchemaLink {
  return { code, name: code, parentTable: parent, childTable: child, parentName: parent, childName: child, cardinality, shape: cardinality === 'MANY_TO_MANY' ? 'bridge table' : 'foreign key', where: '', sentence: '', links: 1 };
}

function model(names: string[], links: SchemaLink[]): SchemaModel {
  const tables = names.map((name) => table(name));
  return {
    tables, links, question: null,
    figures: { entityTables: tables.length, historyTables: 0, bridgeTables: 0, foreignKeys: 0, columns: 0, attributes: 0, sources: 0, perSourceColumns: 0, timeVaryingAttributes: 0 },
  };
}

function noOverlap(layout: ErdLayout) {
  for (const a of layout.boxes) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= layout.width + 0.001 && a.y + a.h <= layout.height + 0.001, `${a.name} inside the drawing`);
    for (const b of layout.boxes) {
      if (a === b) continue;
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.ok(apart, `${a.name} and ${b.name} overlap`);
    }
  }
}

test('the many side of a relationship gets the crow\'s foot, the one side the bar', () => {
  assert.deepEqual(markersFor('MANY_TO_ONE'), { parent: 'many', child: 'one' });
  assert.deepEqual(markersFor('ONE_TO_MANY'), { parent: 'one', child: 'many' });
  assert.deepEqual(markersFor('ONE_TO_ONE'), { parent: 'one', child: 'one' });
  assert.deepEqual(markersFor('MANY_TO_MANY'), { parent: 'many', child: 'many' });
  assert.deepEqual(markersFor('UNKNOWN'), { parent: 'many', child: 'many' });
});

test('a mark is drawn outside the box, along the way the line leaves it', () => {
  assert.equal(markerPath('one', { x: 100, y: 50, nx: 1, ny: 0 }), 'M111 56L111 44');
  assert.ok(markerPath('many', { x: 100, y: 50, nx: 1, ny: 0 }).startsWith('M114 50L100 57'));
});

test('a box draws the key, then the foreign keys, then attributes, never the housekeeping columns', () => {
  const rows = boxRows(table('a', [
    { name: 'a_to_b_id', type: 'uuid', key: 'FK' }, { name: 'cost', type: 'numeric' }, { name: 'one', type: 'text' }, { name: 'two', type: 'text' },
    { name: 'three', type: 'text' }, { name: 'four', type: 'text' }, { name: 'five', type: 'text' },
  ]).columns);
  assert.deepEqual(rows.map((row) => row.name), ['a_id', 'a_to_b_id', 'cost', 'one', 'two', 'three']);
});

test('a relationship flows from its parent on the left to its child on the right, so every line runs left to right', () => {
  const layout = erdLayout(model(['cash_flow', 'position', 'fund'], [link('cf', 'cash_flow', 'position'), link('pf', 'position', 'fund')]));
  const at = new Map(layout.boxes.map((box) => [box.name, box]));
  assert.ok(at.get('cash_flow')!.x < at.get('position')!.x);
  assert.ok(at.get('position')!.x < at.get('fund')!.x);
  for (const line of layout.lines) {
    assert.equal(line.start.nx, 1, 'leaves the parent on its right');
    assert.equal(line.end.nx, -1, 'enters the child on its left');
    assert.ok(line.end.x > line.start.x);
  }
  noOverlap(layout);
});

test('boxes keep their size, none overlaps another and each column is as wide as a box', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const layout = erdLayout(model(names, [link('ab', 'a', 'b'), link('bc', 'b', 'c', 'ONE_TO_MANY'), link('cd', 'c', 'd', 'MANY_TO_MANY'), link('de', 'd', 'e', 'ONE_TO_ONE'), link('ag', 'a', 'g'), link('fg', 'f', 'g')]));
  assert.equal(layout.boxes.length, 7);
  assert.ok(layout.boxes.every((box) => box.w === BOX_WIDTH));
  noOverlap(layout);
});

test('a line that crosses a column passes between that column\'s boxes, never behind one', () => {
  // a to d spans three columns; b and c stand in the columns it crosses.
  const layout = erdLayout(model(['a', 'b', 'c', 'd'], [link('ab', 'a', 'b'), link('bc', 'b', 'c'), link('cd', 'c', 'd'), link('ad', 'a', 'd')]));
  const long = layout.lines.find((line) => line.code === 'ad')!;
  assert.ok(long.path.split('C').length > 3, 'routed through a slot in each column it crosses');
  // The points the path goes through: the end of each curve segment, after its start.
  const start = (long.path.match(/^M(-?[\d.]+) (-?[\d.]+)/) ?? []).slice(1).map(Number);
  const points: Array<[number, number]> = [[start[0], start[1]]];
  for (const segment of long.path.split('C').slice(1)) {
    const values = (segment.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    points.push([values[4], values[5]]);
  }
  // Wherever it runs level across a column, no box of that column is at its height.
  let runs = 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (y0 !== y1 || x1 - x0 !== BOX_WIDTH) continue;
    runs += 1;
    for (const box of layout.boxes) {
      if (box.x < x1 && box.x + box.w > x0) {
        assert.ok(y0 < box.y - 4 || y0 > box.y + box.h + 4, `the line goes behind ${box.name}`);
      }
    }
  }
  assert.equal(runs, 2, 'one level run for each of the two columns it crosses');
});

test('a relationship that would close a loop is drawn the other way round, so the flow stays one way and the layout ends', () => {
  const layout = erdLayout(model(['a', 'b', 'c'], [link('ab', 'a', 'b'), link('bc', 'b', 'c'), link('ca', 'c', 'a')]));
  assert.equal(layout.lines.length, 3);
  noOverlap(layout);
  // The parent end of every line is still marked at the parent, wherever the box stands.
  const ca = layout.lines.find((line) => line.code === 'ca')!;
  const at = new Map(layout.boxes.map((box) => [box.name, box]));
  assert.ok(Math.abs(ca.start.x - (at.get('c')!.x + (ca.start.nx === 1 ? BOX_WIDTH : 0))) < 0.001);
  assert.ok(Math.abs(ca.end.x - (at.get('a')!.x + (ca.end.nx === 1 ? BOX_WIDTH : 0))) < 0.001);
});

test('a type related to itself loops out of its right side', () => {
  const layout = erdLayout(model(['a', 'b'], [link('ab', 'a', 'b'), link('aa', 'a', 'a', 'ONE_TO_MANY')]));
  const loop = layout.lines.find((line) => line.code === 'aa')!;
  assert.equal(loop.self, true);
  assert.equal(loop.start.nx, 1);
  assert.ok(loop.end.y > loop.start.y);
});

test('lines on the same side of a box are spread down it', () => {
  const layout = erdLayout(model(['a', 'b'], [link('one', 'a', 'b'), link('two', 'a', 'b')]));
  assert.notEqual(layout.lines[0].start.y, layout.lines[1].start.y);
  assert.notEqual(layout.lines[0].end.y, layout.lines[1].end.y);
});

test('entity types with no relationship to the others form groups of their own, stacked, and a filtered diagram is only what is left', () => {
  const full = erdLayout(model(['a', 'b', 'lone', 'other'], [link('ab', 'a', 'b')]));
  noOverlap(full);
  assert.equal(full.boxes.length, 4);
  // Redrawn for a chosen type and its neighbours, the diagram holds just those and is smaller.
  const filtered = erdLayout(model(['a', 'b'], [link('ab', 'a', 'b')]));
  assert.equal(filtered.boxes.length, 2);
  assert.ok(filtered.height < full.height);
});

test('the layout depends only on the model, so the same model is drawn the same way', () => {
  const m = model(['a', 'b', 'c', 'd'], [link('ab', 'a', 'b'), link('cb', 'c', 'b'), link('bd', 'b', 'd')]);
  assert.deepEqual(erdLayout(m), erdLayout(m));
});
