'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Runs the page's pinned ribbon and tab menu (`.da-stick`, see docs/NAVIGATION.md).
 *
 * - Marks it `data-stuck` once the page has scrolled it to the top, so the kit draws the
 *   ribbon compact: the name, the headline figures and the tab menu. The space it gives
 *   up is kept as a bottom margin, so the page under it does not jump.
 * - Keeps `--da-stick-h` on the scroller at the height of what is pinned, or 0 when the
 *   page has none. Anything else that sticks to the top of the page, such as a side panel
 *   or a table sized to the window, offsets itself by this so it sits under the menu
 *   instead of behind it.
 *
 * In a short or narrow window only the tab menu is pinned, never compacted, and that is
 * what is measured.
 */
export function useStickHeight(scroller: RefObject<HTMLElement | null>, mounted: boolean) {
  useEffect(() => {
    const main = scroller.current;
    if (!mounted || !main || typeof ResizeObserver === 'undefined') return;
    let stick: HTMLElement | null = null;
    let watched: Element | null = null;
    let last = -1;

    const unstick = (el: HTMLElement) => {
      if (!el.hasAttribute('data-stuck')) return;
      el.removeAttribute('data-stuck');
      el.style.removeProperty('margin-bottom');
    };

    const update = () => {
      const found = main.querySelector<HTMLElement>('.da-stick');
      if (stick && stick !== found) unstick(stick);
      stick = found;
      const tabsOnly = !!stick && getComputedStyle(stick).display === 'contents';
      if (stick && tabsOnly) unstick(stick);
      if (stick && !tabsOnly) {
        // Pinned once the page has scrolled and the menu has reached its place at the top.
        const top = main.getBoundingClientRect().top + main.clientTop + parseFloat(getComputedStyle(main).paddingTop || '0');
        const atTop = stick.getBoundingClientRect().top - top <= 1;
        const stuck = main.scrollTop > 0 && atTop;
        if (stuck && !stick.hasAttribute('data-stuck')) {
          const full = stick.getBoundingClientRect().height;
          stick.setAttribute('data-stuck', '');
          const compact = stick.getBoundingClientRect().height;
          stick.style.marginBottom = `${Math.max(0, full - compact)}px`;
        } else if (!stuck) {
          unstick(stick);
        }
      }
      const target = !stick ? null : tabsOnly ? stick.lastElementChild : stick;
      const height = target ? Math.ceil(target.getBoundingClientRect().height) : 0;
      if (height !== last) {
        last = height;
        main.style.setProperty('--da-stick-h', `${height}px`);
      }
      if (target !== watched) {
        if (watched) sizes.unobserve(watched);
        if (target) sizes.observe(target);
        watched = target;
      }
    };

    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const sizes = new ResizeObserver(schedule);
    const pages = new MutationObserver(schedule);
    pages.observe(main, { childList: true, subtree: true });
    main.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      sizes.disconnect();
      pages.disconnect();
      main.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (stick) unstick(stick);
      main.style.removeProperty('--da-stick-h');
    };
  }, [scroller, mounted]);
}

/**
 * Scrolls `target` to the top of the page, just under the pinned ribbon and tab menu.
 *
 * The target's scroll-margin-top reads `--da-stick-h`, but the ribbon goes compact once the
 * page starts to scroll, so a jump from the top of the page is aimed with the full ribbon's
 * height. When the scroll ends, this aims once more with the compact height. A jump made while
 * the ribbon is already compact lands right the first time and the second aim does nothing.
 */
export function scrollUnderStick(target: Element | null | undefined) {
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const scroller = target.closest('.main');
  if (!scroller) return;
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    scroller.removeEventListener('scrollend', settle);
    window.clearTimeout(timer);
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  scroller.addEventListener('scrollend', settle, { once: true });
  // Browsers without scrollend still get the second aim.
  const timer = window.setTimeout(settle, 1200);
}
