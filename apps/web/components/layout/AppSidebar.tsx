'use client';

import Link from 'next/link';
import { TaskBadge } from './TaskCenter';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { frameQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { nestDomainLinks } from '@/lib/domain-nav';
import { filterDomainRows, filterMenuSection, menuLabelMatches } from '@/lib/sidebar-search';
import { domainHref } from '@/lib/domain-routes';
import { filterByTools } from '@/lib/client-modules';
import { adminLinkAllowed, TOOL_FEATURES } from '@/lib/client-features';
import { omitSurfacesFromTools, surfaceLinkActive, type SurfaceNavLink } from '@/lib/surface-links';
import { BrandLogo } from './BrandLogo';
import { SupportNavLink } from '@/components/support/SupportNavLink';
import { UserMenu } from './UserMenu';
import { startsCollapsed } from '@/lib/sidebar-collapse';
import { ADMIN_LINKS, navIcon, sortByNav, surfaceNavKey } from '@/lib/nav-catalog';
import { NavIcon } from './NavIcon';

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

// Icon, order and the labels come from the navigation catalog (lib/nav-catalog.ts).
const ADMIN = sortByNav(
  ADMIN_LINKS.map((item) => ({ ...item, icon: navIcon(item.href) })),
  (item) => item.href,
);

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
  const financeLinks = useMemo(() => sortByNav([
    ...financeTools.map((tool) => ({ key: tool.href, href: tool.href, label: tool.label, icon: tool.icon, active: (pathname: string) => toolActive(pathname, tool.href), navKey: tool.href })),
    ...financeSurfaces.map((surface) => ({ key: surface.code, navKey: surfaceNavKey(surface.code), href: surface.href, label: surface.label, icon: surface.icon, active: (pathname: string) => surfaceLinkActive(pathname, surface) })),
  ], (link) => link.navKey), [financeTools, financeSurfaces]);
  const adminLinks = useMemo(() => ADMIN.filter((item) => adminLinkAllowed(item.href, enabledToolHrefs)), [enabledToolHrefs]);
  const [collapsed, setCollapsed] = useState(false);
  const [openSection, setOpenSection] = useState<NavSection | null>('tools');
  const [domainsOpen, setDomainsOpen] = useState(false);
  const [domains, setDomains] = useState<DomainLink[]>([]);
  const [openExceptions, setOpenExceptions] = useState(0);
  const [search, setSearch] = useState('');
  const [focusSearch, setFocusSearch] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      setCollapsed(startsCollapsed(localStorage.getItem(COLLAPSED_KEY), window.innerWidth));
      setOpenSection(readOpenSection());
      setDomainsOpen(localStorage.getItem(DOMAINS_KEY) === '1');
    } catch {
      /* Storage can be unavailable in private modes. */
    }
  }, []);

  useEffect(() => {
    if (!collapsed && focusSearch) {
      searchInputRef.current?.focus();
      setFocusSearch(false);
    }
  }, [collapsed, focusSearch]);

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

  const trimmedSearch = search.trim();
  const searching = !collapsed && trimmedSearch.length > 0;

  const homeMatches = !searching || menuLabelMatches('Home', trimmedSearch);
  const visibleTopSurfaces = searching
    ? topSurfaces.filter((surface) => menuLabelMatches(surface.label, trimmedSearch))
    : topSurfaces;
  const qualityAllowed = enabledToolHrefs === null || enabledToolHrefs.includes('/quality');
  const qualityMatches = qualityAllowed && (!searching || menuLabelMatches('Data Quality', trimmedSearch));
  const supportMatches = !searching || menuLabelMatches('Support', trimmedSearch);

  const financeMatch = searching ? filterMenuSection('Fund accounting', financeLinks, trimmedSearch) : null;
  const visibleFinanceLinks = searching ? financeMatch?.items ?? [] : financeLinks;
  const showFinance = financeLinks.length > 0 && (!searching || financeMatch !== null);
  const financeOpen = showFinance && !collapsed && (searching || openSection === 'finance');

  const adminMatch = searching ? filterMenuSection('Admin', adminLinks, trimmedSearch) : null;
  const visibleAdminLinks = searching ? adminMatch?.items ?? [] : adminLinks;
  const showAdmin = !searching || adminMatch !== null;
  const adminOpen = showAdmin && !collapsed && (searching || openSection === 'admin');

  const toolsLabelMatched = searching && menuLabelMatches('Tools', trimmedSearch);
  const visibleTools = searching
    ? (toolsLabelMatched ? tools : tools.filter((tool) => menuLabelMatches(tool.label, trimmedSearch)))
    : tools;
  const domainsLabelMatched = searching && menuLabelMatches('Domains', trimmedSearch);
  const dataFabricMatches = searching && menuLabelMatches('Data Fabric', trimmedSearch);
  const showAllDomains = !searching || toolsLabelMatched || domainsLabelMatched;
  const visibleDomainRows = filterDomainRows(domainRows, trimmedSearch, showAllDomains);
  const showDataFabric = !searching || showAllDomains || dataFabricMatches;
  const showDomainsSub = searching
    ? toolsLabelMatched || domainsLabelMatched || dataFabricMatches || visibleDomainRows.length > 0
    : domainsOpen;
  const showTools = !searching || toolsLabelMatched || visibleTools.length > 0 || showDomainsSub;
  const toolsOpen = showTools && !collapsed && (searching || openSection === 'tools');

  const noSearchResults = searching
    && !homeMatches
    && visibleTopSurfaces.length === 0
    && !qualityMatches
    && !supportMatches
    && !showFinance
    && !showTools
    && !showAdmin;

  const clearSearch = () => setSearch('');

  const openFromSearch = (section: NavSection, domains = false) => {
    setSearch('');
    setOpenSection(section);
    writeOpenSection(section);
    if (domains) {
      setDomainsOpen(true);
      writeDomainsOpen(true);
    }
  };

  const onDomainPage = navActive(pathname, '/data-fabric') || domains.some((domain) => navActive(pathname, domain.href));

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

      {!collapsed ? (
        <div className="sidebar-search">
          <div className="sidebar-search-field">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={searchInputRef}
              type="search"
              value={search}
              placeholder="Search menu"
              aria-label="Search menu"
              spellCheck={false}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setSearch('');
                  event.currentTarget.blur();
                }
              }}
            />
            {search && (
              <button
                type="button"
                className="sidebar-search-clear"
                aria-label="Clear menu search"
                title="Clear search"
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="sidebar-search-collapsed">
          <button
            type="button"
            className="sidebar-search-toggle"
            aria-label="Search menu"
            title="Search menu"
            onClick={() => {
              setFocusSearch(true);
              setCollapsed(false);
              try {
                localStorage.setItem(COLLAPSED_KEY, '0');
              } catch {
                /* ignore */
              }
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </button>
        </div>
      )}

      <nav className="sidebar-nav">
        {homeMatches && (
          <Link
            href="/"
            className={`sidebar-link ${navActive(pathname, '/', true) ? 'active' : ''}`}
            title="Home"
            aria-current={navActive(pathname, '/', true) ? 'page' : undefined}
            onClick={searching ? clearSearch : undefined}
          >
            <NavIcon name="home" />
            {!collapsed && <span className="sidebar-label">Home</span>}
          </Link>
        )}

        {visibleTopSurfaces.map((surface) => (
          <Link
            key={surface.code}
            href={surface.href}
            className={`sidebar-link ${surfaceLinkActive(pathname, surface) ? 'active' : ''}`}
            title={surface.label}
            aria-current={surfaceLinkActive(pathname, surface) ? 'page' : undefined}
            onClick={searching ? clearSearch : undefined}
          >
            <NavIcon name={surface.icon} />
            {!collapsed && <span className="sidebar-label">{surface.label}</span>}
          </Link>
        ))}

        {showFinance && (
          <>
            <button
              type="button"
              className={`sidebar-link sidebar-section ${financeOpen ? 'open' : ''} ${collapsed && financeLinks.some((link) => link.active(pathname)) ? 'active' : ''}`}
              onClick={() => (searching ? openFromSearch('finance') : toggleSection('finance'))}
              aria-expanded={financeOpen}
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
            {financeOpen && (
              <div className="sidebar-sub">
                {visibleFinanceLinks.map((link) => (
                  <Link
                    key={link.key}
                    href={link.href}
                    className={`sidebar-sublink ${link.active(pathname) ? 'active' : ''}`}
                    title={link.label}
                    aria-current={link.active(pathname) ? 'page' : undefined}
                    onClick={searching ? clearSearch : undefined}
                  >
                    <NavIcon name={link.icon} />
                    <span className="sidebar-label">{link.label}</span>
                  </Link>
                ))}
              </div>
            )}
          </>
        )}

        {qualityMatches && (
        <Link
          href="/quality"
          className={`sidebar-link ${navActive(pathname, '/quality') ? 'active' : ''}`}
          title="Data Quality"
          aria-current={navActive(pathname, '/quality') ? 'page' : undefined}
          onClick={searching ? clearSearch : undefined}
        >
          <NavIcon name="alert" />
          {!collapsed && <span className="sidebar-label">Data Quality</span>}
          {openExceptions > 0 && (
            <span className={collapsed ? 'sidebar-dot' : 'sidebar-badge'}>{collapsed ? '' : openExceptions.toLocaleString()}</span>
          )}
        </Link>
        )}

        {supportMatches && (
          <SupportNavLink pathname={pathname} collapsed={collapsed} icon={<NavIcon name="help" />} onNavigate={searching ? clearSearch : undefined} />
        )}

        {showTools && (
        <div className="sidebar-tools">
          <button
            type="button"
            className={`sidebar-link sidebar-section ${toolsOpen ? 'open' : ''} ${collapsed && (tools.some((tool) => toolActive(pathname, tool.href)) || onDomainPage) ? 'active' : ''}`}
            onClick={() => (searching ? openFromSearch('tools') : toggleSection('tools'))}
            aria-expanded={toolsOpen}
            title="Tools"
          >
            <NavIcon name="layers" />
            {!collapsed && <span className="sidebar-label">Tools</span>}
            {/* When the tools are folded away, the task count shows on the section, so it is never hidden. */}
            {(collapsed || !toolsOpen) && tools.some((tool) => tool.href === '/workflows') && <TaskBadge collapsed={collapsed} />}
            {!collapsed && (
              <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <path d="m6 9 6 6 6-6" />
              </svg>
            )}
          </button>
          {toolsOpen && (
            <div className="sidebar-sub">
              {visibleTools.map((tool) => (
                <Link
                  key={tool.href}
                  href={tool.href}
                  className={`sidebar-sublink ${toolActive(pathname, tool.href) ? 'active' : ''}`}
                  title={tool.label}
                  aria-current={toolActive(pathname, tool.href) ? 'page' : undefined}
                  onClick={searching ? clearSearch : undefined}
                >
                  <NavIcon name={tool.icon} />
                  <span className="sidebar-label">{tool.label}</span>
                  {tool.href === '/workflows' && <TaskBadge collapsed={false} />}
                </Link>
              ))}
              {(!searching || showDomainsSub) && (
                <button
                  type="button"
                  className={`sidebar-sublink sidebar-section ${showDomainsSub ? 'open' : ''}`}
                  onClick={() => (searching ? openFromSearch('tools', true) : toggleDomains())}
                  aria-expanded={showDomainsSub}
                  title="Domains: browse records by type"
                >
                  <NavIcon name="domains" />
                  <span className="sidebar-label">Domains</span>
                  <svg className="sidebar-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              )}
              {showDomainsSub && (
                <div className="sidebar-sub">
                  {showDataFabric && (
                    <Link
                      href="/data-fabric"
                      className={`sidebar-sublink sidebar-popout ${navActive(pathname, '/data-fabric') ? 'active' : ''}`}
                      aria-current={navActive(pathname, '/data-fabric') ? 'page' : undefined}
                      title="See how entity types, relationships, sources and time fit together, as tables and as a 3D graph"
                      onClick={searching ? clearSearch : undefined}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <circle cx="6" cy="7" r="2.4" />
                        <circle cx="18" cy="6" r="2.4" />
                        <circle cx="12" cy="18" r="2.4" />
                        <path d="M8.2 8l2.4 7.6M15.9 7.7l-2.7 8M8.4 7h7.2" />
                      </svg>
                      <span className="sidebar-label">Data Fabric</span>
                    </Link>
                  )}
                  {visibleDomainRows.length === 0 && domains.length === 0 && <div className="sidebar-empty">No domains yet</div>}
                  {visibleDomainRows.map(({ domain, depth, showGroup }) => (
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
                        onClick={searching ? clearSearch : undefined}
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
        )}

        {showAdmin && (
        <div className="sidebar-tools">
          <button
            type="button"
            className={`sidebar-link sidebar-section ${adminOpen ? 'open' : ''} ${collapsed && (adminLinks.some((item) => adminLinkActive(pathname, item.href))) ? 'active' : ''}`}
            onClick={() => (searching ? openFromSearch('admin') : toggleSection('admin'))}
            aria-expanded={adminOpen}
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
          {adminOpen && (
            <div className="sidebar-sub">
              {visibleAdminLinks.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`sidebar-sublink ${adminLinkActive(pathname, item.href) ? 'active' : ''}`}
                  title={item.label}
                  aria-current={adminLinkActive(pathname, item.href) ? 'page' : undefined}
                  onClick={searching ? clearSearch : undefined}
                >
                  <NavIcon name={item.icon} />
                  <span className="sidebar-label">{item.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        )}

        {noSearchResults && <div className="sidebar-empty">No menu items match “{trimmedSearch}”.</div>}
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
