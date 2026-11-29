import type { EntityData } from '@/components/detail/types';

export interface ExperienceSection {
  key: string;
  title: string;
  kind: string;
  placement: string;
  domainCode?: string | null;
  relationshipCode?: string | null;
  direction?: string | null;
  columns: string[];
  dashboardCode?: string | null;
  templateCode?: string | null;
}

export interface ExperiencePipelineStage {
  code: string;
  label: string;
}

export interface ExperiencePipeline {
  stageAttribute: string;
  stages: ExperiencePipelineStage[];
  cardAttributes: string[];
}

export interface RecordExperience {
  id: string;
  experienceCode: string;
  experienceName: string;
  description?: string | null;
  anchorDomainCode: string;
  sections: ExperienceSection[];
  pipeline?: ExperiencePipeline | null;
  isDefault: boolean;
  isActive: boolean;
  /** The client it belongs to; null when it is shared by every client. */
  clientId?: string | null;
  clientName?: string | null;
  updatedAt?: string | null;
}

export interface CatalogAttribute {
  attributeCode: string;
  attributeName: string;
  dataType?: string | null;
  displaySection?: string | null;
  displayGroup?: number | null;
  isEditable?: boolean | null;
  isVisible?: boolean | null;
  isDerived?: boolean | null;
  domainCode?: string | null;
}

export interface RelatedRef {
  id: string;
  code: string;
  name: string;
  domainCode: string;
}

export const EXPERIENCE_FIELDS = `
  id
  experienceCode
  experienceName
  description
  anchorDomainCode
  isDefault
  isActive
  clientId
  clientName
  updatedAt
  sections {
    key
    title
    kind
    placement
    domainCode
    relationshipCode
    direction
    columns
    dashboardCode
    templateCode
  }
  pipeline {
    stageAttribute
    cardAttributes
    stages { code label }
  }
`;

export const RECORD_EXPERIENCE_QUERY = `
  query RecordExperience($experienceCode: String!) {
    recordExperience(experienceCode: $experienceCode) { ${EXPERIENCE_FIELDS} }
  }
`;

export const RECORD_EXPERIENCES_QUERY = `
  query RecordExperiences($anchorDomainCode: String, $isActive: Boolean) {
    recordExperiences(anchorDomainCode: $anchorDomainCode, isActive: $isActive) { ${EXPERIENCE_FIELDS} }
  }
`;

export interface ExperienceSectionKind {
  kind: string;
  label: string;
  purpose: string;
  needs: string;
}

export interface ExperienceProblem {
  field?: string | null;
  message: string;
  code?: string;
}

export const EXPERIENCE_SECTION_KINDS_QUERY = `
  query ExperienceSectionKinds {
    experienceSectionKinds { kind label purpose needs }
  }
`;

export const CHECK_RECORD_EXPERIENCE_QUERY = `
  query CheckRecordExperience($input: JSON!) {
    checkRecordExperience(input: $input) { valid problems { field message code } }
  }
`;

export const CREATE_RECORD_EXPERIENCE_MUTATION = `
  mutation CreateRecordExperience($input: RecordExperienceInput!) {
    createRecordExperience(input: $input) { experience { ${EXPERIENCE_FIELDS} } errors { field message code } }
  }
`;

export const UPDATE_RECORD_EXPERIENCE_MUTATION = `
  mutation UpdateRecordExperience($id: ID!, $input: RecordExperienceInput!) {
    updateRecordExperience(id: $id, input: $input) { experience { ${EXPERIENCE_FIELDS} } errors { field message code } }
  }
`;

export const DELETE_RECORD_EXPERIENCE_MUTATION = `
  mutation DeleteRecordExperience($id: ID!) {
    deleteRecordExperience(id: $id) { success errors { field message code } }
  }
`;

/**
 * The experience a record opens in: the default of the caller's own client,
 * then the shared default, then the first one. The list holds only what the
 * caller may see, so a client's own experience is one of theirs.
 */
export function defaultExperience(experiences: RecordExperience[]): RecordExperience | null {
  return experiences.find((item) => item.isDefault && item.clientId)
    || experiences.find((item) => item.isDefault)
    || experiences[0]
    || null;
}

/** What the experience designer edits. */
export type ExperienceDraft = Pick<RecordExperience, 'experienceName' | 'description' | 'anchorDomainCode' | 'sections' | 'pipeline' | 'isDefault' | 'isActive'>;

/** A new section of a kind: forms sit on the main tab and show the anchor; everything else gets its own tab. */
export function emptySection(kind: string, index: number, anchor: string): ExperienceSection {
  return {
    key: `section-${index + 1}`,
    title: kind === 'GRID' ? 'Related records' : kind === 'DASHBOARD' ? 'Insight' : 'Details',
    kind,
    placement: kind === 'FORM' ? 'CANVAS' : 'TAB',
    domainCode: kind === 'FORM' ? anchor : null,
    relationshipCode: null,
    direction: null,
    columns: [],
    dashboardCode: null,
    templateCode: null,
  };
}

/** Reads an assistant proposal into the draft. Arrays replace; other fields merge. */
export function mergeProposal(draft: ExperienceDraft, proposal: Record<string, any>): ExperienceDraft {
  const next = { ...draft };
  if (typeof proposal.experienceName === 'string') next.experienceName = proposal.experienceName;
  if (typeof proposal.description === 'string') next.description = proposal.description;
  if (typeof proposal.anchorDomainCode === 'string') next.anchorDomainCode = proposal.anchorDomainCode.toUpperCase();
  if (Array.isArray(proposal.sections)) {
    next.sections = proposal.sections.map((raw: any, index: number) => ({
      ...emptySection(String(raw?.kind || 'FORM').toUpperCase(), index, next.anchorDomainCode),
      ...raw,
      kind: String(raw?.kind || 'FORM').toUpperCase(),
      placement: String(raw?.placement || (String(raw?.kind || 'FORM').toUpperCase() === 'FORM' ? 'CANVAS' : 'TAB')).toUpperCase(),
      columns: Array.isArray(raw?.columns) ? raw.columns.map(String) : [],
    }));
  }
  if (proposal.pipeline === null) next.pipeline = null;
  else if (proposal.pipeline && typeof proposal.pipeline === 'object') {
    next.pipeline = {
      stageAttribute: String(proposal.pipeline.stageAttribute || ''),
      stages: Array.isArray(proposal.pipeline.stages) ? proposal.pipeline.stages.map((s: any) => ({ code: String(s?.code || ''), label: String(s?.label || s?.code || '') })) : [],
      cardAttributes: Array.isArray(proposal.pipeline.cardAttributes) ? proposal.pipeline.cardAttributes.map(String) : [],
    };
  }
  if (typeof proposal.isDefault === 'boolean') next.isDefault = proposal.isDefault;
  return next;
}

/** The input the save mutations take, from a draft. */
export function experienceInput(draft: ExperienceDraft) {
  return {
    experienceName: draft.experienceName,
    description: draft.description || null,
    anchorDomainCode: draft.anchorDomainCode,
    sections: draft.sections,
    pipeline: draft.pipeline && (draft.pipeline.stageAttribute || draft.pipeline.stages.length) ? draft.pipeline : null,
    isDefault: draft.isDefault,
    isActive: draft.isActive,
  };
}

export function attributeText(raw: unknown): string {
  if (raw == null) return '';
  if (typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)) {
    const value = (raw as { value: unknown }).value;
    return value == null ? '' : String(value);
  }
  return String(raw);
}

export function relatedRefs(entity: EntityData, section: ExperienceSection): RelatedRef[] {
  if (!section.relationshipCode) {
    return [{
      id: entity.id,
      code: entity.entityCode,
      name: entity.entityName,
      domainCode: entity.domainCode,
    }];
  }
  const up = (section.direction || 'DOWN').toUpperCase() === 'UP';
  if (up) {
    return (entity.parentRelationships || [])
      .filter((rel) => rel.relationshipCode === section.relationshipCode)
      .map((rel) => ({
        id: rel.parentEntityId,
        code: rel.parentEntityCode,
        name: rel.parentEntityName,
        domainCode: rel.parentDomainCode,
      }));
  }
  return (entity.childRelationships || [])
    .filter((rel) => rel.relationshipCode === section.relationshipCode)
    .map((rel) => ({
      id: rel.childEntityId,
      code: rel.childEntityCode,
      name: rel.childEntityName,
      domainCode: rel.childDomainCode,
    }));
}

/** Visible attributes for a section. Pinned columns lead; every other visible attribute follows, so a newly added attribute still appears. */
export function fieldsForSection(
  catalog: CatalogAttribute[],
  assignedCodes: Set<string>,
  domainCode: string,
  columns: string[],
): CatalogAttribute[] {
  const visible = catalog.filter((attr) => {
    if (attr.isVisible === false) return false;
    return attr.domainCode === domainCode || assignedCodes.has(attr.attributeCode);
  });
  const byOrder = (a: CatalogAttribute, b: CatalogAttribute) =>
    (a.displayGroup ?? 0) - (b.displayGroup ?? 0) || a.attributeName.localeCompare(b.attributeName);
  if (columns.length === 0) return [...visible].sort(byOrder);
  const byCode = new Map(visible.map((attr) => [attr.attributeCode, attr]));
  const pinned = columns.map((code) => byCode.get(code)).filter((attr): attr is CatalogAttribute => Boolean(attr));
  const pinnedCodes = new Set(columns);
  const rest = visible.filter((attr) => !pinnedCodes.has(attr.attributeCode)).sort(byOrder);
  return [...pinned, ...rest];
}

export function groupFields(fields: CatalogAttribute[]): Array<{ section: string; fields: CatalogAttribute[] }> {
  const groups = new Map<string, CatalogAttribute[]>();
  for (const field of fields) {
    const section = field.displaySection || 'General';
    const list = groups.get(section) || [];
    list.push(field);
    groups.set(section, list);
  }
  return Array.from(groups.entries()).map(([section, sectionFields]) => ({ section, fields: sectionFields }));
}

export function readOnlyField(field: CatalogAttribute): boolean {
  return field.isDerived === true || field.isEditable === false;
}

export function inputKind(dataType?: string | null): 'text' | 'number' | 'date' | 'checkbox' {
  const type = (dataType || '').toUpperCase();
  if (type === 'DATE') return 'date';
  if (type === 'BOOLEAN') return 'checkbox';
  if (['NUMBER', 'INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(type)) return 'number';
  return 'text';
}
