/**
 * Which links open a record page (app/[domain]/[id]), so hovering one can start the
 * record's reads (lib/intent-prefetch.ts). Every other first segment is a page of its own.
 */

/** The app's own top-level routes (folders under app/ other than [domain]). record-href.test.ts checks the list. */
export const STATIC_ROUTES: ReadonlySet<string> = new Set([
  '.well-known', 'accounting', 'admin', 'api', 'assistant', 'auth', 'chat', 'choose-client', 'compliance', 'data-fabric', 'deals',
  'documents', 'excel', 'experiences', 'fonts', 'fund-surface', 'funds', 'imports', 'intersections', 'investors',
  'issuers', 'lists', 'load', 'login', 'maps', 'merge', 'no-access', 'oauth', 'onboarding', 'pipeline', 'portal',
  'positions', 'profile', 'quality', 'reconcile', 'records', 'reports', 'resolve', 's', 'securities', 'settings', 'support',
  'views', 'welcome', 'workflows',
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The record id a link opens on the record page, or null. Takes an href as written or resolved. */
export function recordIdOfHref(href: string, origin?: string): string | null {
  let path = href;
  try {
    const url = new URL(href, origin || 'http://local.invalid');
    if (origin && url.origin !== origin) return null;
    if (!origin && url.origin !== 'http://local.invalid') return null;
    path = url.pathname;
  } catch {
    return null;
  }
  const parts = path.split('/').filter(Boolean);
  if (parts.length !== 2 || STATIC_ROUTES.has(parts[0]) || !UUID.test(parts[1])) return null;
  return parts[1];
}
