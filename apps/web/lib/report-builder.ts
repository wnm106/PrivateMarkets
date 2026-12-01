/**
 * The Reports page's data: templates and runs over GraphQL, previews and runs from
 * the /api/reports route (laid out on the server). See docs/REPORT_BUILDER.md.
 */
import type { Preview, ProbeInput, ProbeResult, RunResult } from '@tapestrai/graphql/src/lib/report-service';
import type { Binding, ReportDefinition } from '@tapestrai/graphql/src/lib/report-engine';
import type { FieldChoice, TreeHop } from '@tapestrai/graphql/src/lib/report-engine/edit';
import { atPointer } from '@tapestrai/graphql/src/lib/report-engine/interpret';
import { readBrowserAccessToken } from '@/lib/auth-token';

export type { Preview, ProbeInput, ProbeResult, RunResult, Binding, ReportDefinition, FieldChoice, TreeHop };
export { atPointer };

export interface ReportTemplateRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  domainCode: string;
  exposedDomains: string[];
  canvas: string;
  version: number;
  definition: ReportDefinition;
  draft: ReportDefinition | null;
  draftUpdatedAt: string | null;
  isShared: boolean;
  canDesign: boolean;
  updatedAt: string | null;
}

export interface ReportRunRow {
  id: string;
  templateId: string;
  templateVersion: number;
  engineVersion: string;
  entityId: string;
  asOfDate: string;
  knowledgeAt: string;
  status: string;
  pageCount: number | null;
  figureCount: number | null;
  checks: Array<{ key: string; label: string; ties: boolean; difference: number | null }>;
  problems: string[];
  hasFile: boolean;
  /** The files the run kept: pdf, and pptx for a deck. */
  formats: string[];
  fileBytes: number | null;
  errorMessage: string | null;
  createdAt: string;
  createdByLabel: string | null;
}

const TEMPLATE_FIELDS = 'id code name description domainCode exposedDomains canvas version definition draft draftUpdatedAt isShared canDesign updatedAt';

export const REPORT_TEMPLATES_QUERY = `
  query ReportTemplates($domainCode: String) {
    reportTemplates(domainCode: $domainCode) { ${TEMPLATE_FIELDS} }
  }
`;

export const REPORT_RUNS_QUERY = `
  query ReportRuns($templateId: ID, $entityId: ID) {
    reportRuns(templateId: $templateId, entityId: $entityId, first: 25) {
      id templateId templateVersion engineVersion entityId asOfDate knowledgeAt status pageCount figureCount checks problems hasFile formats fileBytes errorMessage createdAt createdByLabel
    }
  }
`;

export const REPORT_FILE_QUERY = `query ReportRunFile($runId: ID!, $format: String) { reportRunFileUrl(runId: $runId, format: $format) }`;

export const CREATE_TEMPLATE_MUTATION = `
  mutation CreateReportTemplate($input: CreateReportTemplateInput!) {
    createReportTemplate(input: $input) { template { ${TEMPLATE_FIELDS} } errors { field message code } }
  }
`;

export const DOMAIN_TYPES_QUERY = `query ReportDomainTypes { domainTypes { domainCode domainName isActive } }`;

export const SAVE_DRAFT_MUTATION = `
  mutation SaveReportDraft($templateId: ID!, $definition: JSON!) {
    saveReportDraft(templateId: $templateId, definition: $definition) { template { ${TEMPLATE_FIELDS} } errors { field message code } }
  }
`;

export const DISCARD_DRAFT_MUTATION = `
  mutation DiscardReportDraft($templateId: ID!) {
    discardReportDraft(templateId: $templateId) { template { ${TEMPLATE_FIELDS} } errors { field message code } }
  }
`;

export const PUBLISH_MUTATION = `
  mutation PublishReportTemplate($templateId: ID!, $definition: JSON, $note: String) {
    publishReportTemplate(templateId: $templateId, definition: $definition, note: $note) { template { ${TEMPLATE_FIELDS} } errors { field message code } }
  }
`;

export const RECORDS_QUERY = `
  query ReportRecords($filter: EntityFilter, $pagination: PaginationInput) {
    entities(filter: $filter, pagination: $pagination) { edges { node { id entityCode entityName domainCode } } totalCount }
  }
`;

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const token = readBrowserAccessToken();
  const res = await fetch('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `The report could not be prepared (${res.status}).`);
  return json as T;
}

export interface PreviewRequest {
  templateId: string;
  entityId: string;
  asOfDate: string;
  knowledgeDate?: string | null;
  use?: 'published' | 'draft' | 'edit';
  definition?: ReportDefinition;
  probes?: ProbeInput[];
}

export const fetchPreview = (r: PreviewRequest) => post<Preview>({ action: 'preview', ...r });
export const startRun = (r: Omit<PreviewRequest, 'use' | 'definition'>) => post<RunResult>({ action: 'run', ...r });

/** The formula, or text, at a figure's origin in a definition, for the formula bar. */
export function formulaAt(def: ReportDefinition, origin: string | undefined): string | null {
  if (!origin) return null;
  const value = atPointer(def, origin);
  return typeof value === 'string' ? value : null;
}

/** The entity tree the designer's Fields list walks: relationships and each type's attributes. */
export const RELATIONSHIP_TYPES_QUERY = `
  query ReportRelationshipTypes {
    relationshipTypes { relationshipCode relationshipName parentDomainCode childDomainCode isActive }
  }
`;

export const ATTRIBUTE_REGISTER_QUERY = `
  query ReportAttributes($domainCode: String) {
    attributeRegister(domainCode: $domainCode) { attributeCode attributeName dataType domainCode }
  }
`;

export interface RelationshipTypeRow {
  relationshipCode: string;
  relationshipName: string;
  parentDomainCode: string | null;
  childDomainCode: string | null;
  isActive: boolean;
}

export interface AttributeRow {
  attributeCode: string;
  attributeName: string;
  dataType: string;
  domainCode: string | null;
}
