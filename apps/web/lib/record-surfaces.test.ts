import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  matchSurfaceUrl,
  openableRecordSurfaces,
  recordViewHref,
  recordWindow,
  surfaceHref,
  surfaceNameProblem,
  surfaceUrlProblem,
  type RecordSurfaceLink,
} from './record-surfaces';

const links: RecordSurfaceLink[] = [
  { domainCode: 'DEAL', surfaceName: 'Deal management', surfaceUrl: '/deals/{id}/allocation' },
  { domainCode: 'FUND', surfaceName: 'Performance', surfaceUrl: '/s/performance?fund={id}' },
];
const none = new URLSearchParams();

test('accepts an address in the app that names the record', () => {
  for (const url of ['/deals/{id}/allocation', '/funds/{id}/overview', '/experiences/DEAL/{id}', '/s/performance?fund={id}']) {
    assert.equal(surfaceUrlProblem(url), null, url);
  }
});

test('refuses an address that leaves the app, loses the record or loops', () => {
  const refused = [
    '', 'https://example.com/{id}', '//example.com/{id}', '/\\example.com/{id}', '/deals/allocation',
    '/deals/{id}', '/deals/d-{id}/allocation', '/deals/{code}/{id}', '/admin/x/{id}', '/deals/{id}/../{id}',
    '/deals/{id}/x?view=record', '/deals/{id}/all ocation', '/deals/{id}/x#top',
  ];
  for (const url of refused) assert.notEqual(surfaceUrlProblem(url), null, url);
});

test('a button cannot be unnamed, too long or called Record', () => {
  assert.equal(surfaceNameProblem('Deal management'), null);
  for (const name of ['  ', ' record ', 'x'.repeat(41)]) assert.notEqual(surfaceNameProblem(name), null, name);
});

test('leaves out a mounted surface the caller cannot open', () => {
  assert.deepEqual(openableRecordSurfaces(links, ['performance']), links);
  assert.deepEqual(openableRecordSurfaces(links, []), [links[0]]);
});

test('puts the record into the address', () => {
  assert.equal(surfaceHref('/deals/{id}/allocation', 'abc'), '/deals/abc/allocation');
  assert.equal(surfaceHref('/s/performance?fund={id}', 'a b'), '/s/performance?fund=a%20b');
  assert.equal(recordViewHref('DEAL', 'abc'), '/deals/abc?view=record');
});

test('reads the record back from a surface address, keeping the surface’s own parameters', () => {
  assert.equal(matchSurfaceUrl('/deals/{id}/allocation', '/deals/abc/allocation', new URLSearchParams('tab=compliance')), 'abc');
  assert.equal(matchSurfaceUrl('/deals/{id}/allocation', '/deals/abc', none), null);
  assert.equal(matchSurfaceUrl('/s/performance?fund={id}', '/s/performance', new URLSearchParams('fund=f1&tab=x')), 'f1');
  assert.equal(matchSurfaceUrl('/s/performance?fund={id}', '/s/performance', none), null);
});

test('knows which side of a record is open', () => {
  assert.equal(recordWindow(links, '/deals/abc', new URLSearchParams('view=record'))?.open, 'record');
  assert.equal(recordWindow(links, '/deals/abc/allocation', none)?.open, 'surface');
  assert.equal(recordWindow(links, '/s/performance', new URLSearchParams('fund=f1'))?.id, 'f1');
});

test('shows no buttons on pages that are not one record of a type with a surface', () => {
  for (const path of ['/', '/deals', '/deals/new', '/issuers/abc', '/deals/abc/edit', '/admin/record-surfaces']) {
    assert.equal(recordWindow(links, path, none), null, path);
  }
});
