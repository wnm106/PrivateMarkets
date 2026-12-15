'use client';

import Link from 'next/link';
import { TaskBadge } from './TaskCenter';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { frameQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { nestDomainLinks } from '@/lib/domain-nav';
import { domainHref } from '@/lib/domain-routes';
import { filterByTools } from '@/lib/client-modules';
import { adminLinkAllowed, TOOL_FEATURES } from '@/lib/client-features';
import { omitSurfacesFromTools, surfaceLinkActive, type SurfaceNavLink } from '@/lib/surface-links';
import { BrandLogo } from './BrandLogo';
import { SupportNavLink } from '@/components/support/SupportNavLink';
import { UserMenu } from './UserMenu';
import { startsCollapsed } from '@/lib/sidebar-collapse';

interface DomainLink {
  code: string;
  name: string;
  href: string;
  /** Records the list shows: within the person's view scope when it narrows this type. */
  count: number;
  /** Every active record of the type, when the scope narrows it (shown in the tooltip). */
  allCount: number | null;
  groupName: string;
  groupOrder: number;
  displayOrder: number;
  parentCode: string | null;
  color: string;
}

// One list of tools for the sidebar and for the switches on Admin, Clients, Users & Roles.
const TOOLS = TOOL_FEATURES.filter((tool) => tool.place === 'tools');
// The Fund accounting section: the books first, then the surfaces that read them.
const FINANCE = TOOL_FEATURES.filter((tool) => tool.place === 'finance');

const ADMIN = [
  { href: '/admin/entities', label: 'Entity Management', icon: 'domains' },
  { href: '/admin/sources', label: 'Data Sources', icon: 'sources' },
  { href: '/admin/attributes', label: 'Attributes', icon: 'list' },
  { href: '/admin/templates/studio', label: 'Statement Studio', icon: 'chart' },
  { href: '/admin/expression-functions', label: 'Expression Functions', icon: 'list' },
  { href: '/admin/templates', label: 'Templates', icon: 'layers' },
  { href: '/admin/dq-rules', label: 'DQ Rules', icon: 'alert' },
  { href: '/admin/dashboards', label: 'Dashboards', icon: 'chart' },
  { href: '/admin/surfaces', label: 'Surface qualification', icon: 'layers' },
  { href: '/admin/surface-builder', label: 'Surface Builder', icon: 'layers' },
  { href: '/admin/experiences', label: 'Record Experiences', icon: 'domains' },
  { href: '/admin/record-surfaces', label: 'Record surfaces', icon: 'layers' },
  { href: '/admin/narratives', label: 'Narratives', icon: 'list' },
  { href: '/admin/skills', label: 'Skills', icon: 'list' },
  { href: '/admin/assistant-connections', label: 'Assistant connections', icon: 'nodes' },
  { href: '/admin/feeds', label: 'Feeds', icon: 'download' },
  { href: '/admin/document-templates', label: 'Document templates', icon: 'layers' },
  { href: '/admin/jobs', label: 'Jobs', icon: 'list' },
  { href: '/admin/api-tester', label: 'API tester', icon: 'nodes' },
  { href: '/admin/agent-usage', label: 'Agent usage', icon: 'chart' },
  { href: '/admin/agents', label: 'Agents', icon: 'nodes' },
  { href: '/admin/responsibilities', label: 'Responsibilities', icon: 'users' },
  { href: '/admin/tenancy', label: 'Clients, Users & Roles', icon: 'users' },
] as const;

const COLLAPSED_KEY = 'tapestr-nav-collapsed';
const TOOLS_KEY = 'tapestr-nav-tools';
// Domains (browse records by type) sits inside Tools, folded on its own. A new key, so the
// old top-level section's default of open does not carry over.
const DOMAINS_KEY = 'tapestr-nav-tools-domains';
const ADMIN_KEY = 'tapestr-nav-admin';
const FINANCE_KEY = 'tapestr-nav-finance';

type NavSection = 'finance' | 'tools' | 'admin';

function writeOpenSection(section: NavSection | null) {
  try {
    localStorage.setItem(TOOLS_KEY, section === 'tools' ? '1' : '0');
    localStorage.setItem(ADMIN_KEY, section === 'admin' ? '1' : '0');
    localStorage.setItem(FINANCE_KEY, section === 'finance' ? '1' : '0');
  } catch {
    /* Storage can be unavailable in private modes. */
  }
}

function readOpenSection(): NavSection | null {
  const tools = localStorage.getItem(TOOLS_KEY) !== '0';
  const admin = localStorage.getItem(ADMIN_KEY) === '1';
  const finance = localStorage.getItem(FINANCE_KEY) === '1';
  const open: NavSection[] = [];
  if (finance) open.push('finance');
  if (tools) open.push('tools');
  if (admin) open.push('admin');
  const chosen = open[0] ?? null;
  if (open.length > 1) writeOpenSection(chosen);
  return chosen;
}

function writeDomainsOpen(open: boolean) {
  try {
    localStorage.setItem(DOMAINS_KEY, open ? '1' : '0');
  } catch {
    /* Storage can be unavailable in private modes. */
  }
}

function navActive(pathname: string, href: string, exact = false) {
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

function toolActive(pathname: string, href: string) {
  if (href === '/fund-surface' && /^\/funds\/[^/]+\/overview\/?$/.test(pathname)) return true;
  return navActive(pathname, href);
}

function adminLinkActive(pathname: string, href: string) {
  if (href === '/admin/templates' && (pathname === '/admin/templates/studio' || pathname.startsWith('/admin/templates/studio/'))) {
    return false;
  }
  return navActive(pathname, href);
}

function NavIcon({ name }: { name: string }) {
  const props = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'home':
      return (
        <svg {...props}>
          <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />
        </svg>
      );
    case 'domains':
      return (
        <svg {...props}>
          <path d="M4 7h7v6H4zM13 7h7v4h-7zM13 13h7v4h-7zM4 15h7v4H4z" />
        </svg>
      );
    case 'sources':
      return (
        <svg {...props}>
          <ellipse cx="12" cy="6" rx="7" ry="3" />
          <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
          <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...props}>
          <path d="M12 4 3.5 19h17L12 4z" />
          <path d="M12 10v4" />
          <path d="M12 17h.01" />
        </svg>
      );
    case 'list':
      return (
        <svg {...props}>
          <path d="M9 6h11M9 12h11M9 18h11" />
          <path d="M4 6h.01M4 12h.01M4 18h.01" />
        </svg>
      );
    case 'chart':
      return (
        <svg {...props}>
          <path d="M4 19V5" />
          <path d="M4 19h16" />
          <path d="m7 14 4-4 3 3 5-6" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...props}>
          <path d="m12 3 9 5-9 5-9-5 9-5z" />
          <path d="m3 12 9 5 9-5" />
          <path d="m3 17 9 5 9-5" />
        </svg>
      );
    case 'nodes':
      return (
        <svg {...props}>
          <circle cx="6" cy="7" r="2.2" />
          <circle cx="18" cy="7" r="2.2" />
          <circle cx="12" cy="17" r="2.2" />
          <path d="M8 8.2 10.6 15M16 8.2 13.4 15" />
        </svg>
      );
    case 'download':
      return (
        <svg {...props}>
          <path d="M12 4v11" />
          <path d="m7 11 5 5 5-5" />
          <path d="M5 20h14" />
        </svg>
      );
    case 'gear':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6" />
        </svg>
      );
    case 'help':
      return (
        <svg {...props}>
          <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 20 12z" />
          <path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 2-2.2 3.2" />
          <path d="M12 16.2h.01" />
        </svg>
      );
    case 'users':
      return (
        <svg {...props}>
          <circle cx="9" cy="8" r="2.4" />
          <path d="M4.5 18.5c.6-2.4 2.4-3.7 4.5-3.7s3.9 1.3 4.5 3.7" />
          <circle cx="16.2" cy="9" r="1.8" />
          <path d="M15.2 14.8c1.6.3 2.8 1.3 3.4 3.2" />
        </svg>
      );
    default:
      return null;
  }
}

type SidebarDomainType = {
  domainCode: string;
  domainName: string;
  isActive: boolean;
  displayOrder: number;
  parentDomainCode?: string | null;
  group?: { groupName: string; color: string; displayOrder: number } | null;
};
const SIDEBAR_TYPES_TTL_MS = 5 * 60_000;
/** Record counts and open exceptions are kept this long between pages. */
const SIDEBAR_COUNTS_TTL_MS = 30_000;
let sidebarTypes: { at: number; data: { domainTypes: SidebarDomainType[] } } | null = null;

export function AppSidebar({
  surfaceLinks = [],
  enabledToolHrefs = null,
}: {
  surfaceLinks?: SurfaceNavLink[];
  enabledToolHrefs?: readonly string[] | null;
}) {
  const pathname = usePathname() || '/';
  const tools = useMemo(() => {
    const visible = omitSurfacesFromTools(TOOLS, surfaceLinks);
    if (!enabledToolHrefs) return visible;
    const allowed = new Set(filterByTools(visible, { restricted: true, surfaces: [], tools: enabledToolHrefs }).map((tool) => tool.href));
    return visible.filter((tool) => tool.alwaysOn || allowed.has(tool.href));
  }, [surfaceLinks, enabledToolHrefs]);
  // Fund accounting: the finance tools the client has, then the finance surfaces. A surface that has
  // taken over a tool's page (Reconciliation) shows once, as the surface.
  const financeSurfaces = useMemo(() => surfaceLinks.filter((surface) => surface.area === 'finance'), [surfaceLinks]);
  const topSurfaces = useMemo(() => surfaceLinks.filter((surface) => !surface.area), [surfaceLinks]);
  const financeTools = useMemo(() => {
    const visible = omitSurfacesFromTools(FINANCE, surfaceLinks);
    if (!enabledToolHrefs) return visible;
    return visible.filter((tool) => enabledToolHrefs.includes(tool.href));
  }, [surfaceLinks, enabledToolHrefs]);
  const financeLinks = useMemo(() => [
    ...financeTools.map((tool) => ({ key: tool.href, href: tool.href, label: tool.label, icon: tool.icon, active: (pathname: string) => toolActive(pathname, tool.href) })),
    ...financeSurfaces.map((surface) => ({ key: surface.code, href: surface.href, label: surface.label, icon: surface.icon, active: (pathname: string) => surfaceLinkActive(pathname, surface) })),
  ], [financeTools, financeSurfaces]);
  const adminLinks = useMemo(() => ADMIN.filter((item) => adminLinkAllowed(item.href, enabledToolHrefs)), [enabledToolHrefs]);
  const [collapsed, setCollapsed] = useState(false);
  const [openSection, setOpenSection] = useState<NavSection | null>('tools');
  const [domainsOpen, setDomainsOpen] = useState(false);
  const [domains, setDomains] = useState<DomainLink[]>([]);
  const [openExceptions, setOpenExceptions] = useState(0);

  useEffect(() => {
    try {
      setCollapsed(startsCollapsed(localStorage.getItem(COLLAPSED_KEY), window.innerWidth));
      setOpenSection(readOpenSection());
      setDomainsOpen(localStorage.getItem(DOMAINS_KEY) === '1');
    } catch {
      /* Storage can be unavailable in private modes. */
    }
  }, []);

  const viewScopeVersion = useTemporalStore((state) => state.viewScopeVersion);
  const load = useCallback(async () => {
    // Entity types and their groups change only when an administrator edits them, so they
    // are kept for a few minutes and read fresh on the admin pages. Record counts and open
    // exceptions move as people work: they are kept for half a minute, so moving between
    // pages does not read them again each time. All three are read after the page's own
    // data (lib/frame-reads.ts), so the sidebar never holds a page up.
    const onAdmin = pathname.startsWith('/admin');
    const typesFresh = !!sidebarTypes && Date.now() - sidebarTypes.at < SIDEBAR_TYPES_TTL_MS && !onAdmin;
    const [typesResult, countsResult, exceptionsResult] = await Promise.all([
      typesFresh
        ? Promise.resolve({ data: sidebarTypes!.data, error: undefined })
        : frameQuery<{ domainTypes: SidebarDomainType[] }>(
            'sidebar:types',
            SIDEBAR_TYPES_TTL_MS,
            `query SidebarDomainTypes {
              domainTypes {
                domainCode
                domainName
                isActive
                displayOrder
                parentDomainCode
                group { groupName color displayOrder }
              }
            }`,
            {},
            { fresh: onAdmin }
          ),
      frameQuery<{ domainRecordCounts: Array<{ domainCode: string; totalCount: number; scopedCount: number | null }> }>(
        `sidebar:counts:${viewScopeVersion}`,
        SIDEBAR_COUNTS_TTL_MS,
        `query SidebarDomainCounts {
          domainRecordCounts { domainCode totalCount scopedCount }
        }`
      ),
      frameQuery<{ openExceptions: { totalCount: number } }>(
        `sidebar:exceptions:${viewScopeVersion}`,
        SIDEBAR_COUNTS_TTL_MS,
        `query SidebarExceptions {
          openExceptions: dqExceptions(filter: { status: OPEN }, pagination: { first: 1 }) {
            totalCount
          }
        }`
      ),
    ]);
    if (!typesFresh && !typesResult.error && typesResult.data) sidebarTypes = { at: Date.now(), data: typesResult.data };
    const domainsResult = {
      error: typesResult.error || countsResult.error,
      data: typesResult.data && countsResult.data ? { ...typesResult.data, ...countsResult.data } : null,
    };
    if (!domainsResult.error && domainsResult.data) {
      const counts: Record<string, number> = {};
      const allCounts: Record<string, number> = {};
      for (const row of domainsResult.data.domainRecordCounts || []) {
        // A type the view scope narrows counts what its list shows; the full count goes in the tooltip.
        counts[row.domainCode] = row.scopedCount ?? row.totalCount ?? 0;
        if (row.scopedCount != null) allCounts[row.domainCode] = row.totalCount || 0;
      }
      setDomains(
        (domainsResult.data.domainTypes || [])
          .filter((domain) => domain.isActive)
          .map((domain) => ({
            code: domain.domainCode,
            name: domain.domainName,
            href: domainHref(domain.domainCode),
            count: counts[domain.domainCode] || 0,
            allCount: allCounts[domain.domainCode] ?? null,
            groupName: domain.group?.groupName || 'Other',
            groupOrder: domain.group?.displayOrder ?? 9999,
            displayOrder: domain.displayOrder || 0,
            parentCode: domain.parentDomainCode || null,
            color: domain.group?.color || '#6b7280',
          }))
      );
    }
    if (!exceptionsResult.error && exceptionsResult.data) {
      setOpenExceptions(exceptionsResult.data.openExceptions?.totalCount || 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new view scope changes the counts
  }, [pathname, viewScopeVersion]);

  useEffect(() => {
    load();
  }, [load]);

  const domainRows = useMemo(() => nestDomainLinks(domains), [domains]);

  const onDomainPage = navActive(pathname, '/knowledge-graph') || domains.some((domain) => navActive(pathname, domain.href));

  useEffect(() => {
    if (pathname.startsWith('/admin')) {
      setOpenSection('admin');
      writeOpenSection('admin');
    } else if (financeLinks.some((link) => link.active(pathname))) {
      // A page of the section opened from a link or a reload shows where it sits.
      setOpenSection('finance');
      writeOpenSection('finance');
    } else if (onDomainPage) {
      // A record list opened from a link or a reload shows where it sits: Tools, then Domains.
      setOpenSection('tools');
      writeOpenSection('tools');
      setDomainsOpen(true);
      writeDomainsOpen(true);
    }
  }, [pathname, financeLinks, onDomainPage]);

  const toggleDomains = () => {
    setDomainsOpen((current) => {
      writeDomainsOpen(!current);
      return !current;
    });
  };

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const toggleSection = (section: NavSection) => {
    if (collapsed) {
      setCollapsed(false);
      setOpenSection(section);
      try {
        localStorage.setItem(COLLAPSED_KEY, '0');
      } catch {
        /* ignore */
      }
      writeOpenSection(section);
      return;
    }
    setOpenSection((current) => {
      const next = current === section ? null : section;
      writeOpenSection(next);
      return next;
    });
  };

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`} aria-label="Main">
      <div className="sidebar-brand">
        {collapsed ? (
          <button
            type="button"
            className="sidebar-logo is-mark"
            onClick={toggleCollapsed}
            aria-label="Expand menu"
            title="Expand menu"
          >
            <BrandLogo size={28} />
          </button>
        ) : (
          <Link href="/" className="sidebar-logo" title="Home">
            <BrandLogo size={30} />
          </Link>
        )}
        {!collapsed && (
          <button
            type="button"
            className="sidebar-toggle"
            onClick={toggleCollapsed}
            aria-label="Collapse menu"
            title="Collapse menu"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
              <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
              <path d="M9 4.5v15" />
            </svg>
          </button>
        )}
      </div>

      <nav className="sidebar-nav">
        <Link
          href="/"
          className={`sidebar-link ${navActive(pathname, '/', true) ? 'active' : ''}`}
          title="Home"
          aria-current={navActive(pathname, '/', true) ? 'page' : undefined}
        >
          <NavIcon name="home" />
          {!collapsed && <span className="sidebar-label">Home</span>}
        </Link>

        {topSurfaces.map((surface) => (
          <Link
            key={surface.code}
            href={surface.href}
            className={`sidebar-link ${surfaceLinkActive(pathname, surface) ? 'active' : ''}`}
            title={surface.label}
            aria-current={surfaceLinkActive(pathname, surface) ? 'page' : undefined}
          >
            <NavIcon name={surface.icon} />
            {!collapsed && <span className="sidebar-label">{surface.label}</span>}
          </Link>
        ))}

        {financeLinks.length > 0 && (
          <>
            <button
              type="button"
              className={`sidebar-link sidebar-section ${openSection === 'finance' && !collapsed ? 'open' : ''} ${collapsed && financeLinks.some((link) => link.active(pathname)) ? 'active' : ''}`}
              onClick={() => toggleSection('finance')}
              aria-expanded={!collapsed && openSection === 'finance'}
              title="Fund accounting"
            >
              <NavIcon name="chart" />
              {!collapsed && <span className="sidebar-label">Fund accounting</span>}
              {!collapsed && (
                <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              )}
            </button>
            {!collapsed && openSection === 'finance' && (
              <div className="sidebar-sub">
                {financeLinks.map((link) => (
                  <Link
                    key={link.key}
                    href={link.href}
                    className={`sidebar-sublink ${link.active(pathname) ? 'active' : ''}`}
                    title={link.label}
                    aria-current={link.active(pathname) ? 'page' : undefined}
                  >
                    <NavIcon name={link.icon} />
                    <span className="sidebar-label">{link.label}</span>
                  </Link>
                ))}
              </div>
            )}
          </>
        )}

        {(enabledToolHrefs === null || enabledToolHrefs.includes('/quality')) && (
        <Link
          href="/quality"
          className={`sidebar-link ${navActive(pathname, '/quality') ? 'active' : ''}`}
          title="Data Quality"
          aria-current={navActive(pathname, '/quality') ? 'page' : undefined}
        >
          <NavIcon name="alert" />
          {!collapsed && <span className="sidebar-label">Data Quality</span>}
          {openExceptions > 0 && (
            <span className={collapsed ? 'sidebar-dot' : 'sidebar-badge'}>{collapsed ? '' : openExceptions.toLocaleString()}</span>
          )}
        </Link>
        )}

        <SupportNavLink pathname={pathname} collapsed={collapsed} icon={<NavIcon name="help" />} />

        <div className="sidebar-tools">
          <button
            type="button"
            className={`sidebar-link sidebar-section ${openSection === 'tools' && !collapsed ? 'open' : ''} ${collapsed && (tools.some((tool) => toolActive(pathname, tool.href)) || onDomainPage) ? 'active' : ''}`}
            onClick={() => toggleSection('tools')}
            aria-expanded={!collapsed && openSection === 'tools'}
            title="Tools"
          >
            <NavIcon name="layers" />
            {!collapsed && <span className="sidebar-label">Tools</span>}
            {/* When the tools are folded away, the task count shows on the section, so it is never hidden. */}
            {(collapsed || openSection !== 'tools') && tools.some((tool) => tool.href === '/workflows') && <TaskBadge collapsed={collapsed} />}
            {!collapsed && (
              <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <path d="m6 9 6 6 6-6" />
              </svg>
            )}
          </button>
          {!collapsed && openSection === 'tools' && (
            <div className="sidebar-sub">
              {tools.map((tool) => (
                <Link
                  key={tool.href}
                  href={tool.href}
                  className={`sidebar-sublink ${toolActive(pathname, tool.href) ? 'active' : ''}`}
                  title={tool.label}
                  aria-current={toolActive(pathname, tool.href) ? 'page' : undefined}
                >
                  <NavIcon name={tool.icon} />
                  <span className="sidebar-label">{tool.label}</span>
                  {tool.href === '/workflows' && <TaskBadge collapsed={false} />}
                </Link>
              ))}
              <button
                type="button"
                className={`sidebar-sublink sidebar-section ${domainsOpen ? 'open' : ''}`}
                onClick={toggleDomains}
                aria-expanded={domainsOpen}
                title="Domains: browse records by type"
              >
                <NavIcon name="domains" />
                <span className="sidebar-label">Domains</span>
                <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {domainsOpen && (
                <div className="sidebar-sub">
                  <Link
                    href="/knowledge-graph"
                    className={`sidebar-sublink sidebar-popout ${navActive(pathname, '/knowledge-graph') ? 'active' : ''}`}
                    aria-current={navActive(pathname, '/knowledge-graph') ? 'page' : undefined}
                    title="See how entity types, relationships, sources and time fit together, as tables and as a 3D graph"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="6" cy="7" r="2.4" />
                      <circle cx="18" cy="6" r="2.4" />
                      <circle cx="12" cy="18" r="2.4" />
                      <path d="M8.2 8l2.4 7.6M15.9 7.7l-2.7 8M8.4 7h7.2" />
                    </svg>
                    <span className="sidebar-label">Knowledge graph</span>
                  </Link>
                  {domainRows.length === 0 && <div className="sidebar-empty">No domains yet</div>}
                  {domainRows.map(({ domain, depth, showGroup }) => (
                    <div key={domain.code}>
                      {showGroup && <div className="sidebar-group">{domain.groupName}</div>}
                      <Link
                        href={domain.href}
                        className={`sidebar-sublink ${navActive(pathname, domain.href) ? 'active' : ''}`}
                        style={{ paddingLeft: 8 + depth * 14 }}
                        title={domain.allCount != null
                          ? `${domain.name}: ${domain.count.toLocaleString()} in your scope, ${domain.allCount.toLocaleString()} in all`
                          : domain.name}
                        aria-current={navActive(pathname, domain.href) ? 'page' : undefined}
                      >
                        <span className="sidebar-mark" style={{ background: domain.color }} />
                        <span className="sidebar-label">{domain.name}</span>
                        <span className="sidebar-count">{domain.count.toLocaleString()}</span>
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="sidebar-tools">
          <button
            type="button"
            className={`sidebar-link sidebar-section ${openSection === 'admin' && !collapsed ? 'open' : ''} ${collapsed && (adminLinks.some((item) => adminLinkActive(pathname, item.href))) ? 'active' : ''}`}
            onClick={() => toggleSection('admin')}
            aria-expanded={!collapsed && openSection === 'admin'}
            title="Admin"
          >
            <NavIcon name="gear" />
            {!collapsed && <span className="sidebar-label">Admin</span>}
            {!collapsed && (
              <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <path d="m6 9 6 6 6-6" />
              </svg>
            )}
          </button>
          {!collapsed && openSection === 'admin' && (
            <div className="sidebar-sub">
              {adminLinks.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`sidebar-sublink ${adminLinkActive(pathname, item.href) ? 'active' : ''}`}
                  title={item.label}
                  aria-current={adminLinkActive(pathname, item.href) ? 'page' : undefined}
                >
                  <NavIcon name={item.icon} />
                  <span className="sidebar-label">{item.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </nav>

      <div className="sidebar-footer">
        <UserMenu
          variant="sidebar"
          showLabel={!collapsed}
          anchor={collapsed ? 'side' : 'up-start'}
        />
      </div>
    </aside>
  );
}
