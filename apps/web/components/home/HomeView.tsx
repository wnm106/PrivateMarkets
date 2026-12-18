'use client';

import { AgentsAtWork, useAgentsBoard } from '@/components/home/AgentsAtWork';
import { usePublishPageData } from '@/lib/view-context';
import { HomeComposer } from '@/components/home/HomeComposer';
import { HOME_SCOPE_KEY, UNIVERSE_QUERY, isNarrowed, narrowNeedsYou, parseScope, universeLabel, type HomeScope, type Universe } from '@/lib/home-universe';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { goToSignIn } from '@/components/layout/UserMenu';
import { browserSessionIsActive } from '@/lib/auth-token';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { isUnauthenticatedGraphqlError } from '@/lib/safe-next-path';
import { useTemporalStore } from '@/lib/store';
import {
  agentLine,
  greeting,
  groupNeedsYou,
  headline,
  heroLead,
  homePageData,
  homeRole,
  pinnedPlaces,
  summarize,
  togglePin,
  type HomePlace,
  type HomeUser,
} from '@/lib/home';
import {
  addDesignedWidget,
  addWidget,
  defaultLabel,
  moveWidget,
  removeWidget,
  resizeWidget,
  resolveWidgets,
  scopeName,
  scopeWidget,
  widgetDef,
  type HomeWidget,
  type WidgetKind,
  type WidgetTemplate,
} from '@/lib/home-widgets';
import { complianceStory, fundsStory, ROWS_BY_SIZE } from '@/lib/home-fund-widgets';
import { MY_VIEW_SCOPE_QUERY, type MyViewScope } from '@/lib/view-scopes';
import { ComplianceWidget, FundsWidget, useFundBook } from './FundWidgets';
import { DesignedWidget, designClass } from './DesignedWidget';
import {
  SAVE_WIDGET_DESIGN,
  WIDGET_DESIGNS_QUERY,
  checkWidgetSpec,
  outsideSourceOf,
  sourceAllowed,
  type WidgetDesign,
  type WidgetStory,
} from '@/lib/home-widget-designs';
import { EditPanel, WidgetFrame, type EditTarget, type ScopeOption } from './HomeWidgets';
import type { HomeShape, ShapeSection } from '@/lib/home-shape';
import { DataHealthModule } from './DataHealthModule';
import { BRIEF_PARAM, BriefModule, LEVEL_PARAM, briefPageData, useBrief } from './BriefModule';
import {
  FollowingModule,
  NeedsYouQueue,
  PlacesModule,
  SetupCard,
  useNeedsYou,
  type HomeFollow,
} from './HomeModules';
import { TextSkeleton } from './HomeSkeletons';
import { usePackedGrid } from '@/components/home/usePackedGrid';
import { useHomeShape } from './useHomeShape';

interface Layout {
  clientId: string | null;
  canSave: boolean;
  hiddenModules: string[] | null;
  pinnedPlaces: string[] | null;
  widgets?: HomeWidget[] | null;
  template?: WidgetTemplate | null;
  canEditTemplates?: boolean;
}

const WIDGET_FIELDS = 'id widget size scope design';
const LAYOUT_FIELDS = `clientId canSave hiddenModules pinnedPlaces widgets { ${WIDGET_FIELDS} } template { roleId roleCode roleName widgets { ${WIDGET_FIELDS} } updatedAt } canEditTemplates`;
const ME_QUERY = `query HomeMe { me { id displayName } }`;
const LAYOUT_QUERY = `query HomeLayout { homeLayout { ${LAYOUT_FIELDS} } }`;
const FOLLOWS_QUERY = `query { homeFollows { id subjectType subjectId subjectCode label delivery domainCode lastSummary lastAt } }`;
const TEMPLATES_QUERY = `query HomeWidgetTemplates { homeWidgetTemplates { roleId roleCode roleName widgets { ${WIDGET_FIELDS} } updatedAt } }`;

const SAVE_LAYOUT = `
  mutation SaveHomeLayout($input: SaveHomeLayoutInput!) {
    saveHomeLayout(input: $input) {
      layout { ${LAYOUT_FIELDS} }
      errors { message }
    }
  }
`;

const SAVE_WIDGETS = `
  mutation SaveHomeWidgets($widgets: [HomeWidgetInput!]) {
    saveHomeWidgets(widgets: $widgets) {
      layout { ${LAYOUT_FIELDS} }
      errors { message }
    }
  }
`;

const SAVE_TEMPLATE = `
  mutation SaveHomeWidgetTemplate($roleId: ID!, $widgets: [HomeWidgetInput!]) {
    saveHomeWidgetTemplate(roleId: $roleId, widgets: $widgets) {
      template { roleId roleCode roleName widgets { ${WIDGET_FIELDS} } updatedAt }
      errors { message }
    }
  }
`;

const WIDGET_LINKS: Partial<Record<WidgetKind, { href: string; label: string }>> = {
  'needs-you': { href: '/workflows', label: 'All workflows' },
  agents: { href: '/admin/agents', label: 'Agents' },
  brief: { href: '/assistant', label: 'Assistant settings' },
  following: { href: '/assistant', label: 'Manage follows' },
  'data-health': { href: '/quality', label: 'Data quality' },
};

const asInput = (widgets: readonly HomeWidget[]) => widgets.map(({ id, widget, size, scope, design }) => ({ id, widget, size, scope: scope || null, design: design || null }));

/** A designed widget that reads from outside Tapestrai, and whether the person's say-so covers it. */
function readsOutside(design: WidgetDesign): { outside: boolean; allowed: boolean } {
  const spec = checkWidgetSpec(design.spec).spec;
  return { outside: !!spec && !!outsideSourceOf(spec), allowed: !spec || sourceAllowed(spec, design.allowedSources) };
}

export function HomeView({
  user,
  places,
  initialLayout,
  shape,
}: {
  user: HomeUser;
  places: HomePlace[];
  /** Read by the server, so the first paint already has the person's sections and pins. */
  initialLayout: Layout | null;
  /** How tall each section was last time, held while it loads. */
  shape: HomeShape;
}) {
  const [me, setMe] = useState<{ id: string; displayName: string | null } | null>(null);
  // Who is asking and what is theirs decide what is loaded, so those loads wait for both.
  const [meSettled, setMeSettled] = useState(false);
  const [universeSettled, setUniverseSettled] = useState(false);
  const [queueSettled, setQueueSettled] = useState(false);
  const [layout, setLayout] = useState<Layout | null>(initialLayout);
  const [follows, setFollows] = useState<HomeFollow[] | null>(null);
  const [followsProblem, setFollowsProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [target, setTarget] = useState<EditTarget>({ kind: 'mine' });
  const [templates, setTemplates] = useState<WidgetTemplate[] | null>(null);
  const [scopeOptions, setScopeOptions] = useState<ScopeOption[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [now, setNow] = useState<Date | null>(null);
  // A change confirmed in the assistant may have started a run, so the agents panel asks again.
  const changesConfirmed = useTemporalStore((state) => state.changesConfirmed);
  const askAssistant = useTemporalStore((state) => state.askAssistant);
  // Widgets the person designed with the assistant, and the templates they can start from.
  // Read again after a change is confirmed in the assistant, which is how a new design arrives.
  const [designs, setDesigns] = useState<WidgetDesign[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ homeWidgetDesigns: WidgetDesign[] }>(WIDGET_DESIGNS_QUERY, {}, 'network-only').then((result) => {
      if (!cancelled) setDesigns(result.data?.homeWidgetDesigns || []);
    });
    return () => {
      cancelled = true;
    };
  }, [changesConfirmed]);
  // What the person follows and is responsible for, and whether the page is narrowed to it.
  const [universe, setUniverse] = useState<Universe | null>(null);
  const [scope, setScope] = useState<HomeScope>('mine');

  const role = homeRole(user);
  const allNeedsYou = useNeedsYou(me?.id || null, meSettled && universeSettled ? follows : null, role === 'data-ops');
  const narrowed = isNarrowed(universe, scope);
  const needsYou = useMemo(() => {
    if (!allNeedsYou) return null;
    const mine = narrowNeedsYou(allNeedsYou.items, allNeedsYou.reviews, universe?.reviewIds || [], narrowed);
    return { ...allNeedsYou, items: mine.items, reviews: mine.reviews, hiddenReviews: mine.hiddenReviews };
  }, [allNeedsYou, universe, narrowed]);

  useEffect(() => {
    try {
      setScope(parseScope(window.localStorage.getItem(HOME_SCOPE_KEY)));
    } catch {
      // Private mode: the choice just is not remembered.
    }
    let cancelled = false;
    // A person with no universe, or one this cannot be read for, sees everything, as before.
    void graphqlQuery<{ myUniverse: Universe }>(UNIVERSE_QUERY, {}, 'network-only').then((result) => {
      if (cancelled) return;
      setUniverse(result.data?.myUniverse || null);
      setUniverseSettled(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseScope = (next: HomeScope) => {
    setScope(next);
    try {
      window.localStorage.setItem(HOME_SCOPE_KEY, next);
    } catch {
      // Not remembered. The page still switches.
    }
  };
  const { brief, doc: briefDoc, problem: briefProblem, writing: briefWriting, writeProblem: briefWriteProblem, writeNow: writeBriefNow } = useBrief();
  // The open brief topic is in the URL.
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const openTopic = searchParams.get(BRIEF_PARAM);
  const openLevel = searchParams.get(LEVEL_PARAM);
  // The brief changes only the URL, so it must not ask the server for the page again:
  // router.replace re-renders / on the server (sign-in check and four page reads) and the
  // tab did not switch until that came back, if it came back at all.
  // replaceState with null state is synced into useSearchParams by Next without a request.
  // (Passing window.history.state instead is ignored by Next when it holds Next's own entry.)
  const showBriefUrl = (params: URLSearchParams) => {
    const query = params.toString();
    window.history.replaceState(null, '', `${pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  };
  const openBriefLevel = (level: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (level) params.set(LEVEL_PARAM, level);
    else params.delete(LEVEL_PARAM);
    showBriefUrl(params);
  };
  const openBriefTopic = (key: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    // A new topic opens on its fund summary.
    params.delete(LEVEL_PARAM);
    if (key) params.set(BRIEF_PARAM, key);
    else params.delete(BRIEF_PARAM);
    showBriefUrl(params);
    if (key) document.getElementById('brief')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  useEffect(() => {
    setNow(new Date());
    let cancelled = false;
    graphqlQuery<{ me: { id: string; displayName: string | null } }>(ME_QUERY, {}, 'network-only').then(async (result) => {
      if (cancelled) return;
      if (isUnauthenticatedGraphqlError(result.error)) {
        if (!browserSessionIsActive()) {
          await goToSignIn('/');
          return;
        }
        setProblem('Sign in to load your home page.');
        return;
      }
      setMe(result.data?.me || null);
      setMeSettled(true);
    });
    graphqlQuery<{ homeLayout: Layout }>(LAYOUT_QUERY, {}, 'network-only').then((result) => {
      if (cancelled) return;
      // A layout that will not load still leaves a usable page: the server's, or the role default.
      setLayout((current) => result.data?.homeLayout || current || { clientId: null, canSave: false, hiddenModules: null, pinnedPlaces: null });
    });
    graphqlQuery<{ homeFollows: HomeFollow[] }>(FOLLOWS_QUERY, {}, 'network-only').then((result) => {
      if (cancelled) return;
      if (result.data?.homeFollows) setFollows(result.data.homeFollows);
      else {
        setFollows([]);
        setFollowsProblem(result.error?.message || 'What you follow could not be loaded.');
      }
    });
    // The setup card's "Pin" step links to #customize.
    const onHash = () => {
      if (window.location.hash === '#customize') setCustomizing(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  const save = useCallback(
    async (next: Pick<Layout, 'hiddenModules' | 'pinnedPlaces'>) => {
      if (!layout) return;
      const previous = layout;
      setLayout({ ...layout, ...next });
      setSaveProblem(null);
      const result = await graphqlMutation<{ saveHomeLayout: { layout: Layout | null; errors: Array<{ message: string }> } }>(SAVE_LAYOUT, {
        input: next,
      });
      const saved = result.data?.saveHomeLayout;
      if (saved?.layout) setLayout(saved.layout);
      else {
        setLayout(previous);
        setSaveProblem(saved?.errors?.[0]?.message || result.error?.message || 'Your home page could not be saved.');
      }
    },
    [layout],
  );

  /** Saves the person's own widgets; null returns them to their profile's template or the default. */
  const saveWidgets = useCallback(
    async (next: HomeWidget[] | null) => {
      if (!layout) return;
      const previous = layout;
      setLayout({ ...layout, widgets: next });
      setSaveProblem(null);
      const result = await graphqlMutation<{ saveHomeWidgets: { layout: Layout | null; errors: Array<{ message: string }> } }>(SAVE_WIDGETS, {
        widgets: next ? asInput(next) : null,
      });
      const saved = result.data?.saveHomeWidgets;
      if (saved?.layout) setLayout(saved.layout);
      else {
        setLayout(previous);
        setSaveProblem(saved?.errors?.[0]?.message || result.error?.message || 'Your home page could not be saved.');
      }
    },
    [layout],
  );

  /** Saves one role profile's template; null removes it. */
  const saveTemplate = useCallback(
    async (roleId: string, next: HomeWidget[] | null) => {
      const previous = templates;
      setTemplates((current) => (current || []).map((item) => (item.roleId === roleId ? { ...item, widgets: next } : item)));
      setSaveProblem(null);
      const result = await graphqlMutation<{ saveHomeWidgetTemplate: { template: WidgetTemplate | null; errors: Array<{ message: string }> } }>(SAVE_TEMPLATE, {
        roleId,
        widgets: next ? asInput(next) : null,
      });
      const saved = result.data?.saveHomeWidgetTemplate;
      if (saved?.template) {
        const kept = saved.template;
        setTemplates((current) => (current || []).map((item) => (item.roleId === roleId ? kept : item)));
      } else {
        setTemplates(previous);
        setSaveProblem(saved?.errors?.[0]?.message || result.error?.message || 'The template could not be saved.');
      }
    },
    [templates],
  );

  // Edit home lists the scopes a widget can keep, and the profiles an administrator can set a home for.
  // A widget pinned to a scope needs the scope's name for its heading too.
  const needsScopes = customizing || (layout?.widgets || layout?.template?.widgets || []).some((item) => item.scope);
  useEffect(() => {
    if (!needsScopes || scopeOptions) return;
    void graphqlQuery<{ myViewScope: MyViewScope }>(MY_VIEW_SCOPE_QUERY, {}, 'network-only').then((result) => {
      setScopeOptions((result.data?.myViewScope?.options || []).filter((option) => option.isActive).map((option) => ({ id: option.id, scopeName: option.scopeName })));
    });
  }, [needsScopes, scopeOptions]);
  useEffect(() => {
    if (!customizing || !layout?.canEditTemplates || templates) return;
    void graphqlQuery<{ homeWidgetTemplates: WidgetTemplate[] }>(TEMPLATES_QUERY, {}, 'network-only').then((result) => {
      setTemplates(result.data?.homeWidgetTemplates || []);
    });
  }, [customizing, layout?.canEditTemplates, templates]);

  const resolved = useMemo(() => resolveWidgets(user, layout), [user, layout]);
  const editingTemplate = customizing && target.kind === 'template' ? templates?.find((item) => item.roleId === target.roleId) || null : null;
  // A template being edited is drawn with the administrator's own data, so they see what it will show.
  const widgets = editingTemplate
    ? editingTemplate.widgets
      ? resolveWidgets(user, { template: editingTemplate }).widgets
      : resolveWidgets(user, { hiddenModules: null }).widgets
    : resolved.widgets;
  const designById = useMemo(() => new Map((designs || []).map((design) => [design.id, design])), [designs]);
  // A design the person asked for on their home (the assistant's save, or Settings > Widgets) goes on it
  // here, where the page knows which widgets the home has; saving the list clears the ask.
  const placing = useRef(false);
  useEffect(() => {
    if (!layout?.canSave || !designs || placing.current) return;
    const asked = designs.filter((design) => design.kind === 'MINE' && design.homeSize);
    if (!asked.length) return;
    let next = resolved.widgets;
    for (const design of asked) next = addDesignedWidget(next, design.id, design.homeSize || 'M');
    placing.current = true;
    void saveWidgets(next).finally(() => {
      placing.current = false;
      setDesigns((current) => (current || []).map((design) => (design.homeSize ? { ...design, homeSize: null } : design)));
    });
  }, [designs, layout?.canSave, resolved.widgets, saveWidgets]);

  /** The person's say-so for what a design reads from outside Tapestrai. */
  const allowDesign = useCallback(async (design: WidgetDesign) => {
    const spec = checkWidgetSpec(design.spec).spec;
    const source = spec ? outsideSourceOf(spec) : null;
    if (!spec || !source) return;
    const result = await graphqlMutation<{ saveHomeWidgetDesign: { design: WidgetDesign | null; errors: Array<{ message: string }> } }>(SAVE_WIDGET_DESIGN, {
      input: { id: design.id, name: design.name, description: design.description, spec, allowedSources: [source] },
    });
    const saved = result.data?.saveHomeWidgetDesign?.design;
    if (saved) setDesigns((current) => (current || []).map((item) => (item.id === saved.id ? saved : item)));
    else setSaveProblem(result.data?.saveHomeWidgetDesign?.errors?.[0]?.message || result.error?.message || 'The widget could not be allowed.');
  }, []);
  const pinned = useMemo(() => pinnedPlaces(places, layout?.pinnedPlaces), [places, layout?.pinnedPlaces]);
  const unpinned = places.filter((place) => !pinned.some((pin) => pin.key === place.key));
  const canSave = layout?.canSave === true;
  const scopes = scopeOptions || [];
  // Each widget as tall as what it holds, packed under the one above it.
  const packedGrid = usePackedGrid(layout ? `${problem ? 'x' : ''}${widgets.map((item) => `${item.id}:${item.size}`).join(',')}` : '');
  // What each widget that reads its own data shows, for the assistant. Null until it has loaded.
  const [stories, setStories] = useState<Record<string, unknown>>({});
  const tellStory = useCallback((id: string, story: unknown) => setStories((current) => (current[id] === story ? current : { ...current, [id]: story })), []);
  const tellDesignedStory = useCallback((id: string) => (story: WidgetStory | null) => tellStory(id, story), [tellStory]);

  const summary = useMemo(() => (needsYou ? summarize(needsYou.items, needsYou.urgentExceptionCount) : null), [needsYou]);
  const allGroups = useMemo(() => (needsYou ? groupNeedsYou(needsYou.items) : null), [needsYou]);
  const firstStep = allGroups?.[0] || null;
  const lead = useMemo(() => (allGroups ? heroLead(allGroups) : null), [allGroups]);
  const agents = useAgentsBoard(changesConfirmed, narrowed, universeSettled);
  const agentsSettled = Boolean(agents.board || agents.problem);
  const heroReady = Boolean(lead) && agentsSettled;

  // The assistant reads what this page says, the same way the page says it.
  usePublishPageData(
    homePageData({
      headline: lead ? `${lead.lead}${lead.start ? ` — start with ${lead.start}` : ''}.` : 'Loading',
      scope: universe?.hasAny ? (narrowed ? 'mine' : 'all') : null,
      groups: allGroups,
      hiddenReviews: narrowed ? needsYou?.hiddenReviews ?? 0 : 0,
      agents: agentLine(agents.board),
      brief: briefPageData(brief, briefDoc, openTopic, openLevel),
      widgets: widgets.map((item) => ({
        title: item.design ? designById.get(item.design)?.name || 'A widget whose design was deleted' : widgetDef(item.widget)?.title || item.widget,
        size: item.size,
        scope: widgetDef(item.widget)?.scoped ? scopeName(item.scope, scopes) || 'The scope in the top bar' : null,
        data: stories[item.id] ?? null,
      })),
    }),
  );

  const setPin = (key: string, pin: boolean) =>
    save({ hiddenModules: layout?.hiddenModules ?? null, pinnedPlaces: togglePin(places, layout?.pinnedPlaces, key, pin) });

  /** Every widget change goes to what is being edited: the person's own home, or a profile's template. */
  const change = (next: HomeWidget[]) => {
    if (target.kind === 'template') void saveTemplate(target.roleId, next);
    else void saveWidgets(next);
  };
  const reset = () => {
    if (target.kind === 'template') void saveTemplate(target.roleId, null);
    else void saveWidgets(null);
  };

  if (problem) {
    return (
      <div className="view-fade home">
        <header className="home-hero">
          <h1 className="home-title">Home unavailable</h1>
          <p className="home-sub">{problem}</p>
        </header>
      </div>
    );
  }

  const kinds = new Set(widgets.map((item) => item.widget));
  // An empty brief and an empty follow list say the same thing twice. Show one setup card instead.
  // Until both have loaded, the page keeps the arrangement it had last time.
  const setupKnown = (!!brief || !!briefProblem) && follows !== null;
  const needsSetup =
    !customizing &&
    kinds.has('brief') &&
    kinds.has('following') &&
    (setupKnown ? !!brief && !brief.enabled && !brief.content && follows.length === 0 && !followsProblem : shape.setup);

  const { hold } = useHomeShape(
    shape,
    {
      hero: heroReady,
      brief: !!brief || !!briefProblem,
      needs: queueSettled,
      agents: agentsSettled,
      following: follows !== null,
    },
    needsSetup,
    // An opened topic is not the height the page opens at.
    openTopic ? 'brief' : null,
  );

  const scopeSwitch = universe?.hasAny ? (
    <span className="hx-scope" role="group" aria-label="What this page shows" title={narrowed ? `Reviews and runs for ${universeLabel(universe)}, and anything assigned to you.` : 'Every review and run you can see.'}>
      <button type="button" className={`hx-scope-option${narrowed ? ' is-on' : ''}`} aria-pressed={narrowed} onClick={() => chooseScope('mine')}>
        My records
      </button>
      <button type="button" className={`hx-scope-option${narrowed ? '' : ' is-on'}`} aria-pressed={!narrowed} onClick={() => chooseScope('all')}>
        Everything
      </button>
    </span>
  ) : null;

  const waitingCount = allGroups?.length ?? 0;

  const body = (item: HomeWidget): React.ReactNode => {
    switch (item.widget) {
      case 'brief':
        return needsSetup ? (
          <SetupCard hasFollows={false} briefOn={false} hasPins={layout?.pinnedPlaces != null} />
        ) : (
          <BriefModule
            brief={brief}
            doc={briefDoc}
            problem={briefProblem}
            writing={briefWriting}
            writeProblem={briefWriteProblem}
            onWriteNow={() => void writeBriefNow()}
            openKey={openTopic}
            onOpen={openBriefTopic}
            openLevel={openLevel}
            onOpenLevel={openBriefLevel}
          />
        );
      case 'needs-you':
        return (
          <NeedsYouQueue
            items={needsYou?.items ?? null}
            reviews={needsYou?.reviews}
            hiddenReviews={narrowed ? needsYou?.hiddenReviews ?? 0 : 0}
            onShowEverything={() => chooseScope('all')}
            onSettled={() => setQueueSettled(true)}
          />
        );
      case 'funds':
      case 'compliance':
        return <FundBookWidget item={item} onStory={tellStory} />;
      case 'agents':
        return <AgentsAtWork board={agents.board} problem={agents.problem} mine={narrowed} />;
      case 'following':
        return needsSetup ? <p className="hw-note">Follow records, feeds or kinds of alerts and their latest changes show here.</p> : <FollowingModule follows={follows} problem={followsProblem} />;
      case 'data-health':
        return <DataHealthModule />;
      case 'custom':
        return (
          <DesignedWidget
            design={designs ? designById.get(item.design || '') || null : null}
            size={item.size}
            onStory={tellDesignedStory(item.id)}
            onAllow={(design) => void allowDesign(design)}
          />
        );
      case 'places':
        return <PlacesModule places={pinned} customizing={customizing && canSave && target.kind === 'mine'} onUnpin={(key) => setPin(key, false)} />;
      default:
        return null;
    }
  };

  const aside = (item: HomeWidget): React.ReactNode => {
    const link = WIDGET_LINKS[item.widget as WidgetKind];
    const linkNode = link ? <Link href={link.href}>{link.label}</Link> : null;
    if (item.widget === 'needs-you') return <>{scopeSwitch}{linkNode}</>;
    if (item.widget === 'agents' && agents.board) {
      const live = (agents.board.running ?? 0) > 0;
      return (
        <>
          <span className={`hx-live${live ? ' is-live' : ''}`}>
            <span className="hx-dot" aria-hidden />
            {live ? `${agents.board.running} running` : agents.board.waiting ? `${agents.board.waiting} paused for review` : 'idle'}
          </span>
          {linkNode}
        </>
      );
    }
    return linkNode;
  };

  const shapeOf: Partial<Record<string, ShapeSection>> = { brief: 'brief', 'needs-you': 'needs', agents: 'agents', following: 'following' };

  return (
    <div className="view-fade home hx hw">
      <header className="hx-hero hw-hero" {...hold('hero')}>
        <div className="hx-hero-text">
          <p className="hx-eyebrow">
            {now?.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }) || ' '}
            <span aria-hidden> · </span>Your briefing
          </p>
          <h1 className="hx-title">
            {now && meSettled ? `${greeting(now, me?.displayName)}.` : <TextSkeleton widths={['62%']} size={24} />}{' '}
            <span className="hx-title-lead">
              {lead ? (
                <>
                  {lead.lead}
                  {lead.start && (
                    <>
                      {' '}— start with <em>{lead.start}</em>
                    </>
                  )}
                  .
                </>
              ) : (
                <>
                  <span className="hx-sr">Getting your briefing ready</span>
                  <TextSkeleton widths={['88%']} size={24} />
                </>
              )}
            </span>
          </h1>
          <p className="hx-lede">
            {heroReady && summary ? `${headline(summary)} ${agentLine(agents.board)}` : <TextSkeleton widths={['94%', '48%']} />}
          </p>
          <div className="hx-hero-actions">
            {firstStep && (
              <Link href={firstStep.href} className="btn btn-primary hx-cta">
                {firstStep.lane === 'decide' ? 'Start reviewing' : 'See what broke'} <span aria-hidden>→</span>
              </Link>
            )}
            {waitingCount > 1 && kinds.has('needs-you') && (
              <a href="#widget-needs-you" className="btn hx-cta-secondary">
                See all {waitingCount}
              </a>
            )}
            <button
              type="button"
              className={`btn btn-sm hx-customize${customizing ? ' btn-primary' : ''}`}
              onClick={() => {
                setCustomizing((value) => !value);
                setTarget({ kind: 'mine' });
              }}
              aria-expanded={customizing}
              disabled={!layout}
            >
              {customizing ? 'Done' : 'Edit home'}
            </button>
          </div>
        </div>
      </header>

      <HomeComposer summary={summary} />

      {customizing && layout && (
        <EditPanel
          target={target}
          source={resolved.source}
          canSave={canSave}
          canEditTemplates={layout.canEditTemplates === true}
          templates={templates}
          widgets={widgets}
          scopes={scopes}
          unpinned={unpinned}
          saveProblem={saveProblem}
          defaultFor={defaultLabel(user)}
          onTarget={setTarget}
          designs={(designs || [])
            .filter((design) => !widgets.some((item) => item.design === design.id))
            .filter((design) => (target.kind === 'template' ? design.kind !== 'MINE' && (!readsOutside(design).outside || readsOutside(design).allowed) : design.kind === 'MINE'))
            .map((design) => ({ id: design.id, name: design.name, description: design.description }))}
          onAdd={(kind, scope) => change(addWidget(widgets, kind, scope))}
          onAddDesign={(id) => change(addDesignedWidget(widgets, id))}
          onDescribe={() => askAssistant('I want a new widget on my home page. Ask me what it should show and how it should look.')}
          onPin={(key) => setPin(key, true)}
          onReset={reset}
        />
      )}

      {!layout ? (
        <div className="home-empty">Loading your home page…</div>
      ) : widgets.length === 0 ? (
        <div className="home-empty">
          Every widget is removed.{' '}
          <button type="button" className="home-link-button" onClick={() => setCustomizing(true)}>Edit home</button> to add some back.
        </div>
      ) : (
        <div ref={packedGrid.ref} className={`hw-grid${customizing ? ' is-editing' : ''}${packedGrid.packed ? ' is-packed' : ''}`}>
          {widgets.map((item) => {
            const shapeKey = shapeOf[item.widget];
            return (
              <div key={item.id} className={`hw-cell hw-${widgetDef(item.widget)?.wide ? 'wide' : item.size}`} {...(shapeKey && !customizing ? hold(shapeKey) : {})}>
                <WidgetFrame
                  item={item}
                  title={item.design ? designById.get(item.design)?.name : undefined}
                  className={item.design ? designClass(designById.get(item.design) || null) : undefined}
                  editing={customizing && canSave}
                  scopes={scopes}
                  aside={aside(item)}
                  onResize={(size) => change(resizeWidget(widgets, item.id, size))}
                  onScope={(scope) => change(scopeWidget(widgets, item.id, scope))}
                  onMove={(step) => change(moveWidget(widgets, item.id, step))}
                  onRemove={() => change(removeWidget(widgets, item.id))}
                  onDragStart={() => setDragging(item.id)}
                  onDropOn={() => {
                    if (dragging && dragging !== item.id) change(moveWidget(widgets, dragging, item.id));
                    setDragging(null);
                  }}
                >
                  {body(item)}
                </WidgetFrame>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A Funds or Compliance widget: reads the Fund surface's book with its own scope, or the top bar's. */
function FundBookWidget({ item, onStory }: { item: HomeWidget; onStory: (id: string, story: unknown) => void }) {
  const { book, problem } = useFundBook(item.scope, true);
  const rows = ROWS_BY_SIZE[item.size];
  useEffect(() => {
    if (!book) {
      onStory(item.id, problem ? { problem } : null);
      return;
    }
    const dates = { asOf: book.asOfDate, known: book.knowledgeDate };
    onStory(item.id, item.widget === 'funds' ? { ...dates, ...fundsStory(book, rows) } : { ...dates, ...complianceStory(book, rows) });
  }, [book, problem, item.id, item.widget, rows, onStory]);
  return item.widget === 'funds' ? <FundsWidget size={item.size} book={book} problem={problem} /> : <ComplianceWidget size={item.size} book={book} problem={problem} />;
}
