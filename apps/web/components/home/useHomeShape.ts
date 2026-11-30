'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  HOME_SHAPE_COOKIE,
  SHAPE_SECTIONS,
  mergeHomeShape,
  serializeHomeShape,
  type HomeShape,
  type ShapeSection,
} from '@/lib/home-shape';

/** Long enough for a section that just loaded to be laid out. */
const SETTLE_MS = 500;
const COOKIE_AGE = 60 * 60 * 24 * 365;

/**
 * Holds each section at its last height while it loads, and notes the new height
 * once it has. Spread `hold(section)` on the section's outer element. The height
 * of an `unusual` section is not noted.
 */
export function useHomeShape(
  initial: HomeShape,
  ready: Record<ShapeSection, boolean>,
  setup: boolean,
  unusual: ShapeSection | null = null,
) {
  // What this visit holds does not change under it.
  const [held] = useState(initial);
  const latest = useRef(initial);
  const readyKey = SHAPE_SECTIONS.filter((section) => ready[section]).join(',');

  useEffect(() => {
    if (!readyKey) return;
    const timer = window.setTimeout(() => {
      const measured: Partial<Record<ShapeSection, number>> = {};
      for (const section of readyKey.split(',') as ShapeSection[]) {
        if (section === unusual) continue;
        const node = document.querySelector<HTMLElement>(`[data-home-section="${section}"]`);
        if (node) measured[section] = node.offsetHeight;
      }
      latest.current = mergeHomeShape(latest.current, measured, setup);
      document.cookie = `${HOME_SHAPE_COOKIE}=${serializeHomeShape(latest.current)}; path=/; max-age=${COOKIE_AGE}; samesite=lax`;
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [readyKey, setup, unusual]);

  const hold = (section: ShapeSection) => {
    const height = held.heights[section];
    // A panel's placeholder is cut to the held height, so it never stands taller than
    // what replaces it. The hero shows real words as it loads, so it may grow.
    const style: CSSProperties = section === 'hero' ? { minHeight: height } : { height, overflow: 'hidden' };
    return { 'data-home-section': section, 'aria-busy': !ready[section], style: ready[section] ? undefined : style };
  };

  return { hold };
}
