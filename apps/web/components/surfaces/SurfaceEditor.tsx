'use client';

import { useEffect, useMemo, useState } from 'react';
import { evaluateRules } from '@tapestrai/graphql/src/lib/surface-composition/resolve';
import type { ComplianceCondition } from '@/components/forms/ComplianceRuleForm';
import { RecordConditionBuilder } from '@/components/forms/RecordConditionBuilder';
import { ATTRIBUTE_REGISTER_QUERY, RELATIONSHIP_TYPES_QUERY, graphqlQuery } from '@/lib/graphql';
import {
  conditionsFromRows,
  recordOperandContext,
  rowsFromAllRules,
  rowsInWords,
  rowsIssue,
  type RecordAttribute,
  type RecordRelationshipType,
} from '@/lib/record-conditions';
import type { FundRecord, SurfaceCatalog, SurfaceFact, SurfaceResolution, SurfaceTabWrite } from '@/lib/surfaces';

interface Layout {
  id: string;
  name: string;
  mode: 'rule' | 'records' | 'everyone';
  conditions: ComplianceCondition[];
  recordNames: string[];
}

interface Section {
  id: string;
  name: string;
  fluid: boolean;
  layouts: Layout[];
}

interface TabDraft {
  id: string;
  slotCode: string | null;
  name: string;
  appearance: 'always' | 'when';
  conditions: ComplianceCondition[];
  sections: Section[];
}

let nextId = 1;
const uid = () => `c${nextId++}`;

type Experience = SurfaceCatalog['experiences'][number];

function interpretCodes(
  codes: string[],
  experienceByCode: Map<string, Experience>,
): { mode: Layout['mode']; conditions: ComplianceCondition[]; recordNames: string[] } {
  const rules = codes
    .map((code) => experienceByCode.get(code))
    .filter((experience): experience is Experience => Boolean(experience && !experience.isBaseline))
    .map((experience) => experience.applicabilityRules);
  const stored = rules.flatMap((rule) => rule?.conditions || []);
  if (stored.length === 0) return { mode: 'everyone', conditions: [], recordNames: [] };
  if (stored.every((condition) => condition.attributeCode === 'ENTITY_NAME' && condition.operator === 'equals')) {
    return { mode: 'records', conditions: [], recordNames: stored.map((condition) => String(condition.value ?? '')) };
  }
  return { mode: 'rule', conditions: rowsFromAllRules(rules), recordNames: [] };
}

function draftFromCatalog(catalog: SurfaceCatalog): TabDraft[] {
  const experienceByCode = new Map(catalog.experiences.map((experience) => [experience.experienceCode, experience]));
  return catalog.slots.map((slot) => {
    const variants = [...slot.variants].sort((left, right) => left.qualificationPriority - right.qualificationPriority);
    const requiredSets = variants.map((variant) => variant.requiredExperienceCodes.filter((code) => {
      const experience = experienceByCode.get(code);
      return experience && !experience.isBaseline;
    }));
    const shared = requiredSets[0]?.filter((code) => requiredSets.every((set) => set.includes(code))) || [];
    const gate = slot.optionality === 'when_qualified'
      ? rowsFromAllRules(shared.map((code) => experienceByCode.get(code)?.applicabilityRules))
      : [];
    const layouts: Layout[] = variants.map((variant) => {
      const extra = variant.requiredExperienceCodes.filter((code) => {
        const experience = experienceByCode.get(code);
        return experience && !experience.isBaseline && !(slot.optionality === 'when_qualified' && shared.includes(code));
      });
      const interpreted = interpretCodes(extra, experienceByCode);
      const components = catalog.components.filter((component) => component.slotCode === slot.slotCode && component.variantCode === variant.variantCode);
      return {
        id: variant.id,
        name: components.length === 1 ? components[0].componentName : variant.variantName,
        mode: interpreted.mode,
        conditions: interpreted.conditions,
        recordNames: interpreted.recordNames,
      };
    });
    const filled = layouts.length > 0 ? layouts : [{ id: uid(), name: slot.slotName, mode: 'everyone' as const, conditions: [], recordNames: [] }];
    const fluid = filled.length > 1 || filled.some((layout) => layout.mode !== 'everyone');
    return {
      id: slot.id,
      slotCode: slot.slotCode,
      name: slot.slotName,
      appearance: slot.optionality === 'when_qualified' ? 'when' : 'always',
      conditions: gate,
      sections: [{
        id: `${slot.id}-content`,
        name: fluid ? slot.slotName : (filled[0]?.name || slot.slotName),
        fluid,
        layouts: filled,
      }],
    };
  });
}

function payload(tabs: TabDraft[], relationships: Set<string>): SurfaceTabWrite[] {
  return tabs.map((tab) => ({
    slotCode: tab.slotCode,
    name: tab.name.trim() || 'Tab',
    appearance: tab.appearance,
    conditions: tab.appearance === 'when' ? conditionsFromRows(tab.conditions, relationships) : [],
    layouts: tab.sections.flatMap((section) => section.layouts).map((layout) => ({
      name: layout.name.trim() || tab.name,
      mode: layout.mode,
      conditions: layout.mode === 'rule' ? conditionsFromRows(layout.conditions, relationships) : [],
      recordNames: layout.mode === 'records' ? layout.recordNames : [],
    })),
  }));
}

/** With no condition of its own, a tab whose layouts each have a rule opens when one matches. */
function openedByLayouts(tab: TabDraft): boolean {
  return tab.conditions.length === 0
    && tab.sections.flatMap((section) => section.layouts).every((layout) => layout.mode !== 'everyone');
}

/** The first unfinished rule, named so it can be found. */
function draftIssue(tabs: TabDraft[], relationships: Set<string>): string | null {
  for (const tab of tabs) {
    const gate = tab.appearance === 'when' ? rowsIssue(tab.conditions, relationships) : null;
    if (gate) return `${tab.name}: ${gate}`;
    for (const layout of tab.sections.flatMap((section) => section.layouts)) {
      const where = `${tab.name}, ${layout.name}`;
      if (layout.mode === 'records' && layout.recordNames.length === 0) return `${where}: pick at least one record.`;
      if (layout.mode !== 'rule') continue;
      const issue = layout.conditions.length === 0 ? 'add a condition.' : rowsIssue(layout.conditions, relationships);
      if (issue) return `${where}: ${issue}`;
    }
  }
  return null;
}

/** The record's attributes and relationships, as the builder's field list. */
function useSurfaceFields(catalog: SurfaceCatalog) {
  const domainCode = catalog.surface.domainCode;
  const [loaded, setLoaded] = useState<{
    domainCode: string;
    attributes: RecordAttribute[];
    relationshipTypes: RecordRelationshipType[];
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [attributes, relationships] = await Promise.all([
        graphqlQuery<{ attributeRegister: RecordAttribute[] }, { domainCode: string }>(ATTRIBUTE_REGISTER_QUERY, { domainCode }),
        graphqlQuery<{ relationshipTypes: RecordRelationshipType[] }, Record<string, never>>(RELATIONSHIP_TYPES_QUERY, {}),
      ]);
      if (cancelled) return;
      setLoaded({
        domainCode,
        attributes: attributes.data?.attributeRegister || [],
        relationshipTypes: relationships.data?.relationshipTypes || [],
        error: attributes.error?.message || relationships.error?.message || null,
      });
    })();
    return () => { cancelled = true; };
  }, [domainCode]);

  const current = loaded?.domainCode === domainCode ? loaded : null;
  const fields = useMemo(() => {
    const domainName = domainCode.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (letter) => letter.toUpperCase());
    const used = catalog.experiences.flatMap((experience) => (experience.applicabilityRules?.conditions || []).map((condition) => condition.attributeCode)).filter(Boolean);
    return recordOperandContext(
      domainCode,
      domainName,
      current?.attributes || [],
      current ? used : [],
      { relationshipTypes: current?.relationshipTypes || [] },
    );
  }, [catalog, current, domainCode]);

  return { ...fields, loading: !current, error: current?.error || null };
}

function factsMap(facts: SurfaceFact[]): Record<string, string | boolean> {
  return Object.fromEntries(facts.map((fact) => {
    // The server labels a yes/no attribute "present" or "absent".
    const flag = fact.source === 'ATTRIBUTE' && (fact.value === 'present' || fact.value === 'absent');
    return [fact.key, flag ? fact.value === 'present' : fact.value];
  }));
}

export function SurfaceEditor({
  catalog,
  funds,
  previewId,
  onPreview,
  resolution,
  onSave,
}: {
  catalog: SurfaceCatalog;
  funds: FundRecord[];
  previewId: string;
  onPreview: (id: string) => void;
  resolution: SurfaceResolution | null;
  onSave: (tabs: SurfaceTabWrite[]) => Promise<string | null>;
}) {
  const [tabs, setTabs] = useState<TabDraft[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const { ctx, relationships, loading: fieldsLoading, error: fieldsError } = useSurfaceFields(catalog);
  const initial = useMemo(() => draftFromCatalog(catalog), [catalog]);
  const saved = useMemo(() => JSON.stringify(payload(initial, relationships)), [initial, relationships]);

  useEffect(() => {
    setTabs(initial);
    setSelectedId((current) => initial.some((tab) => tab.id === current) ? current : (initial[0]?.id || ''));
    setSaveError(null);
  }, [initial]);

  const selected = tabs.find((tab) => tab.id === selectedId) ?? tabs[0];
  const preview = funds.find((fund) => fund.id === previewId) || funds[0];
  const facts = useMemo(() => factsMap(resolution?.facts || []), [resolution]);
  const dirty = tabs.length > 0 && JSON.stringify(payload(tabs, relationships)) !== saved;
  const issue = draftIssue(tabs, relationships);
  const nameFor = (code: string) => ctx.fields.find((field) => field.attributeCode === code)?.attributeName || code;

  const updateTab = (patch: Partial<TabDraft>) => {
    if (!selected) return;
    setTabs((current) => current.map((tab) => tab.id === selected.id ? { ...tab, ...patch } : tab));
  };

  const holds = (rows: ComplianceCondition[]) =>
    evaluateRules({ conditions: conditionsFromRows(rows, relationships) }, facts).matched;
  const localRows = tabs.map((tab) => {
    const winning = tab.sections.flatMap((section) => section.layouts).find((layout) => (
      layout.mode === 'everyone'
      || (layout.mode === 'records' ? layout.recordNames.includes(preview?.entityName || '') : holds(layout.conditions))
    ));
    const byLayouts = openedByLayouts(tab);
    const shown = tab.appearance === 'always' || (byLayouts ? Boolean(winning) : holds(tab.conditions));
    return {
      id: tab.id,
      name: tab.name,
      shown,
      detail: shown
        ? (winning?.name || tab.sections[0]?.layouts[0]?.name || 'Open')
        : byLayouts ? 'Needs one of its layouts to match.' : `Needs: ${rowsInWords(tab.conditions, nameFor)}`,
    };
  });
  const previewRows = !dirty && resolution
    ? resolution.pages.map((page) => ({
      id: page.slotCode,
      name: page.slotName,
      shown: page.status === 'RENDERED',
      detail: page.status === 'RENDERED' ? (page.variantName || 'Open on the live page') : page.decision,
    }))
    : localRows;

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    const message = await onSave(payload(tabs, relationships));
    setSaving(false);
    if (message) setSaveError(message);
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <p className="se-words" style={{ margin: 0 }}>
          {dirty
            ? `Unsaved. Live pages still use the last save.${issue ? ` Finish this before saving — ${issue}` : ''}`
            : `Saved. Opening ${preview?.entityName || 'a record'} uses these rules.`}
        </p>
        <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || saving || fieldsLoading || Boolean(issue)} onClick={() => { void save(); }}>
          {saving ? 'Saving…' : 'Save to live pages'}
        </button>
      </div>
      {saveError && <div style={{ background: '#fdecec', color: '#b91c1c', padding: '12px 14px', marginBottom: 12, fontSize: 13 }}>{saveError}</div>}
      {fieldsError && <div style={{ background: '#fdecec', color: '#b91c1c', padding: '12px 14px', marginBottom: 12, fontSize: 13 }}>The field list could not be loaded: {fieldsError}</div>}
      <div className="surface-editor">
      <style>{`
        .surface-editor { display: grid; grid-template-columns: 220px minmax(0, 1fr) 280px; gap: 14px; align-items: start; }
        @media (max-width: 1100px) { .surface-editor { grid-template-columns: 1fr; } }
        .se-card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 14px; }
        .se-kicker { font-size: 11px; letter-spacing: 0.08em; font-weight: 600; color: var(--ink-3); margin: 0 0 10px; }
        .se-tab { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 8px; text-align: left; border: 0; border-left: 3px solid transparent; background: transparent; padding: 8px 10px; border-radius: 8px; cursor: pointer; color: var(--ink); font: inherit; }
        .se-tab.on { background: #e7f2f4; border-left-color: #0b5d73; }
        .se-badge { font-size: 10px; border-radius: 999px; padding: 2px 6px; background: var(--bg-alt); color: var(--ink-3); }
        .se-badge.when { background: #fef3c7; color: #92400e; }
        .se-name { width: 100%; border: 0; border-bottom: 1px solid transparent; background: transparent; font: inherit; font-size: 18px; font-weight: 600; color: var(--ink); padding: 2px 0; }
        .se-name:focus { outline: none; border-bottom-color: var(--line); }
        .se-step { font-size: 12px; font-weight: 700; letter-spacing: 0.04em; color: var(--ink-2); margin: 16px 0 8px; }
        .se-seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
        .se-seg button { border: 0; background: var(--surface); padding: 6px 12px; font: inherit; font-size: 13px; cursor: pointer; color: var(--ink-2); }
        .se-seg button.on { background: #0b5d73; color: #fff; }
        .se-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
        .se-row > select, .se-select { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 8px; padding: 6px 8px; font: inherit; font-size: 13px; }
        .se-words { font-size: 12px; color: var(--ink-3); margin: 4px 0 0; }
        /* The middle column is narrow: the field takes its own line, so its name is not cut off. */
        @container (max-width: 760px) {
          .surface-editor .cg-fields { grid-template-columns: 170px minmax(0, 1fr) 32px; }
          .surface-editor .cg-fields > .op:first-child { grid-column: 1 / -1; }
        }
        .se-layout { border: 1px solid var(--line); border-radius: 10px; padding: 12px; margin-bottom: 10px; }
        .se-layout-name { width: 100%; border: 0; background: transparent; font: inherit; font-size: 14px; font-weight: 600; color: var(--ink); }
        .se-pill { border: 1px solid var(--line); background: var(--bg); border-radius: 999px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer; color: var(--ink-2); }
        .se-pill.on { background: #0b5d73; color: #fff; border-color: #0b5d73; }
        .se-fluid { font-size: 11px; color: #0b5d73; background: #e7f2f4; border-radius: 999px; padding: 2px 8px; }
        .se-preview-item { padding: 8px 0; border-bottom: 1px solid var(--line); }
        .se-shown { color: #047857; font-size: 11px; font-weight: 600; }
        .se-hidden { color: var(--ink-3); font-size: 11px; font-weight: 600; }
      `}</style>

      <aside className="se-card">
        <p className="se-kicker">TABS</p>
        {tabs.map((tab) => (
          <button key={tab.id} type="button" className={`se-tab ${tab.id === selected?.id ? 'on' : ''}`} onClick={() => setSelectedId(tab.id)}>
            <span>{tab.name}</span>
            <span className={`se-badge ${tab.appearance === 'when' ? 'when' : ''}`}>{tab.appearance === 'when' ? 'conditional' : 'always'}</span>
          </button>
        ))}
        <button
          type="button"
          className="btn btn-sm"
          style={{ marginTop: 10 }}
          onClick={() => {
            const tab: TabDraft = {
              id: uid(),
              slotCode: null,
              name: 'New tab',
              appearance: 'always',
              conditions: [],
              sections: [{ id: uid(), name: 'Section', fluid: false, layouts: [{ id: uid(), name: 'Layout', mode: 'everyone', conditions: [], recordNames: [] }] }],
            };
            setTabs((current) => [...current, tab]);
            setSelectedId(tab.id);
          }}
        >
          + Add tab
        </button>
      </aside>

      {selected && (
        <section className="se-card">
          <div className="se-row" style={{ justifyContent: 'space-between' }}>
            <input className="se-name" value={selected.name} aria-label="Tab name" onChange={(event) => updateTab({ name: event.target.value })} />
            <button type="button" className="btn btn-sm" onClick={() => setTabs((current) => current.filter((tab) => tab.id !== selected.id))}>Delete tab</button>
          </div>

          <p className="se-step">1 · WHEN DOES THIS TAB APPEAR?</p>
          <div className="se-seg">
            <button type="button" className={selected.appearance === 'always' ? 'on' : ''} onClick={() => updateTab({ appearance: 'always' })}>Always</button>
            <button type="button" className={selected.appearance === 'when' ? 'on' : ''} onClick={() => updateTab({ appearance: 'when' })}>Only when…</button>
          </div>
          {selected.appearance === 'when' && (
            <div style={{ marginTop: 12 }}>
              <RecordConditionBuilder
                key={selected.id}
                rows={selected.conditions}
                ctx={ctx}
                loading={fieldsLoading}
                emptyText={openedByLayouts(selected)
                  ? 'No condition on the tab. It appears when one of its layouts matches.'
                  : 'No conditions yet. This tab appears for no record.'}
                leadText="Tab appears when"
                onCommit={(conditions) => updateTab({ conditions })}
              />
            </div>
          )}
          {selected.appearance === 'always' && <p className="se-words">This tab is on the surface for every record.</p>}

          <p className="se-step">2 · WHAT IS ON THIS TAB?</p>
          {selected.sections.map((section) => (
            <div className="se-layout" key={section.id}>
              <div className="se-row" style={{ justifyContent: 'space-between' }}>
                <input className="se-layout-name" aria-label="Section name" value={section.name} onChange={(event) => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, name: event.target.value } : item) })} />
                {section.fluid && <span className="se-fluid">fluid · {section.layouts.length} layouts</span>}
              </div>
              {section.layouts.map((layout) => (
                <div key={layout.id} style={{ marginTop: 10 }}>
                  <input className="se-layout-name" aria-label="Layout name" value={layout.name} onChange={(event) => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, layouts: item.layouts.map((entry) => entry.id === layout.id ? { ...entry, name: event.target.value } : entry) } : item) })} />
                  {layout.mode === 'everyone' ? (
                    <p className="se-words">Everyone else gets this layout.</p>
                  ) : (
                    <>
                      <div className="se-row">
                        <button type="button" className={`se-pill ${layout.mode === 'rule' ? 'on' : ''}`} onClick={() => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, layouts: item.layouts.map((entry) => entry.id === layout.id ? { ...entry, mode: 'rule' } : entry) } : item) })}>For records matching a rule</button>
                        <button type="button" className={`se-pill ${layout.mode === 'records' ? 'on' : ''}`} onClick={() => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, layouts: item.layouts.map((entry) => entry.id === layout.id ? { ...entry, mode: 'records' } : entry) } : item) })}>For specific records</button>
                      </div>
                      {layout.mode === 'rule' && (
                        <RecordConditionBuilder
                          key={layout.id}
                          rows={layout.conditions}
                          ctx={ctx}
                          loading={fieldsLoading}
                          emptyText="No conditions yet. This layout needs at least one."
                          leadText="Use this layout when"
                          onCommit={(conditions) => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, layouts: item.layouts.map((entry) => entry.id === layout.id ? { ...entry, conditions } : entry) } : item) })}
                        />
                      )}
                      {layout.mode === 'records' && (
                        <div className="se-row">
                          {funds.slice(0, 8).map((fund) => (
                            <button
                              key={fund.id}
                              type="button"
                              className={`se-pill ${layout.recordNames.includes(fund.entityName) ? 'on' : ''}`}
                              onClick={() => {
                                const recordNames = layout.recordNames.includes(fund.entityName)
                                  ? layout.recordNames.filter((name) => name !== fund.entityName)
                                  : [...layout.recordNames, fund.entityName];
                                updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, layouts: item.layouts.map((entry) => entry.id === layout.id ? { ...entry, recordNames } : entry) } : item) });
                              }}
                            >
                              {fund.entityName}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
              {!section.fluid && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() => updateTab({ sections: selected.sections.map((item) => item.id === section.id ? { ...item, fluid: true, layouts: [...item.layouts, { id: uid(), name: 'Another layout', mode: 'rule', conditions: [], recordNames: [] }] } : item) })}
                >
                  Make this section fluid
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      <aside className="se-card">
        <p className="se-kicker">PREVIEW AS</p>
        <select className="se-select" style={{ width: '100%', marginBottom: 8 }} aria-label="Preview record" value={preview?.id || ''} onChange={(event) => onPreview(event.target.value)}>
          {funds.map((fund) => <option key={fund.id} value={fund.id}>{fund.entityName}</option>)}
        </select>
        {preview?.description && <p className="se-words">{preview.description}</p>}
        {previewRows.map((row) => (
          <div className="se-preview-item" key={row.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>{row.name}</strong>
              <span className={row.shown ? 'se-shown' : 'se-hidden'}>{row.shown ? 'open' : 'disabled'}</span>
            </div>
            <div className="se-words">{row.detail}</div>
          </div>
        ))}
        </aside>
      </div>
    </div>
  );
}
