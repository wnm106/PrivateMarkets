import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';
import {
  runDataQueries,
  validateDataQueries,
  summarizeResultsForLLM,
  DATA_QUERY_SPEC_DOC,
} from '@tapestrai/graphql/src/lib/data-query-engine';
import { SECTION_KINDS, SECTION_KIND_INFO, checkExperience } from '@tapestrai/graphql/src/lib/experience-spec';

const getDataQuerySpecDoc: ToolDefinition = {
  name: 'get_data_query_spec',
  description:
    'The entity-grain format for dashboards and narratives: start, path, lookups, filters, groupBy, and metrics. Call this before preview_data_queries. Field codes come from get_template_metadata and relationship codes from get_relationship_types. To answer a question rather than design a screen, use query_data.',
  category: 'reporting',
  inputSchema: { type: 'object', properties: {} },
  execute: async () => ({ spec: DATA_QUERY_SPEC_DOC }),
};

const previewDataQueries: ToolDefinition = {
  name: 'preview_data_queries',
  description:
    'Run dashboard or narrative query drafts and return real columns, sample rows, and errors. start CONTEXT requires entityId or entityCode. Look up attribute codes with get_template_metadata and relationship codes with get_relationship_types before writing the query. Fix errors before presenting a draft. Answering a user question is query_data, not this tool.',
  category: 'reporting',
  inputSchema: {
    type: 'object',
    properties: {
      queries: { type: 'string', description: 'JSON string: an array of data query specs' },
      entityId: { type: 'string', description: 'Context entity id (the entity being viewed)' },
      entityCode: { type: 'string', description: 'Context entity code (alternative to entityId)' },
      params: { type: 'string', description: 'Optional JSON string: values for user filter inputs, keyed by parameter name' },
      maxRows: { type: 'number', description: 'Max sample rows per query (default 10)' },
    },
    required: ['queries'],
  },
  execute: async (args, supabase) => {
    let queries: any;
    let params: any = {};
    try {
      queries = typeof args.queries === 'string' ? JSON.parse(args.queries) : args.queries;
      if (args.params) params = typeof args.params === 'string' ? JSON.parse(args.params) : args.params;
    } catch (e: any) {
      return { valid: false, validationErrors: [`Could not parse JSON: ${e.message}`] };
    }
    const problems = validateDataQueries(queries);
    if (problems.length > 0) return { valid: false, validationErrors: problems };
    const response = await runDataQueries(supabase, queries, {
      entityId: args.entityId,
      entityCode: args.entityCode,
      params,
    });
    return { valid: true, ...summarizeResultsForLLM(response, Math.min(args.maxRows || 10, 50)) };
  },
};

const findSampleEntities: ToolDefinition = {
  name: 'find_sample_entities',
  description:
    'A few records of one entity type, chosen because they have relationships, so a dashboard query can be previewed. domainCode comes from list_domain_types. This is not a population count. Use query_data for a count.',
  category: 'reporting',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Entity type (e.g. FUND)' },
      limit: { type: 'number', description: 'How many to return (default 5)' },
    },
    required: ['domainCode'],
  },
  execute: async (args, supabase) => {
    const { data, error } = await supabase
      .from('entity_master')
      .select('entity_id, entity_code, entity_name, parent_relationships, child_relationships')
      .eq('domain_code', args.domainCode)
      .limit(200);
    if (error) throw error;
    const ranked = (data || [])
      .map((r: any) => ({
        entityId: r.entity_id,
        entityCode: r.entity_code,
        entityName: r.entity_name,
        parentCount: (r.parent_relationships || []).length,
        childCount: (r.child_relationships || []).length,
      }))
      .sort((a: any, b: any) => b.parentCount + b.childCount - (a.parentCount + a.childCount))
      .slice(0, args.limit || 5);
    return { entities: ranked };
  },
};

const listReportTemplates: ToolDefinition = {
  name: 'list_report_templates',
  description: 'Existing dashboards and narratives: code, name, and entity type. Call this before designing a new one so you extend a match instead of duplicating it. domainCode, when used, comes from list_domain_types.',
  category: 'reporting',
  inputSchema: {
    type: 'object',
    properties: { domainCode: { type: 'string', description: 'Filter by entity type' } },
  },
  execute: async (args, supabase) => {
    let d = supabase.from('dashboard_templates').select('dashboard_code, dashboard_name, domain_code, description');
    let n = supabase.from('narrative_templates').select('narrative_code, narrative_name, domain_code, description');
    if (args.domainCode) {
      d = d.eq('domain_code', args.domainCode);
      n = n.eq('domain_code', args.domainCode);
    }
    const [dr, nr] = await Promise.all([d, n]);
    if (dr.error) throw dr.error;
    if (nr.error) throw nr.error;
    return { dashboards: dr.data || [], narratives: nr.data || [] };
  },
};

const listRecordExperiences: ToolDefinition = {
  name: 'list_record_experiences',
  description:
    'The record experiences (working screens) the caller can see, with their entity type, sections and whether each is shared or belongs to their client. Also lists the section kinds an experience may use and what each needs. Call this before designing an experience, to reuse or extend one rather than duplicate it.',
  category: 'reporting',
  inputSchema: {
    type: 'object',
    properties: {
      anchorDomainCode: { type: 'string', description: 'Only experiences that open on this entity type' },
    },
  },
  execute: async (args, supabase) => {
    let query = supabase
      .from('record_experiences')
      .select('experience_code, experience_name, description, anchor_domain_code, sections, pipeline, is_default, is_active, client_id')
      .order('experience_name');
    if (args.anchorDomainCode) query = query.eq('anchor_domain_code', String(args.anchorDomainCode).toUpperCase());
    const { data, error } = await query;
    if (error) throw error;
    return {
      sectionKinds: SECTION_KINDS.map((kind) => ({ kind, ...SECTION_KIND_INFO[kind] })),
      experiences: (data || []).map((row: any) => ({
        experienceCode: row.experience_code,
        experienceName: row.experience_name,
        description: row.description,
        anchorDomainCode: row.anchor_domain_code,
        shared: row.client_id == null,
        isDefault: row.is_default,
        isActive: row.is_active,
        sections: (row.sections || []).map((section: any) => ({
          title: section.title,
          kind: section.kind,
          placement: section.placement,
          domainCode: section.domainCode ?? null,
          relationshipCode: section.relationshipCode ?? null,
          direction: section.direction ?? null,
          columns: section.columns ?? [],
          dashboardCode: section.dashboardCode ?? null,
        })),
        pipeline: row.pipeline ?? null,
      })),
    };
  },
};

const validateExperience: ToolDefinition = {
  name: 'validate_experience',
  description:
    'Check a draft record experience against the data model without saving it: entity types, relationships and the direction each section walks them, attributes, templates and dashboards. Returns the problems, each with the part it is about. Call it before proposing a design, and fix every problem it returns.',
  category: 'reporting',
  inputSchema: {
    type: 'object',
    properties: {
      experience: {
        type: 'string',
        description: 'JSON string: { "experienceName", "description"?, "anchorDomainCode", "sections": [{ "title", "kind", "placement"?, "domainCode"?, "relationshipCode"?, "direction"?, "columns"?, "dashboardCode"?, "templateCode"? }], "pipeline"?, "isDefault"? }',
      },
    },
    required: ['experience'],
  },
  execute: async (args, supabase) => {
    let draft: unknown;
    try {
      draft = typeof args.experience === 'string' ? JSON.parse(args.experience) : args.experience;
    } catch (error: any) {
      return { valid: false, problems: [{ field: 'experience', message: `Could not parse JSON: ${error.message}` }] };
    }
    const { spec, problems } = await checkExperience(supabase, draft);
    return { valid: problems.length === 0, problems, normalized: spec };
  },
};

export function registerReportingTools(registry: ToolRegistry): void {
  registry.registerTool(listRecordExperiences);
  registry.registerTool(validateExperience);
  registry.registerTool(getDataQuerySpecDoc);
  registry.registerTool(previewDataQueries);
  registry.registerTool(findSampleEntities);
  registry.registerTool(listReportTemplates);
}
