/**
 * What a record experience may contain, and the check that it fits the
 * caller's data model. One interpreter: the save mutation, the designer and
 * the assistant's validate_experience tool all call checkExperience.
 *
 * An experience composes one anchor record with sections. Each section kind is
 * built once in code (apps/web/components/experiences/RecordWorkspace.tsx), so
 * a client designs a working screen as data and never writes code for one.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const SECTION_KINDS = ['FORM', 'GRID', 'DASHBOARD', 'ALLOCATION', 'COVENANT_TEST'] as const;
export const SECTION_PLACEMENTS = ['CANVAS', 'TAB', 'BELOW'] as const;
export const SECTION_DIRECTIONS = ['UP', 'DOWN'] as const;

export type SectionKind = (typeof SECTION_KINDS)[number];

/** What each kind shows, for the designer and the assistant. */
export const SECTION_KIND_INFO: Record<SectionKind, { label: string; purpose: string; needs: string }> = {
  FORM: {
    label: 'Form',
    purpose: 'The fields of one record, edited in place: the anchor, or the one record a to-one relationship reaches.',
    needs: 'domainCode; relationshipCode and direction to reach a related record; columns to choose fields (all the template\'s fields when empty).',
  },
  GRID: {
    label: 'Grid',
    purpose: 'The related records a relationship reaches, one row each, edited in place, with a way to add one. Its own tab.',
    needs: 'domainCode, relationshipCode, direction, and columns.',
  },
  DASHBOARD: {
    label: 'Dashboard',
    purpose: 'A saved dashboard run on the anchor record. Its own tab.',
    needs: 'dashboardCode of a dashboard on the anchor\'s entity type.',
  },
  ALLOCATION: {
    label: 'Allocation board',
    purpose: 'The deal allocation board for the anchor record. Its own tab.',
    needs: 'Nothing else. The anchor must be a deal.',
  },
  COVENANT_TEST: {
    label: 'Covenant test',
    purpose: 'The covenant test, its definition line by line, and the certificate beside the calculation. Its own tab.',
    needs: 'Nothing else. The anchor must be a covenant.',
  },
};

export interface ExperienceSectionSpec {
  key: string;
  title: string;
  kind: SectionKind;
  placement: (typeof SECTION_PLACEMENTS)[number];
  domainCode: string | null;
  relationshipCode: string | null;
  direction: (typeof SECTION_DIRECTIONS)[number] | null;
  columns: string[];
  dashboardCode: string | null;
  templateCode: string | null;
}

export interface ExperiencePipelineSpec {
  stageAttribute: string;
  stages: Array<{ code: string; label: string }>;
  cardAttributes: string[];
}

export interface ExperienceSpec {
  experienceName: string;
  description: string | null;
  anchorDomainCode: string;
  sections: ExperienceSectionSpec[];
  pipeline: ExperiencePipelineSpec | null;
  isDefault: boolean;
  isActive: boolean;
}

export interface ExperienceProblem {
  field: string;
  message: string;
}

const CODE = /^[A-Z0-9_]+$/;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim());
const code = (value: unknown): string | null => {
  const out = text(value).toUpperCase();
  return out || null;
};

/** A stable key from a title: lower case, words joined by hyphens. */
export function sectionKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'section';
}

/** An experience code from its name, made unique with a suffix when it is taken. */
export function experienceCodeFrom(name: string, taken: Set<string>): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'EXPERIENCE';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const next = `${base}_${n}`;
    if (!taken.has(next)) return next;
  }
}

/**
 * Reads a proposed experience into its stored shape and lists what is wrong
 * with it on its own, before the data model is consulted.
 */
export function normalizeExperience(raw: any): { spec: ExperienceSpec; problems: ExperienceProblem[] } {
  const problems: ExperienceProblem[] = [];
  const anchorDomainCode = code(raw?.anchorDomainCode) || '';
  const experienceName = text(raw?.experienceName);
  if (!experienceName) problems.push({ field: 'experienceName', message: 'Give the experience a name.' });
  if (!anchorDomainCode) problems.push({ field: 'anchorDomainCode', message: 'Choose the entity type the experience opens on.' });

  const rawSections: any[] = Array.isArray(raw?.sections) ? raw.sections : [];
  if (!rawSections.length) problems.push({ field: 'sections', message: 'Add at least one section.' });
  const keys = new Set<string>();
  const sections: ExperienceSectionSpec[] = rawSections.map((item, index) => {
    const at = `sections[${index}]`;
    const title = text(item?.title) || `Section ${index + 1}`;
    let key = sectionKey(text(item?.key) || title);
    if (key === 'record') key = 'record-section';
    while (keys.has(key)) key = `${key}-${index + 1}`;
    keys.add(key);

    const kindText = code(item?.kind) || 'FORM';
    const kind = (SECTION_KINDS as readonly string[]).includes(kindText) ? (kindText as SectionKind) : 'FORM';
    if (kind !== kindText) problems.push({ field: `${at}.kind`, message: `${title}: kind must be one of ${SECTION_KINDS.join(', ')}.` });

    const placementText = code(item?.placement) || 'CANVAS';
    const placement = (SECTION_PLACEMENTS as readonly string[]).includes(placementText) ? placementText as ExperienceSectionSpec['placement'] : 'CANVAS';
    if (placement !== placementText) problems.push({ field: `${at}.placement`, message: `${title}: placement must be one of ${SECTION_PLACEMENTS.join(', ')}.` });

    const relationshipCode = code(item?.relationshipCode);
    const directionText = code(item?.direction);
    const direction = relationshipCode
      ? ((SECTION_DIRECTIONS as readonly string[]).includes(directionText || 'DOWN') ? (directionText || 'DOWN') as 'UP' | 'DOWN' : 'DOWN')
      : null;
    if (relationshipCode && directionText && !(SECTION_DIRECTIONS as readonly string[]).includes(directionText)) {
      problems.push({ field: `${at}.direction`, message: `${title}: direction must be UP (to a parent) or DOWN (to children).` });
    }

    const columns = (Array.isArray(item?.columns) ? item.columns : [])
      .map((column: unknown) => code(column))
      .filter((column: string | null): column is string => !!column);
    const section: ExperienceSectionSpec = {
      key,
      title,
      kind,
      placement,
      domainCode: code(item?.domainCode) || (kind === 'FORM' && !relationshipCode ? anchorDomainCode || null : null),
      relationshipCode,
      direction,
      columns: [...new Set<string>(columns)],
      dashboardCode: code(item?.dashboardCode),
      templateCode: code(item?.templateCode),
    };

    if (kind === 'GRID') {
      if (!relationshipCode) problems.push({ field: `${at}.relationshipCode`, message: `${title}: a grid lists the records a relationship reaches. Choose the relationship.` });
      if (!section.domainCode) problems.push({ field: `${at}.domainCode`, message: `${title}: choose the entity type the grid lists.` });
      if (!section.columns.length) problems.push({ field: `${at}.columns`, message: `${title}: choose the columns the grid shows.` });
    }
    if (kind === 'FORM' && relationshipCode && !section.domainCode) {
      problems.push({ field: `${at}.domainCode`, message: `${title}: choose the entity type of the related record.` });
    }
    if (kind === 'DASHBOARD' && !section.dashboardCode) {
      problems.push({ field: `${at}.dashboardCode`, message: `${title}: choose the dashboard to show.` });
    }
    return section;
  });

  let pipeline: ExperiencePipelineSpec | null = null;
  if (raw?.pipeline && typeof raw.pipeline === 'object' && (text(raw.pipeline.stageAttribute) || (raw.pipeline.stages || []).length)) {
    const stages = (Array.isArray(raw.pipeline.stages) ? raw.pipeline.stages : [])
      .map((stage: any) => ({ code: text(stage?.code), label: text(stage?.label) || text(stage?.code) }))
      .filter((stage: { code: string }) => stage.code);
    pipeline = {
      stageAttribute: code(raw.pipeline.stageAttribute) || '',
      stages,
      cardAttributes: (Array.isArray(raw.pipeline.cardAttributes) ? raw.pipeline.cardAttributes : [])
        .map((item: unknown) => code(item))
        .filter((item: string | null): item is string => !!item),
    };
    if (!pipeline.stageAttribute) problems.push({ field: 'pipeline.stageAttribute', message: 'The pipeline needs the attribute that holds each record\'s stage.' });
    if (!stages.length) problems.push({ field: 'pipeline.stages', message: 'The pipeline needs its stages, in order.' });
  }

  return {
    spec: {
      experienceName,
      description: text(raw?.description) || null,
      anchorDomainCode,
      sections,
      pipeline,
      isDefault: raw?.isDefault === true,
      isActive: raw?.isActive !== false,
    },
    problems,
  };
}

/**
 * Checks the experience against the data model the caller can see: entity
 * types, relationships in the direction each section walks them, attributes,
 * templates and dashboards. Row security decides what "can see" means, so a
 * client never builds on another client's definitions.
 */
export async function checkExperienceCatalog(supabase: SupabaseClient, spec: ExperienceSpec): Promise<ExperienceProblem[]> {
  const problems: ExperienceProblem[] = [];
  // Codes go into a filter string below, so only well-formed ones are looked up; any other is reported unknown.
  const domains = new Set<string>([spec.anchorDomainCode, ...spec.sections.map((section) => section.domainCode)]
    .filter((d): d is string => !!d && CODE.test(d)));
  const relationshipCodes = [...new Set(spec.sections.map((section) => section.relationshipCode).filter((r): r is string => !!r))];
  const dashboardCodes = [...new Set(spec.sections.map((section) => section.dashboardCode).filter((d): d is string => !!d))];
  const templateCodes = [...new Set(spec.sections.map((section) => section.templateCode).filter((t): t is string => !!t))];

  const [domainRows, relationshipRows, attributeRows, dashboardRows, templateRows] = await Promise.all([
    supabase.from('domain_types').select('domain_code').in('domain_code', [...domains]),
    relationshipCodes.length
      ? supabase.from('relationship_types').select('relationship_code, parent_domain_code, child_domain_code, cardinality').in('relationship_code', relationshipCodes)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('attribute_register').select('attribute_code, domain_code').or(`domain_code.in.(${[...domains].join(',')}),domain_code.is.null`),
    dashboardCodes.length
      ? supabase.from('dashboard_templates').select('dashboard_code, domain_code').in('dashboard_code', dashboardCodes)
      : Promise.resolve({ data: [], error: null }),
    templateCodes.length
      ? supabase.from('domain_templates').select('template_code, domain_code').in('template_code', templateCodes)
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [domainRows, relationshipRows, attributeRows, dashboardRows, templateRows]) {
    if (result.error) throw new Error(`Could not read the data model: ${result.error.message}`);
  }

  const knownDomains = new Set((domainRows.data || []).map((row: any) => row.domain_code));
  const relationships = new Map((relationshipRows.data || []).map((row: any) => [row.relationship_code, row]));
  const attributes = new Map<string, Set<string>>();
  for (const row of attributeRows.data || []) {
    const domain = (row as any).domain_code || '*';
    if (!attributes.has(domain)) attributes.set(domain, new Set());
    attributes.get(domain)!.add((row as any).attribute_code);
  }
  const hasAttribute = (domain: string, attribute: string) => !!(attributes.get(domain)?.has(attribute) || attributes.get('*')?.has(attribute));
  const dashboards = new Map((dashboardRows.data || []).map((row: any) => [row.dashboard_code, row.domain_code]));
  const templates = new Map((templateRows.data || []).map((row: any) => [row.template_code, row.domain_code]));

  if (spec.anchorDomainCode && !knownDomains.has(spec.anchorDomainCode)) {
    problems.push({ field: 'anchorDomainCode', message: `There is no entity type ${spec.anchorDomainCode}.` });
  }

  spec.sections.forEach((section, index) => {
    const at = `sections[${index}]`;
    if (section.domainCode && !knownDomains.has(section.domainCode)) {
      problems.push({ field: `${at}.domainCode`, message: `${section.title}: there is no entity type ${section.domainCode}.` });
    }
    if (section.relationshipCode) {
      const rel: any = relationships.get(section.relationshipCode);
      if (!rel) {
        problems.push({ field: `${at}.relationshipCode`, message: `${section.title}: there is no relationship ${section.relationshipCode}.` });
      } else {
        const [from, to] = section.direction === 'UP'
          ? [rel.child_domain_code, rel.parent_domain_code]
          : [rel.parent_domain_code, rel.child_domain_code];
        if (from !== spec.anchorDomainCode) {
          const flip = section.direction === 'UP' ? 'DOWN' : 'UP';
          const fits = (flip === 'UP' ? rel.child_domain_code : rel.parent_domain_code) === spec.anchorDomainCode;
          problems.push({
            field: `${at}.direction`,
            message: `${section.title}: ${section.relationshipCode} links ${rel.parent_domain_code} (parent) to ${rel.child_domain_code} (child), so it does not start from ${spec.anchorDomainCode} going ${section.direction}.${fits ? ` Use direction ${flip}.` : ''}`,
          });
        } else if (section.domainCode && to !== section.domainCode) {
          problems.push({ field: `${at}.domainCode`, message: `${section.title}: ${section.relationshipCode} reaches ${to}, not ${section.domainCode}.` });
        } else if (section.kind === 'FORM' && section.direction === 'DOWN' && String(rel.cardinality || '').toUpperCase().includes('MANY')) {
          problems.push({ field: `${at}.kind`, message: `${section.title}: ${section.relationshipCode} reaches many ${to} records. Show them as a grid.` });
        }
      }
    }
    const domain = section.domainCode;
    if (domain) {
      for (const column of section.columns) {
        if (!hasAttribute(domain, column)) problems.push({ field: `${at}.columns`, message: `${section.title}: ${domain} has no attribute ${column}.` });
      }
    }
    if (section.dashboardCode) {
      const dashboardDomain = dashboards.get(section.dashboardCode);
      if (!dashboardDomain) problems.push({ field: `${at}.dashboardCode`, message: `${section.title}: there is no dashboard ${section.dashboardCode}.` });
      else if (dashboardDomain !== spec.anchorDomainCode) {
        problems.push({ field: `${at}.dashboardCode`, message: `${section.title}: ${section.dashboardCode} is a ${dashboardDomain} dashboard; this experience opens on ${spec.anchorDomainCode}.` });
      }
    }
    if (section.templateCode) {
      const templateDomain = templates.get(section.templateCode);
      if (!templateDomain) problems.push({ field: `${at}.templateCode`, message: `${section.title}: there is no template ${section.templateCode}.` });
      else if (domain && templateDomain !== domain) {
        problems.push({ field: `${at}.templateCode`, message: `${section.title}: ${section.templateCode} is a ${templateDomain} template, not ${domain}.` });
      }
    }
  });

  if (spec.pipeline) {
    for (const attribute of [spec.pipeline.stageAttribute, ...spec.pipeline.cardAttributes].filter(Boolean)) {
      if (!hasAttribute(spec.anchorDomainCode, attribute)) {
        problems.push({ field: 'pipeline', message: `The pipeline uses ${attribute}, which ${spec.anchorDomainCode} does not have.` });
      }
    }
  }
  return problems;
}

/** Normalizes, then checks against the data model. Problems from both, shape first. */
export async function checkExperience(supabase: SupabaseClient, raw: any): Promise<{ spec: ExperienceSpec; problems: ExperienceProblem[] }> {
  const { spec, problems } = normalizeExperience(raw);
  if (problems.some((problem) => problem.field === 'anchorDomainCode')) return { spec, problems };
  return { spec, problems: [...problems, ...(await checkExperienceCatalog(supabase, spec))] };
}

/** The stored row for a spec. */
export function experienceRow(spec: ExperienceSpec) {
  return {
    experience_name: spec.experienceName,
    description: spec.description,
    anchor_domain_code: spec.anchorDomainCode,
    sections: spec.sections,
    pipeline: spec.pipeline,
    is_default: spec.isDefault,
    is_active: spec.isActive,
  };
}
