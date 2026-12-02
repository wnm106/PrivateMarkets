import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASICS_GUIDE, PAGE_GUIDES, guideAsText, guideById, guideForPath, guideIndex, pageGuides, registerPageGuides, searchGuides } from './app-guide';

describe('guideForPath', () => {
  it.each([
    ['/', 'home'],
    ['/funds', 'entity-list'],
    ['/issuers', 'entity-list'],
    ['/funds/abc-123', 'record'],
    ['/funds/abc-123/edit', 'record-edit'],
    ['/funds/new', 'record-edit'],
    ['/funds/abc/lineage/FUND_NAV', 'lineage'],
    ['/deals/d1/allocation', 'deal-allocation'],
    ['/deals/d1/allocation?tab=compliance', 'deal-allocation'],
    ['/fund-rec', 'fund-rec-board'],
    ['/fund-rec/f1', 'fund-rec'],
    ['/imports', 'load-data'],
    ['/filters', 'filters'],
    ['/documents', 'documents'],
    ['/reports', 'reports'],
    ['/documents/x', 'document'],
    ['/workflows', 'workflows'],
    ['/workflows/runs/r1', 'workflow-run'],
    ['/workflows/w1', 'workflow-design'],
    ['/s/not-registered', 'surface'],
    ['/admin/agents', 'admin-agents'],
    ['/admin/agent-usage', 'admin-agent-usage'],
    ['/admin/skills/s1', 'admin-skills'],
    ['/s/ocio', 'surface'],
    ['/s/ocio-pipeline', 'surface'],
    ['/compliance', 'compliance'],
    ['/compliance/funds', 'compliance'],
    ['/compliance/CONC_ISSUER', 'compliance'],
    ['/admin/tenancy', 'admin-tenancy'],
    ['/admin', 'admin'],
    ['/admin/something-new', 'admin'],
  ])('%s opens the %s guide', (path, id) => {
    expect(guideForPath(path)?.id).toBe(id);
  });

  it('has no guide for an empty path', () => {
    expect(guideForPath('')).toBeNull();
    expect(guideForPath(null)).toBeNull();
  });
});

describe('the guides', () => {
  it('have unique ids and a summary and task for each', () => {
    const ids = [...PAGE_GUIDES, BASICS_GUIDE].map((guide) => guide.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const guide of [...PAGE_GUIDES, BASICS_GUIDE]) {
      expect(guide.summary.length).toBeGreaterThan(20);
      expect(guide.tasks.length).toBeGreaterThan(0);
      for (const task of guide.tasks) expect(task.steps.length).toBeGreaterThan(0);
    }
  });

  it('name related guides that exist', () => {
    for (const guide of PAGE_GUIDES) for (const id of guide.related || []) expect(guideById(id), `${guide.id} -> ${id}`).not.toBeNull();
  });

  it('read as numbered steps for a model', () => {
    const text = guideAsText(guideById('load-data')!);
    expect(text).toContain('### Load data');
    expect(text).toContain('(1) Drop the file');
  });

  it('index every guide with a link where the path is fixed', () => {
    const index = guideIndex();
    expect(index.find((row) => row.id === 'load-data')?.path).toBe('/imports');
    expect(index.find((row) => row.id === 'record')?.path).toBeNull();
  });
});

describe('searchGuides', () => {
  it('finds the page for a task in the user\'s words', () => {
    expect(searchGuides('undo a load')[0]?.id).toBe('load-data');
    expect(searchGuides('merge duplicates')[0]?.id).toBe('merge');
    expect(searchGuides('what is headroom').map((guide) => guide.id)).toContain('deal-allocation');
  });

  it('puts the guide for the page the person is on first', () => {
    expect(searchGuides('certify', 3, '/deals/d1/allocation')[0]?.id).toBe('deal-allocation');
    expect(searchGuides('certify', 3, '/fund-rec/f1')[0]?.id).toBe('fund-rec');
  });

  it('finds nothing for an empty topic', () => {
    expect(searchGuides('a')).toEqual([]);
  });
});

describe('registered guides', () => {
  it('are found like written ones, and a specific path beats the generic surface guide', () => {
    registerPageGuides([{ id: 'surface-test-only', title: 'Test surface', paths: ['/s/test-only'], summary: 'A surface registered by a test.', tasks: [{ title: 'Open it', steps: ['Open it.'] }] }]);
    expect(guideForPath('/s/test-only')?.id).toBe('surface-test-only');
    expect(guideById('surface-test-only')?.title).toBe('Test surface');
    expect(searchGuides('registered by a test')[0]?.id).toBe('surface-test-only');
  });
});

/** Pages that render outside the signed-in app, so they have no Guide panel or assistant. */
const OUTSIDE_THE_APP = ['/login', '/login/mfa', '/welcome', '/no-access', '/portal/:token', '/excel/connect', '/oauth/consent'];

/** Every page.tsx under apps/web/app as a route pattern: [id] becomes :id. */
function appRoutes(): Array<{ route: string; file: string }> {
  const root = join(__dirname, '../../../../apps/web/app');
  const found: Array<{ route: string; file: string }> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== 'api' && !name.startsWith('_')) walk(full);
      } else if (name === 'page.tsx') {
        const parts = relative(root, dir).split(sep).filter(Boolean).filter((part) => !/^\(.*\)$/.test(part));
        found.push({ route: `/${parts.map((part) => part.replace(/^\[(.+)\]$/, ':$1')).join('/')}`.replace(/\/$/, '') || '/', file: full });
      }
    }
  };
  walk(root);
  return found;
}

const shape = (pattern: string) => pattern.replace(/:[^/]+/g, ':');

describe('every page in the app has a guide (docs/APP_GUIDE.md)', () => {
  const routes = appRoutes().filter(({ route, file }) => !OUTSIDE_THE_APP.includes(route) && !/^\s*redirect\(/m.test(readFileSync(file, 'utf8')));

  it('finds the pages', () => {
    expect(routes.length).toBeGreaterThan(40);
  });

  it.each(appRoutes().map(({ route }) => route))('%s is named in a guide, or is outside the app or a redirect', (route) => {
    if (!routes.some((item) => item.route === route)) return;
    const named = pageGuides().some((guide) => guide.paths.some((path) => shape(path) === shape(route)));
    expect(named, `Add ${route} to a guide's paths in packages/graphql/src/lib/app-guide.ts, or write a guide for it.`).toBe(true);
  });
});
