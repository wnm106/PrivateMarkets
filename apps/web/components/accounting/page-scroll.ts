'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Accounting scrolls as one page: the detail panel and its tables grow to their full height and
 * the page's own scroller moves them (docs/NAVIGATION.md, "When to use tabs": one scroll bar).
 *
 * What pins, top down: the page ribbon (`.da-stick`, height `--da-stick-h` from StickHeight), the
 * open item's tab menu, and each table's header row. This hook keeps the two things CSS cannot
 * work out for itself up to date on the detail panel:
 *
 * - `--acct-tabs-h`: the height of the pinned tab menu, so table headers pin just under it.
 * - `is-wide` on a table box whose table is wider than the panel. That box scrolls sideways on
 *   its own; a box that scrolls in any direction holds its header, so the header of a wide table
 *   stays at the top of the table rather than pinning under the menu.
 */
export function usePageScroll(pane: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    let frame = 0;
    let tabsHeight = -1;

    const measure = () => {
      frame = 0;
      const tabs = el.querySelector<HTMLElement>(':scope > .da-tabs');
      const height = tabs ? Math.ceil(tabs.getBoundingClientRect().height) : 0;
      if (height !== tabsHeight) {
        tabsHeight = height;
        el.style.setProperty('--acct-tabs-h', `${height}px`);
      }
      el.querySelectorAll<HTMLElement>('.acct-tablewrap').forEach((wrap) => {
        const table = wrap.querySelector<HTMLElement>(':scope > table');
        // A table is at least as wide as its box (width: 100%), so it only passes the box when its
        // columns need more room than the panel gives.
        const wide = !!table && wrap.clientWidth > 0 && table.offsetWidth > wrap.clientWidth + 1;
        if (wrap.classList.contains('is-wide') !== wide) wrap.classList.toggle('is-wide', wide);
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };

    const sizes = new ResizeObserver(schedule);
    sizes.observe(el);
    // A tab opening (its `hidden` going), or new rows arriving, can make a table wide.
    const changes = new MutationObserver(schedule);
    changes.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    measure();
    return () => {
      sizes.disconnect();
      changes.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [pane]);
}
