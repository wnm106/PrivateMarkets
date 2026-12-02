import test from 'node:test';
import assert from 'node:assert/strict';
import { adminLinkAllowed, featureChoice, featureOn, surfaceBuiltFor, TOOL_FEATURES, type ClientFeatures } from './client-features';

const curated: ClientFeatures = {
  clientId: 'c1',
  curated: true,
  canEdit: true,
  grants: [{ kind: 'tool', code: '/quality' }, { kind: 'surface', code: 'ocio' }],
  choices: [{ kind: 'tool', code: '/quality', on: true }, { kind: 'tool', code: '/documents', on: false }],
  workflows: [],
};

test('a full-catalog client has every feature on', () => {
  assert.equal(featureOn({ ...curated, curated: false, grants: [] }, 'tool', '/compliance'), true);
});

test('a curated client has only what is granted', () => {
  assert.equal(featureOn(curated, 'tool', '/quality'), true);
  assert.equal(featureOn(curated, 'tool', '/compliance'), false);
  assert.equal(featureOn(curated, 'surface', 'ocio'), true);
});

test('a single choice reads as on or off, and nothing when there is none', () => {
  assert.equal(featureChoice(curated, 'tool', '/quality'), 'on');
  assert.equal(featureChoice(curated, 'tool', '/documents'), 'off');
  assert.equal(featureChoice(curated, 'surface', 'ocio'), null);
});

test('an Admin link with no switch is always shown', () => {
  assert.equal(adminLinkAllowed('/admin/sources', null), true);
  assert.equal(adminLinkAllowed('/admin/sources', ['/s/ocio']), true);
});

test('Compliance and Filters are business tools, and reconciliation is its surface', () => {
  const place = (href: string) => TOOL_FEATURES.find((tool) => tool.href === href)?.place;
  assert.equal(place('/compliance'), 'tools');
  assert.equal(place('/filters'), 'tools');
  assert.equal(place('/s/fund-rec'), 'tools');
  assert.ok(!TOOL_FEATURES.some((tool) => tool.href.startsWith('/admin/compliance') || tool.href === '/fund-rec'));
});

test('every tool has its own href, and Data Quality and Compliance are listed', () => {
  const hrefs = TOOL_FEATURES.map((tool) => tool.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
  assert.ok(hrefs.includes('/quality'));
  assert.ok(hrefs.includes('/compliance'));
});

test('a surface built for named clients is offered only to them', () => {
  assert.equal(surfaceBuiltFor({ clients: ['HARBOR_LITE'] }, 'HARBOR_LITE'), true);
  assert.equal(surfaceBuiltFor({ clients: ['HARBOR_LITE'] }, 'OTHER'), false);
  assert.equal(surfaceBuiltFor({}, null), true);
});
