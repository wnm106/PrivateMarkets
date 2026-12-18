'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { frameQuery } from '@/lib/graphql';
import { SUPPORT_CHANGED_EVENT, SUPPORT_UNREAD_QUERY } from '@/lib/support';

/** The Support item in the sidebar, with the number of requests that have an unread reply. */
export function SupportNavLink({
  pathname,
  collapsed,
  icon,
  onNavigate,
}: {
  pathname: string;
  collapsed: boolean;
  icon: React.ReactNode;
  onNavigate?: () => void;
}) {
  const [unread, setUnread] = useState(0);
  const active = pathname === '/support' || pathname.startsWith('/support/');

  useEffect(() => {
    let cancelled = false;
    // Read after the page's own data, and kept for a minute so moving between pages
    // does not read it again (lib/frame-reads.ts).
    const load = (fresh: boolean) =>
      void frameQuery<{ supportUnreadCount: number }>('support:unread', 60_000, SUPPORT_UNREAD_QUERY, {}, { fresh }).then((result) => {
        if (!cancelled && result.data) setUnread(result.data.supportUnreadCount ?? 0);
      });
    const changed = () => load(true);
    load(false);
    window.addEventListener(SUPPORT_CHANGED_EVENT, changed);
    // A reply can arrive while the person works elsewhere.
    const timer = window.setInterval(changed, 120_000);
    return () => {
      cancelled = true;
      window.removeEventListener(SUPPORT_CHANGED_EVENT, changed);
      window.clearInterval(timer);
    };
  }, [pathname]);

  const label = unread === 1 ? '1 request with an unread reply' : `${unread} requests with unread replies`;
  return (
    <Link href="/support" className={`sidebar-link ${active ? 'active' : ''}`} title="Support" aria-current={active ? 'page' : undefined} onClick={onNavigate}>
      {icon}
      {!collapsed && <span className="sidebar-label">Support</span>}
      {unread > 0 && (collapsed ? <span className="sidebar-dot" aria-label={label} /> : <span className="sidebar-badge" aria-label={label}>{unread}</span>)}
    </Link>
  );
}
