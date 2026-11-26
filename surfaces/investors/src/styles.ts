/**
 * What the investor surface adds to the house kit, scoped to the surface root (.inv).
 *
 * One stylesheet for the whole surface: every class is defined once and means the same thing
 * on the pipeline and on every tab. The house classes (da-*, pipe-*, cr-*) come from the host.
 *
 * Sizing rules this file holds to:
 *  - no text below 12px, except the host's uppercase tags;
 *  - an input is as wide as the longest value it can show;
 *  - names wrap, they are not cut off;
 *  - a tall table scrolls inside its frame, so its header stays in view;
 *  - text sizes are whole pixels.
 */
export const INVESTOR_CSS = `
.inv .da-st, .inv .da-grid small, .inv .da-fact span, .inv .da-fact small, .inv .pipe-mx .cb .d { font-size: 12px; }
.inv .da-grid { min-width: 0; font-variant-numeric: tabular-nums; }
.inv .da-grid th, .inv .da-grid td { padding: 7px 9px; }
.inv .da-grid td.num, .inv .da-grid th.num { white-space: nowrap; }
.inv .da-grid td.num small { white-space: normal; }
.inv .pipe-mx thead th, .inv .pipe-mx tbody th { padding: 9px 11px; }
.inv .pipe-mx thead th:first-child { width: 190px; }
.inv .pipe-mx th .sx { display: block; font-size: 12px; font-weight: 400; color: var(--ink-3); }

/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.inv .x-bound, .inv .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.inv .x-bound:hover, .inv .x-derived:hover { border-bottom-color: var(--ink-3); }
.inv .x-est { font-style: italic; }
.inv .x-estmark { display: inline-block; width: 14px; margin-right: 4px; border-bottom: 2px dotted var(--gold); vertical-align: middle; }
.inv .x-neg { color: var(--red); }
.inv .x-warn { color: var(--amber); font-weight: 600; }
.inv .x-nil { color: var(--ink-4); font-size: 12px; }
.inv .x-editable { padding: 0; border: 0; border-bottom: 1px dashed var(--ink-4); background: none; font: inherit; color: inherit; text-align: left; cursor: text; }
.inv .x-editable:hover { border-bottom-color: var(--accent-2); color: var(--accent-2); }
.inv .x-unset { color: var(--ink-3); font-weight: 400; }
.inv .x-inedit { font: inherit; padding: 0 4px; border: 1px solid var(--accent-2); border-radius: 4px; background: var(--surface); color: inherit; }
.inv .x-in-money { width: 84px; }
.inv .x-in-percent { width: 64px; }
.inv .x-in-date { width: 138px; }
.inv .x-in-text { width: 100%; min-width: 180px; }
.inv .x-insel { max-width: 100%; }
.inv [aria-invalid="true"] { border-color: var(--red); }
.inv .x-pop { position: fixed; z-index: 60; width: 380px; overflow: auto; padding: 12px 14px; background: var(--surface); border: 1px solid var(--ink-3); border-radius: 8px; font-size: 13px; font-style: normal; font-weight: 400; color: var(--ink); text-align: left; white-space: normal; }
.inv .x-pop p { margin: 8px 0; color: var(--ink-2); line-height: 1.4; }
.inv .x-pophead { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.inv .x-pophead small { display: block; font-size: 12px; color: var(--ink-3); }
.inv .x-pophead b { font-weight: 600; }
.inv .x-pophead b span { font-weight: 400; color: var(--ink-2); }
.inv .x-poprows { width: 100%; border-collapse: collapse; }
.inv .x-poprows td { padding: 5px 0; border-top: 1px solid var(--line); vertical-align: top; }
.inv .x-poprows td:last-child { text-align: right; white-space: nowrap; padding-left: 12px; font-variant-numeric: tabular-nums; }
.inv .x-poprows small { display: block; font-size: 12px; color: var(--ink-3); }
.inv .x-pop .x-popmore { margin: 6px 0 0; font-size: 12px; color: var(--ink-3); }

/* ---- chips and tags ---- */
.inv .x-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.inv .x-strat { display: inline-block; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; background: var(--bg-alt); font-size: 12px; white-space: nowrap; color: var(--ink-2); }
.inv .x-strat.on { border-color: var(--accent-2); color: var(--accent-2); }
.inv .x-tag { display: inline-block; padding: 1px 7px; border: 1px solid var(--line); border-radius: 4px; background: var(--surface); font-size: 12px; white-space: nowrap; color: var(--ink-2); }
.inv .x-tag.co { border-color: var(--accent-2); color: var(--accent-2); }
.inv .x-tag.na { border-style: dashed; color: var(--ink-4); }
.inv .x-bar { display: block; height: 4px; margin-top: 4px; border-radius: 2px; background: var(--bg-alt); min-width: 48px; }
.inv .x-bar i { display: block; height: 100%; border-radius: 2px; background: var(--accent-2); }

/* ---- tables ---- */
.inv .x-gridwrap { max-height: max(360px, calc(100vh - 150px)); overflow: auto; margin-top: 10px; }
.inv .x-gridwrap thead th { position: sticky; top: 0; z-index: 2; }
.inv .x-gridwrap tfoot td { position: sticky; bottom: 0; z-index: 1; }
.inv .x-sort { padding: 0; border: 0; background: none; font: inherit; font-weight: inherit; color: inherit; cursor: pointer; white-space: nowrap; }
.inv .x-rowlink { cursor: pointer; }
.inv .x-rowlink:hover td { background: var(--bg-alt); }
.inv .x-namecell { min-width: 168px; overflow-wrap: anywhere; }
.inv .x-namecell a { color: inherit; text-decoration: none; }
.inv .x-namecell a:hover { text-decoration: underline; }
.inv .x-indent { padding-left: 26px; }
.inv .x-none { padding: 26px; text-align: center; color: var(--ink-3); }
.inv .x-pipe .x-wide { min-width: 148px; }
.inv .x-stmts td:first-child { white-space: nowrap; }
.inv .x-stmts td:nth-child(2) { min-width: 136px; }
.inv .x-pipe .x-nowrap small { white-space: nowrap; }
.inv .x-grouprow td { background: var(--bg-alt); font-weight: 600; }
.inv .da-grid .x-grouprow small { display: inline; margin-left: 10px; font-weight: 400; }
.inv .x-add { color: var(--ink-3); }
.inv .x-legend { display: flex; flex-wrap: wrap; gap: 4px 18px; margin: 8px 0 0; font-size: 12px; color: var(--ink-3); }
.inv .x-below { margin-top: 8px; }

/* ---- investor ribbon and tabs ---- */
.inv .x-ribbon { border-radius: 8px; }
.inv .da-ribbon .x-title { flex: 1 1 100%; min-width: 0; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 10px 16px; border-right: 0; border-bottom: 1px solid var(--line); }
.inv .x-title h1 { margin: 2px 0 0; }
.inv .x-profile { flex: 1 1 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0; margin: 0; border-bottom: 1px solid var(--line); }
.inv .x-profile div { padding: 8px 16px; min-width: 0; }
.inv .x-profile dt { font-size: 12px; color: var(--ink-3); }
.inv .x-profile dd { margin: 0; font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.inv .x-profile dd small { display: block; font-size: 12px; font-weight: 400; color: var(--ink-3); }
.inv .x-facts { flex: 1 1 100%; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); margin: 0 -1px -1px 0; }
.inv .x-facts .da-fact { padding: 9px 14px; }
.inv .x-facts .da-fact strong { font-size: 18px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.inv .x-ribbon-note { flex: 1 1 100%; margin: 0; padding: 7px 16px; border-top: 1px solid var(--line); background: var(--bg-alt); font-size: 12px; color: var(--ink-2); }
.inv .x-tabrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 12px 0 0; border-bottom: 1px solid var(--line); }
.inv .da-tabs.x-tabs { flex: 1; min-width: 0; margin: 0; border-bottom: 0; }
.inv .da-tabs.x-tabs button { display: flex; align-items: center; gap: 6px; flex: none; padding: 9px 12px; white-space: nowrap; }
.inv .x-tabn { padding: 0 6px; border-radius: 999px; background: var(--bg-alt); font-size: 12px; font-weight: 400; color: var(--ink-3); }
.inv .x-sechead { margin: 14px 0 0; align-items: flex-end; }
.inv .x-sechead h2 { font-size: 16px; }
.inv .x-headfacts, .inv .x-headacts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; font-size: 13px; color: var(--ink-2); }
.inv .x-pick { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-3); }
.inv .x-pick select { padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); font: inherit; font-size: 13px; color: var(--ink); }

/* ---- cards, bars and the flow chart ---- */
.inv .x-card { margin-top: 10px; padding: 12px 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.inv .x-card h3 { margin: 0 0 2px; font-size: 14px; font-weight: 600; }
.inv .x-card ul { margin: 6px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.5; }
.inv .x-two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.inv .x-bars { width: 100%; margin-top: 8px; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.inv .x-bars td { padding: 4px 0 4px 10px; border-top: 1px solid var(--line); vertical-align: middle; }
.inv .x-bars td:first-child { padding-left: 0; overflow-wrap: anywhere; }
.inv .x-bars td:nth-child(2) { width: 30%; }
.inv .x-bars td.num { width: 1%; text-align: right; white-space: nowrap; }
.inv .x-bars .x-bar { height: 8px; margin: 0; border-radius: 4px; }
.inv .x-chart { display: block; width: 100%; max-width: 980px; height: auto; }
.inv .x-gl { stroke: var(--ink-4); stroke-width: 1; }
.inv .x-ax { fill: var(--ink-3); font-size: 12px; }
.inv .x-lb { fill: var(--ink); font-size: 12px; font-weight: 600; }
.inv .x-bar-out { fill: var(--green); }
.inv .x-bar-in { fill: var(--accent-2); }
.inv .x-bar-in.est { fill-opacity: 0.55; }

@media (max-width: 1100px) {
  .inv .x-two { grid-template-columns: minmax(0, 1fr); }
}
`;
