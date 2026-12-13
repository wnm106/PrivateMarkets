'use client';

import { useEffect, useRef } from 'react';

/**
 * "Show in grid" from an assistant answer: the page that holds the row scrolls to it.
 * The assistant names the row by the key the page gave it in Ask Assistant.
 */
const SHOW_ROW_EVENT = 'tapestr:show-row';

export function showRowInPage(key: string): void {
  if (typeof window === 'undefined' || !key) return;
  window.dispatchEvent(new CustomEvent<string>(SHOW_ROW_EVENT, { detail: key }));
}

/** Runs when the assistant asks this page to show one of its rows. */
export function useShowRow(handler: (key: string) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listen = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (typeof key === 'string' && key) ref.current(key);
    };
    window.addEventListener(SHOW_ROW_EVENT, listen);
    return () => window.removeEventListener(SHOW_ROW_EVENT, listen);
  }, []);
}
