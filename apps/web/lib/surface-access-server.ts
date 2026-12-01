import { cache } from 'react';
import { supabaseServerClient } from '@/lib/supabase-server';
import { OPEN_SCOPE, parseModuleScope, moduleAllowsSurface, type ModuleScope } from '@/lib/client-modules';
import { SURFACES } from '@/lib/surface-registry';
import { eligibleManifests, surfaceNavLinks, type SurfaceNavLink } from '@/lib/surface-links';
import { openableRecordSurfaces, type RecordSurfaceLink } from '@/lib/record-surfaces';

export interface SurfaceUser {
  clientCode: string | null;
  permissions: string[];
  isTenantAdmin: boolean;
}

interface SurfaceCaller {
  clientCode?: string | null;
  permissions?: unknown;
  isTenantAdmin?: boolean;
}

/**
 * Resolves who the caller is for surface gating. The database decides
 * (tenancy.surface_caller), with the rule the surface catalog uses: the
 * simulated client, else the caller's only active membership. A tenant admin
 * who is simulating a client is gated as that client.
 * Fails closed: errors yield no client and no permissions.
 */
// The layout and the page both ask who the caller is while rendering one request.
// React's cache answers the second ask from the first, so each request makes one
// Auth call and one call to each tenancy function. Outside a render it does not cache.
const signedInClient = cache(async () => {
  const supabase = await supabaseServerClient();
  const { data } = await supabase.auth.getUser();
  return { supabase, user: data.user };
});

export const loadSurfaceUser = cache(async (): Promise<SurfaceUser | null> => {
  const { supabase, user } = await signedInClient();
  if (!user) return null;

  const { data: caller, error } = await supabase.schema('tenancy').rpc('surface_caller');
  if (error || !caller) return { clientCode: null, permissions: [], isTenantAdmin: false };

  const row = caller as SurfaceCaller;
  return {
    clientCode: row.clientCode ?? null,
    permissions: Array.isArray(row.permissions)
      ? row.permissions.filter((code): code is string => typeof code === 'string')
      : [],
    isTenantAdmin: row.isTenantAdmin === true,
  };
});

/** Surfaces and tools for this session. A missing function leaves the full catalog in place. */
export const loadModuleScope = cache(async (): Promise<ModuleScope> => {
  const { supabase, user } = await signedInClient();
  if (!user) return OPEN_SCOPE;
  const { data, error } = await supabase.schema('tenancy').rpc('module_scope');
  if (error) return OPEN_SCOPE;
  return parseModuleScope(data);
});

/** Record surfaces for this session. A missing function leaves every record on its own page. */
const loadRecordSurfaceRows = cache(async (): Promise<RecordSurfaceLink[]> => {
  const { supabase, user } = await signedInClient();
  if (!user) return [];
  const { data, error } = await supabase.rpc('record_surfaces_effective');
  if (error || !Array.isArray(data)) return [];
  return (data as Array<{ domain_code: string; surface_name: string; surface_url: string }>)
    .map((row) => ({ domainCode: row.domain_code, surfaceName: row.surface_name, surfaceUrl: row.surface_url }));
});

export interface AppNav {
  surfaceLinks: SurfaceNavLink[];
  /** Null when the session uses the full catalog. */
  enabledToolHrefs: string[] | null;
  /** Entity types whose records open on a surface the caller may open. */
  recordSurfaces: RecordSurfaceLink[];
}

/** Mounted surfaces and tools this caller may open. Empty surfaces when signed out. */
export const loadAppNav = cache(async (): Promise<AppNav> => {
  const [user, scope, rows] = await Promise.all([loadSurfaceUser(), loadModuleScope(), loadRecordSurfaceRows()]);
  if (!user) return { surfaceLinks: [], enabledToolHrefs: null, recordSurfaces: [] };
  const manifests = SURFACES.map((entry) => entry.manifest).filter((manifest) => moduleAllowsSurface(scope, manifest.code));
  return {
    surfaceLinks: surfaceNavLinks(manifests, user),
    enabledToolHrefs: scope.restricted ? [...scope.tools] : null,
    recordSurfaces: openableRecordSurfaces(rows, eligibleManifests(manifests, user).map((manifest) => manifest.code)),
  };
});
