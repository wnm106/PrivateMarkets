import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN_LINKS, NAV_CATALOG, NAV_ICON_NAMES, NAV_RESERVED_ICONS, sortByNav, surfaceNavKey } from './nav-catalog';
import { TOOL_FEATURES } from './client-features';
import { SURFACES } from './surface-registry';

const entries = Object.entries(NAV_CATALOG);

/** `/s/<code>` tools are the same page as the surface of that code: they never show together. */
function isSurfaceAlias(key: string) {
  return key.startsWith('/s/') && `surface:${key.slice(3)}` in NAV_CATALOG;
}

describe('navigation catalog', () => {
  it('names only icons the sidebar can draw', () => {
    for (const [key, entry] of entries) assert.ok((NAV_ICON_NAMES as readonly string[]).includes(entry.icon), `${key}: ${entry.icon}`);
  });

  it('gives every tool, listed surface and Admin link an entry', () => {
    for (const tool of TOOL_FEATURES) assert.ok(NAV_CATALOG[tool.href], `tool ${tool.href} has no catalog entry`);
    for (const link of ADMIN_LINKS) assert.ok(NAV_CATALOG[link.href]?.section === 'admin', `admin ${link.href} has no catalog entry`);
    assert.equal(Object.keys(NAV_CATALOG).filter((key) => key.startsWith('/admin/')).length, ADMIN_LINKS.length);
    for (const { manifest } of SURFACES) {
      if (manifest.listed === false) continue;
      assert.ok(NAV_CATALOG[surfaceNavKey(manifest.code)], `surface ${manifest.code} has no catalog entry`);
    }
  });

  it('has no two items in one section with the same icon', () => {
    const seen = new Map<string, string>();
    for (const [key, entry] of entries) {
      if (isSurfaceAlias(key)) continue;
      const slot = `${entry.section}:${entry.icon}`;
      assert.equal(seen.get(slot), undefined, `${key} repeats the icon of ${seen.get(slot)} in ${entry.section}`);
      seen.set(slot, key);
    }
  });

  it('has no two items in one section at the same position', () => {
    const seen = new Map<string, string>();
    for (const [key, entry] of entries) {
      if (isSurfaceAlias(key)) continue;
      const slot = `${entry.section}:${entry.position}`;
      assert.equal(seen.get(slot), undefined, `${key} shares position ${entry.position} with ${seen.get(slot)}`);
      seen.set(slot, key);
    }
  });

  it('keeps the section headers\' icons to themselves', () => {
    for (const [key, entry] of entries) assert.ok(!NAV_RESERVED_ICONS.includes(entry.icon), `${key} uses a header icon: ${entry.icon}`);
  });

  it('lists tools in position order', () => {
    const tools = TOOL_FEATURES.filter((tool) => tool.place === 'tools').map((tool) => tool.href);
    const positions = tools.map((href) => NAV_CATALOG[href].position);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  });

  it('breaks a tie by label, not by how the list was written', () => {
    const sorted = sortByNav([{ label: 'b' }, { label: 'a' }], () => 'unknown');
    assert.deepEqual(sorted.map((item) => item.label), ['a', 'b']);
  });
});
