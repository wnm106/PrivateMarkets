/** What the house kit lacks, scoped to this surface. Each class is defined once. The grid's rows are styled by the host grid. */
export const FUND_INDEX_CSS = `
.fx .da-facts { flex-wrap: wrap; }
.fx .da-fact strong .x-derived, .fx .da-fact strong .x-nil { font-size: inherit; }
.fx .x-bound, .fx .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.fx .x-bound:hover, .fx .x-derived:hover { border-bottom-color: var(--ink-3, #94a3b8); }
.fx .x-nil { color: var(--ink-3, #94a3b8); }
.fx .x-dn { color: var(--danger, #b42318); font-weight: 600; }
.fx .x-mut { color: var(--ink-2, #64748b); font-weight: 400; font-size: 12px; }
.fx .x-note { font-size: 13px; color: var(--ink-2, #64748b); margin: 8px 0; }
.fx .x-name { display: flex; flex-direction: column; justify-content: center; line-height: 1.35; min-width: 0; }
.fx .x-name small { font-size: 12px; color: var(--ink-2, #64748b); white-space: normal; }
.fx .x-rec { font-weight: 600; color: var(--ink, #0f172a); text-decoration: none; }
.fx .x-rec:hover { text-decoration: underline; }
.fx .x-group-name { font-size: 13px; letter-spacing: 0.01em; }
`;
