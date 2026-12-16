/**
 * What the Performance surface adds to the house kit, scoped to the surface root (.performance).
 * The page is drawn with the Accounting pages' classes (acct-section, acct-tiles, acct-table,
 * acct-issues, acct-presets), so the two read alike. One stylesheet for every tab: each class here
 * is defined once and means one thing.
 *
 * Sizing rules this file holds to: no text below 12px; names wrap, never cut off; a tall table
 * scrolls inside its frame with its header in view; the page itself never scrolls sideways.
 */
export const PERF_CSS = `
/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.performance .x-bound, .performance .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.performance .x-bound:hover, .performance .x-derived:hover { border-bottom-color: var(--ink-3); }
.performance .x-nil { color: var(--ink-4, #94a3b8); }
.performance .x-mut { color: var(--ink-2); }
.performance .x-up { color: #1b6f46; }
.performance .x-dn { color: #b3261e; }
.performance .x-strong { font-weight: 700; }

/* ---- header and tabs: the tabs sit at the top, under the title and period ---- */
.performance .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.performance .da-tabs.x-tabs { margin: 10px 0 0; }
.performance .da-tabs.x-tabs button { flex: none; }
.performance .x-subject { display: flex; flex-direction: column; gap: 2px; }
.performance .x-subject-title { margin: 0; font-size: 20px; font-weight: 700; }
.performance .x-subject-title a { color: inherit; text-decoration: none; }
.performance .x-subject-title a:hover { text-decoration: underline; }

/* ---- loading ---- */
.performance .x-spin { display: inline-block; flex: none; width: 14px; height: 14px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: x-spin .8s linear infinite; vertical-align: -2px; }
.performance .x-loading { display: flex; align-items: center; justify-content: center; gap: 10px; }
.performance .x-refreshing { display: inline-flex; align-items: center; gap: 8px; margin-left: 10px; font-size: 13px; font-weight: 600; color: var(--accent); }
.performance .btn .x-spin { margin-right: 6px; border-top-color: currentColor; }
.performance .x-busybar { position: relative; height: 3px; overflow: hidden; border-radius: 2px; background: transparent; }
.performance .x-busybar.on { background: var(--line); }
.performance .x-busybar.on::after { content: ''; position: absolute; top: 0; bottom: 0; left: -40%; width: 40%; background: var(--accent); animation: x-slide 1.1s ease-in-out infinite; }
.performance .x-stale { opacity: .45; transition: opacity .15s; pointer-events: none; }
@keyframes x-spin { to { transform: rotate(360deg); } }
@keyframes x-slide { to { left: 100%; } }
@media (prefers-reduced-motion: reduce) {
  .performance .x-spin, .performance .x-busybar.on::after { animation: none; }
  .performance .x-busybar.on::after { left: 0; width: 100%; opacity: .6; }
}
.performance .x-empty { padding: 28px 16px; text-align: center; color: var(--ink-2); font-size: 13px; }
.performance .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- tiles ---- */
.performance .x-hero { color: var(--accent); }
.performance .x-arrow { color: var(--ink-2); font-weight: 400; }
.performance .x-tile-small { font-size: 13px; font-weight: 500; color: var(--ink-2); }
.performance .x-track { display: block; height: 6px; margin-top: 6px; border-radius: 3px; background: var(--bg-alt); overflow: hidden; }
.performance .x-fill { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
.performance .x-fill.is-muted { background: var(--line-strong); }
.performance .x-fill.is-warn { background: #c58a00; }

/* ---- tables ---- */
.performance .acct-tablewrap { background: var(--surface); }
/* Every investor shows in the page, not in a box that scrolls on its own. */
.performance .x-investors-wrap { max-height: none; }
.performance .acct-table tfoot td { background: var(--bg-alt); font-weight: 700; }
.performance .x-compact thead th.num { min-width: 0; }
.performance .acct-line-value { flex: none; white-space: nowrap; }
.performance .x-table td:first-child { min-width: 220px; }
.performance .x-table tr.x-parent td { font-weight: 500; }
.performance .x-table tr.x-child td { color: var(--ink-2); }
.performance .x-table tr.x-unmeasured.x-parent td { border-top: 2px solid var(--line, #cbd5e1); color: var(--ink-3, #64748b); font-weight: 600; }
.performance .x-table tr.x-unmeasured td.acct-muted { font-size: 12px; }
.performance .x-table tr.x-flagged td, .performance .acct-tablewrap .x-table tr.x-flagged td:first-child { background: #fff8e6; }
.performance .x-table tr.x-total-row td, .performance .acct-tablewrap .x-table tr.x-total-row td:first-child { background: var(--bg-alt); font-weight: 600; }
.performance .x-table tr.x-sub th { top: 41px; }
.performance .x-table .x-sep { border-left: 1px solid var(--line-strong); }
.performance .x-namerow { display: flex; align-items: flex-start; gap: 4px; }
.performance .x-namebox { display: flex; flex-direction: column; min-width: 0; }
.performance .x-namebox small { color: var(--ink-2); font-size: 12px; font-weight: 400; }
.performance .x-indent-1 { padding-left: 34px !important; }
.performance .x-indent-2 { padding-left: 64px !important; }
.performance .x-indent-1-inline { padding-left: 26px; }
.performance .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.performance .x-rec:hover { text-decoration: underline; }
.performance .x-caret { flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 4px; background: none; font-size: 13px; color: var(--ink-2); cursor: pointer; }
.performance .x-caret:hover { background: var(--bg-alt); color: var(--ink); }
.performance .x-sp { display: inline-block; flex: none; width: 22px; }
.performance .x-matrix td { min-width: 0; }
.performance .x-matrix th button { font-weight: 600; font-size: 12px; text-align: right; }

/* ---- toolbar ---- */
.performance .x-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; font-size: 13px; }
.performance .x-toolbar label { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-2); }
.performance .x-toolbar select, .performance .x-pick select, .performance .x-toolbar input, .performance .x-custom input { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: inherit; }
.performance .x-search { width: 240px; }
.performance .x-chipx { margin-left: 2px; padding: 0 2px; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; }
.performance .x-acts { display: inline-flex; gap: 8px; }

/* ---- Overview stories ---- */
.performance .x-legend { display: flex; gap: 14px; justify-content: flex-end; font-size: 12px; color: var(--ink-2); margin-bottom: 4px; }
.performance .x-legend span { display: inline-flex; align-items: center; gap: 5px; }
.performance .x-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; }
.performance .x-dot.is-gross { background: var(--accent); }
.performance .x-dot.is-net { background: #d9822b; }
.performance .x-dot.is-reported { border: 2px solid #d9822b; width: 8px; height: 8px; }
.performance .x-mark.is-gross { fill: var(--accent); }
.performance .x-mark.is-net { fill: #d9822b; }
.performance .x-mark.is-reported { fill: var(--surface); stroke: #d9822b; stroke-width: 2; }
.performance .x-mark.is-warn { fill: #c58a00; }
.performance .x-join { stroke: var(--line-strong); stroke-width: 2; }
.performance .x-median { stroke: var(--ink-2); stroke-width: 1; stroke-dasharray: 3 3; }
.performance .x-zero { stroke: var(--ink-2); stroke-width: 1; }
.performance .x-warn-zone { fill: #fff1cc; opacity: .5; }
.performance .x-warn-text { fill: #8a5a00; font-weight: 600; }
.performance .x-stack { display: flex; height: 14px; border-radius: 4px; overflow: hidden; background: var(--bg-alt); }
.performance .x-stack-part { display: block; height: 100%; border-right: 2px solid var(--surface); }
.performance .x-stack-part.is-0, .performance .x-key.is-0 { background: var(--accent); }
.performance .x-stack-part.is-1, .performance .x-key.is-1 { background: color-mix(in srgb, var(--accent) 60%, var(--surface)); }
.performance .x-stack-part.is-2, .performance .x-key.is-2 { background: #d9822b; }
.performance .x-stack-part.is-other, .performance .x-key.is-other { background: var(--line-strong); }
.performance .x-key { display: inline-block; width: 10px; height: 10px; margin-right: 6px; border-radius: 2px; vertical-align: 0; }
.performance .x-barrow { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(80px, 1.4fr) max-content; align-items: center; gap: 12px; padding: 4px 0; font-size: 13px; }
.performance .x-barrow.is-muted > span:first-child { color: var(--ink-2); }
.performance .x-barrow .x-track { margin-top: 0; height: 10px; }
.performance .x-barval { text-align: right; font-variant-numeric: tabular-nums; }
.performance .x-signals { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
.performance .x-signal { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 6px; font-size: 18px; font-weight: 700; }
.performance .x-signal.is-gap { font-size: 13px; font-weight: 400; background: var(--bg-alt); }
.performance .x-prose { margin: 0 0 6px; font-size: 13px; line-height: 1.5; }
.performance .x-bridge { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.performance .x-bridge > div { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; background: var(--bg-alt); border-radius: 6px; font-size: 16px; }

/* ---- Investors: the table with a rail beside it ---- */
.performance .x-split-rail { display: grid; grid-template-columns: minmax(0, 1fr) minmax(260px, 320px); gap: 14px; align-items: start; }
.performance .x-rail { display: flex; flex-direction: column; gap: 14px; }
@media (max-width: 1680px) { .performance .x-split-rail { grid-template-columns: minmax(0, 1fr); } .performance .x-rail { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); } }

/* ---- Explore: the builder beside the table ---- */
.performance .x-explore { display: grid; grid-template-columns: minmax(240px, 280px) minmax(0, 1fr); gap: 14px; align-items: start; }
@media (max-width: 1100px) { .performance .x-explore { grid-template-columns: minmax(0, 1fr); } }
.performance .x-builder { display: flex; flex-direction: column; gap: 10px; }
.performance .x-pick { display: flex; flex-direction: column; gap: 6px; min-width: 0; margin: 0; padding: 10px 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); font-size: 13px; }
.performance .x-pick legend { padding: 0 4px; font-size: 12px; font-weight: 700; color: var(--ink-2); text-transform: uppercase; letter-spacing: .04em; }
.performance .x-checks label { display: flex; align-items: flex-start; gap: 6px; overflow-wrap: anywhere; }
/* the Funds, Deals and Sectors drop-downs: they open on the whole tree, with search and select all */
.performance .x-tp { position: relative; }
.performance .x-tp-btn { display: flex; width: 100%; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); font: inherit; font-size: 13px; color: inherit; text-align: left; cursor: pointer; }
.performance .x-tp-btn[aria-expanded="true"] { border-color: var(--accent); }
.performance .x-tp-panel { position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; width: max(100%, 380px); display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); box-shadow: 0 8px 24px rgba(15, 23, 42, .16); }
.performance .x-tp-search { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: inherit; }
.performance .x-tp-acts { display: flex; align-items: baseline; gap: 14px; font-size: 13px; }
.performance .x-tp-acts .acct-muted { margin-left: auto; font-size: 12px; }
.performance .x-tree { list-style: none; margin: 0; padding: 6px 0 0; max-height: 360px; overflow: auto; border-top: 1px solid var(--line); }
.performance .x-tree ul { list-style: none; margin: 0 0 0 10px; padding: 0 0 0 14px; border-left: 1px solid var(--line); }
.performance .x-tree-row { display: flex; align-items: flex-start; gap: 2px; padding: 2px 0; line-height: 20px; }
.performance .x-tree-row label { display: flex; flex: 1; align-items: flex-start; gap: 6px; min-width: 0; overflow-wrap: anywhere; cursor: pointer; }
.performance .x-tree-row.is-head label { font-weight: 600; }
.performance .x-tree-caret { flex: 0 0 20px; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: var(--x-caret-h, 20px); padding: 0; border: 0; border-radius: 4px; background: none; color: var(--ink-2); cursor: pointer; }
.performance .x-tree-caret:hover:not(:disabled):not(span) { background: var(--bg-alt); color: inherit; }
.performance .x-caret-icon { transition: transform .12s ease; }
.performance .x-caret-icon.is-open { transform: rotate(90deg); }
.performance .x-checks { display: flex; flex-direction: column; gap: 4px; }
.performance .x-checks-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; }
.performance .x-custom { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.performance .x-custom label { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-2); }
/* ---- Overview: the tree of funds it is measured over, beside the panel (docs/NAVIGATION.md) ---- */
.performance .x-scope-layout { display: grid; grid-template-columns: minmax(220px, 260px) minmax(0, 1fr); gap: 14px; align-items: start; }
.performance .x-scope { position: sticky; top: calc(var(--da-stick-h, 0px) + 8px); max-height: calc(100vh - var(--da-stick-h, 0px) - 24px); overflow: auto; display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); font-size: 13px; }
.performance .x-scope-title { font-size: 12px; font-weight: 700; color: var(--ink-2); text-transform: uppercase; letter-spacing: .04em; }
.performance .x-scope-find { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: inherit; }
.performance .x-scope-tree { --x-caret-h: 28px; list-style: none; margin: 0; padding: 0; }
.performance .x-scope-tree ul { list-style: none; margin: 0 0 2px 10px; padding: 0 0 0 29px; border-left: 1px solid var(--line); }
.performance .x-scope-line { display: flex; align-items: flex-start; }
.performance .x-scope-pad { flex: 0 0 20px; }
.performance .x-scope-row { display: flex; flex: 1; align-items: flex-start; gap: 6px; width: 100%; min-width: 0; padding: 4px 6px; border: 0; border-radius: 6px; background: none; font: inherit; line-height: 20px; color: inherit; text-align: left; cursor: pointer; }
.performance .x-scope-row:hover { background: var(--bg-alt); }
.performance .x-scope-row.is-on { background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--accent); font-weight: 700; box-shadow: inset 3px 0 0 var(--accent); }
.performance .x-scope-row.is-firm { margin-bottom: 4px; flex-wrap: wrap; }
.performance .x-scope-label { min-width: 0; overflow-wrap: anywhere; }
.performance .x-scope-tag { font-size: 12px; font-weight: 400; color: var(--ink-2); }
.performance .x-scope-none { padding: 6px; color: var(--ink-2); }
.performance .x-keyed { display: flex; align-items: baseline; }
.performance .x-keyed .x-key { flex: none; }
.performance .x-scope-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; margin-bottom: 10px; }
.performance .x-scope-name { margin: 0; font-size: 18px; font-weight: 700; }
@media (max-width: 1100px) { .performance .x-scope-layout { grid-template-columns: minmax(0, 1fr); } .performance .x-scope { position: static; max-height: 320px; } }
.performance .x-note { margin: 8px 0 0; font-size: 13px; }
.performance .x-more { margin-top: 8px; }
`;
