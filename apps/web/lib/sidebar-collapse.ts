/**
 * Whether the sidebar starts collapsed. A choice the person made (the toggle
 * saves '1' or '0') always wins. Without one, a narrow screen such as an iPad
 * held upright starts collapsed, so the page gets the width.
 */
export const SIDEBAR_COLLAPSE_BELOW_PX = 1024;

export function startsCollapsed(saved: string | null, viewportWidth: number): boolean {
  if (saved === '1') return true;
  if (saved === '0') return false;
  return viewportWidth < SIDEBAR_COLLAPSE_BELOW_PX;
}
