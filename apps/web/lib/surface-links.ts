import { checkSurfaceAccess, type SurfaceManifest } from '@tapestrai/surface-sdk';
import { NAV_CATALOG, navIcon, sortByNav, surfaceNavKey } from './nav-catalog';

/** A mounted surface the sidebar can show. Plain data, safe to pass from the server. */
export interface SurfaceNavLink {
  code: string;
  href: string;
  label: string;
  icon: string;
  /** The sidebar section the link sits in. Without one it is a link of its own under Home. */
  area?: 'finance';
}

export type SurfaceNavUser = {
  clientCode: string | null;
  permissions: readonly string[];
  isTenantAdmin?: boolean;
};

/** Manifests the caller may open. */
export function eligibleManifests(manifests: readonly SurfaceManifest[], user: SurfaceNavUser): SurfaceManifest[] {
  return manifests.filter((manifest) => checkSurfaceAccess(manifest, user).allowed);
}

/**
 * Manifests the caller may open that are offered in the sidebar and on the home page. A surface
 * with `listed: false` is left out: it is reached from a record the platform mounts it for.
 */
export function listedManifests(manifests: readonly SurfaceManifest[], user: SurfaceNavUser): SurfaceManifest[] {
  return eligibleManifests(manifests, user).filter((manifest) => manifest.listed !== false);
}

/**
 * Sidebar entries for those surfaces, in catalog order. The route is always /s/<code>; the icon,
 * the section and the position come from lib/nav-catalog.ts.
 */
export function surfaceNavLinks(manifests: readonly SurfaceManifest[], user: SurfaceNavUser): SurfaceNavLink[] {
  const links = listedManifests(manifests, user).map((manifest): SurfaceNavLink => ({
    code: manifest.code,
    href: `/s/${manifest.code}`,
    label: manifest.title,
    icon: navIcon(surfaceNavKey(manifest.code)),
    ...(NAV_CATALOG[surfaceNavKey(manifest.code)]?.section === 'finance' ? { area: 'finance' as const } : {}),
  }));
  return sortByNav(links, (link) => surfaceNavKey(link.code));
}

/**
 * Tools that a visible surface has taken over. A tool goes when it is the
 * surface's own route, or when it is the older page of the same name.
 */
export function omitSurfacesFromTools<T extends { href: string; label: string }>(
  tools: readonly T[],
  surfaces: readonly Pick<SurfaceNavLink, 'href' | 'label'>[],
): T[] {
  const hrefs = new Set(surfaces.map((surface) => surface.href));
  const titles = new Set(surfaces.map((surface) => surface.label.toLowerCase()));
  return tools.filter((tool) => !hrefs.has(tool.href) && !titles.has(tool.label.toLowerCase()));
}

/** True when this path is the surface, or a page the surface owns. */
export function surfaceLinkActive(pathname: string, link: Pick<SurfaceNavLink, 'code' | 'href'>): boolean {
  if (pathname === link.href || pathname.startsWith(`${link.href}/`)) return true;
  // The fund surface opens each fund on its overview. The older index is /fund-surface.
  if (link.code === 'fund-index') {
    return pathname === '/fund-surface' || pathname.startsWith('/fund-surface/') || /^\/funds\/[^/]+\/overview\/?$/.test(pathname);
  }
  return false;
}
