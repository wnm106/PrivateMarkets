/**
 * Whether the sidebar starts collapsed. A choice the person made (the toggle
 * saves '1' or '0') always wins. Without one, a narrow screen such as an iPad
 * held upright starts collapsed, so the page gets the width.
 */
export const SIDEBAR_COLLAPSE_BELOW_PX = 1024;

export const NAV_COLLAPSED_KEY = 'tapestr-nav-collapsed';
export const NAV_TOOLS_KEY = 'tapestr-nav-tools';
export const NAV_DOMAINS_KEY = 'tapestr-nav-tools-domains';
export const NAV_ADMIN_KEY = 'tapestr-nav-admin';
export const NAV_FINANCE_KEY = 'tapestr-nav-finance';

const NAV_SECTION_KEYS = [NAV_TOOLS_KEY, NAV_ADMIN_KEY, NAV_FINANCE_KEY];

export function startsCollapsed(saved: string | null, viewportWidth: number): boolean {
  if (saved === '1') return true;
  if (saved === '0') return false;
  return viewportWidth < SIDEBAR_COLLAPSE_BELOW_PX;
}

/** Every login opens the sidebar with its menus folded, whatever the previous session left open. */
export function resetNavSections(storage: { removeItem(key: string): void }): void {
  for (const key of NAV_SECTION_KEYS) storage.removeItem(key);
}
