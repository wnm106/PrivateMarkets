/**
 * Long-press on a touch screen does what right-click does.
 *
 * Every value answers right-click (surfaces/README.md). iOS never sends a
 * contextmenu event, so on an iPhone or iPad, in Safari or in the iOS app,
 * no value would open its sources. This sends one: hold a finger still for
 * LONG_PRESS_MS and the element under it gets a contextmenu event at that
 * point, which the existing onContextMenu handlers answer unchanged.
 *
 * - Android sends its own contextmenu on long-press. When one arrives, the hold
 *   is dropped, so a value is never opened twice.
 * - AG Grid runs its own long-tap on iOS and raises cellContextMenu from it, so
 *   a hold inside a grid is left to the grid.
 * - When a handler takes the event (calls preventDefault), the tap that ends the
 *   hold does not also click, and the text selection the hold started is cleared.
 */

export const LONG_PRESS_MS = 500;
/** How far the finger may drift, in CSS pixels, before the hold counts as a scroll. */
export const LONG_PRESS_SLOP_PX = 10;
/** Holds inside these are handled by their own component. */
export const LONG_PRESS_SKIP_SELECTOR = '.ag-root-wrapper';

export function movedTooFar(start: { x: number; y: number }, now: { x: number; y: number }, slop = LONG_PRESS_SLOP_PX): boolean {
  const dx = now.x - start.x;
  const dy = now.y - start.y;
  return dx * dx + dy * dy > slop * slop;
}

type Hold = { x: number; y: number; screenX: number; screenY: number; target: Element; timer: ReturnType<typeof setTimeout> };

/** Installs the long-press on a document. Returns the function that removes it. */
export function installLongPress(doc: Document): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  let hold: Hold | null = null;
  let swallowClick = false;

  const drop = () => {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  };

  const fire = () => {
    if (!hold) return;
    const { x, y, screenX, screenY, target } = hold;
    hold = null;
    const element = doc.elementFromPoint(x, y) || target;
    const event = new win.MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: x,
      clientY: y,
      screenX,
      screenY,
      button: 2,
    });
    element.dispatchEvent(event);
    if (event.defaultPrevented) {
      swallowClick = true;
      win.getSelection?.()?.removeAllRanges();
    }
  };

  const onTouchStart = (event: TouchEvent) => {
    drop();
    swallowClick = false;
    if (event.touches.length !== 1) return;
    const target = event.target instanceof win.Element ? event.target : null;
    if (!target || target.closest(LONG_PRESS_SKIP_SELECTOR)) return;
    const touch = event.touches[0];
    hold = {
      x: touch.clientX,
      y: touch.clientY,
      screenX: touch.screenX,
      screenY: touch.screenY,
      target,
      timer: setTimeout(fire, LONG_PRESS_MS),
    };
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!hold) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !touch || movedTooFar(hold, { x: touch.clientX, y: touch.clientY })) drop();
  };

  const onTouchEnd = (event: TouchEvent) => {
    drop();
    // Stops the click the browser would make from this tap.
    if (swallowClick && event.cancelable) event.preventDefault();
  };

  const onContextMenu = (event: MouseEvent) => {
    // The browser's own long-press menu (Android): leave it to the page.
    if (event.isTrusted) drop();
  };

  const onClick = (event: MouseEvent) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const capture = { capture: true } as const;
  doc.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  doc.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
  doc.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
  doc.addEventListener('touchcancel', drop, capture);
  doc.addEventListener('contextmenu', onContextMenu, capture);
  doc.addEventListener('click', onClick, capture);
  win.addEventListener('scroll', drop, capture);

  return () => {
    drop();
    doc.removeEventListener('touchstart', onTouchStart, capture);
    doc.removeEventListener('touchmove', onTouchMove, capture);
    doc.removeEventListener('touchend', onTouchEnd, capture);
    doc.removeEventListener('touchcancel', drop, capture);
    doc.removeEventListener('contextmenu', onContextMenu, capture);
    doc.removeEventListener('click', onClick, capture);
    win.removeEventListener('scroll', drop, capture);
  };
}
