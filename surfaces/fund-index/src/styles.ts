/** What the house kit lacks, scoped to this surface. Each class is defined once. */
export const FUND_INDEX_CSS = `
.fx .da-facts { flex-wrap: wrap; }
.fx .da-fact strong .x-derived, .fx .da-fact strong .x-nil { font-size: inherit; }
.fx .x-bound, .fx .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.fx .x-bound:hover, .fx .x-derived:hover { border-bottom-color: var(--ink-3, #94a3b8); }
.fx .x-nil { color: var(--ink-3, #94a3b8); }
.fx .x-dn { color: var(--danger, #b42318); font-weight: 600; }
.fx .x-mut { color: var(--ink-2, #64748b); font-weight: 400; font-size: 12px; }
.fx .x-note { font-size: 13px; color: var(--ink-2, #64748b); margin: 8px 0; }
.fx .x-frame { max-height: calc(100vh - 260px); overflow: auto; border: 1px solid var(--line, #e2e8f0); border-radius: 8px; }
.fx .x-table { width: 100%; }
.fx .x-table thead th { position: sticky; top: 0; z-index: 1; }
.fx .x-table td.num, .fx .x-table th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.fx .x-name { min-width: 220px; }
.fx .x-name small { display: block; font-size: 12px; color: var(--ink-2, #64748b); }
.fx .x-rec { font-weight: 600; color: inherit; text-decoration: none; }
.fx .x-rec:hover { text-decoration: underline; }
.fx .x-sort { font: inherit; font-weight: 600; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
.fx .x-group td { background: var(--surface-2, #f1f5f9); font-weight: 600; }
.fx .x-total td { border-top: 2px solid var(--line-strong, #cbd5e1); font-weight: 700; }
`;
