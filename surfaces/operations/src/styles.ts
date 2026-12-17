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

/* ---- page frame: tree and panel ---- */
.operations .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.operations .x-headacts { display: flex; align-items: center; gap: 10px; }
.operations .x-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; align-items: start; margin-top: 10px; }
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
.operations .x-tico { flex: none; margin-top: 2px; color: #0b5d73; }
.operations .x-trow.acct .x-tname b { font-weight: 400; }
.operations .x-trow.grp .x-tname b { font-weight: 600; }
.operations .x-trow.grp .x-tname { flex-direction: row; flex-wrap: wrap; align-items: baseline; gap: 0 6px; }
.operations .x-caret { flex: none; width: 22px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: none; font-size: 13px; color: var(--ink-3); cursor: pointer; }
.operations .x-caret:hover { background: var(--bg-alt); color: var(--ink); }
.operations .x-sp { display: inline-block; flex: none; width: 22px; }

/* ---- the Due today tab's count ---- */
/* Fundings and Capital calls */
.operations .x-quiet { color: var(--muted, #5b6472); font-size: 13px; }
.operations .x-callopts { justify-content: flex-start; flex-wrap: wrap; gap: 16px; margin: 0 0 10px; padding: 0 16px; }
.operations .x-callopts label { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted, #5b6472); }
.operations .x-callopts input[type="date"] { font: inherit; font-size: 13px; padding: 3px 6px; border: 1px solid var(--border, #d0d5dd); border-radius: 4px; color: var(--text, #1f2937); }
.operations .x-callbuild tr.x-off td { color: var(--muted, #5b6472); }
.operations .x-callbuild tr.x-off .x-name b { font-weight: 500; text-decoration: line-through; }
.operations .x-callbuild tr.x-sub td { border-top: 1px solid var(--border, #d0d5dd); font-weight: 600; }
.operations .x-callbuild tr.x-total td { border-top: 2px solid var(--text, #1f2937); font-size: 14px; }
.operations .x-callbuild td:first-child { width: 44px; text-align: center; }
.operations .x-date { white-space: nowrap; }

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

/* ---- cash reconciliation desk: the host's cr- kit, with the hub's bound and derived spans kept in the figure's own type ---- */
.operations .x-cr { margin-top: 12px; container-type: inline-size; }
.operations .x-cr .cr-grid .da-st, .operations .x-cr .cr-rule { white-space: normal; }
.operations .x-cr .x-tray td { padding-left: 10px; padding-right: 10px; vertical-align: top; }
.operations .x-cr .x-tray small { margin-top: 2px; }
.operations .x-cr .x-tflow { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.operations .x-cr .x-tflow + .x-tflow { margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--da-line); }
.operations .x-cr .x-tamt { white-space: nowrap; font-weight: 500; font-variant-numeric: tabular-nums; }
@container (max-width: 1250px) { .operations .x-cr .cr-work { grid-template-columns: minmax(0, 1fr); } }
.operations .x-cr .da-fact strong .x-derived, .operations .x-cr .da-fact strong .x-bound,
.operations .x-cr .cr-pfoot b .x-derived, .operations .x-cr .cr-pickfig b .x-derived, .operations .x-cr .cr-pickfig b .x-bound { display: inline; font: inherit; letter-spacing: inherit; text-transform: none; color: inherit; }
.operations .x-cr .cr-adjust .x-derived { display: block; border-bottom: 0; }
.operations .x-cr .cr-lower { grid-template-columns: minmax(0, 1fr); }
.operations .x-cr .x-shadow { display: block; margin-top: 3px; font-size: 12px; color: #0b5d73; white-space: normal; }
.operations .x-cr .x-explained { color: #8a5a00; }

/* ---- the Match rules tab ---- */
.operations .x-rules { margin-top: 12px; }
.operations .x-rulecards { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 12px; padding: 12px; }
.operations .x-rulecard { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); font-size: 13px; }
.operations .x-rulecard header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.operations .x-rulecard p { margin: 0; }
.operations .x-evfacts { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 13px; color: var(--ink-2); }
.operations .x-evfacts .x-derived { font-weight: 600; color: var(--ink-1, inherit); }
.operations .x-evnotes { font-size: 12px; color: var(--ink-3); }
.operations .x-ruleacts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.operations td.act .x-ruleacts { justify-content: flex-end; flex-wrap: nowrap; }
.operations td.act .x-rulenote { flex: 0 1 150px; min-width: 120px; }
.operations .x-rulenote { flex: 1 1 180px; min-width: 140px; font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.operations .x-oncheck { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; }
.operations .x-retired td, .operations .x-retired th { color: var(--ink-3); }
.operations .x-formgrid .x-check { flex-direction: row; align-items: center; gap: 6px; }
.operations .x-ruleform .x-formgrid .x-derived { display: block; border-bottom: 0; }
.operations .x-ruleform .x-derived input, .operations .x-ruleform select { width: 100%; box-sizing: border-box; }
.operations .x-trial { display: flex; flex-direction: column; gap: 8px; padding: 0 12px 12px; }
.operations .x-trial .x-note { margin: 0; }
.operations .x-finder { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.operations .x-finder .x-acts { padding: 0; }
.operations .x-sec > .x-list, .operations .x-sec > .x-empty { margin: 0; padding: 10px 12px; }
.operations .x-frame { max-height: min(520px, calc(100vh - 320px)); overflow: auto; margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.operations .x-table { font-variant-numeric: tabular-nums; }
.operations .x-table thead th { position: sticky; top: 0; z-index: 2; white-space: nowrap; background: var(--surface); }
.operations .x-table td.num { white-space: nowrap; }
.operations .x-name { display: flex; flex-direction: column; justify-content: center; min-width: 0; line-height: 1.35; }
.operations .x-name small { font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.operations .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.operations .x-rec:hover { text-decoration: underline; }
.operations .x-linkbtn { padding: 0; border: 0; background: none; font: inherit; color: var(--accent, #0b5d73); text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.operations .x-linkbtn:hover { text-decoration: underline; }
.operations .x-link { padding: 0; border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.operations .x-link:hover { text-decoration: underline; }
.operations .x-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.operations .x-chart { padding: 8px 12px 4px; }
.operations .x-note { margin: 8px 0 0; font-size: 12px; color: var(--ink-3); }
.operations .x-warn { color: #8a5a00; }
.operations .x-empty { padding: 24px 16px; text-align: center; color: var(--ink-3); font-size: 13px; }
.operations .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- the cash ladder ---- */
.operations .x-ladder { max-height: none; }
.operations .x-ladder .x-table th, .operations .x-ladder .x-table td { padding: 5px 8px; }
.operations .x-ladder .x-table thead th { vertical-align: bottom; }
.operations .x-ladder .x-table thead th span { display: block; font-size: 12px; line-height: 1.3; }
.operations .x-ladder .x-table thead th small { display: block; font-size: 12px; line-height: 1.3; font-weight: 400; color: var(--ink-3); }
.operations .x-ladder .x-lhead { position: sticky; left: 0; z-index: 1; min-width: 220px; background: var(--surface); text-align: left; font-weight: 400; white-space: nowrap; box-shadow: 1px 0 0 var(--line); }
.operations .x-ladder thead .x-lhead { z-index: 3; font-weight: 600; }
.operations .x-ladder th.x-bweek, .operations .x-ladder th.x-bmonth { background: var(--bg-alt); }
.operations .x-ladder th.on, .operations .x-ladder td.on { background: #e3eff3; }
.operations .x-ladder tr.x-ltot td, .operations .x-ladder tr.x-ltot th { border-top: 1px solid var(--line); font-weight: 600; }
.operations .x-ladder tr.x-lkey td, .operations .x-ladder tr.x-lkey th { border-top: 2px solid var(--ink-3); font-weight: 600; }
.operations .x-ladder tr.x-lsub td, .operations .x-ladder tr.x-lsub th { color: var(--ink-3); }
.operations .x-ladder td.x-short { background: #fdf2f1; }
.operations .x-ladder tr.x-lgroup th { background: var(--bg-alt); border-top: 2px solid var(--line); font-weight: 700; color: var(--ink); box-shadow: inset 3px 0 0 var(--accent, #2b6f84), 1px 0 0 var(--line); }
.operations .x-ladder tr.x-lgroup td { background: var(--bg-alt); border-top: 2px solid var(--line); }
.operations .x-ladder tr.x-lsubgroup th { padding-left: 14px; font-weight: 600; color: var(--ink-2, var(--ink)); }
.operations .x-ladder tr:not([class]) .x-lhead { padding-left: 26px; }
.operations .x-ladder .x-lgap { display: block; font-size: 12px; line-height: 1.3; color: #a15c07; white-space: normal; }
.operations .x-assume { margin-top: 10px; font-size: 13px; color: var(--ink-3); }
.operations .x-assume summary { cursor: pointer; font-weight: 600; color: var(--ink-2, var(--ink)); }
.operations .x-assume ul { margin: 6px 0 0; padding-left: 18px; }
.operations .x-assume li { margin: 2px 0; }
.operations .x-expected > p { margin: 6px 0 8px; }
.operations .x-expected .x-callopts { margin: 12px 0 0; padding: 0; }
.operations .x-expected .x-callopts input[type="text"], .operations .x-expected .x-callopts select { font: inherit; font-size: 13px; padding: 3px 6px; border: 1px solid var(--border, #d0d5dd); border-radius: 4px; color: var(--text, #1f2937); background: #fff; }
.operations .x-expected .x-callopts input[type="text"] { width: 130px; text-align: right; }
.operations .x-expected .x-callopts select { max-width: 360px; }

/* ---- chart legends ---- */
.operations .x-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 4px 12px 10px; font-size: 12px; color: var(--ink-3); }
.operations .x-legend span { display: inline-flex; align-items: center; gap: 5px; }
.operations .x-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; }

/* ---- the calendar ---- */
.operations .x-calnav { display: inline-flex; gap: 6px; }
.operations .x-cal { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border-top: 1px solid var(--line); }
.operations .x-calhead { padding: 6px 8px; font-size: 12px; font-weight: 600; color: var(--ink-3); border-bottom: 1px solid var(--line); }
.operations .x-calday { display: flex; flex-direction: column; gap: 3px; min-height: 92px; padding: 4px 6px 6px; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); min-width: 0; }
.operations .x-calday:nth-child(7n) { border-right: 0; }
.operations .x-calday.out { background: var(--bg-alt); color: var(--ink-4); }
.operations .x-calday.today .x-calnum { background: #0b5d73; color: #fff; }
.operations .x-calday.on { box-shadow: inset 0 0 0 2px #0b5d73; }
.operations .x-calnum { align-self: flex-start; min-width: 24px; padding: 1px 6px; border: 0; border-radius: 10px; background: none; font: inherit; font-size: 12px; font-weight: 600; color: inherit; cursor: pointer; }
.operations .x-calnum:hover { background: var(--bg-alt); }
.operations .x-chip { display: block; padding: 2px 5px; border-left: 3px solid var(--ink-4); border-radius: 3px; background: var(--bg-alt); font-size: 12px; line-height: 1.3; overflow-wrap: anywhere; }
.operations .x-chip.step { border-left-style: dashed; background: var(--surface); }
.operations .x-chip.step.overdue { border-left-color: #b3261e; color: #8a1f17; }
.operations .x-chip.step.due, .operations .x-chip.step.unset { border-left-color: #b7791f; }
.operations .x-more { font-size: 12px; color: var(--ink-3); }
.operations .k-fund { border-left-color: #0b5d73; }
.operations .k-call { border-left-color: #b7791f; }
.operations .k-dist { border-left-color: #1b6f46; }
.operations .k-fac { border-left-color: #6b4fa0; }
.operations .k-cert { border-left-color: #5c6b7a; }
.operations .k-xfer { border-left-color: #2a7fb8; }
.operations .k-short { border-left-color: #b3261e; background: #fdf2f1; }
.operations .x-legend i.k-fund { background: #0b5d73; }
.operations .x-legend i.k-call { background: #b7791f; }
.operations .x-legend i.k-dist { background: #1b6f46; }
.operations .x-legend i.k-fac { background: #6b4fa0; }
.operations .x-legend i.k-cert { background: #5c6b7a; }
.operations .x-legend i.k-xfer { background: #2a7fb8; }
.operations .x-legend i.k-short { background: #b3261e; }
.operations .x-legend i.k-step { background: none; border: 1px dashed var(--ink-3); }

/* ---- the transfer form ---- */
.operations .x-toolbar { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.operations .x-grain { display: inline-flex; gap: 6px; margin-right: auto; }
.operations .x-grain label { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); font-size: 13px; cursor: pointer; }
.operations .x-grain label.on { border-color: #0b5d73; box-shadow: inset 0 0 0 1px #0b5d73; }
.operations .x-grain input { margin: 0; accent-color: #0b5d73; }
.operations .x-form { margin-top: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
.operations .x-formgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 14px; padding: 12px; }
.operations .x-formgrid label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--ink-2); }
.operations .x-formgrid .x-wide { grid-column: 1 / -1; }
.operations .x-formgrid select, .operations .x-formgrid input { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; min-width: 0; }
.operations .x-money { min-width: 120px; max-width: 160px; text-align: right; font: inherit; font-size: 13px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: inherit; }
.operations .x-checks { list-style: none; margin: 0; padding: 0 12px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.operations .x-form .x-note, .operations .x-form .x-error { margin: 8px 12px 0; }
.operations .x-acts { display: flex; gap: 8px; padding: 12px; }

/* ---- loading ---- */
.operations .x-spin { display: inline-block; flex: none; width: 14px; height: 14px; margin-right: 6px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: x-spin .8s linear infinite; vertical-align: -2px; }
.operations .x-refreshing { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 600; color: var(--accent); }
.operations .x-stale { opacity: .45; transition: opacity .15s; pointer-events: none; }
@keyframes x-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .operations .x-spin { animation: none; } }

/* ---- narrow windows: a narrower tree, then the tree above the panel ---- */
@media (max-width: 1700px) {
  .operations .x-layout { grid-template-columns: 280px minmax(0, 1fr); }
}
@media (max-width: 900px) {
  .operations .x-layout { grid-template-columns: minmax(0, 1fr); }
  .operations .x-tree { position: static; max-height: 320px; }
}
`;
