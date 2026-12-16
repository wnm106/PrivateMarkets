/**
 * What the CRM adds to the house kit, scoped to the surface root (.crm). One stylesheet for every
 * tab: each class is defined once and means one thing. The house classes (da-*, btn, page-*) come
 * from the host.
 *
 * Sizing rules this file holds to: no text below 12px except the kit's own tags; names wrap,
 * never cut off; a tall table scrolls inside its frame with its header in view; the page itself
 * never scrolls sideways.
 */
export const CRM_CSS = `.crm .da-fact > span, .crm .da-fact > small { font-size: 12px; }

/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.crm .x-bound, .crm .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.crm .x-bound:hover, .crm .x-derived:hover { border-bottom-color: var(--ink-3); }
.crm .x-nil { color: var(--ink-4); }
.crm .x-up { color: #1b6f46; }
.crm .x-dn { color: #b3261e; }
.crm .x-strong { font-weight: 600; }
.crm .da-st, .crm .btn { white-space: nowrap; }

/* ---- page frame: tree and panel ---- */
.crm .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.crm .x-headacts { display: flex; align-items: center; gap: 10px; }
.crm .x-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; align-items: start; margin-top: 10px; }
.crm .x-panel { min-width: 0; }
.crm .x-scopehead { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.crm .x-scopehead h2 { margin: 4px 0 2px; font-size: 20px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
.crm .x-scopehead h2 a { color: inherit; text-decoration: none; }
.crm .x-scopehead h2 a:hover { text-decoration: underline; }
.crm .x-scopehead p { margin: 0; color: var(--ink-3); font-size: 13px; }
.crm .da-tabs.x-tabs { margin: 12px 0 0; }
.crm .da-tabs.x-tabs button { flex: none; white-space: nowrap; }

/* ---- the tree ---- */
.crm .x-tree { position: sticky; top: 8px; max-height: calc(100vh - 96px); overflow: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 8px 0; }
.crm .x-tree ul { list-style: none; margin: 0; padding: 0; }
.crm .x-tsearch { display: block; width: calc(100% - 16px); margin: 0 8px 8px; font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.crm .x-trow { display: flex; align-items: flex-start; gap: 2px; padding-right: 8px; border-left: 3px solid transparent; }
.crm .x-trow.on { background: var(--bg-alt); border-left-color: #0b5d73; }
.crm .x-tlabel { flex: 1; display: flex; align-items: flex-start; gap: 6px; min-width: 0; padding: 5px 4px; border: 0; background: none; font: inherit; font-size: 13px; color: inherit; text-align: left; cursor: pointer; }
.crm .x-tlabel:focus-visible { outline: 2px solid #0b5d73; outline-offset: -2px; }
.crm .x-tname { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.crm .x-tname b { font-weight: 500; overflow-wrap: anywhere; }
.crm .x-tname small { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.crm .x-trow.grp .x-tname b { font-weight: 600; }
.crm .x-trow.grp .x-tname { flex-direction: row; flex-wrap: wrap; align-items: baseline; gap: 0 6px; }
.crm .x-caret { flex: none; width: 22px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: none; font-size: 13px; color: var(--ink-3); cursor: pointer; }
.crm .x-caret:hover { background: var(--bg-alt); color: var(--ink); }
.crm .x-sp { display: inline-block; flex: none; width: 22px; }

/* ---- facts, sections, tables ---- */
.crm .x-facts { margin-top: 12px; border-radius: 8px; }
.crm .x-facts .da-fact { flex: 1 1 140px; min-width: 140px; padding: 9px 14px; }
.crm .x-facts .da-fact strong { font-size: 18px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.crm .x-facts .da-fact strong.dn { color: #b3261e; }
.crm .x-facts .da-fact strong .x-derived, .crm .x-facts .da-fact strong .x-bound, .crm .x-facts .da-fact strong .x-nil { font-size: inherit; }
.crm .x-sec { margin-top: 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
.crm .x-sechead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 8px 12px; background: var(--bg-alt); border-left: 3px solid #0b5d73; font-size: 14px; font-weight: 600; }
.crm .x-secaside { font-size: 12px; font-weight: 400; color: var(--ink-3); }

.crm .x-frame { max-height: min(520px, calc(100vh - 320px)); overflow: auto; margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.crm .x-table { font-variant-numeric: tabular-nums; }
.crm .x-table thead th { position: sticky; top: 0; z-index: 2; white-space: nowrap; background: var(--surface); }
.crm .x-table td.num { white-space: nowrap; }
.crm .x-name { display: flex; flex-direction: column; justify-content: center; min-width: 0; line-height: 1.35; }
.crm .x-name small { font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.crm .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.crm .x-rec:hover { text-decoration: underline; }
.crm .x-linkbtn { padding: 0; border: 0; background: none; font: inherit; color: var(--accent, #0b5d73); text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.crm .x-linkbtn:hover { text-decoration: underline; }
.crm .x-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.crm .x-note { margin: 8px 0 0; font-size: 12px; color: var(--ink-3); }
.crm .x-warn { color: #8a5a00; }
.crm .x-empty { padding: 24px 16px; text-align: center; color: var(--ink-3); font-size: 13px; }
.crm .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

.crm .x-form { margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
.crm .x-formgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 14px; padding: 12px; }
.crm .x-formgrid label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--ink-2); }
.crm .x-formgrid .x-wide { grid-column: 1 / -1; }
.crm .x-formgrid select, .crm .x-formgrid input { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; min-width: 0; }
.crm .x-form .x-note, .crm .x-form .x-error { margin: 8px 12px 0; }
.crm .x-acts { display: flex; gap: 8px; padding: 12px; }

/* ---- loading ---- */
.crm .x-spin { display: inline-block; flex: none; width: 14px; height: 14px; margin-right: 6px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: x-spin .8s linear infinite; vertical-align: -2px; }
.crm .x-refreshing { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 600; color: var(--accent); }
.crm .x-stale { opacity: .45; transition: opacity .15s; pointer-events: none; }
@keyframes x-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .crm .x-spin { animation: none; } }

/* ---- narrow windows: a narrower tree, then the tree above the panel ---- */
@media (max-width: 1700px) {
  .crm .x-layout { grid-template-columns: 280px minmax(0, 1fr); }
}
@media (max-width: 900px) {
  .crm .x-layout { grid-template-columns: minmax(0, 1fr); }
  .crm .x-tree { position: static; max-height: 320px; }
}
/* ---- page-level pieces the CRM adds ---- */
.crm .x-sec > .x-frame { margin: 0; border: 0; border-radius: 0; }
.crm .x-sec > .x-list, .crm .x-sec > .x-pad { margin: 0; padding: 10px 12px; }
.crm .x-trow.person .x-tname b { font-weight: 400; }
.crm .x-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
.crm .x-toolbar label { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--ink-2); }
.crm .x-toolbar select, .crm .x-toolbar input[type="search"] { font: inherit; font-size: 13px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.crm .x-toolbar .x-push { margin-left: auto; }
.crm .x-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.crm .x-tag { display: inline-block; padding: 1px 7px; border-radius: 999px; background: var(--bg-alt); font-size: 12px; line-height: 1.5; white-space: nowrap; }
.crm .x-kv { display: grid; grid-template-columns: minmax(130px, max-content) minmax(0, 1fr); gap: 6px 16px; margin: 0; padding: 10px 12px; font-size: 13px; }
.crm .x-kv dt { color: var(--ink-3); }
.crm .x-kv dd { margin: 0; overflow-wrap: anywhere; }
.crm .x-kv dd > b { font-weight: 600; font-variant-numeric: tabular-nums; }
.crm .x-kv .x-sub { display: block; font-size: 12px; color: var(--ink-3); }
.crm .x-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 0 14px; }

/* ---- activity ---- */
.crm .x-acts-list { list-style: none; margin: 0; padding: 0; }
.crm .x-act { border-top: 1px solid var(--line); }
.crm .x-act:first-child { border-top: 0; }
.crm .x-acthead { display: grid; grid-template-columns: 104px 86px minmax(0, 1fr) minmax(0, 240px); gap: 10px; align-items: start; padding: 8px 12px; font-size: 13px; }
.crm .x-acthead .x-when { white-space: nowrap; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.crm .x-acthead .x-subj { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.crm .x-acthead .x-subj small { font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.crm .x-acthead .x-with { font-size: 12px; color: var(--ink-2); overflow-wrap: anywhere; }
.crm .x-kind { display: inline-block; padding: 1px 7px; border-radius: 4px; font-size: 12px; font-weight: 600; background: var(--bg-alt); border-left: 3px solid var(--ink-4); white-space: nowrap; }
.crm .x-kind.k-EMAIL { border-left-color: #2a7fb8; }
.crm .x-kind.k-MEETING { border-left-color: #1b6f46; }
.crm .x-kind.k-CALL { border-left-color: #b7791f; }
.crm .x-kind.k-NOTE { border-left-color: #6b4fa0; }
.crm .x-kind.k-TASK { border-left-color: #b3261e; }
.crm .x-detail { margin: 0 12px 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg-alt); font-size: 13px; }
.crm .x-body { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 420px; overflow: auto; font: inherit; line-height: 1.5; }
.crm .x-hit { font-size: 12px; color: var(--ink-2); }
.crm .x-hit b { background: #fff3c4; font-weight: 600; }
.crm .x-formgrid textarea { font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; min-height: 90px; resize: vertical; }
.crm .x-pick { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.crm .x-pick label { flex-direction: row; align-items: center; gap: 6px; }
.crm .x-inline { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.crm .x-inline select, .crm .x-inline input { font: inherit; font-size: 13px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.crm .x-table td:first-child { min-width: 170px; }
.crm .x-table td .x-name .x-linkbtn { overflow-wrap: normal; word-break: normal; }
.crm .x-table td, .crm .x-table th { padding-left: 8px; padding-right: 8px; }
.crm .x-table td > .x-derived, .crm .x-table td > .x-bound { white-space: nowrap; }
.crm .x-detail .x-acts { padding: 10px 0 0; }
.crm .x-sec > .x-error { margin: 0 12px; }
.crm .x-label { display: block; margin-bottom: 4px; font-size: 13px; color: var(--ink-2); }
.crm .x-ok { margin: 10px 0; padding: 8px 12px; border: 1px solid #bfe0cc; border-radius: 8px; background: #f1f9f4; color: #1b6f46; font-size: 13px; }
.crm .x-reclist { list-style: none; margin: 0; padding: 4px 12px 10px; columns: 3 240px; font-size: 13px; }
.crm .x-reclist li { break-inside: avoid; padding: 2px 0; }
.crm .x-reclist label { display: inline-flex; gap: 6px; align-items: flex-start; }
@media (max-width: 1500px) { .crm .x-acthead { grid-template-columns: 96px 80px minmax(0, 1fr); } .crm .x-acthead .x-with { grid-column: 3; } }
`;
