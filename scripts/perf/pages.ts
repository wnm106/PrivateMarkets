/**
 * Load-time budgets per page. See docs/PERFORMANCE_TESTS.md, "Page budgets".
 *
 * A page's database cost is the sum of the calls its first view waits for: the
 * open tab, the ribbon figures and the sidebar, not a tab nobody has opened. Each
 * call is a case in cases.ts, so it is measured the same way (signed in, rolled
 * back, buffers touched). The browser sends them together, but the hosted
 * database has two shared cores, so they share its time: the sum is the fair
 * measure.
 *
 * The goal is every page under one second. The budget is set in buffers, which
 * are steady from run to run, at a level that, on hosted, reads in well under a
 * second when the calls are not doing per-row work; time is shown beside it and
 * judged too, but a page over on time alone is reported, not failed, because the
 * hosted database's speed swings between runs.
 *
 * When a page's first view adds a call, add its case here. A call that is not
 * a case yet gets one in cases.ts first.
 */

export const PAGE_BUDGET = {
  /** Buffers touched by all of a page's first-view calls together. */
  blocks: 25_000,
  /** Database time of those calls together (median of the runs), reported. */
  ms: 1_000,
};

export interface PerfPage {
  /** The route, as the address bar shows it. */
  path: string;
  /** What a person calls the page. */
  label: string;
  /** The cases (cases.ts) its first view waits for. */
  cases: string[];
}

/** Read on every page: the sidebar's record counts. */
const SIDEBAR = ['domain_record_counts'];
/** Read on every surface page (/s/...): its page variants and what each needs. */
const SURFACE = ['surface_page_variants', 'surface_variant_requirements'];

export const PAGES: PerfPage[] = [
  { path: '/[domain]', label: 'Record list', cases: [...SIDEBAR, 'view_scope_for_caller', 'entity_master_page', 'entity_master_count'] },
  { path: '/[domain]/[id]', label: 'Record page', cases: [...SIDEBAR, 'entity_master_links', 'winning_attribute_values', 'on_read_attribute_values'] },
  { path: '/deals (scoped)', label: 'Deal list narrowed by a view scope', cases: [...SIDEBAR, 'view_scope_for_caller', 'view_scope_deal_list'] },
  { path: '/quality', label: 'Data quality', cases: [...SIDEBAR, 'data_quality_dashboard_all', 'stale_attributes', 'dq_gate_summary'] },
  { path: '/quality (one entity type)', label: 'Data quality, one entity type', cases: [...SIDEBAR, 'data_quality_dashboard', 'dq_gate_summary'] },
  { path: '/quality?tab=rules', label: 'Data quality rules', cases: [...SIDEBAR, 'dq_rules_for_client'] },
  { path: '/resolve', label: 'Resolve', cases: [...SIDEBAR, 'entity_resolution_population'] },
  { path: '/compliance', label: 'Compliance', cases: [...SIDEBAR, 'compliance_rule_versions', 'compliance_latest_results'] },
  { path: '/deals/[id]/allocation', label: 'Deal allocation', cases: [...SIDEBAR, 'deal_capacity_observations'] },
  { path: '/deals/[id]/allocation (pro forma)', label: 'Pro forma for a trade', cases: [...SIDEBAR, 'proforma_snapshot'] },
  { path: '/deals/[id] (actual returns)', label: 'Deal actual returns', cases: [...SIDEBAR, 'period_returns_figure'] },
  { path: '/s/clo', label: 'CLO surface', cases: [...SIDEBAR, ...SURFACE, 'clo_snapshot'] },
  { path: '/s/performance', label: 'Performance surface', cases: [...SIDEBAR, ...SURFACE, 'walk_positions_of_funds'] },
  { path: '/accounting', label: 'Accounting, a book', cases: [...SIDEBAR, 'accounting_books', 'accounting_kept_positions', 'accounting_book', 'accounting_transactions'] },
  { path: '/accounting (position)', label: 'Accounting, a position', cases: [...SIDEBAR, 'accounting_books', 'accounting_kept_positions', 'accounting_activity'] },
  { path: '/knowledge-graph', label: 'Knowledge graph', cases: [...SIDEBAR, 'knowledge_graph_links'] },
  { path: '/views (summary)', label: 'A summary view', cases: [...SIDEBAR, 'view_summary'] },
  { path: '/reports (holdings)', label: 'Report bound to holdings', cases: [...SIDEBAR, 'report_bind_holdings'] },
];

export interface PageMeasure {
  blocks: number;
  ms: number;
  /** Cases the data gave nothing to measure, left out of the sums. */
  missing: string[];
}

/** Sum a page's cases from one pass of measures. */
export function measurePage(page: PerfPage, cases: Record<string, { blocks: number; ms: number; error?: string } | undefined>): PageMeasure {
  let blocks = 0;
  let ms = 0;
  const missing: string[] = [];
  for (const name of page.cases) {
    const m = cases[name];
    if (!m || m.error) {
      missing.push(name);
      continue;
    }
    blocks += m.blocks;
    ms += m.ms;
  }
  return { blocks, ms, missing };
}

export function overBudget(m: PageMeasure): { blocks: boolean; ms: boolean } {
  return { blocks: m.blocks > PAGE_BUDGET.blocks, ms: m.ms > PAGE_BUDGET.ms };
}
