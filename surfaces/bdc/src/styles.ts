/**
 * What the BDC surface adds to the house kit, scoped to the surface root (.bdc). One stylesheet
 * for every tab: each class is defined once and means one thing. The house classes (da-*, btn,
 * page-*) come from the host.
 *
 * Sizing rules this file holds to: no text below 12px; names wrap, never cut off; a tall table
 * scrolls inside its frame with its header in view; the page itself never scrolls sideways.
 */
export const BDC_CSS = `
.bdc .da-fact > span, .bdc .da-fact > small { font-size: 12px; }

/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.bdc .x-bound, .bdc .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.bdc .x-bound:hover, .bdc .x-derived:hover { border-bottom-color: var(--ink-3); }
.bdc .x-nil { color: var(--ink-4); }
.bdc .x-mut { color: var(--ink-3); }
.bdc .x-up { color: #1b6f46; }
.bdc .x-dn { color: #b3261e; }

/* ---- header, ribbon, tabs ---- */
.bdc .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.bdc .x-ribbon { margin-top: 10px; border-radius: 8px; }
.bdc .x-ribbon .da-fact { flex: 1 1 112px; min-width: 112px; padding: 9px 12px; }
.bdc .x-ribbon .da-fact strong { font-size: 17px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.bdc .x-ribbon .da-fact strong .x-derived, .bdc .x-ribbon .da-fact strong .x-bound, .bdc .x-ribbon .da-fact strong .x-nil { font-size: inherit; }
.bdc .da-tabs.x-tabs { margin: 12px 0 0; }
.bdc .da-tabs.x-tabs button { display: flex; align-items: center; gap: 6px; flex: none; white-space: nowrap; }
.bdc .x-count { font-size: 12px; color: var(--ink-3); font-weight: 400; }
.bdc .x-note { margin: 6px 0 0; font-size: 12px; color: var(--ink-3); line-height: 1.4; }
.bdc .x-empty { padding: 28px 16px; text-align: center; color: var(--ink-3); font-size: 13px; }
.bdc .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- status ---- */
.bdc .x-st { display: inline-block; font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px; white-space: nowrap; }
.bdc .x-st.ok { background: #e1f2e8; color: #1b6f46; }
.bdc .x-st.near { background: #faefdb; color: var(--amber); }
.bdc .x-st.breach { background: #fbe6e4; color: #b3261e; }
.bdc .x-st.na { background: var(--bg-alt); color: var(--ink-3); }

/* ---- sections: a tinted heading band with an accent edge ---- */
.bdc .x-section { margin-top: 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.bdc .x-sechead { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 9px 14px 9px 11px; background: var(--bg-alt); border-bottom: 1px solid var(--line-strong, var(--line)); border-left: 3px solid var(--accent-2, #0b5d73); }
.bdc .x-sechead h3 { margin: 0; font-size: 14px; font-weight: 700; color: var(--ink); }
.bdc .x-secnote { margin: 10px 14px 0; font-size: 13px; color: var(--ink-3); line-height: 1.45; }
.bdc .x-section > .x-body { padding: 10px 14px 14px; }
.bdc .x-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: start; }
.bdc .x-cols > * { min-width: 0; }
.bdc .x-cols.x-wide-left { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); }

/* ---- flags ---- */
.bdc .x-flags { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.bdc .x-flags li { display: grid; grid-template-columns: 92px minmax(0, 1fr) auto; gap: 10px; align-items: baseline; font-size: 13px; line-height: 1.45; }
.bdc .x-flags li button { font-size: 12px; }
.bdc .x-flags .x-flagtext { overflow-wrap: anywhere; }

/* ---- facts in a card ---- */
.bdc .x-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px 16px; margin: 0; font-size: 13px; }
.bdc .x-facts > div { display: flex; justify-content: space-between; gap: 10px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.bdc .x-facts dt { color: var(--ink-2); overflow-wrap: anywhere; }
.bdc .x-facts dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

/* ---- tables ---- */
.bdc .x-frame { max-height: max(360px, calc(100vh - 100px - var(--da-stick-h, 0px))); overflow: auto; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.bdc .x-table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.bdc .x-table thead th { position: sticky; top: 0; z-index: 2; background: var(--bg-alt); text-align: right; font-weight: 600; font-size: 12px; color: var(--ink-2); padding: 7px 8px; white-space: normal; vertical-align: bottom; border-bottom: 1px solid var(--line); }
.bdc .x-table thead th:first-child { text-align: left; }
.bdc .x-table td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: right; vertical-align: top; white-space: nowrap; }
.bdc .x-table td:first-child { text-align: left; white-space: normal; overflow-wrap: anywhere; min-width: 150px; }
.bdc .x-table tr.x-sub td { font-weight: 600; background: var(--bg-alt); }
.bdc .x-table tr.x-total td { font-weight: 700; background: #e7f1f4; }
.bdc .x-table td.x-ind { padding-left: 22px; }
.bdc .x-table td.x-left { text-align: left; white-space: normal; }
.bdc .x-table th.x-left { text-align: left; }
.bdc .x-table tr.x-on td { background: #fff8e8; }
.bdc .x-namebox { display: flex; flex-direction: column; min-width: 0; }
.bdc .x-namebox small { color: var(--ink-3); font-size: 12px; }
.bdc .x-namebox.x-right { align-items: flex-end; }
.bdc .x-table td.x-wrap { white-space: normal; min-width: 130px; }
.bdc .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.bdc .x-rec:hover { text-decoration: underline; }
.bdc .x-tag { display: inline-block; font-size: 12px; padding: 0 6px; border-radius: 4px; background: var(--bg-alt); color: var(--ink-2); white-space: nowrap; margin-left: 4px; }
.bdc .x-tag.bad { background: #fbe6e4; color: #b3261e; }

/* ---- the capital stack ---- */
.bdc .x-stack { display: flex; height: 36px; border-radius: 6px; overflow: hidden; border: 1px solid var(--line); }
.bdc .x-stack > span { display: flex; align-items: center; justify-content: center; min-width: 0; color: #fff; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; }
.bdc .x-layer.SECURED { background: #0b5d73; }
.bdc .x-layer.UNSECURED { background: #3f8fa6; }
.bdc .x-layer.SBA { background: #7a868f; }
.bdc .x-layer.PREFERRED { background: #9a7bb5; }
.bdc .x-layer.EQUITY { background: #3f8f68; }
.bdc .x-stacklist { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 6px 14px; margin-top: 8px; font-size: 13px; }
.bdc .x-stacklist > div { display: flex; align-items: center; gap: 6px; }
.bdc .x-stacklist i { width: 10px; height: 10px; border-radius: 2px; flex: none; }

/* ---- charts ---- */
.bdc .x-gl { stroke: var(--line); stroke-width: 1; }
.bdc .x-ax { fill: var(--ink-3); font-size: 12px; }
.bdc .x-bar.t1 { fill: #0b5d73; }
.bdc .x-bar.t2 { fill: #6fb1c4; }
.bdc .x-bar.t3 { fill: #c58a1d; }
.bdc .x-line { fill: none; stroke-width: 2.25; }
.bdc .x-line.l1 { stroke: #b3261e; }
.bdc .x-line.l2 { stroke: #0b5d73; }
.bdc .x-line.l3 { stroke: #9a7bb5; }
.bdc .x-line.l4 { stroke: #3f8f68; }
.bdc .x-dot.l1 { fill: #b3261e; }
.bdc .x-dot.l2 { fill: #0b5d73; }
.bdc .x-dot.l3 { fill: #9a7bb5; }
.bdc .x-dot.l4 { fill: #3f8f68; }
.bdc .x-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 6px; font-size: 12px; color: var(--ink-2); }
.bdc .x-legend span { display: inline-flex; align-items: center; gap: 6px; }
.bdc .x-key { display: inline-block; width: 12px; }
.bdc .x-key.bar { height: 10px; border-radius: 2px; }
.bdc .x-key.line { height: 3px; border-radius: 2px; }
.bdc .x-key.t1 { background: #0b5d73; }
.bdc .x-key.t2 { background: #6fb1c4; }
.bdc .x-key.t3 { background: #c58a1d; }
.bdc .x-key.l1 { background: #b3261e; }
.bdc .x-key.l2 { background: #0b5d73; }
.bdc .x-key.l3 { background: #9a7bb5; }
.bdc .x-key.l4 { background: #3f8f68; }

/* ---- the NAV bridge and the fee steps ---- */
.bdc .x-steps { display: grid; grid-template-columns: minmax(160px, 1.2fr) minmax(0, 2fr) auto; gap: 5px 12px; align-items: center; font-size: 13px; }
.bdc .x-steps .x-track { position: relative; height: 14px; background: var(--bg-alt); border-radius: 3px; overflow: hidden; }
.bdc .x-steps .x-track i { position: absolute; top: 0; bottom: 0; border-radius: 3px; }
.bdc .x-steps .x-track i.pos { background: #3f8f68; }
.bdc .x-steps .x-track i.neg { background: #c2412f; }
.bdc .x-steps .x-track i.total { background: #0b5d73; }
.bdc .x-steps .x-amt { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bdc .x-steps .x-label { overflow-wrap: anywhere; }
.bdc .x-steps .x-label.b { font-weight: 600; }

/* ---- the hurdle scale ---- */
.bdc .x-scale { position: relative; height: 34px; margin: 10px 0 4px; }
.bdc .x-scale .x-band { position: absolute; top: 10px; height: 12px; }
.bdc .x-scale .x-band.below { background: #e9ecef; }
.bdc .x-scale .x-band.catch { background: #faefdb; }
.bdc .x-scale .x-band.above { background: #e1f2e8; }
.bdc .x-scale .x-mark { position: absolute; top: 4px; width: 3px; height: 24px; background: var(--ink); border-radius: 2px; }
.bdc .x-scalekeys { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--ink-2); }

/* ---- concentration bars ---- */
.bdc .x-seg { display: inline-flex; gap: 4px; }
.bdc .x-seg button[aria-pressed=true] { background: var(--accent-2, #0b5d73); color: #fff; border-color: var(--accent-2, #0b5d73); }
.bdc .x-bars { display: grid; grid-template-columns: minmax(140px, 1.2fr) minmax(0, 2fr) auto auto auto auto; gap: 6px 12px; align-items: center; font-size: 13px; }
.bdc .x-barrow { display: contents; }
.bdc .x-bars .x-label { overflow-wrap: anywhere; }
.bdc .x-bars .x-track { position: relative; height: 14px; background: var(--bg-alt); border-radius: 3px; }
.bdc .x-bars .x-track i { position: absolute; left: 0; top: 0; bottom: 0; background: #3f8fa6; border-radius: 3px; }
.bdc .x-bars .x-track b { position: absolute; top: -3px; bottom: -3px; width: 2px; background: #b3261e; }
.bdc .x-bars .x-amt { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

@media (max-width: 1100px) { .bdc .x-cols, .bdc .x-cols.x-wide-left { grid-template-columns: minmax(0, 1fr); } }
`;
