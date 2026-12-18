'use client';

import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SurfaceFocus, SurfaceHost, SurfaceSubject } from '@tapestrai/surface-sdk';
import { SurfaceHostProvider } from '@tapestrai/surface-sdk/react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { recallPage, rememberPage } from '@/lib/page-memory';
import { findSurface } from '@/lib/surface-registry';
import { useSurfaceNav } from '@/lib/surface-nav';
import { useTemporalStore } from '@/lib/store';
import { usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import { SurfaceGrid } from '@/components/surfaces/SurfaceGrid';
import { SurfaceMarkdown } from '@/components/surfaces/SurfaceMarkdown';
import { CertifiedBanner, ReopenButton, useCertification } from '@/components/certification/CertificationScope';
import { surfacePost } from '@/lib/surface-post';
import { SurfaceComplianceResultsPanel, useSurfaceComplianceResults } from '@/components/surfaces/SurfaceCompliance';

interface SurfaceMountProps {
  code: string;
  clientCode: string | null;
  permissions: string[];
  /** The record the surface is mounted for, when a record's page hands the record to it. */
  subject?: SurfaceSubject | null;
  /** Where it is mounted. Defaults to /s/<code>; a record's page passes its own path. */
  basePath?: string;
}

/** URL query parameter on the surface's own page, as a hook. */
function useHostQueryParam(name: string): [string | null, (value: string | null) => void] {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const value = searchParams.get(name);
  const set = useCallback(
    (next: string | null) => {
      const params = new URLSearchParams(window.location.search);
      if (next == null || next === '') params.delete(name);
      else params.set(name, next);
      const text = params.toString();
      // History API, not router.replace: the server page is not re-rendered for a filter change.
      // The state must not be window.history.state: Next marks its own entries (__NA) and skips
      // syncing useSearchParams for them, so the value never changed and a surface's tabs would
      // not switch. Passed null, Next copies its own state in and updates useSearchParams.
      window.history.replaceState(null, '', text ? `${pathname}?${text}` : pathname);
    },
    [name, pathname],
  );
  return [value, set];
}

/**
 * Moves the surface to another address. When only the query changes (the same page with another
 * ?fund= or ?tab=), the History API updates the address in place: router.push would make the server
 * re-render the whole page first (seconds on the hosted Worker) and the page would look reloaded.
 * Passed null, Next copies its own state in, updates useSearchParams, and Back still works.
 * Only on a page whose server render ignores the query (`inPlace`, the surface's own /s/<code> page):
 * a record's page may read its query (the fund page reads ?view=), so there the router is used.
 * Any other path goes through the router.
 */
export function navigateSurface(router: { push: (path: string) => void; replace: (path: string) => void }, path: string, replace = false, inPlace = true) {
  const target = new URL(path, window.location.href);
  if (inPlace && target.origin === window.location.origin && target.pathname === window.location.pathname) {
    const url = `${target.pathname}${target.search}${target.hash}`;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    return;
  }
  if (replace) router.replace(path);
  else router.push(path);
}

/** The record a surface has open, as the assistant's view focus. */
function useHostFocus(focus: SurfaceFocus | null) {
  usePublishViewContext(focus ? {
    activity: 'viewing',
    kind: 'entity',
    label: focus.entityName,
    id: focus.entityId,
    entityId: focus.entityId,
    entityCode: focus.entityCode,
    domainCode: focus.domainCode,
    summary: focus.summary,
    snapshot: focus.snapshot,
  } : null);
}

/** Loads a registered surface and gives it the host API. The only bridge between platform and surface. */
export function SurfaceMount({ code, clientCode, permissions, subject = null, basePath }: SurfaceMountProps) {
  const router = useRouter();
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  // A new view scope gives the surface a new host, so it reads its data again in place.
  const viewScopeVersion = useTemporalStore((state) => state.viewScopeVersion);
  const [Component, setComponent] = useState<ComponentType | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { open: openInspect, openDerived } = useAttributeInspect();

  useEffect(() => {
    let cancelled = false;
    const entry = findSurface(code);
    if (!entry) {
      setError('Unknown surface.');
      return;
    }
    entry
      .load()
      .then((mod) => { if (!cancelled) setComponent(() => mod.default.Component); })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Surface failed to load.'); });
    return () => { cancelled = true; };
  }, [code]);

  // The server page hands over a new array on every render; key on its contents so the
  // host object (and anything keyed on it) stays stable.
  const permissionKey = permissions.join('|');
  const subjectId = subject?.entityId ?? null;
  const subjectDomain = subject?.domainCode ?? null;
  const mountedAt = basePath || `/s/${code}`;

  const host = useMemo<SurfaceHost>(
    () => ({
      subject: subjectId && subjectDomain ? { entityId: subjectId, domainCode: subjectDomain } : null,
      clientCode,
      permissions: permissionKey ? permissionKey.split('|') : [],
      asOfDate,
      knowledgeDate,
      basePath: mountedAt,
      navigate: (path, options) => navigateSurface(router, path, options?.replace, !basePath),
      useQueryParam: useHostQueryParam,
      query: (document, variables, policy) => graphqlQuery(document, variables ?? {}, policy) as never,
      mutate: (document, variables) => graphqlMutation(document, variables ?? {}) as never,
      recall: (name, ask) => recallPage(`surface:${code}:${name}`, ask) as never,
      remember: (name, ask, value) => rememberPage(`surface:${code}:${name}`, ask, value),
      post: (path, body, options) => surfacePost(path, body, options),
      useCertification,
      CertifiedBanner: CertifiedBanner as SurfaceHost['CertifiedBanner'],
      ReopenButton: ReopenButton as SurfaceHost['ReopenButton'],
      Markdown: SurfaceMarkdown as SurfaceHost['Markdown'],
      href: (path) => path,
      useCrumbs: useSurfaceNav,
      usePublishTabs,
      usePublishFocus: useHostFocus,
      inspectAttribute: (target) => openInspect(target),
      inspectDerived: (derivation) => openDerived(derivation),
      Grid: SurfaceGrid as SurfaceHost['Grid'],
      useComplianceResults: useSurfaceComplianceResults,
      ComplianceResults: SurfaceComplianceResultsPanel as SurfaceHost['ComplianceResults'],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewScopeVersion only renews the host
    [code, subjectId, subjectDomain, mountedAt, basePath, clientCode, permissionKey, asOfDate, knowledgeDate, viewScopeVersion, router, openInspect, openDerived],
  );

  if (error) return <div className="xp-error">{error}</div>;
  if (!Component) return <div className="xp-empty">Loading…</div>;
  return (
    <SurfaceHostProvider host={host}>
      {/* A new view scope mounts the surface again, so it reads its lists with the scope in force.
          Most surfaces read again only when their dates change; what they keep in the URL stays. */}
      <Component key={viewScopeVersion} />
    </SurfaceHostProvider>
  );
}
