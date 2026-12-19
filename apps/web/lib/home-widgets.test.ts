import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addDesignedWidget,
  addWidget,
  addable,
  defaultWidgets,
  moveWidget,
  removeWidget,
  resizeWidget,
  resolveWidgets,
  scopeName,
  scopeWidget,
  tidy,
  type HomeWidget,
} from './home-widgets';

const member = { permissions: ['entity.read'], isTenantAdmin: false };
const ops = { permissions: ['dq.manage'], isTenantAdmin: false };
const w = (id: string, widget: string, size: HomeWidget['size'] = 'M', scope: string | null = null): HomeWidget => ({ id, widget, size, scope });

describe('home widgets', () => {
  it('opens on the brief, with data health only for data operations', () => {
    const kinds = defaultWidgets(member).map((item) => item.widget);
    assert.equal(kinds[0], 'brief');
    assert.ok(!kinds.includes('data-health'));
    assert.ok(defaultWidgets(ops).map((item) => item.widget).includes('data-health'));
    assert.equal(kinds[kinds.length - 1], 'places');
  });

  it('keeps sections a person hid on the old home hidden', () => {
    const kinds = defaultWidgets(member, ['brief', 'agents']).map((item) => item.widget);
    assert.ok(!kinds.includes('brief'));
    assert.ok(!kinds.includes('agents'));
    assert.ok(kinds.includes('funds'));
  });

  it('takes the person first, then their profile template, then the default', () => {
    const own = [w('funds', 'funds', 'S')];
    const template = { roleId: 'r', roleName: 'Controller', widgets: [w('brief', 'brief', 'L')] };
    assert.deepEqual(resolveWidgets(member, { widgets: own, template }), { widgets: own, source: 'own' });
    assert.equal(resolveWidgets(member, { widgets: null, template }).source, 'template');
    assert.equal(resolveWidgets(member, { widgets: null, template: { ...template, widgets: null } }).source, 'default');
    assert.equal(resolveWidgets(member, null).source, 'default');
  });

  it('drops unknown kinds, repeated singles and sizes a kind cannot take', () => {
    assert.deepEqual(tidy([w('a', 'nope'), w('b', 'brief', 'S'), w('c', 'brief'), w('d', 'following', 'L', 'X')]), [
      w('b', 'brief', 'L'),
      w('d', 'following', 'S', null),
    ]);
  });

  it('adds a scoped kind again with another scope, before the dock', () => {
    const start = [w('funds', 'funds', 'S'), w('places', 'places', 'L')];
    const next = addWidget(start, 'funds', 'scope-1');
    assert.deepEqual(next.map((item) => item.id), ['funds', 'funds-2', 'places']);
    assert.equal(next[1].scope, 'scope-1');
    assert.equal(addWidget(next, 'places').length, 3);
    assert.ok(!addable(next).map((def) => def.kind).includes('places'));
  });

  it('moves, resizes, pins a scope and removes', () => {
    const start = [w('a', 'brief', 'L'), w('b', 'funds', 'S'), w('c', 'compliance', 'S')];
    assert.deepEqual(moveWidget(start, 'c', 'a').map((item) => item.id), ['c', 'a', 'b']);
    assert.deepEqual(moveWidget(start, 'a', 1).map((item) => item.id), ['b', 'a', 'c']);
    assert.deepEqual(moveWidget(start, 'a', -1), start);
    assert.equal(resizeWidget(start, 'b', 'L')[1].size, 'L');
    assert.equal(resizeWidget(start, 'a', 'S')[0].size, 'L');
    assert.equal(scopeWidget(start, 'b', 'ALL')[1].scope, 'ALL');
    assert.equal(scopeWidget(start, 'a', 'ALL')[0].scope, null);
    assert.deepEqual(removeWidget(start, 'b').map((item) => item.id), ['a', 'c']);
  });

  it('names a pinned scope', () => {
    const options = [{ id: 's1', scopeName: 'Direct Lending' }];
    assert.equal(scopeName(null, options), null);
    assert.equal(scopeName('ALL', options), 'Every record');
    assert.equal(scopeName('s1', options), 'Direct Lending');
    assert.equal(scopeName('gone', options), 'A scope no longer defined');
  });
});

describe('designed widgets', () => {
  const design = '11111111-2222-4333-8444-555555555555';
  it('adds a design once, before the dock, and keeps its design through tidy', () => {
    const base: HomeWidget[] = [
      { id: 'brief', widget: 'brief', size: 'L', scope: null },
      { id: 'places', widget: 'places', size: 'L', scope: null },
    ];
    const added = addDesignedWidget(base, design, 'S');
    assert.deepEqual(added.map((item) => item.id), ['brief', 'custom', 'places']);
    assert.equal(added[1].design, design);
    assert.equal(added[1].size, 'S');
    assert.equal(addDesignedWidget(added, design).length, 3);
    assert.equal(tidy(added)[1].design, design);
  });

  it('drops a designed widget that names no design, and never offers the kind in the gallery', () => {
    assert.equal(tidy([{ id: 'custom', widget: 'custom', size: 'M', scope: null }]).length, 0);
    assert.ok(!addable([]).some((def) => def.kind === 'custom'));
  });
});
