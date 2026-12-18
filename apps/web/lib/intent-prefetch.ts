'use client';

/**
 * Starts a record's reads when the person shows they are about to open it: hovering or
 * focusing a link to a record page for 100 ms prefetches the route's code and the record's
 * own reads (the record and its lineage, with the top bar's dates). The page takes those
 * reads when it opens (prefetchQuery in lib/graphql.ts), so the click lands on data
 * already under way. Links to other pages get the route's code only.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ENTITY_QUERY, FIELD_LINEAGE_QUERY, prefetchQuery } from '@/lib/graphql';
import { recordIdOfHref } from '@/lib/record-href';
import { useTemporalStore } from '@/lib/store';

export const INTENT_DELAY_MS = 100;

/** The record page's first reads, exactly as app/[domain]/[id]/page.tsx sends them. */
export function prefetchRecordReads(id: string): void {
  const { asOfDate, knowledgeDate } = useTemporalStore.getState();
  prefetchQuery(ENTITY_QUERY, { id, asOfDate, knowledgeDate });
  prefetchQuery(FIELD_LINEAGE_QUERY, { entityId: id, asOfDate, knowledgeDate });
}

/** Listens app-wide for intent on links. Mounted once, in the app frame. */
export function useIntentPrefetch(): void {
  const router = useRouter();
  useEffect(() => {
    const done = new Set<string>();
    let timer: number | null = null;
    let armed: string | null = null;

    const fire = (href: string) => {
      if (done.has(href)) return;
      done.add(href);
      // A few hundred links on a page at most: forget them now and then.
      if (done.size > 500) done.clear();
      try {
        const url = new URL(href, window.location.origin);
        router.prefetch(url.pathname + url.search);
      } catch {
        return;
      }
      const id = recordIdOfHref(href, window.location.origin);
      if (id) prefetchRecordReads(id);
    };

    const arm = (event: Event) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      const href = anchor && !anchor.target && !anchor.hasAttribute('download') ? anchor.href : null;
      if (href === armed) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      armed = href;
      if (!href || !href.startsWith(window.location.origin)) return;
      timer = window.setTimeout(() => fire(href), INTENT_DELAY_MS);
    };

    document.addEventListener('pointerover', arm, { passive: true });
    document.addEventListener('focusin', arm);
    return () => {
      document.removeEventListener('pointerover', arm);
      document.removeEventListener('focusin', arm);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [router]);
}

/** Renders nothing; mounts the listener. */
export function IntentPrefetch(): null {
  useIntentPrefetch();
  return null;
}
