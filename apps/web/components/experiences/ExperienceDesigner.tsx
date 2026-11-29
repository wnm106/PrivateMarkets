'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { graphqlMutation, graphqlQuery, DOMAIN_TYPES_QUERY, ENTITIES_QUERY, RELATIONSHIP_TYPES_QUERY } from '@/lib/graphql';
import { DASHBOARDS_QUERY } from '@/lib/reporting';
import {
  CHECK_RECORD_EXPERIENCE_QUERY,
  CREATE_RECORD_EXPERIENCE_MUTATION,
  DELETE_RECORD_EXPERIENCE_MUTATION,
  EXPERIENCE_SECTION_KINDS_QUERY,
  UPDATE_RECORD_EXPERIENCE_MUTATION,
  emptySection,
  experienceInput,
  mergeProposal,
  type ExperienceDraft,
  type ExperiencePipeline,
  type ExperienceProblem,
  type ExperienceSection,
  type ExperienceSectionKind,
  type RecordExperience,
} from '@/lib/experience';
import { setActiveDesigner, subscribeProposals } from '@/lib/designer-bridge';
import { RecordWorkspace } from './RecordWorkspace';

interface DomainOption { domainCode: string; domainName: string; clientName?: string | null }
interface RelationshipOption { relationshipCode: string; relationshipName: string; parentDomainCode: string; childDomainCode: string; cardinality?: string | null }
interface AttributeOption { attributeCode: string; attributeName: string }
interface NamedCode { code: string; name: string }

type Draft = ExperienceDraft;

const ATTRIBUTES_QUERY = `
  query ExperienceDesignerAttributes($domainCode: String!) {
    attributeRegister(domainCode: $domainCode) { attributeCode attributeName }
    domainTemplates(domainCode: $domainCode) { templateCode templateName }
  }
`;

const PLACEMENTS: Array<{ value: string; label: string }> = [
  { value: 'CANVAS', label: 'On the main tab' },
  { value: 'BELOW', label: 'Below the main tab' },
  { value: 'TAB', label: 'Its own tab' },
];

export const NEW_EXPERIENCE_CODE = 'new';

function toDraft(experience: RecordExperience | null, anchor?: string): Draft {
  return {
    experienceName: experience?.experienceName || '',
    description: experience?.description || '',
    anchorDomainCode: experience?.anchorDomainCode || anchor || '',
    sections: experience?.sections || [],
    pipeline: experience?.pipeline || null,
    isDefault: experience?.isDefault ?? false,
    isActive: experience?.isActive ?? true,
  };
}

/** A relationship the section can walk from the anchor, with where it lands. */
interface Walk { key: string; relationshipCode: string; direction: 'UP' | 'DOWN'; domainCode: string; label: string; many: boolean }

function walksFrom(anchor: string, relationships: RelationshipOption[], domains: Map<string, string>): Walk[] {
  const walks: Walk[] = [];
  for (const rel of relationships) {
    const many = String(rel.cardinality || '').toUpperCase().includes('MANY');
    if (rel.parentDomainCode === anchor) {
      walks.push({ key: `${rel.relationshipCode}:DOWN`, relationshipCode: rel.relationshipCode, direction: 'DOWN', domainCode: rel.childDomainCode, many, label: `${rel.relationshipName}: its ${domains.get(rel.childDomainCode) || rel.childDomainCode} ${many ? 'records' : 'record'}` });
    }
    if (rel.childDomainCode === anchor) {
      walks.push({ key: `${rel.relationshipCode}:UP`, relationshipCode: rel.relationshipCode, direction: 'UP', domainCode: rel.parentDomainCode, many: false, label: `${rel.relationshipName}: its ${domains.get(rel.parentDomainCode) || rel.parentDomainCode}` });
    }
  }
  return walks.sort((a, b) => a.label.localeCompare(b.label));
}

export function ExperienceDesigner({ initial, initialAnchor }: { initial: RecordExperience | null; initialAnchor?: string }) {
  const router = useRouter();
  const [saved, setSaved] = useState<RecordExperience | null>(initial);
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial, initialAnchor));
  const [kinds, setKinds] = useState<ExperienceSectionKind[]>([]);
  const [domains, setDomains] = useState<DomainOption[]>([]);
  const [relationships, setRelationships] = useState<RelationshipOption[]>([]);
  const [dashboards, setDashboards] = useState<NamedCode[]>([]);
  const [attributes, setAttributes] = useState<Record<string, AttributeOption[]>>({});
  const [templates, setTemplates] = useState<Record<string, NamedCode[]>>({});
  const [samples, setSamples] = useState<NamedCode[]>([]);
  const [sampleId, setSampleId] = useState('');
  const [problems, setProblems] = useState<ExperienceProblem[] | null>(null);
  const [preview, setPreview] = useState<RecordExperience | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const isNew = !saved;

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(toDraft(saved, initialAnchor)), [draft, saved, initialAnchor]);
  const domainNames = useMemo(() => new Map(domains.map((d) => [d.domainCode, d.domainName])), [domains]);
  const walks = useMemo(() => walksFrom(draft.anchorDomainCode, relationships, domainNames), [draft.anchorDomainCode, relationships, domainNames]);
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const patchSection = (index: number, next: Partial<ExperienceSection>) =>
    setDraft((current) => ({ ...current, sections: current.sections.map((section, i) => (i === index ? { ...section, ...next } : section)) }));

  // Reference lists: section kinds, entity types, relationships.
  useEffect(() => {
    graphqlQuery<{ experienceSectionKinds: ExperienceSectionKind[] }, Record<string, never>>(EXPERIENCE_SECTION_KINDS_QUERY, {})
      .then(({ data }) => setKinds(data?.experienceSectionKinds || []));
    graphqlQuery<{ domainTypes: DomainOption[] }, Record<string, never>>(DOMAIN_TYPES_QUERY, {})
      .then(({ data }) => setDomains((data?.domainTypes || []).slice().sort((a, b) => a.domainName.localeCompare(b.domainName))));
    graphqlQuery<{ relationshipTypes: RelationshipOption[] }, Record<string, never>>(RELATIONSHIP_TYPES_QUERY, {})
      .then(({ data }) => setRelationships(data?.relationshipTypes || []));
  }, []);

  // Dashboards and sample records of the anchor type.
  useEffect(() => {
    const anchor = draft.anchorDomainCode;
    if (!anchor) return;
    let cancelled = false;
    graphqlQuery<{ dashboards: Array<{ dashboardCode: string; dashboardName: string }> }, { domainCode: string; isActive: boolean }>(
      DASHBOARDS_QUERY, { domainCode: anchor, isActive: true },
    ).then(({ data }) => {
      if (!cancelled) setDashboards((data?.dashboards || []).map((d) => ({ code: d.dashboardCode, name: d.dashboardName })));
    });
    graphqlQuery<{ entities: { edges: Array<{ node: { id: string; entityName: string } }> } }, any>(
      ENTITIES_QUERY, { filter: { domainCode: anchor }, pagination: { first: 25 } }, 'network-only',
    ).then(({ data }) => {
      if (cancelled) return;
      const list = (data?.entities?.edges || []).map((edge) => ({ code: edge.node.id, name: edge.node.entityName }));
      setSamples(list);
      setSampleId((current) => (list.some((item) => item.code === current) ? current : list[0]?.code || ''));
    });
    return () => { cancelled = true; };
  }, [draft.anchorDomainCode]);

  // Attributes and templates of every entity type a section shows.
  const sectionDomains = useMemo(() => {
    const codes = new Set<string>([draft.anchorDomainCode]);
    for (const section of draft.sections) if (section.domainCode) codes.add(section.domainCode);
    return [...codes].filter(Boolean);
  }, [draft.anchorDomainCode, draft.sections]);
  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const domainCode of sectionDomains) {
      if (requested.current.has(domainCode)) continue;
      requested.current.add(domainCode);
      graphqlQuery<{ attributeRegister: AttributeOption[]; domainTemplates: Array<{ templateCode: string; templateName: string }> }, { domainCode: string }>(
        ATTRIBUTES_QUERY, { domainCode },
      ).then(({ data }) => {
        setAttributes((current) => ({ ...current, [domainCode]: (data?.attributeRegister || []).slice().sort((a, b) => a.attributeName.localeCompare(b.attributeName)) }));
        setTemplates((current) => ({ ...current, [domainCode]: (data?.domainTemplates || []).map((t) => ({ code: t.templateCode, name: t.templateName })) }));
      });
    }
  }, [sectionDomains]);

  // The check and the preview follow the draft once typing pauses.
  useEffect(() => {
    const handle = setTimeout(() => {
      const input = experienceInput(draft);
      graphqlQuery<{ checkRecordExperience: { valid: boolean; problems: ExperienceProblem[] } }, { input: unknown }>(
        CHECK_RECORD_EXPERIENCE_QUERY, { input }, 'network-only',
      ).then(({ data, error }) => {
        if (error) setProblems([{ message: error.message || 'Could not check the experience.' }]);
        else setProblems(data?.checkRecordExperience.problems || []);
      });
      setPreview({
        id: saved?.id || 'draft',
        experienceCode: saved?.experienceCode || 'DRAFT',
        ...draft,
        sections: draft.sections,
      } as RecordExperience);
    }, 600);
    return () => clearTimeout(handle);
  }, [draft, saved?.id, saved?.experienceCode]);

  // The chat panel sees the open draft and can propose changes to it.
  useEffect(() => {
    setActiveDesigner({
      kind: 'experience',
      domainCode: draft.anchorDomainCode,
      sampleEntityCode: undefined,
      draft: experienceInput(draft),
    });
  }, [draft]);
  useEffect(() => () => { setActiveDesigner(null); }, []);
  const applyProposal = useCallback((proposal: Record<string, any>) => {
    setDraft((current) => mergeProposal(current, proposal));
    setMessage({ tone: 'ok', text: 'Applied the assistant’s changes to the draft. Check the preview, then save.' });
  }, []);
  useEffect(() => subscribeProposals((queued) => applyProposal(queued.proposal)), [applyProposal]);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    const input = experienceInput(draft);
    const result = saved
      ? await graphqlMutation<{ updateRecordExperience: { experience: RecordExperience | null; errors: ExperienceProblem[] } }, any>(
        UPDATE_RECORD_EXPERIENCE_MUTATION, { id: saved.id, input })
      : await graphqlMutation<{ createRecordExperience: { experience: RecordExperience | null; errors: ExperienceProblem[] } }, any>(
        CREATE_RECORD_EXPERIENCE_MUTATION, { input });
    setSaving(false);
    const out = saved ? (result.data as any)?.updateRecordExperience : (result.data as any)?.createRecordExperience;
    if (result.error || !out?.experience) {
      const errors: ExperienceProblem[] = out?.errors?.length ? out.errors : [{ message: result.error?.message || 'Could not save.' }];
      setProblems(errors);
      setMessage({ tone: 'error', text: errors.map((e) => e.message).join(' ') });
      return;
    }
    setSaved(out.experience);
    setDraft(toDraft(out.experience));
    setMessage({ tone: 'ok', text: `Saved ${out.experience.clientName ? `for ${out.experience.clientName}` : 'as a shared experience'}.` });
    if (!saved) router.replace(`/admin/experiences/${encodeURIComponent(out.experience.experienceCode)}`);
  };

  const remove = async () => {
    if (!saved || !window.confirm(`Delete the experience ${saved.experienceName}? Records will open in their default view instead.`)) return;
    const result = await graphqlMutation<{ deleteRecordExperience: { success: boolean; errors: ExperienceProblem[] } }, { id: string }>(
      DELETE_RECORD_EXPERIENCE_MUTATION, { id: saved.id });
    const out = result.data?.deleteRecordExperience;
    if (!out?.success) {
      setMessage({ tone: 'error', text: out?.errors?.map((e) => e.message).join(' ') || result.error?.message || 'Could not delete.' });
      return;
    }
    router.push('/admin/experiences');
  };

  const moveSection = (index: number, by: number) => setDraft((current) => {
    const sections = current.sections.slice();
    const target = index + by;
    if (target < 0 || target >= sections.length) return current;
    [sections[index], sections[target]] = [sections[target], sections[index]];
    return { ...current, sections };
  });

  const problemsFor = (prefix: string) => (problems || []).filter((item) => (item.field || '').startsWith(prefix));
  const owner = saved ? (saved.clientName || 'Shared with every client') : 'Saved for the client you are working in, or shared when you are a tenant administrator';

  return (
    <div className="view-fade xd">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <Link href="/admin/experiences" className="crumb-link">Record Experiences</Link>
        <span className="sep">›</span>
        <span className="crumb-current">{saved?.experienceName || 'New experience'}</span>
      </div>
      <div className="page-header">
        <div className="page-title-block">
          <div>
            <div className="page-title">{draft.experienceName || 'New experience'}</div>
            <div className="page-meta">{owner}{saved ? ` · ${saved.experienceCode}` : ''}{dirty ? ' · unsaved changes' : ''}</div>
          </div>
        </div>
        <div className="page-actions">
          {saved && <button type="button" className="btn" onClick={remove}>Delete</button>}
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving || (!dirty && !isNew)}>
            {saving ? 'Saving…' : isNew ? 'Create experience' : 'Save'}
          </button>
        </div>
      </div>

      {message && <div className={message.tone === 'ok' ? 'xd-note' : 'xp-error'} role="status">{message.text}</div>}

      <div className="xd-layout">
        <div className="xd-editor">
          <section className="xd-panel">
            <h3 className="xd-h">Details</h3>
            <label className="xd-label" htmlFor="xd-name">Name</label>
            <input id="xd-name" className="xp-input" value={draft.experienceName} placeholder="For example: Fund desk" onChange={(e) => patch({ experienceName: e.target.value })} />
            <label className="xd-label" htmlFor="xd-description">What it is for</label>
            <textarea id="xd-description" className="xp-input" rows={2} value={draft.description || ''} onChange={(e) => patch({ description: e.target.value })} />
            <label className="xd-label" htmlFor="xd-anchor">Opens on</label>
            <select id="xd-anchor" className="xp-input" value={draft.anchorDomainCode} onChange={(e) => patch({ anchorDomainCode: e.target.value })}>
              <option value="">Choose an entity type</option>
              {domains.map((domain) => (
                <option key={domain.domainCode} value={domain.domainCode}>{domain.domainName}{domain.clientName ? ` (${domain.clientName})` : ''}</option>
              ))}
            </select>
            <div className="xd-checks">
              <label><input type="checkbox" checked={draft.isDefault} onChange={(e) => patch({ isDefault: e.target.checked })} /> Open {domainNames.get(draft.anchorDomainCode) || 'these'} records in this view by default</label>
              <label><input type="checkbox" checked={draft.isActive} onChange={(e) => patch({ isActive: e.target.checked })} /> Active</label>
            </div>
            <ProblemList items={problemsFor('experienceName').concat(problemsFor('anchorDomainCode'), problemsFor('isDefault'), problemsFor('general'))} />
          </section>

          <section className="xd-panel">
            <h3 className="xd-h">Sections</h3>
            {draft.sections.length === 0 && <div className="xp-empty">No sections yet. Add the first one below.</div>}
            {draft.sections.map((section, index) => {
              const info = kinds.find((kind) => kind.kind === section.kind);
              const walkKey = section.relationshipCode ? `${section.relationshipCode}:${section.direction || 'DOWN'}` : '';
              const fieldDomain = section.domainCode || '';
              const options = attributes[fieldDomain] || [];
              const sectionProblems = problemsFor(`sections[${index}]`);
              return (
                <div key={index} className="xd-section">
                  <div className="xd-section-head">
                    <input aria-label="Section title" className="xp-input xd-title" value={section.title} onChange={(e) => patchSection(index, { title: e.target.value })} />
                    <select aria-label="Section kind" className="xp-input xd-kind" value={section.kind} onChange={(e) => patchSection(index, {
                      kind: e.target.value,
                      placement: e.target.value === 'FORM' ? 'CANVAS' : 'TAB',
                      domainCode: e.target.value === 'FORM' && !section.relationshipCode ? draft.anchorDomainCode : section.domainCode,
                    })}>
                      {kinds.map((kind) => <option key={kind.kind} value={kind.kind}>{kind.label}</option>)}
                    </select>
                    <div className="xd-order">
                      <button type="button" className="btn btn-sm" onClick={() => moveSection(index, -1)} disabled={index === 0} aria-label="Move up">Up</button>
                      <button type="button" className="btn btn-sm" onClick={() => moveSection(index, 1)} disabled={index === draft.sections.length - 1} aria-label="Move down">Down</button>
                      <button type="button" className="btn btn-sm" onClick={() => patch({ sections: draft.sections.filter((_, i) => i !== index) })}>Remove</button>
                    </div>
                  </div>
                  {info && <p className="xd-hint">{info.purpose}</p>}

                  {(section.kind === 'FORM' || section.kind === 'GRID') && (
                    <div className="xd-grid2">
                      <div>
                        <label className="xd-label">Shows</label>
                        <select className="xp-input" value={walkKey} onChange={(e) => {
                          const walk = walks.find((item) => item.key === e.target.value);
                          patchSection(index, walk
                            ? { relationshipCode: walk.relationshipCode, direction: walk.direction, domainCode: walk.domainCode, columns: [], templateCode: null }
                            : { relationshipCode: null, direction: null, domainCode: draft.anchorDomainCode, columns: [], templateCode: null });
                        }}>
                          {section.kind === 'FORM' && <option value="">This record</option>}
                          {section.kind === 'GRID' && <option value="">Choose related records</option>}
                          {walks.filter((walk) => (section.kind === 'GRID' ? walk.many : !walk.many || walk.direction === 'UP')).map((walk) => (
                            <option key={walk.key} value={walk.key}>{walk.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="xd-label">Where</label>
                        <select className="xp-input" value={section.placement} onChange={(e) => patchSection(index, { placement: e.target.value })} disabled={section.kind === 'GRID'}>
                          {PLACEMENTS.map((placement) => <option key={placement.value} value={placement.value}>{placement.label}</option>)}
                        </select>
                      </div>
                    </div>
                  )}

                  {section.kind === 'FORM' && fieldDomain && (templates[fieldDomain] || []).length > 0 && (
                    <>
                      <label className="xd-label">Template</label>
                      <select className="xp-input" value={section.templateCode || ''} onChange={(e) => patchSection(index, { templateCode: e.target.value || null })}>
                        <option value="">The record&apos;s own template</option>
                        {(templates[fieldDomain] || []).map((template) => <option key={template.code} value={template.code}>{template.name}</option>)}
                      </select>
                    </>
                  )}

                  {(section.kind === 'FORM' || section.kind === 'GRID') && fieldDomain && (
                    <>
                      <label className="xd-label">{section.kind === 'GRID' ? 'Columns' : 'Fields'} <span className="xd-muted">{section.kind === 'FORM' ? 'none ticked shows every field of the template' : ''}</span></label>
                      {options.length === 0 && <div className="xp-empty">Loading fields…</div>}
                      <div className="xd-fields">
                        {options.map((attribute) => (
                          <label key={attribute.attributeCode}>
                            <input
                              type="checkbox"
                              checked={section.columns.includes(attribute.attributeCode)}
                              onChange={(e) => patchSection(index, {
                                columns: e.target.checked
                                  ? [...section.columns, attribute.attributeCode]
                                  : section.columns.filter((code) => code !== attribute.attributeCode),
                              })}
                            />
                            {attribute.attributeName}
                          </label>
                        ))}
                      </div>
                    </>
                  )}

                  {section.kind === 'DASHBOARD' && (
                    <>
                      <label className="xd-label">Dashboard</label>
                      <select className="xp-input" value={section.dashboardCode || ''} onChange={(e) => patchSection(index, { dashboardCode: e.target.value || null })}>
                        <option value="">Choose a dashboard</option>
                        {dashboards.map((dashboard) => <option key={dashboard.code} value={dashboard.code}>{dashboard.name}</option>)}
                      </select>
                      {dashboards.length === 0 && <p className="xd-hint">There are no dashboards on this entity type yet. <Link href="/admin/dashboards" className="crumb-link">Design one</Link>.</p>}
                    </>
                  )}
                  <ProblemList items={sectionProblems} />
                </div>
              );
            })}
            <div className="xd-add">
              {kinds.map((kind) => (
                <button key={kind.kind} type="button" className="btn btn-sm" disabled={!draft.anchorDomainCode}
                  onClick={() => patch({ sections: [...draft.sections, emptySection(kind.kind, draft.sections.length, draft.anchorDomainCode)] })}>
                  Add {kind.label.toLowerCase()}
                </button>
              ))}
            </div>
          </section>

          <PipelineEditor
            pipeline={draft.pipeline || null}
            attributes={attributes[draft.anchorDomainCode] || []}
            onChange={(pipeline) => patch({ pipeline })}
            problems={problemsFor('pipeline')}
          />
        </div>

        <div className="xd-preview">
          <div className="xd-preview-head">
            <h3 className="xd-h">Preview</h3>
            <select aria-label="Record to preview" className="xp-input xd-sample" value={sampleId} onChange={(e) => setSampleId(e.target.value)}>
              {samples.length === 0 && <option value="">No records of this type</option>}
              {samples.map((sample) => <option key={sample.code} value={sample.code}>{sample.name}</option>)}
            </select>
          </div>
          <p className="xd-hint">A real record in this view. Changes you make to its values here are saved to the record.</p>
          {problems && problems.length === 0 && <div className="xd-note">The draft fits the data model.</div>}
          {problems && problems.length > 0 && <div className="xp-error">{problems.length === 1 ? 'One thing to fix' : `${problems.length} things to fix`} before it can be saved. Each is shown under its part.</div>}
          {preview && sampleId && preview.anchorDomainCode && preview.sections.length > 0
            ? <RecordWorkspace key={`${sampleId}`} experienceCode={preview.experienceCode} entityId={sampleId} draft={preview} />
            : <div className="xp-empty">{!draft.anchorDomainCode ? 'Choose what the experience opens on.' : !draft.sections.length ? 'Add a section to see it here.' : 'Choose a record to preview.'}</div>}
        </div>
      </div>
    </div>
  );
}

function ProblemList({ items }: { items: ExperienceProblem[] }) {
  if (!items.length) return null;
  return (
    <ul className="xd-problems">
      {items.map((item, index) => <li key={index}>{item.message}</li>)}
    </ul>
  );
}

function PipelineEditor({ pipeline, attributes, onChange, problems }: {
  pipeline: ExperiencePipeline | null;
  attributes: Array<{ attributeCode: string; attributeName: string }>;
  onChange: (pipeline: ExperiencePipeline | null) => void;
  problems: ExperienceProblem[];
}) {
  const stagesText = (pipeline?.stages || []).map((stage) => (stage.label && stage.label !== stage.code ? `${stage.code} = ${stage.label}` : stage.code)).join('\n');
  return (
    <section className="xd-panel">
      <h3 className="xd-h">Pipeline board</h3>
      {!pipeline && (
        <div className="xd-row">
          <span className="xd-muted">Optional. A board of these records by stage; opening a card opens this view.</span>
          <button type="button" className="btn btn-sm" onClick={() => onChange({ stageAttribute: '', stages: [], cardAttributes: [] })}>Add a board</button>
        </div>
      )}
      {pipeline && (
        <>
          <label className="xd-label">Stage field</label>
          <select className="xp-input" value={pipeline.stageAttribute} onChange={(e) => onChange({ ...pipeline, stageAttribute: e.target.value })}>
            <option value="">Choose the field that holds the stage</option>
            {attributes.map((attribute) => <option key={attribute.attributeCode} value={attribute.attributeCode}>{attribute.attributeName}</option>)}
          </select>
          <label className="xd-label">Stages, in order <span className="xd-muted">one per line: VALUE or VALUE = Label</span></label>
          <textarea className="xp-input" rows={4} defaultValue={stagesText} key={stagesText} onBlur={(e) => onChange({
            ...pipeline,
            stages: e.target.value.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
              const [code, label] = line.split('=').map((part) => part.trim());
              return { code, label: label || code };
            }),
          })} />
          <label className="xd-label">Shown on each card</label>
          <div className="xd-fields">
            {attributes.map((attribute) => (
              <label key={attribute.attributeCode}>
                <input type="checkbox" checked={pipeline.cardAttributes.includes(attribute.attributeCode)} onChange={(e) => onChange({
                  ...pipeline,
                  cardAttributes: e.target.checked ? [...pipeline.cardAttributes, attribute.attributeCode] : pipeline.cardAttributes.filter((code) => code !== attribute.attributeCode),
                })} />
                {attribute.attributeName}
              </label>
            ))}
          </div>
          <div className="xd-row"><button type="button" className="btn btn-sm" onClick={() => onChange(null)}>Remove the board</button></div>
        </>
      )}
      <ProblemList items={problems} />
    </section>
  );
}
