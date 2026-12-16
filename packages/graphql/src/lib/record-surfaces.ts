/**
 * Record surfaces: the surface an entity type's records open on, per client.
 *
 * A row names a button ("Deal management") and the surface's address with {id} where the
 * record's id goes ("/deals/{id}/allocation"). A record's own address then opens the surface;
 * `?view=record` opens the record itself. Which row applies to the caller is decided in the
 * database (public.record_surfaces_effective). This file only reads and writes addresses.
 */
import { domainHref } from './domain-routes';

export const RECORD_SURFACE_NAME_MAX = 40;
export const RECORD_SURFACE_URL_MAX = 300;
const ID = '{id}';

export interface RecordSurfaceLink {
  domainCode: string;
  surfaceName: string;
  surfaceUrl: string;
}

function splitUrl(url: string): { segments: string[]; query: Array<[string, string]> } {
  const mark = url.indexOf('?');
  const path = mark < 0 ? url : url.slice(0, mark);
  const query = mark < 0 ? '' : url.slice(mark + 1);
  return {
    segments: path.split('/').filter(Boolean),
    query: query.split('&').filter(Boolean).map((pair): [string, string] => {
      const equals = pair.indexOf('=');
      return equals < 0 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)];
    }),
  };
}

/** Why this address cannot be a record surface, or null when it can. */
export function surfaceUrlProblem(url: string): string | null {
  if (!url) return 'Enter the surface’s address.';
  if (url.length > RECORD_SURFACE_URL_MAX) return `The address is longer than ${RECORD_SURFACE_URL_MAX} characters.`;
  if (!url.startsWith('/') || url.startsWith('//')) return 'Start the address with one “/”. Only pages in this app can be used.';
  if (/[\s\\#]/.test(url)) return 'The address cannot contain spaces, “\\” or “#”.';
  if (!url.includes(ID)) return `Put ${ID} where the record’s id goes.`;
  const { segments, query } = splitUrl(url);
  const parts = [...segments, ...query.map(([, value]) => value)];
  if (parts.some((part) => part !== ID && /[{}]/.test(part)) || query.some(([key]) => /[{}]/.test(key))) {
    return `${ID} must be a whole part of the address, such as /deals/${ID}/allocation or ?fund=${ID}.`;
  }
  if (segments.some((segment) => segment === '.' || segment === '..')) return 'The address cannot contain “.” or “..” parts.';
  if (segments.length === 2 && segments[1] === ID) return 'That is a record’s own page. Give the surface’s address.';
  if (['admin', 'api', 'login', 'auth', 'oauth'].includes(segments[0] ?? '')) return 'That page is not a surface.';
  if (query.some(([key, value]) => key === 'view' && value === 'record')) return '“view=record” opens the record, not a surface.';
  return null;
}

export function surfaceNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Name the button.';
  if (trimmed.length > RECORD_SURFACE_NAME_MAX) return `The name is longer than ${RECORD_SURFACE_NAME_MAX} characters.`;
  if (trimmed.toLowerCase() === 'record') return '“Record” is the other button. Choose another name.';
  return null;
}

/**
 * The links a caller may follow. A mounted surface (/s/<code>) the caller cannot open is left
 * out, so those records stay on their own page.
 */
export function openableRecordSurfaces(links: readonly RecordSurfaceLink[], openCodes: readonly string[]): RecordSurfaceLink[] {
  return links.filter((link) => {
    if (surfaceUrlProblem(link.surfaceUrl)) return false;
    const [first, code] = splitUrl(link.surfaceUrl).segments;
    return first !== 's' || openCodes.includes(code);
  });
}

/** The surface's address for one record. */
export function surfaceHref(template: string, id: string): string {
  return template.split(ID).join(encodeURIComponent(id));
}

/** The record's own page, kept as the record even when its type opens on a surface. */
export function recordViewHref(domainCode: string, id: string): string {
  return `${domainHref(domainCode)}/${id}?view=record`;
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The record id when this page is the template's surface, else null. Query parameters the
 * template does not name (a surface's own ?tab=) are ignored.
 */
export function matchSurfaceUrl(template: string, pathname: string, query: URLSearchParams): string | null {
  const wanted = splitUrl(template);
  const actual = splitUrl(pathname).segments;
  if (wanted.segments.length !== actual.length) return null;
  let id: string | null = null;
  const take = (expected: string, found: string): boolean => {
    if (expected !== ID) return decoded(expected) === found;
    if (!found || (id !== null && id !== found)) return false;
    id = found;
    return true;
  };
  for (let index = 0; index < actual.length; index += 1) {
    if (!take(wanted.segments[index], decoded(actual[index]))) return null;
  }
  for (const [key, value] of wanted.query) {
    const found = query.get(decoded(key));
    if (found === null || !take(value, found)) return null;
  }
  return id;
}

export interface RecordWindow {
  link: RecordSurfaceLink;
  /** The record's id or code, as the address carries it. */
  id: string;
  open: 'surface' | 'record';
}

/** Which record this page shows, and on which side, when its type has a surface. */
export function recordWindow(links: readonly RecordSurfaceLink[], pathname: string, query: URLSearchParams): RecordWindow | null {
  const segments = splitUrl(pathname).segments;
  if (segments.length === 2 && segments[1] !== 'new') {
    const link = links.find((item) => domainHref(item.domainCode) === `/${segments[0]}`);
    if (link) return { link, id: decoded(segments[1]), open: 'record' };
  }
  for (const link of links) {
    const id = matchSurfaceUrl(link.surfaceUrl, pathname, query);
    if (id) return { link, id, open: 'surface' };
  }
  return null;
}

export interface RecordLinks {
  domainCode: string;
  childRelationships?: ReadonlyArray<{ childEntityId: string; childDomainCode?: string | null; relationshipCode: string }> | null;
  parentRelationships?: ReadonlyArray<{ parentEntityId: string; parentDomainCode?: string | null; relationshipCode: string }> | null;
}

/**
 * Where a record that opens on another record's surface goes (/records/{id}/linked?link=CODE):
 * the record at the other end of the named link, on that record's own surface when its type has
 * one, else its page. A record with no such link stays on its record page. A capital stack
 * tranche that is one of the deal's securities opens on that security's surface this way.
 */
export function linkedRecordHref(
  id: string,
  record: RecordLinks | null,
  linkCode: string,
  surfaces: readonly RecordSurfaceLink[],
): string | null {
  if (!record) return null;
  const child = (record.childRelationships ?? []).find((link) => link.relationshipCode === linkCode && link.childDomainCode);
  const parent = (record.parentRelationships ?? []).find((link) => link.relationshipCode === linkCode && link.parentDomainCode);
  const target = child
    ? { id: child.childEntityId, domainCode: child.childDomainCode as string }
    : parent ? { id: parent.parentEntityId, domainCode: parent.parentDomainCode as string } : null;
  if (!target || target.id === id) return recordViewHref(record.domainCode, encodeURIComponent(id));
  const surface = surfaces.find((link) => link.domainCode === target.domainCode && !surfaceUrlProblem(link.surfaceUrl));
  if (!surface) return `${domainHref(target.domainCode)}/${encodeURIComponent(target.id)}`;
  // A target that itself opens on a linked record could lead back here; take its record page instead.
  if (surface.surfaceUrl.startsWith(LINKED_PREFIX)) return recordViewHref(target.domainCode, encodeURIComponent(target.id));
  return surfaceHref(surface.surfaceUrl, target.id);
}

const LINKED_PREFIX = '/records/';
