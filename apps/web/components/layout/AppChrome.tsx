'use client';

import { Suspense, useCallback, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { routeChatContext } from '@/lib/page-context';
import { SignedOutGate } from '@/components/auth/SignedOutGate';
import { TopBar } from './TopBar';
import { AppSidebar } from './AppSidebar';
import { ChatPanel } from './ChatPanel';
import { TaskWatcher } from './TaskCenter';
import { LivePage } from './LivePage';
import { ResumeLastClient } from './ResumeLastClient';
import { ChooseClientNotice } from './ChooseClientNotice';
import { RecordWindow } from './RecordWindow';
import { useStickHeight } from './StickHeight';
import { AttributeInspectProvider } from '@/components/detail/AttributeInspect';
import type { SurfaceNavLink } from '@/lib/surface-links';
import type { RecordSurfaceLink } from '@/lib/record-surfaces';

/** Routes rendered without the authenticated application chrome. */
const BARE_PATHS = ['/welcome', '/login', '/no-access', '/portal', '/excel', '/oauth', '/chat'];

export function AppChrome({
  children,
  surfaceLinks = [],
  enabledToolHrefs = null,
  recordSurfaces = [],
}: {
  children: React.ReactNode;
  surfaceLinks?: SurfaceNavLink[];
  /** Null keeps every tool. A list is the curated client's saved tools. */
  enabledToolHrefs?: readonly string[] | null;
  /** Entity types whose records open on a surface for this client. */
  recordSurfaces?: readonly RecordSurfaceLink[];
}) {
  const pathname = usePathname() || '/';
  const routeContext = useMemo(() => routeChatContext(pathname), [pathname]);
  const bare = BARE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const [leaving, setLeaving] = useState(false);
  const markLeaving = useCallback(() => setLeaving(true), []);
  const scroller = useRef<HTMLElement>(null);
  useStickHeight(scroller, !bare && !leaving);

  const shell = (
    <div className="app-frame">
      <ResumeLastClient />
      {/* The assistant is a flex sibling of the page content, so opening it
          compresses the page rather than overlaying it. */}
      <div className="app-shell">
        <AppSidebar surfaceLinks={surfaceLinks} enabledToolHrefs={enabledToolHrefs} />
        <div className="app-shell-main">
          <TopBar />
          <ChooseClientNotice />
          {/* Before the page, so a page that publishes its own data stays in front. */}
          <LivePage route={routeContext} />
          <main className="main" ref={scroller}>
            <Suspense fallback={children}>
              <RecordWindow surfaces={recordSurfaces}>{children}</RecordWindow>
            </Suspense>
          </main>
        </div>
        <ChatPanel context={routeContext} />
      </div>
      <TaskWatcher />
    </div>
  );

  return (
    <AttributeInspectProvider>
      <SignedOutGate onLeave={bare ? undefined : markLeaving} />
      {bare ? children : leaving ? null : shell}
    </AttributeInspectProvider>
  );
}
