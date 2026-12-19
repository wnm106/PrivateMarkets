'use client';

/**
 * Settings > Widgets (docs/HOME_WIDGETS.md, "Widgets you design"): the home widgets a person designed,
 * their firm's templates and the built-in ones, in a tree; the chosen one beside it with a preview,
 * what it reads, and what can be done with it. A widget is designed and changed in words with the
 * assistant; this page starts from a template, allows an outside source, and puts a widget on Home.
 */
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DesignedWidget, designClass } from '@/components/home/DesignedWidget';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  DELETE_WIDGET_DESIGN,
  KIND_LABEL,
  SAVE_WIDGET_DESIGN,
  WIDGET_DESIGNS_QUERY,
  checkWidgetSpec,
  describeData,
  outsideSourceOf,
  sourceAllowed,
  sourceLabel,
  type WidgetDesign,
} from '@/lib/home-widget-designs';
import { useTemporalStore } from '@/lib/store';
import { usePublishPageData } from '@/lib/view-context';

const WIDGET_PARAM = 'widget';
const CAN_TEMPLATE_QUERY = `query WidgetSettingsRights { homeLayout { canSave canEditTemplates } }`;
const KINDS: WidgetDesign['kind'][] = ['MINE', 'CLIENT_TEMPLATE', 'SHARED_TEMPLATE'];

type SaveResult = { saveHomeWidgetDesign: { design: WidgetDesign | null; errors: Array<{ message: string }> } };

export function WidgetSettings() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const askAssistant = useTemporalStore((state) => state.askAssistant);
  const changesConfirmed = useTemporalStore((state) => state.changesConfirmed);
  const [designs, setDesigns] = useState<WidgetDesign[] | null>(null);
  const [rights, setRights] = useState<{ canSave: boolean; canEditTemplates: boolean }>({ canSave: false, canEditTemplates: false });
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    const [list, layout] = await Promise.all([
      graphqlQuery<{ homeWidgetDesigns: WidgetDesign[] }>(WIDGET_DESIGNS_QUERY, {}, 'network-only'),
      graphqlQuery<{ homeLayout: { canSave: boolean; canEditTemplates: boolean } }>(CAN_TEMPLATE_QUERY, {}, 'network-only'),
    ]);
    if (list.data?.homeWidgetDesigns) setDesigns(list.data.homeWidgetDesigns);
    else {
      setDesigns([]);
      setProblem(list.error?.message || 'The widgets could not be read.');
    }
    if (layout.data?.homeLayout) setRights(layout.data.homeLayout);
  }, []);
  useEffect(() => {
    void load();
  }, [load, changesConfirmed]);

  const chosenId = params.get(WIDGET_PARAM);
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (designs || []).filter((design) => !words || `${design.name} ${design.description || ''}`.toLowerCase().includes(words));
  }, [designs, search]);
  const chosen = (designs || []).find((design) => design.id === chosenId) || shown[0] || null;
  const choose = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(WIDGET_PARAM, id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  const spec = chosen ? checkWidgetSpec(chosen.spec).spec : null;
  const outside = spec ? outsideSourceOf(spec) : null;
  const allowed = spec && chosen ? sourceAllowed(spec, chosen.allowedSources) : false;

  usePublishPageData({
    page: 'Settings > Widgets',
    widgets: (designs || []).map((design) => ({ id: design.id, name: design.name, group: KIND_LABEL[design.kind], canChange: design.canEdit && design.kind !== 'SHARED_TEMPLATE' })),
    chosen: chosen ? { id: chosen.id, name: chosen.name, group: KIND_LABEL[chosen.kind], reads: spec ? describeData(spec) : null, design: chosen.spec, allowedSources: chosen.allowedSources } : null,
  });

  const save = async (input: Record<string, unknown>): Promise<WidgetDesign | null> => {
    setBusy(true);
    setMessage(null);
    setProblem(null);
    try {
      const result = await graphqlMutation<SaveResult>(SAVE_WIDGET_DESIGN, { input });
      const saved = result.data?.saveHomeWidgetDesign?.design || null;
      if (!saved) setProblem(result.data?.saveHomeWidgetDesign?.errors?.[0]?.message || result.error?.message || 'The widget could not be saved.');
      return saved;
    } finally {
      setBusy(false);
    }
  };

  /** Puts the widget on Home: the person's own at once; a template as a copy of their own, allowing what it reads. */
  const addToHome = async () => {
    if (!chosen || !spec) return;
    const saved = chosen.kind === 'MINE'
      ? await save({ id: chosen.id, name: chosen.name, description: chosen.description, spec, homeSize: 'M', ...(outside && !allowed ? { allowedSources: [outside] } : {}) })
      : await save({ name: chosen.name, description: chosen.description, spec, homeSize: 'M', ...(outside ? { allowedSources: [outside] } : {}) });
    if (saved) router.push('/');
  };
  const copy = async () => {
    if (!chosen || !spec) return;
    const saved = await save({ name: chosen.name, description: chosen.description, spec });
    if (saved) {
      await load();
      choose(saved.id);
      setMessage('Copied into your widgets. Ask the assistant to change it.');
    }
  };
  const allow = async () => {
    if (!chosen || !spec || !outside) return;
    const saved = await save({ id: chosen.id, name: chosen.name, description: chosen.description, spec, allowedSources: [outside] });
    if (saved) {
      setDesigns((current) => (current || []).map((item) => (item.id === saved.id ? saved : item)));
      setMessage(`Allowed. It reads ${sourceLabel(outside)} each time your home opens.`);
    }
  };
  const saveAsTemplate = async () => {
    if (!chosen || !spec) return;
    const saved = await save({ name: chosen.name, description: chosen.description, spec, asTemplate: true, ...(outside && allowed ? { allowedSources: [outside] } : {}) });
    if (saved) {
      await load();
      choose(saved.id);
      setMessage('Saved as a template for everyone in your firm.');
    }
  };
  const remove = async () => {
    if (!chosen) return;
    setBusy(true);
    const result = await graphqlMutation<{ deleteHomeWidgetDesign: { success: boolean; errors: Array<{ message: string }> } }>(DELETE_WIDGET_DESIGN, { id: chosen.id });
    setBusy(false);
    if (!result.data?.deleteHomeWidgetDesign?.success) {
      setProblem(result.data?.deleteHomeWidgetDesign?.errors?.[0]?.message || result.error?.message || 'The widget could not be deleted.');
      return;
    }
    const next = new URLSearchParams(params.toString());
    next.delete(WIDGET_PARAM);
    router.replace(`${pathname}${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false });
    await load();
  };

  const mine = chosen?.kind === 'MINE';
  const editableTemplate = chosen?.kind === 'CLIENT_TEMPLATE' && chosen.canEdit;

  return (
    <div className="view-fade sw-page">
      <div className="page-header">
        <div className="page-title-block">
          <div>
            <div className="page-title">Widgets</div>
            <div className="page-meta">Widgets for your home page. Describe one to the assistant, or start from a template.</div>
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => askAssistant('I want a new widget on my home page. Ask me what it should show and how it should look.')}>
            Describe a new widget
          </button>
        </div>
      </div>

      {!designs ? (
        <div className="xp-empty">Loading…</div>
      ) : (
        <div className="sw-split">
          <div className="sw-pane">
            <input className="text-input sw-search" value={search} placeholder="Search widgets" aria-label="Search widgets" onChange={(event) => setSearch(event.target.value)} />
            <ul className="sw-tree" role="tree" aria-label="Widgets">
              {KINDS.map((kind) => {
                const members = shown.filter((design) => design.kind === kind);
                return (
                  <li key={kind} role="treeitem" aria-expanded="true" aria-selected="false">
                    <div className="sw-group">{KIND_LABEL[kind]}</div>
                    <ul role="group">
                      {members.map((design) => (
                        <li key={design.id} role="none">
                          <button type="button" role="treeitem" aria-selected={chosen?.id === design.id} className="sw-item" onClick={() => choose(design.id)}>
                            {design.name}
                          </button>
                        </li>
                      ))}
                      {members.length === 0 && (
                        <li role="none" className="sw-none">{kind === 'MINE' ? 'None yet. Describe one to the assistant, or use a template.' : 'None.'}</li>
                      )}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </div>

          {chosen ? (
            <div className="sw-panel">
              <section>
                <h3>{chosen.name}</h3>
                <p className="sw-text">{chosen.description || 'A widget you designed.'}</p>
                <div className={`hw-widget hw-M sw-preview ${designClass(chosen)}`}>
                  <header className="hw-head"><h2>{spec?.title || chosen.name}</h2></header>
                  <div className="hw-content">
                    <DesignedWidget design={chosen} size="M" onAllow={mine ? () => void allow() : undefined} allowHint="Use this template, under Use it, to make your own copy and allow it." />
                  </div>
                </div>
              </section>
              <section>
                <h3>What it reads</h3>
                <p className="sw-text">{spec ? describeData(spec) : `Not valid: ${checkWidgetSpec(chosen.spec).problems.join('; ')}`}</p>
                {outside && (
                  <p className="sw-text">
                    {allowed
                      ? `You allowed it to read ${sourceLabel(outside)}${chosen.allowedAt ? ` on ${chosen.allowedAt.slice(0, 10)}` : ''}.`
                      : mine
                        ? `It reads ${sourceLabel(outside)} only once you allow it.`
                        : `Using it makes your own copy and allows ${sourceLabel(outside)}.`}
                  </p>
                )}
              </section>
              <section>
                <h3>Use it</h3>
                <div className="sw-actions">
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy || !spec || !rights.canSave} onClick={() => void addToHome()}>
                    {outside && !allowed ? `Allow ${sourceLabel(outside)} and add to Home` : mine ? 'Add to Home' : 'Use this template'}
                  </button>
                  {!mine && (
                    <button type="button" className="btn btn-sm" disabled={busy || !spec || !rights.canSave} onClick={() => void copy()}>Copy to my widgets</button>
                  )}
                  {(mine || editableTemplate) && (
                    <button type="button" className="btn btn-sm" onClick={() => askAssistant(`I want to change the home widget "${chosen.name}". Ask me what to change.`)}>
                      Change it with the assistant
                    </button>
                  )}
                  {mine && rights.canEditTemplates && (
                    <button type="button" className="btn btn-sm" disabled={busy || !spec} onClick={() => void saveAsTemplate()}>Save as a template</button>
                  )}
                  {(mine || editableTemplate) && (
                    <button type="button" className="btn btn-sm sw-delete" disabled={busy} onClick={() => void remove()}>Delete</button>
                  )}
                </div>
                {!rights.canSave && <p className="home-warn">Choose one client to use a widget. Widgets are kept per client.</p>}
                {message && <p className="sw-text sw-ok" role="status">{message}</p>}
                {problem && <p className="home-warn" role="alert">{problem}</p>}
                <p className="sw-text">
                  Arrange your widgets on <Link href="/">Home</Link> with Edit home.
                </p>
              </section>
            </div>
          ) : (
            <div className="sw-panel"><section><h3>Widgets</h3><p className="sw-text">Choose a widget, or describe a new one.</p></section></div>
          )}
        </div>
      )}
    </div>
  );
}
