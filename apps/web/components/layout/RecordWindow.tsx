'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';
import { recordViewHref, recordWindow, surfaceHref, type RecordSurfaceLink } from '@/lib/record-surfaces';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RECORD_ID_QUERY = `query RecordWindowId($entityCode: String!) { entity(entityCode: $entityCode) { id domainCode } }`;

const RecordSurfacesContext = createContext<readonly RecordSurfaceLink[]>([]);

/** The surface address of one record, when its type opens on a surface. */
export function useRecordSurfaceHref(domainCode: string | null | undefined, id: string | null | undefined): string | null {
  const link = useContext(RecordSurfacesContext).find((item) => item.domainCode === domainCode);
  return link && id ? surfaceHref(link.surfaceUrl, id) : null;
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

  // The record page is not mounted while the surface opens, so it reads nothing.
  if (waiting) return <div className="xp-empty">Opening {here!.link.surfaceName}…</div>;

  const surfaceTarget = here
    ? UUID.test(here.id) ? surfaceHref(here.link.surfaceUrl, here.id) : `${domainHref(here.link.domainCode)}/${encodeURIComponent(here.id)}`
    : '';

  return (
    <RecordSurfacesContext.Provider value={surfaces}>
      {here && (
        <nav className="record-switch" aria-label="Views of this record">
          <Link href={surfaceTarget} aria-current={here.open === 'surface' ? 'page' : undefined}>{here.link.surfaceName}</Link>
          <Link href={recordViewHref(here.link.domainCode, encodeURIComponent(here.id))} aria-current={here.open === 'record' ? 'page' : undefined}>Record</Link>
        </nav>
      )}
      {children}
    </RecordSurfacesContext.Provider>
  );
}
