import { JSONSchema7 } from 'json-schema';
import { SupabaseClient } from '@supabase/supabase-js';

export type ToolCategory = 
  | 'domain-read'        // Read entities, attributes, templates
  | 'domain-write'       // Create/update entities, relationships
  | 'domain-admin'       // Create domain types, attributes, templates
  | 'lineage'            // Lineage and temporal queries
  | 'override'           // Manual overrides
  | 'dq'                 // Data quality rules and exceptions (read and resolve)
  | 'dq-admin'           // Creating data quality rules
  | 'import'             // Import map tools
  | 'compliance'         // Compliance rules
  | 'reporting'          // Dashboard / narrative design
  | 'narrative'          // Running narratives: evidence, composing, saving runs
  | 'workflow'           // Finding and starting workflows
  | 'intersection'       // Intersection tools
  | 'reconciliation'     // Fund close: NAV, position, and cash reconciliation
  | 'accounting'         // Accounting: checking, booking and rolling back postings, running books, manual journals
  | 'external'           // The client's own MCP servers, and remembering ids in those systems
  | 'home'               // Designing the person's own home widgets
  | 'web';               // Searching the public web

/**
 * What calling a tool does, so who may call it is decided from data, not from its name.
 *   read   changes nothing.
 *   stage  writes only drafts and staging (a load session, a staged batch, a narrative run being
 *          written, an evaluation run): nothing a live record, rule or setting reads.
 *   write  changes live records, rules or settings. The assistant never runs one itself: the chat
 *          holds the call for the person to confirm (apps/web/lib/held-actions.ts).
 * Left out, a tool named like a read (get_, list_, search_ ...) is read and any other is write.
 */
export type ToolEffect = 'read' | 'stage' | 'write';

/**
 * A change in the words of the person asked to confirm it: names rather than
 * codes or ids, one block for each record or action.
 */
export interface ChangeSummary {
  title: string;
  items: Array<{ heading: string; facts: Array<{ label: string; value: string }> }>;
  /** Things to check before confirming. */
  warnings?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  category: ToolCategory;
  effect?: ToolEffect;
  /**
   * The tool writes only what a person reads and acts on, such as a suggestion or notes, and decides nothing.
   * A workflow may keep a write-up an agent proposed without a review step (docs/WORKFLOWS.md, "Keeping write-ups").
   */
  writeUp?: boolean;
  inputSchema: JSONSchema7;
  /**
   * For a write: checks the call and words it before it is held for the person.
   * It writes nothing. Throwing means the call cannot be made as asked, so it is
   * not shown for confirmation and the reason goes back to the assistant.
   */
  review?: (args: Record<string, any>, supabase: SupabaseClient) => Promise<ChangeSummary>;
  execute: (args: Record<string, any>, supabase: SupabaseClient) => Promise<ToolExecutionResult>;
}

export interface ToolExecutionResult {
  [key: string]: any;
}

export interface DomainQueryArgs {
  entityId?: string;
  entityCode?: string;
  asOfDate?: string;
  filter?: Record<string, any>;
  first?: number;
  after?: string;
}

export interface LineageQueryArgs {
  entityId: string;
  attributeCode?: string;
  asOfDate?: string;
}

export interface OverrideArgs {
  entityId: string;
  attributeCode: string;
  value: string;
  validFrom: string;
  overrideReason: string;
}

export interface DQExceptionArgs {
  exceptionId?: string;
  status?: string;
  severity?: string;
  first?: number;
}
