'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';
import { recordViewHref, recordWindow, surfaceHref, type RecordSurfaceLink } from '@/lib/record-surfaces';
import { useSurfaceNavStore, type RecordView } from '@/lib/surface-nav';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RECORD_ID_QUERY = `query RecordWindowId($entityCode: String!) { entity(entityCode: $entityCode) { id domainCode } }`;

const RecordSurfacesContext = createContext<readonly RecordSurfaceLink[]>([]);

/** The surface address of one record, when its type opens on a surface. */
export function useRecordSurfaceHref(domainCode: string | null | undefined, id: string | null | undefined): string | null {
  const link = useContext(RecordSurfacesContext).find((item) => item.domainCode === domainCode);
  return link && id ? surfaceHref(link.surfaceUrl, id) : null;
}

/** The record surfaces that apply to the caller, for a page that works out its record's type itself. */
export function useRecordSurfaces(): readonly RecordSurfaceLink[] {
  return useContext(RecordSurfacesContext);
}

/**
 * One window for a record whose type has a surface (lib/record-surfaces.ts): two buttons, the
 * surface and the record, above whichever is open. A record's bare address opens the surface;
 * any query on it, such as ?view=record, keeps the record page.
 */
export function RecordWindow({ surfaces, children }: { surfaces: readonly RecordSurfaceLink[]; children: React.ReactNode }) {
  const pathname = usePathname() || '/';
  const search = useSearchParams();
  const router = useRouter();
  const here = recordWindow(surfaces, pathname, new URLSearchParams(search.toString()));
  const opening = here?.open === 'record' && !search.toString() ? here : null;
  // A code that names no single record cannot be put into the surface's address.
  const [unresolved, setUnresolved] = useState<string | null>(null);
  const waiting = opening !== null && unresolved !== pathname;

  const domainCode = opening?.link.domainCode;
  const template = opening?.link.surfaceUrl;
  const key = opening?.id;
  useEffect(() => {
    if (!domainCode || !template || !key) return;
    if (UUID.test(key)) {
      router.replace(surfaceHref(template, key));
      return;
    }
    let cancelled = false;
    graphqlQuery<{ entity: { id: string; domainCode: string } | null }, { entityCode: string }>(
      RECORD_ID_QUERY,
      { entityCode: key },
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const found = result.data?.entity;
      if (found && found.domainCode === domainCode) router.replace(surfaceHref(template, found.id));
      else setUnresolved(pathname);
    }).catch(() => {
      if (!cancelled) setUnresolved(pathname);
    });
    return () => { cancelled = true; };
  }, [domainCode, template, key, pathname, router]);

  const surfaceTarget = here
    ? UUID.test(here.id) ? surfaceHref(here.link.surfaceUrl, here.id) : `${domainHref(here.link.domainCode)}/${encodeURIComponent(here.id)}`
    : '';
  const views = here && !waiting
    ? [
        { label: here.link.surfaceName, href: surfaceTarget, current: here.open === 'surface' },
        { label: 'Record', href: recordViewHref(here.link.domainCode, encodeURIComponent(here.id)), current: here.open === 'record' },
      ]
    : null;

  // The top bar draws the switch, at the end of the breadcrumb column beside
  // the search, so it sits in the same place on every record and costs no row.
  const setRecordViews = useSurfaceNavStore((state) => state.setRecordViews);
  const serializedViews = views ? JSON.stringify(views) : '';
  useEffect(() => {
    setRecordViews(serializedViews ? (JSON.parse(serializedViews) as RecordView[]) : null);
  }, [serializedViews, setRecordViews]);
  useEffect(() => () => setRecordViews(null), [setRecordViews]);

  // The record page is not mounted while the surface opens, so it reads nothing.
  if (waiting) return <div className="xp-empty">Opening {here!.link.surfaceName}…</div>;

  return (
    <RecordSurfacesContext.Provider value={surfaces}>
      {children}
    </RecordSurfacesContext.Provider>
  );
}

/** The switch between a record's surface and its record page, drawn in the top bar. */
export function RecordViewSwitch() {
  const views = useSurfaceNavStore((state) => state.recordViews);
  if (!views) return null;
  return (
    <nav className="record-switch" aria-label="Views of this record">
      {views.map((view) => (
        <Link key={view.label} href={view.href} aria-current={view.current ? 'page' : undefined}>{view.label}</Link>
      ))}
    </nav>
  );
}
