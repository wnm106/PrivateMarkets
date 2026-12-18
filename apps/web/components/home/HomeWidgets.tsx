'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { HomePlace } from '@/lib/home';
import {
  SIZE_LABEL,
  addable,
  scopeName,
  widgetDef,
  type HomeWidget,
  type WidgetKind,
  type WidgetSize,
  type WidgetSource,
  type WidgetTemplate,
} from '@/lib/home-widgets';

/** A view scope a widget can be pinned to, as the top bar lists them. */
export interface ScopeOption {
  id: string;
  scopeName: string;
}

/** What Edit home is changing: the person's own home, or one role profile's template. */
export type EditTarget = { kind: 'mine' } | { kind: 'template'; roleId: string; roleName: string };

const FOLLOW_TOP_BAR = '';

/** The scopes a widget can read: the top bar's, every record, My Follows, then each defined scope. */
export function ScopePick({ value, options, onChange, label }: { value: string | null; options: ScopeOption[]; onChange: (scope: string | null) => void; label: string }) {
  return (
    <select className="hw-scope-pick" aria-label={label} value={value || FOLLOW_TOP_BAR} onChange={(event) => onChange(event.target.value || null)}>
      <option value={FOLLOW_TOP_BAR}>Follow the top bar</option>
      <option value="ALL">Every record</option>
      <option value="MY_FOLLOWS">My Follows</option>
      {options.map((option) => (
        <option key={option.id} value={option.id}>{option.scopeName}</option>
      ))}
    </select>
  );
}

/**
 * One widget: a highlighted heading band and its body. In Edit home the band carries a grip to drag
 * it, its sizes, its scope (for a widget that lists records), a step earlier or later for the
 * keyboard, and Remove.
 */
export function WidgetFrame({
  item,
  title,
  className,
  editing,
  scopes,
  aside,
  children,
  onResize,
  onScope,
  onMove,
  onRemove,
  onDragStart,
  onDropOn,
}: {
  item: HomeWidget;
  /** A designed widget's own heading, in place of its kind's. */
  title?: string;
  /** A designed widget's accent and style. */
  className?: string;
  editing: boolean;
  scopes: ScopeOption[];
  aside?: ReactNode;
  children: ReactNode;
  onResize: (size: WidgetSize) => void;
  onScope: (scope: string | null) => void;
  onMove: (step: number) => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDropOn: () => void;
}) {
  const def = widgetDef(item.widget);
  const [over, setOver] = useState(false);
  if (!def) return null;
  const pinned = scopeName(item.scope, scopes);
  const heading = title || def.title;
  return (
    <section
      id={`widget-${item.id}`}
      className={`hw-widget hw-${def.wide ? 'wide' : item.size}${className ? ` ${className}` : ''}${editing ? ' is-editing' : ''}${over ? ' is-over' : ''}`}
      aria-label={heading}
      data-widget={item.widget}
      draggable={editing}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', item.id);
        onDragStart();
      }}
      onDragOver={(event) => {
        if (!editing) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onDropOn();
      }}
    >
      <header className="hw-head">
        {editing && <span className="hw-grip" aria-hidden title="Drag to move">⠿</span>}
        <h2>{heading}</h2>
        {!editing && (
          <span className="hw-head-aside">
            {pinned && <span className="hw-pinned" title="This widget reads its own scope, whatever the top bar shows">{pinned}</span>}
            {aside}
          </span>
        )}
        {editing && (
          <span className="hw-tools">
            {def.sizes.length > 1 && (
              <span className="hw-sizes" role="group" aria-label={`${heading} size`}>
                {def.sizes.map((size) => (
                  <button
                    key={size}
                    type="button"
                    className={`hw-size${item.size === size ? ' is-on' : ''}`}
                    aria-pressed={item.size === size}
                    title={SIZE_LABEL[size]}
                    onClick={() => onResize(size)}
                  >
                    {size}
                  </button>
                ))}
              </span>
            )}
            {def.scoped && <ScopePick value={item.scope} options={scopes} onChange={onScope} label={`${heading} scope`} />}
            <button type="button" className="hw-step" onClick={() => onMove(-1)} title="Move earlier" aria-label={`Move ${heading} earlier`}>←</button>
            <button type="button" className="hw-step" onClick={() => onMove(1)} title="Move later" aria-label={`Move ${heading} later`}>→</button>
            <button type="button" className="hw-remove" onClick={onRemove} aria-label={`Remove ${heading}`} title="Remove">×</button>
          </span>
        )}
      </header>
      <div className="hw-content">{children}</div>
    </section>
  );
}

/** The panel above the grid in Edit home: what is being edited, widgets to add, surfaces to pin. */
export function EditPanel({
  target,
  source,
  canSave,
  canEditTemplates,
  templates,
  widgets,
  scopes,
  unpinned,
  saveProblem,
  defaultFor,
  designs,
  onTarget,
  onAdd,
  onAddDesign,
  onDescribe,
  onPin,
  onReset,
}: {
  target: EditTarget;
  source: WidgetSource;
  canSave: boolean;
  canEditTemplates: boolean;
  templates: WidgetTemplate[] | null;
  widgets: HomeWidget[];
  scopes: ScopeOption[];
  unpinned: HomePlace[];
  saveProblem: string | null;
  defaultFor: string;
  /** Designed widgets that can be added: the person's own, or the client's and built-in templates for a role template. */
  designs: Array<{ id: string; name: string; description: string | null }>;
  onTarget: (target: EditTarget) => void;
  onAdd: (kind: WidgetKind, scope: string | null) => void;
  onAddDesign: (id: string) => void;
  /** Opens the assistant to describe a new widget. */
  onDescribe: () => void;
  onPin: (key: string) => void;
  onReset: () => void;
}) {
  const [addScope, setAddScope] = useState<string | null>(null);
  const forTemplate = target.kind === 'template';
  const template = forTemplate ? templates?.find((item) => item.roleId === target.roleId) : null;
  const status = forTemplate
    ? template?.widgets
      ? `The ${target.roleName} template. People with this profile open on it until they arrange their own home.`
      : `No ${target.roleName} template yet. Its people open on the default for ${defaultFor}; any change here sets one.`
    : source === 'own'
      ? 'Your own home.'
      : source === 'template'
        ? 'Your role profile\'s template. Any change here makes it your own.'
        : `The default for ${defaultFor}. Any change here makes it your own.`;
  const canReset = forTemplate ? Boolean(template?.widgets) : source === 'own';
  return (
    <section className="hx-panel hw-edit" id="customize" aria-label="Edit home">
      <div className={`hw-edit-cols${forTemplate ? ' is-two' : ''}`}>
        <section>
          <h3>Editing</h3>
          {canEditTemplates && (
            <select
              className="hw-target-pick"
              aria-label="Editing"
              value={target.kind === 'template' ? target.roleId : ''}
              onChange={(event) => {
                const roleId = event.target.value;
                const role = templates?.find((item) => item.roleId === roleId);
                onTarget(role ? { kind: 'template', roleId, roleName: role.roleName } : { kind: 'mine' });
              }}
            >
              <option value="">My home</option>
              {(templates || []).map((item) => (
                <option key={item.roleId} value={item.roleId}>Template: {item.roleName}</option>
              ))}
            </select>
          )}
          <p className="hw-edit-note">{status}</p>
          {!canSave && <p className="home-warn">Choose one client to save changes. Your home page is kept per client.</p>}
          {saveProblem && <p className="home-warn">{saveProblem}</p>}
          {canReset && canSave && (
            <button type="button" className="home-link-button" onClick={onReset}>
              {forTemplate ? 'Remove this template' : 'Reset to my role\'s home'}
            </button>
          )}
          <p className="hw-edit-note">Drag a widget by its heading to move it. S, M and L change its size. A widget that lists records can follow the top bar's scope or keep its own.</p>
        </section>
        <section>
          <h3>Add a widget</h3>
          <label className="hw-add-scope">
            <span>New widgets read</span>
            <ScopePick value={addScope} options={scopes} onChange={setAddScope} label="Scope for a new widget" />
          </label>
          <ul className="hw-gallery">
            {addable(widgets).map((def) => (
              <li key={def.kind}>
                <span>
                  <strong>{def.title}</strong>
                  <span className="hw-edit-note">{def.description}</span>
                </span>
                <button type="button" className="btn btn-sm" disabled={!canSave} onClick={() => onAdd(def.kind, def.scoped ? addScope : null)}>
                  Add
                </button>
              </li>
            ))}
            {designs.map((design) => (
              <li key={design.id}>
                <span>
                  <strong>{design.name}</strong>
                  <span className="hw-edit-note">{design.description || 'A widget you designed.'}</span>
                </span>
                <button type="button" className="btn btn-sm" disabled={!canSave} onClick={() => onAddDesign(design.id)}>
                  Add
                </button>
              </li>
            ))}
          </ul>
          <p className="hw-edit-note hw-design-more">
            <button type="button" className="home-link-button" onClick={onDescribe}>Describe a widget to the assistant</button>
            {' '}or start from a template in <Link href="/settings/widgets">Settings &gt; Widgets</Link>.
          </p>
        </section>
        {!forTemplate && (
          <section>
            <h3>Pin a surface</h3>
            {unpinned.length === 0 ? (
              <p className="hw-edit-note">Everything you can open is pinned.</p>
            ) : (
              <div className="home-pin-list">
                {unpinned.map((place) => (
                  <button key={place.key} type="button" className="btn btn-sm" disabled={!canSave} onClick={() => onPin(place.key)}>
                    + {place.title}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
