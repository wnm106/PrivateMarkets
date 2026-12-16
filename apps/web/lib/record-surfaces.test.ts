import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  linkedRecordHref,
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

const TRANCHE = '/records/{id}/linked?link=CAPSTACK_TRANCHE_SECURITY';
const withTranche: RecordSurfaceLink[] = [
  { domainCode: 'SECURITY', surfaceName: 'Security', surfaceUrl: '/securities/{id}/surface' },
  { domainCode: 'CAPITAL_STACK_TRANCHE', surfaceName: 'Security', surfaceUrl: TRANCHE },
];

test('a tranche linked to a security opens on the security\'s surface', () => {
  assert.equal(surfaceUrlProblem(TRANCHE), null);
  const tranche = {
    domainCode: 'CAPITAL_STACK_TRANCHE',
    childRelationships: [
      { childEntityId: 'structure-1', childDomainCode: 'CAPITAL_STRUCTURE', relationshipCode: 'CAPSTACK_TRANCHE_STRUCTURE' },
      { childEntityId: 'sec-1', childDomainCode: 'SECURITY', relationshipCode: 'CAPSTACK_TRANCHE_SECURITY' },
    ],
  };
  assert.equal(linkedRecordHref('t-1', tranche, 'CAPSTACK_TRANCHE_SECURITY', withTranche), '/securities/sec-1/surface');
  // The tranche's own address opens the linked page, and the linked page is the tranche's surface.
  assert.deepEqual(recordWindow(withTranche, '/capital_stack_tranches/t-1', none)?.open, 'record');
  assert.equal(recordWindow(withTranche, '/records/t-1/linked', new URLSearchParams('link=CAPSTACK_TRANCHE_SECURITY'))?.id, 't-1');
});

test('a tranche with no security keeps its record page', () => {
  const tranche = { domainCode: 'CAPITAL_STACK_TRANCHE', childRelationships: [], parentRelationships: [] };
  assert.equal(linkedRecordHref('t-2', tranche, 'CAPSTACK_TRANCHE_SECURITY', withTranche), '/capital_stack_tranches/t-2?view=record');
  assert.equal(linkedRecordHref('t-2', null, 'CAPSTACK_TRANCHE_SECURITY', withTranche), null);
});

test('a linked record whose type has no surface opens its page, and one that links back opens its record', () => {
  const record = { domainCode: 'X', parentRelationships: [{ parentEntityId: 'i-1', parentDomainCode: 'ISSUER', relationshipCode: 'L' }] };
  assert.equal(linkedRecordHref('x-1', record, 'L', withTranche), '/issuers/i-1');
  const back = { domainCode: 'SECURITY', parentRelationships: [{ parentEntityId: 't-1', parentDomainCode: 'CAPITAL_STACK_TRANCHE', relationshipCode: 'CAPSTACK_TRANCHE_SECURITY' }] };
  assert.equal(linkedRecordHref('sec-1', back, 'CAPSTACK_TRANCHE_SECURITY', withTranche), '/capital_stack_tranches/t-1?view=record');
});
