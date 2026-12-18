'use client';

import { useLayoutEffect, useRef, useState } from 'react';

/** The grid's row unit and the gap kept under each widget, in pixels (`.hw-grid.is-packed`). */
const ROW_UNIT = 4;
const GAP = 16;

/** How many row units a widget this tall takes, its gap included. */
export function rowSpan(height: number, unit = ROW_UNIT, gap = GAP): number {
  return Math.max(1, Math.ceil((height + gap) / unit));
}

/**
 * Packs the home grid like a masonry wall: each widget is as tall as what it holds, and the next one
 * in its column starts just under it, so a tall widget (the brief) no longer stretches the row it
 * shares with short ones. The columns and each widget's width stay as the grid sets them.
 *
 * Until the first measure the grid lays out as a plain grid, so nothing overlaps before it is packed.
 * `key` changes whenever the widgets on the page change.
 */
export function usePackedGrid(key: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [packed, setPacked] = useState(false);

  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === 'undefined') return undefined;
    const cells = () => Array.from(grid.children) as HTMLElement[];
    const fit = () => {
      for (const cell of cells()) {
        const span = `span ${rowSpan(cell.getBoundingClientRect().height)}`;
        if (cell.style.gridRowEnd !== span) cell.style.gridRowEnd = span;
      }
    };
    grid.classList.add('is-packed');
    fit();
    setPacked(true);
    const observer = new ResizeObserver(fit);
    observer.observe(grid);
    for (const cell of cells()) observer.observe(cell);
    return () => observer.disconnect();
  }, [key]);

  return { ref, packed };
}
