/**
 * What the Operations hub adds to the house kit, scoped to the surface root (.operations). One
 * stylesheet for every tab: each class is defined once and means one thing. The house classes
 * (da-*, btn, page-*) come from the host.
 *
 * Sizing rules this file holds to: no text below 12px except the kit's own tags; names wrap,
 * never cut off; a tall table scrolls inside its frame with its header in view; the page itself
 * never scrolls sideways.
 */
export const OPS_CSS = `
.operations .da-fact > span, .operations .da-fact > small { font-size: 12px; }

/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.operations .x-bound, .operations .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.operations .x-bound:hover, .operations .x-derived:hover { border-bottom-color: var(--ink-3); }
.operations .x-nil { color: var(--ink-4); }
.operations .x-up { color: #1b6f46; }
.operations .x-dn { color: #b3261e; }
.operations .x-strong { font-weight: 600; }
.operations .da-st, .operations .btn { white-space: nowrap; }

/* ---- page frame: tree, panel, due-today rail ---- */
.operations .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.operations .x-headacts { display: flex; align-items: center; gap: 10px; }
.operations .x-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr) 300px; gap: 14px; align-items: start; margin-top: 10px; }
.operations .x-layout.norail { grid-template-columns: 300px minmax(0, 1fr); }
.operations .x-panel { min-width: 0; }
.operations .x-scopehead { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.operations .x-scopehead h2 { margin: 4px 0 2px; font-size: 20px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
.operations .x-scopehead h2 a { color: inherit; text-decoration: none; }
.operations .x-scopehead h2 a:hover { text-decoration: underline; }
.operations .x-scopehead p { margin: 0; color: var(--ink-3); font-size: 13px; }
.operations .da-tabs.x-tabs { margin: 12px 0 0; }
.operations .da-tabs.x-tabs button { flex: none; white-space: nowrap; }

/* ---- the tree ---- */
.operations .x-tree { position: sticky; top: 8px; max-height: calc(100vh - 96px); overflow: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 8px 0; }
.operations .x-tree ul { list-style: none; margin: 0; padding: 0; }
.operations .x-tsearch { display: block; width: calc(100% - 16px); margin: 0 8px 8px; font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.operations .x-trow { display: flex; align-items: flex-start; gap: 2px; padding-right: 8px; border-left: 3px solid transparent; }
.operations .x-trow.on { background: var(--bg-alt); border-left-color: #0b5d73; }
.operations .x-tlabel { flex: 1; display: flex; align-items: flex-start; gap: 6px; min-width: 0; padding: 5px 4px; border: 0; background: none; font: inherit; font-size: 13px; color: inherit; text-align: left; cursor: pointer; }
.operations .x-tlabel:focus-visible { outline: 2px solid #0b5d73; outline-offset: -2px; }
.operations .x-tname { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.operations .x-tname b { font-weight: 500; overflow-wrap: anywhere; }
.operations .x-tname small { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.operations .x-tkind { flex: none; width: 32px; margin-top: 1px; font-size: 12px; color: var(--ink-3); }
.operations .x-tkind.facility { color: #0b5d73; }
.operations .x-caret { flex: none; width: 22px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: none; font-size: 13px; color: var(--ink-3); cursor: pointer; }
.operations .x-caret:hover { background: var(--bg-alt); color: var(--ink); }
.operations .x-sp { display: inline-block; flex: none; width: 22px; }
.operations .x-count { flex: none; font-size: 12px; color: var(--ink-3); }

/* ---- the due-today rail ---- */
.operations .x-rail { height: auto; max-height: calc(100vh - 96px); }
.operations .x-rail h4 { display: flex; align-items: center; justify-content: space-between; }
.operations .x-hide { border: 0; background: none; font: inherit; font-size: 12px; color: var(--ink-3); cursor: pointer; }
.operations .x-due { list-style: none; margin: 0; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 8px; }
.operations .x-due li { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-left: 3px solid var(--amber, #b7791f); background: var(--bg-alt); border-radius: 4px; font-size: 13px; }
.operations .x-due li.breach { border-left-color: #b3261e; }
.operations .x-due small { font-size: 12px; color: var(--ink-3); }

/* ---- facts, sections, tables ---- */
.operations .x-facts { margin-top: 12px; border-radius: 8px; }
.operations .x-facts .da-fact { flex: 1 1 140px; min-width: 140px; padding: 9px 14px; }
.operations .x-facts .da-fact strong { font-size: 18px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.operations .x-facts .da-fact strong.dn { color: #b3261e; }
.operations .x-facts .da-fact strong .x-derived, .operations .x-facts .da-fact strong .x-bound, .operations .x-facts .da-fact strong .x-nil { font-size: inherit; }
.operations .x-sec { margin-top: 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
.operations .x-sechead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 8px 12px; background: var(--bg-alt); border-left: 3px solid #0b5d73; font-size: 14px; font-weight: 600; }
.operations .x-secaside { font-size: 12px; font-weight: 400; color: var(--ink-3); }
.operations .x-sec > .x-frame { margin: 0; border: 0; border-radius: 0; }
.operations .x-sec > .x-list, .operations .x-sec > .x-empty { margin: 0; padding: 10px 12px; }
.operations .x-frame { max-height: min(520px, calc(100vh - 320px)); overflow: auto; margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.operations .x-table { font-variant-numeric: tabular-nums; }
.operations .x-table thead th { position: sticky; top: 0; z-index: 2; white-space: nowrap; background: var(--surface); }
.operations .x-table td.num { white-space: nowrap; }
.operations .x-name { display: flex; flex-direction: column; min-width: 0; }
.operations .x-name small { font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.operations .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.operations .x-rec:hover { text-decoration: underline; }
.operations .x-link { padding: 0; border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.operations .x-link:hover { text-decoration: underline; }
.operations .x-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.operations .x-chart { padding: 8px 12px 4px; }
.operations .x-note { margin: 8px 0 0; font-size: 12px; color: var(--ink-3); }
.operations .x-warn { color: #8a5a00; }
.operations .x-empty { padding: 24px 16px; text-align: center; color: var(--ink-3); font-size: 13px; }
.operations .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- the transfer form ---- */
.operations .x-toolbar { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.operations .x-form { margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
.operations .x-formgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 14px; padding: 12px; }
.operations .x-formgrid label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--ink-2); }
.operations .x-formgrid .x-wide { grid-column: 1 / -1; }
.operations .x-formgrid select, .operations .x-formgrid input { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; min-width: 0; }
.operations .x-money { min-width: 120px; }
.operations .x-checks { list-style: none; margin: 0; padding: 0 12px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.operations .x-form .x-note, .operations .x-form .x-error { margin: 8px 12px 0; }
.operations .x-acts { display: flex; gap: 8px; padding: 12px; }

/* ---- loading ---- */
.operations .x-spin { display: inline-block; flex: none; width: 14px; height: 14px; margin-right: 6px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: x-spin .8s linear infinite; vertical-align: -2px; }
.operations .x-refreshing { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 600; color: var(--accent); }
.operations .x-stale { opacity: .45; transition: opacity .15s; pointer-events: none; }
@keyframes x-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .operations .x-spin { animation: none; } }

/* ---- narrow windows: the rail goes under the panel, then the tree above it ---- */
@media (max-width: 1700px) {
  .operations .x-layout, .operations .x-layout.norail { grid-template-columns: 280px minmax(0, 1fr); }
  .operations .x-rail { grid-column: 1 / -1; position: static; max-height: none; }
}
@media (max-width: 900px) {
  .operations .x-layout, .operations .x-layout.norail { grid-template-columns: minmax(0, 1fr); }
  .operations .x-tree { position: static; max-height: 320px; }
}
`;
