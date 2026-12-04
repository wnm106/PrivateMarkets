'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { SUPPORT_CHANGED_EVENT, SUPPORT_UNREAD_QUERY } from '@/lib/support';

/** The Support item in the sidebar, with the number of requests that have an unread reply. */
export function SupportNavLink({ pathname, collapsed, icon }: { pathname: string; collapsed: boolean; icon: React.ReactNode }) {
  const [unread, setUnread] = useState(0);
  const active = pathname === '/support' || pathname.startsWith('/support/');

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      void graphqlQuery<{ supportUnreadCount: number }>(SUPPORT_UNREAD_QUERY, {}, 'network-only').then((result) => {
        if (!cancelled) setUnread(result.data?.supportUnreadCount ?? 0);
      });
    load();
    window.addEventListener(SUPPORT_CHANGED_EVENT, load);
    // A reply can arrive while the person works elsewhere.
    const timer = window.setInterval(load, 120_000);
    return () => {
      cancelled = true;
      window.removeEventListener(SUPPORT_CHANGED_EVENT, load);
      window.clearInterval(timer);
    };
  }, [pathname]);

  const label = unread === 1 ? '1 request with an unread reply' : `${unread} requests with unread replies`;
  return (
    <Link href="/support" className={`sidebar-link ${active ? 'active' : ''}`} title="Support" aria-current={active ? 'page' : undefined}>
      {icon}
      {!collapsed && <span className="sidebar-label">Support</span>}
      {unread > 0 && (collapsed ? <span className="sidebar-dot" aria-label={label} /> : <span className="sidebar-badge" aria-label={label}>{unread}</span>)}
    </Link>
  );
}
