import { toolNotAllowedReason, type CallerCapabilities, type ToolPermissionRule } from './capabilities';

/**
 * The client-wide right each tool needs, in one place for every connection
 * (the in-app assistant, the remote MCP endpoint and the stdio MCP server).
 *
 * A tool is offered only to a caller whose tenancy permissions include its
 * right, and a missing right is explained in the words of the permission
 * catalogue. This is the early, human-facing check, not the authority: the
 * tool still runs as the caller, and the database's row security and its own
 * permission checks decide every read and write. Record ACLs, domain scope and
 * the conditional options of a tool (for example a SAR decision needing
 * kyc.sar) are still decided where the action happens.
 *
 * `permission: null` means client membership is enough: the database row
 * security or RPC the tool calls checks membership only, not a permission.
 * Codes must be from the tenancy.permissions catalogue; tests check every
 * registered tool has a rule and that no rule names an unknown code.
 */

const rules = new Map<string, ToolPermissionRule>();

function grant(permission: string | null, names: readonly string[], note?: string): void {
  for (const name of names) {
    if (rules.has(name)) throw new Error(`Tool ${name} has two capability rules.`);
    rules.set(name, note ? { permission, note } : { permission });
  }
}

// Membership-only tools: public, own-request, metadata or README-like reads.
// The database offers these to any member of the client (or any signed-in
// caller for the static ones); no client-wide permission gates them.
grant(null, [
  'get_app_guide',
  'web_search',
  'list_support_requests',
  'read_support_request',
  'save_lesson',
  'list_agents',
  'list_workflows',
  'list_work_in_flight',
  'get_workflow_run',
  'get_agent_track_record',
  'get_attribute_metadata',
  'search_attributes',
  'list_domain_types',
  'get_template_metadata',
  'get_relationship_types',
  'get_intersection_types',
  'search_documents',
  'list_documents',
  'get_document_section',
  'list_populations',
  'get_population',
  'list_dq_rules',
  'get_attribute_usage',
  'list_dq_rule_suggestions',
  'list_data_patterns',
  'analyze_import_map',
  'get_identifier_suggestions',
  'parse_data_preview',
  'get_import_map',
  'find_file_record',
  'get_position_file_text',
  'get_position_file_understanding',
  'list_position_file_imports',
  'list_position_file_mapping_targets',
  'get_position_file_import',
  'get_position_file_tables',
  'preview_position_file_load',
  'list_load_batches',
  'get_load_batch',
  'get_load_batch_values',
  'list_source_maps',
  'list_load_sessions',
  'read_load_session',
  'get_financial_review',
  'get_extraction_map',
  'get_new_field',
  'check_new_field',
  'list_compliance_rules',
  'get_compliance_rule',
  'get_compliance_rule_version',
  'list_record_experiences',
  'validate_experience',
  'get_data_query_spec',
  'list_report_templates',
  'list_narratives',
  'get_narrative',
  'get_narrative_guide',
  'validate_narrative',
  // Saved views, population filters and view scope reads. The database's row
  // security opens a client's views and filters to its members (F1 in
  // docs/SECURITY_REVAMP.md); scope managers are checked below.
  'list_entity_views',
  'get_entity_view',
  'validate_entity_view',
  'preview_entity_view',
  'list_population_filters',
  'get_population_filter',
  'list_view_scopes',
  'get_view_scope',
  'list_view_scope_role_defaults',
  'get_my_view_scope',
]);

// Saved views and population filters: reads stay membership-only; writes need view.manage.
grant('view.manage', [
  'save_entity_view',
  'delete_entity_view',
  'save_population_filter',
  'delete_population_filter',
]);

// View scopes are managed by view_scope.manage or role.manage, or platform staff
// (tenancy.can_manage_view_scopes).
for (const name of ['save_view_scope', 'delete_view_scope', 'set_view_scope_role_default']) {
  rules.set(name, { permission: 'view_scope.manage', alsoAccepted: ['role.manage'], tenantAdmin: true });
}
// Certifying a population is for platform tenant admins only (the database trigger).
for (const name of ['certify_population_filter', 'withdraw_population_certification']) {
  rules.set(name, { permission: null, tenantAdminOnly: true });
}

// Home widgets a person designs. The designs are their own (or their firm's
// templates, which the database lets only role.manage save), so saving and
// removing need membership only; previewing runs a data query over records.
grant(null, ['list_home_widgets', 'save_home_widget', 'remove_home_widget']);
grant('entity.read', ['preview_home_widget']);

// Records and their schema. Schema edits currently use entity.write in the
// database (docs/SECURITY_REVAMP.md F5); the dedicated schema right lands with
// phase 2. Global catalog rows (client_id NULL) still need a tenant admin in
// the database; this is the client-wide right, and the database decides the
// rest.
grant('entity.read', [
  'search_entities',
  'get_entity',
  'list_entities',
  'list_intersections',
  'get_intersection',
  'get_field_lineage',
  'get_temporal_history',
  'get_model_map',
  'query_data',
  'analyze_rows',
  'compare_asof',
  'get_data_coverage',
  'get_external_ids',
  'find_entity_by_external_id',
  'get_covenant_options',
  'read_surface',
]);

grant('entity.write', [
  'create_entity',
  'create_relationship',
  'create_domain_type',
  'create_attribute',
  'create_template',
  'assign_attribute_to_template',
  'create_entity_identifier',
  'create_relationship_type',
  'create_intersection_type',
  'create_intersection',
  'update_intersection',
  'submit_manual_override',
  'split_valid_time',
  'save_external_id',
  'set_up_covenants',
  'add_attribute_alias',
]);

// Data quality.
grant('entity.read', [
  'list_dq_exceptions',
  'get_dq_summary',
  'analyze_attribute_values',
  'preview_dq_rule',
  'get_dq_review_plan',
  'get_dq_group_members',
]);
grant('entity.write', ['resolve_dq_exception']);
grant('dq.manage', [
  'create_dq_rule',
  'save_dq_rule',
  'set_dq_rule_for_client',
  'fork_dq_rule',
  'suggest_dq_rule_change',
  'set_data_pattern_status',
]);

// Cash reconciliation.
grant('entity.read', ['get_cash_break_plan', 'backtest_cash_rule', 'list_cash_rules']);
grant('entity.write', ['propose_cash_rule']);

// KYC and AML. The database checks kyc.manage on each writer; the SAR option
// on decide_aml_alert additionally needs kyc.sar, which is checked there.
grant('kyc.read', [
  'get_screening_review_plan',
  'get_kyc_case_plan',
  'get_kyc_screening_status',
  'get_aml_alert_plan',
]);
grant('kyc.manage', [
  'decide_screening_hit',
  'record_screening_result',
  'open_kyc_case',
  'add_kyc_requirements',
  'set_kyc_requirement',
  'assess_kyc_case',
  'decide_kyc_case',
  'record_administrator_report',
  'open_kyc_refresh_cases',
  'decide_aml_alert',
], 'Choosing REPORTED on an AML alert also needs kyc.sar.');

// Workflows and agents. Reading them is membership-only above; starting a run
// checks workflow.run in workflow_run_start.
grant('workflow.run', ['start_workflow_run']);

// Imports, loads and financial packages. Staging and file edits need
// entity.write; anything that writes live records needs load.promote. These
// match the checks in feeds/session-client.ts. Read tools that use the loader's
// session and service role are membership-only above.
grant('entity.read', [
  'get_borrower_compliance',
]);
grant('entity.write', [
  'execute_import_map',
  'keep_absent_record',
  'confirm_file_when_sure',
  'attach_stored_file',
  'index_position_file_import',
  'stage_position_file_import',
  'edit_staged_value',
  'discard_load_batch',
  'create_position_file_import',
  'update_position_file_import',
  'start_load_session',
  'answer_load_session',
  'refresh_load_session',
  'save_source_map',
  'read_financial_review',
  'stage_financial_review',
  'discard_financial_review',
  'read_financial_package',
  'decide_new_field',
  'fill_new_field',
  'merge_fields',
]);
grant('load.promote', [
  'apply_held_absences',
  'promote_load_batch',
  'revert_load_batch',
  'load_position_file_table',
  'process_position_file_import',
  'run_load_session',
  'promote_financial_review',
]);

// Portfolio compliance. Reading a rule is membership-only above; evaluating a
// rule and reading its results need record access, and changing a rule needs
// compliance.manage (shared catalog rules also need a tenant admin in the
// database until the dedicated client rule rights are wired).
grant('entity.read', [
  'evaluate_compliance_rule',
  'evaluate_compliance_proforma',
  'investment_capacity',
  'list_compliance_breaches',
]);
grant('compliance.manage', [
  'create_compliance_rule',
  'update_compliance_rule',
  'delete_compliance_rule',
  'create_compliance_rule_version',
  'create_compliance_scope_assignment',
  'delete_compliance_scope_assignment',
]);

// Accounting. Reading postings and checking a posting does not change a book.
grant('entity.read', [
  'list_accounting_posting_choices',
  'check_accounting_posting',
  'list_accounting_postings',
]);
grant('accounting.manage', [
  'book_accounting_posting',
  'roll_back_accounting_posting',
  'run_accounting_books',
  'post_manual_journal',
]);

// Narrative runs and report design. Saving a narrative template's definition
// is report.design; run and section tools read records and need entity.read.
grant('entity.read', [
  'preview_data_queries',
  'find_sample_entities',
  'list_narrative_runs',
  'get_narrative_run',
  'get_review_brief',
  'run_narrative_section_data',
  'start_narrative_run',
  'save_narrative_section',
  'finish_narrative_run',
  'request_narrative_run',
  'save_run_review',
  'publish_narrative_run',
]);
grant('report.design', [
  'save_narrative',
  'assign_narrative_entity_types',
]);

/** The declared rule for a tool, or undeclared for an unmapped test tool. */
export function permissionRuleOf(name: string): ToolPermissionRule | undefined {
  return rules.get(name);
}

/** Whether a caller may use a tool, by its declared client-wide right. */
export function isToolAllowed(name: string, capabilities: CallerCapabilities): boolean {
  return !toolNotAllowedReason(name, permissionRuleOf(name), capabilities);
}

/** Throws ToolNotAllowedError before a tool the caller lacks the right for runs or is reviewed. */
export function assertToolAllowed(name: string, capabilities: CallerCapabilities): void {
  const denied = toolNotAllowedReason(name, permissionRuleOf(name), capabilities);
  if (denied) throw denied;
}

/** Every mapped tool name, for completeness tests and capability guidance. */
export function mappedToolNames(): string[] {
  return [...rules.keys()];
}

/** Every permission code named by a tool rule. */
export function mappedPermissionCodes(): string[] {
  return [...new Set([...rules.values()].flatMap((rule) => [rule.permission, ...(rule.alsoAccepted ?? [])]).filter((code): code is string => !!code))];
}
