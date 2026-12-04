'use client';

import { useTemporalStore } from '@/lib/store';
import { useSurfaceNavStore } from '@/lib/surface-nav';
import { getToday } from '@/lib/temporal';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, useEffect } from 'react';
import { AsOfDatePicker } from './AsOfDatePicker';
import { ViewScopePicker } from './ViewScopePicker';
import { ChatIcon } from './ChatIcon';
import { GlobalSearch } from './GlobalSearch';
import { TasksButton } from './TaskCenter';
import { GuideButton } from './GuidePanel';
import { GetHelpButton } from '@/components/support/GetHelpButton';
import { RecordViewSwitch } from './RecordWindow';

const CRUMB_LABELS: Record<string, string> = {
  funds: 'Funds',
  issuers: 'Issuers',
  securities: 'Securities',
  deals: 'Deals',
  investors: 'Investors',
  positions: 'Positions',
  prices: 'Prices',
  quality: 'Data Quality',
  reconcile: 'Reconcile',
  lists: 'Value Lists',
  intersections: 'Composite Entities',
  imports: 'Load data',
  merge: 'Entity Resolution',
  profile: 'Profile',
  resolve: 'Resolve',
  admin: 'Admin',
  entities: 'Entity Management',
  sources: 'Data Sources',
  attributes: 'Attributes',
  'expression-functions': 'Expression Functions',
  templates: 'Templates',
  'dq-rules': 'DQ Rules',
  compliance: 'Compliance',
  dashboards: 'Dashboards',
  narratives: 'Narratives',
  tenancy: 'Clients, Users & Roles',
  new: 'New',
  edit: 'Edit',
};

function crumbLabel(segment: string) {
  if (CRUMB_LABELS[segment]) return CRUMB_LABELS[segment];
  if (segment.length > 18) return 'Record';
  return segment
    .split('-')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');
}

export function TopBar() {
  const pathname = usePathname() || '/';
  const surfaceCrumbs = useSurfaceNavStore((state) => state.crumbs);
  const { chatOpen, toggleChat, asOfDate } = useTemporalStore();
  const [live, setLive] = useState(true);

  useEffect(() => {
    setLive(asOfDate === getToday());
  }, [asOfDate]);

  const entityCrumbs = pathname === '/'
    ? [{ href: '/', label: 'Home' }, { href: '/', label: 'Overview' }]
    : [
        { href: '/', label: 'Home' },
        ...pathname.split('/').filter(Boolean).reduce<Array<{ href: string; label: string }>>((items, segment, index) => {
          const prev = index === 0 ? '' : `/${pathname.split('/').filter(Boolean).slice(0, index).join('/')}`;
          // /s/<surface>: "s" is part of the address, not a page, so it gets no crumb.
          if (index === 0 && segment === 's') return items;
          items.push({ href: `${prev}/${segment}`, label: crumbLabel(segment) });
          return items;
        }, []),
      ];
  const crumbs = surfaceCrumbs?.length ? surfaceCrumbs : entityCrumbs;

  return (
    <div className="topbar">
      {/* Crumbs, then the record's view switch at the column's right end, beside the search. */}
      <div className="topbar-left">
        <nav className="topbar-crumbs" aria-label="Breadcrumb">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            return (
              <span key={`${crumb.href}-${crumb.label}`} className="topbar-crumb">
                {index > 0 && <span className="topbar-crumb-sep">/</span>}
                {last || !crumb.href ? (
                  <span className={last ? 'topbar-crumb-current' : undefined}>{crumb.label}</span>
                ) : (
                  <Link href={crumb.href}>{crumb.label}</Link>
                )}
              </span>
            );
          })}
        </nav>
        <RecordViewSwitch />
      </div>
      <GlobalSearch />
      <div className="topbar-right">
        <ViewScopePicker />
        <AsOfDatePicker />
        <div className={`status-pill ${live ? '' : 'is-historical'}`}>
          <span className="status-dot"></span>{live ? 'Live' : 'Historical'}
        </div>
        <GuideButton />
        <GetHelpButton />
        <TasksButton />
        <button
          className={`chat-launcher ${chatOpen ? 'active' : ''}`}
          onClick={toggleChat}
          aria-label={chatOpen ? 'Close assistant' : 'Open assistant'}
          aria-expanded={chatOpen}
          title={chatOpen ? 'Close assistant' : 'Open assistant'}
        >
          <ChatIcon className="chat-launcher-avatar" size={18} />
        </button>
      </div>
    </div>
  );
}