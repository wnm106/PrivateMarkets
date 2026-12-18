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
.inv .x-gridwrap { max-height: max(360px, calc(100vh - 100px - var(--da-stick-h, 0px))); overflow: auto; margin-top: 10px; }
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
/* Headline KPIs (investor ribbon and pipeline totals). The value sits in a Derived/Bound span,
   which .da-fact span would otherwise shrink to the 12px muted label size. */
.inv .da-facts .da-fact strong { font-size: 18px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; color: var(--ink); }
.inv .da-facts .da-fact strong :is(.x-derived, .x-bound) { font-size: inherit; color: inherit; }
.inv .da-facts .da-fact strong .x-nil { font-size: inherit; }
.inv .x-ribbon-note { flex: 1 1 100%; margin: 0; padding: 7px 16px; border-top: 1px solid var(--line); background: var(--bg-alt); font-size: 12px; color: var(--ink-2); }
/* Pinned at the top of the page: the investor's name and figures stay, the profile and the note go. */
.inv .da-stick[data-stuck] :is(.x-profile, .x-ribbon-note, .x-chips) { display: none; }
.inv .x-tabrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 12px 0 0; border-bottom: 1px solid var(--line); }
.inv .x-subtabs { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 12px 0; }
.inv .x-subtabs button { font: inherit; font-size: 13px; padding: 4px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink-2); cursor: pointer; }
.inv .x-subtabs button.on { background: #0b5d73; border-color: #0b5d73; color: #fff; }
.inv .da-tabs.x-tabs { flex: 1; min-width: 0; margin: 0; border-bottom: 0; }
.inv .da-tabs.x-tabs button { display: flex; align-items: center; gap: 6px; flex: none; padding: 9px 12px; white-space: nowrap; }
.inv .x-tabacts { display: flex; align-items: center; gap: 8px; flex: none; padding-bottom: 4px; }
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
.inv .x-chart { display: block; }
.inv .x-gl { stroke: var(--ink-4); stroke-width: 1; }
.inv .x-ax { fill: var(--ink-3); font-size: 12px; }
.inv .x-lb { fill: var(--ink); font-size: 12px; font-weight: 600; }
.inv .x-bar-out { fill: var(--green); }
.inv .x-bar-in { fill: var(--accent-2); }
.inv .x-bar-in.est { fill-opacity: 0.55; }
.inv .x-seg.est { fill-opacity: 0.55; }
.inv .x-qcol { cursor: pointer; }
.inv .x-qcol .x-hit { fill: transparent; }
.inv .x-qcol:hover .x-hit { fill: var(--bg-alt); fill-opacity: 0.6; }
.inv .x-qcol .x-seg { stroke: var(--surface); stroke-width: 1; }

/* ---- capital: fund filter, swatches and the quarter drill-down ---- */
.inv .x-fundpick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.inv .x-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); font: inherit; font-size: 13px; color: var(--ink-2); cursor: pointer; }
.inv .x-chip:hover { background: var(--bg-alt); }
.inv .x-chip.on { border-color: var(--accent-2); background: var(--bg-alt); color: var(--ink); font-weight: 600; }
.inv .x-swatch { display: inline-block; flex: none; width: 10px; height: 10px; margin-right: 6px; border-radius: 2px; vertical-align: baseline; }
.inv .x-chip .x-swatch { margin-right: 0; }
.inv .x-twist { width: 20px; margin-right: 4px; padding: 0; border: 0; background: none; font: inherit; font-size: 13px; color: var(--ink-3); cursor: pointer; }
.inv .x-capital caption { padding: 8px 10px; font-size: 13px; font-weight: 600; text-align: left; color: var(--ink-2); }
.inv .x-capital tr.x-open td { background: var(--bg-alt); }
.inv .x-capital tr.x-fundrow td { font-size: 13px; background: var(--bg-alt); }
.inv .x-capital tr.x-fundrow td:first-child { padding-left: 34px; }

/* ---- KYC and Parties: a tree of cases or parties beside one panel ---- */
.inv .x-kyc { display: grid; grid-template-columns: minmax(240px, 300px) minmax(0, 1fr); gap: 12px; align-items: start; margin-top: 12px; }
.inv .x-kyctree { position: sticky; top: calc(var(--da-stick-h, 0px) + 8px); max-height: calc(100vh - var(--da-stick-h, 0px) - 24px); overflow: auto; padding: 10px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.inv .x-kyctree h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--ink-2); }
.inv .x-kyctree h4 { margin: 10px 0 4px; font-size: 12px; font-weight: 600; color: var(--ink-3); }
.inv .x-kyctree ul { margin: 0; padding: 0; list-style: none; }
.inv .x-kyctree li { margin: 0; }
.inv .x-kyctree button { display: block; width: 100%; padding: 6px 8px; border: 0; border-left: 3px solid transparent; border-radius: 4px; background: none; font: inherit; text-align: left; color: inherit; cursor: pointer; }
.inv .x-kyctree button:hover { background: var(--bg-alt); }
.inv .x-kyctree button.on { border-left-color: var(--accent-2); background: var(--bg-alt); }
.inv .x-kyctree button b { display: block; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.inv .x-kyctree button span { display: block; font-size: 12px; color: var(--ink-3); }
.inv .x-kyctree button span span { display: inline; font-size: inherit; }
.inv .x-kycgap { display: block; padding: 6px 8px; border: 1px dashed var(--amber); border-radius: 4px; font-size: 12px; color: var(--amber); }
.inv .x-kycbo { color: var(--gold); }
.inv .x-kycpanel { min-width: 0; }
.inv .x-kycdl { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px 16px; margin: 8px 0 0; }
.inv .x-kycdl div { min-width: 0; }
.inv .x-kycdl .x-wide { grid-column: 1 / -1; }
.inv .x-kycdl dt { font-size: 12px; color: var(--ink-3); }
.inv .x-kycdl dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.inv .x-kycdl dd small { display: block; font-size: 12px; color: var(--ink-3); }
.inv .x-kycst { display: inline-block; padding: 0 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; color: var(--ink-2); }
.inv .x-kycst.ok { border-color: var(--green); color: var(--green); }
.inv .x-kycst.warn { border-color: var(--amber); color: var(--amber); }
.inv .x-kycst.bad { border-color: var(--red); background: var(--red); color: #fff; }
.inv .x-kyc-past { color: var(--red); font-weight: 600; }
.inv .x-kyc-soon { color: var(--amber); font-weight: 600; }
.inv .x-kycnote { margin: 8px 0 0; font-size: 13px; color: var(--ink-2); }
.inv .x-kyclist { margin: 8px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.55; }
.inv .x-kyclist .x-ended { color: var(--ink-3); text-decoration: line-through; }
.inv .x-masked { font-family: var(--mono, monospace); font-size: 12px; color: var(--ink-3); }
.inv .x-linkish { padding: 0; border: 0; background: none; font: inherit; color: var(--accent-2); text-align: left; cursor: pointer; }
.inv .x-linkish:hover { text-decoration: underline; }
.inv .x-decide { display: grid; grid-template-columns: minmax(160px, 220px) minmax(0, 1fr); gap: 8px 16px; margin: 12px 0 0; }
.inv .x-decide label { display: flex; flex-direction: column; gap: 4px; min-width: 0; font-size: 12px; color: var(--ink-3); }
.inv .x-decide :is(select, textarea) { font: inherit; font-size: 13px; color: var(--ink); padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.inv .x-decide textarea { resize: vertical; min-height: 64px; }
.inv .x-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 12px 0 0; }
.inv .x-qline { display: block; font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.inv .x-qfacts { margin: 12px 0; }
/* The register's standing and risk filters: own tokens, so an active chip reads white on the accent whichever page tokens are set. */
.inv .x-rtools { --p-on: #fff; --p-hover: var(--surface-2); margin: 12px 0 8px; }
.inv .x-rtools .pipe-chip .x-derived, .inv .x-rtools .pipe-chip .x-bound { color: inherit; font-weight: 600; }
.inv .x-hold { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 8px 0 0; padding: 8px 14px; border: 1px solid var(--red); border-left-width: 4px; border-radius: 6px; background: var(--surface); font-size: 13px; font-weight: 600; color: var(--red); }

/* ---- Campaigns: the timeline of one campaign, newest first ---- */
.inv .x-tl { margin: 8px 0 0; padding: 0; list-style: none; }
.inv .x-tl li { display: grid; grid-template-columns: 104px 76px minmax(0, 1fr); gap: 4px 12px; align-items: baseline; padding: 8px 0; border-top: 1px solid var(--line); }
.inv .x-tl li:first-child { border-top: 0; }
.inv .x-tl-day { font-size: 12px; color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.inv .x-tl-kind { justify-self: start; padding: 0 7px; border: 1px solid var(--line); border-radius: 4px; font-size: 12px; white-space: nowrap; color: var(--ink-2); background: var(--surface); }
.inv .x-tl-change .x-tl-kind { border-style: dashed; color: var(--accent-2); border-color: var(--accent-2); }
.inv .x-tl-body { min-width: 0; }
.inv .x-tl-body b { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.inv .x-tl-body small { display: block; font-size: 12px; color: var(--ink-3); overflow-wrap: anywhere; }
.inv .x-tl-body .x-tl-said { color: var(--ink-2); }

/* ---- Waterfall: figures across the funds run, and one fund's tiers ---- */
.inv .x-wfacts { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); margin: 12px 0 0; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.inv .x-wfacts .da-fact { padding: 9px 14px; }
.inv .x-chartbox { margin: 8px 0 10px; }
.inv .x-seg-bg { fill: var(--bg-alt); }
.inv .t-cap { fill: var(--accent-2); }
.inv .t-pref { fill: var(--green); }
.inv .t-cu { fill: var(--amber); }
.inv .t-split { fill: var(--gold); }
.inv .x-seg-gp { fill: var(--red); fill-opacity: 0.75; }
.inv .x-sw { display: inline-block; width: 10px; height: 10px; margin-right: 6px; border-radius: 2px; vertical-align: -1px; }
.inv .x-sw.t-cap { background: var(--accent-2); }
.inv .x-sw.t-pref { background: var(--green); }
.inv .x-sw.t-cu { background: var(--amber); }
.inv .x-sw.t-split { background: var(--gold); }
.inv .x-sw.x-seg-gp { background: var(--red); opacity: 0.75; }

@media (max-width: 1100px) {
  .inv .x-decide { grid-template-columns: minmax(0, 1fr); }
  .inv .x-two { grid-template-columns: minmax(0, 1fr); }
  .inv .x-kyc { grid-template-columns: minmax(0, 1fr); }
  .inv .x-kyctree { position: static; max-height: none; }
}
`;
