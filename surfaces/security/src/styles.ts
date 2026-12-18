/**
 * What the security surfaces add to the house kit, scoped to the surface root (.security). The
 * page is drawn with the Accounting pages' classes (acct-section, acct-tiles, acct-table,
 * acct-issues, acct-presets, acct-line), so a security reads like Accounting and Performance.
 * One stylesheet for every tab and every asset class: each class here is defined once.
 *
 * Sizing rules this file holds to: no text below 12px; names wrap, never cut off; a tall table
 * scrolls inside its frame with its header in view; the page itself never scrolls sideways.
 */
export const SECURITY_CSS = `
/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.security .x-bound, .security .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.security .x-bound:hover, .security .x-derived:hover { border-bottom-color: var(--ink-3); }
.security .x-nil { color: var(--ink-4, #94a3b8); }
.security .x-mut { color: var(--ink-2); }
.security .x-up { color: #1b6f46; }
.security .x-dn { color: #b3261e; }

/* ---- header, ribbon and tabs: the tabs sit at the top, under the title and the ribbon ---- */
.security .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.security .x-headacts { display: inline-flex; align-items: center; gap: 8px; }
.security .x-kind { margin-left: 6px; vertical-align: 2px; }
.security .x-ribbon { margin-top: 10px; border-radius: 8px; }
.security .x-ribbon .da-fact { flex: 1 1 120px; min-width: 120px; padding: 9px 12px; }
.security .x-ribbon .da-fact > span, .security .x-ribbon .da-fact > small { font-size: 12px; }
.security .x-ribbon .da-fact strong { font-size: 17px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.security .da-tabs.x-tabs { margin: 12px 0 0; }
.security .da-tabs.x-tabs button { display: flex; align-items: center; gap: 6px; flex: none; white-space: nowrap; }
.security .x-panel { display: flex; flex-direction: column; gap: 14px; margin-top: 14px; }
.security .x-note { margin: 0; font-size: 12px; color: var(--ink-2); line-height: 1.45; }

/* ---- loading and errors ---- */
.security .x-spin { display: inline-block; flex: none; width: 14px; height: 14px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: x-spin .8s linear infinite; vertical-align: -2px; }
.security .x-loading { display: flex; align-items: center; justify-content: center; gap: 10px; }
@keyframes x-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .security .x-spin { animation: none; } }
.security .x-empty { padding: 28px 16px; text-align: center; color: var(--ink-2); font-size: 13px; }
.security .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- flags ---- */
.security .x-flag { display: inline-block; min-width: 46px; margin-right: 6px; font-size: 12px; font-weight: 700; }
.security .x-flag.is-HIGH { color: #b3261e; }
.security .x-flag.is-WARN { color: #8a5a00; }
.security .x-flag.is-INFO { color: var(--ink-2); }

/* ---- tables ---- */
.security .acct-tablewrap { background: var(--surface); }
.security .acct-table tfoot td { background: var(--bg-alt); font-weight: 700; }
.security .x-table td:first-child { min-width: 200px; }
.security .x-table tr.x-muted td { color: var(--ink-2); }
.security .x-table tr.x-flagged td, .security .acct-tablewrap .x-table tr.x-flagged td:first-child { background: #fff8e6; }
.security .x-table tr.x-this td, .security .acct-tablewrap .x-table tr.x-this td:first-child { background: color-mix(in srgb, var(--accent) 8%, var(--surface)); font-weight: 600; }
.security .x-namebox { display: flex; flex-direction: column; min-width: 0; }
.security .x-namebox small { color: var(--ink-2); font-size: 12px; font-weight: 400; }
.security .x-rec { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.security .x-rec:hover { text-decoration: underline; }
.security .x-tag { display: inline-block; margin-left: 6px; }

/* ---- bars: a share of a whole ---- */
.security .x-track { display: block; height: 10px; border-radius: 3px; background: var(--bg-alt); overflow: hidden; }
.security .x-fill { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
.security .x-fill.is-warn { background: #c58a00; }
.security .x-barrow { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(80px, 1.6fr) 96px 64px; align-items: center; gap: 12px; padding: 4px 0; font-size: 13px; }
.security .x-barrow > span:first-child { overflow-wrap: anywhere; }
.security .x-barval { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

/* ---- the roll-forward: one step a row ---- */
.security .x-steps { display: grid; grid-template-columns: minmax(170px, 1.1fr) minmax(0, 2fr) max-content; gap: 5px 12px; align-items: center; font-size: 13px; }
.security .x-steps .x-step-track { position: relative; height: 14px; background: var(--bg-alt); border-radius: 3px; overflow: hidden; }
.security .x-steps .x-step-track i { position: absolute; top: 0; bottom: 0; border-radius: 3px; }
.security .x-steps .x-step-track i.is-up { background: #3c8c62; }
.security .x-steps .x-step-track i.is-down { background: #b4413b; }
.security .x-steps .x-step-track i.is-total { background: var(--accent); }
.security .x-steps .x-step-label { overflow-wrap: anywhere; }
.security .x-steps .x-step-label.is-total { font-weight: 700; }
.security .x-steps .x-step-amt { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

/* ---- Terms: the template's sections beside one section's values ---- */
.security .x-terms { display: grid; grid-template-columns: minmax(220px, 260px) minmax(0, 1fr); gap: 14px; align-items: start; }
.security .x-sections { display: flex; flex-direction: column; gap: 2px; padding: 8px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); }
.security .x-sections input { font: inherit; font-size: 13px; padding: 5px 8px; margin-bottom: 6px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: inherit; }
.security .x-sections button { display: flex; justify-content: space-between; gap: 8px; padding: 6px 8px; border: 0; border-radius: 6px; background: none; font: inherit; font-size: 13px; text-align: left; color: inherit; cursor: pointer; }
.security .x-sections button:hover { background: var(--bg-alt); }
.security .x-sections button.is-on { background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--accent); font-weight: 600; }
.security .x-sections button > span:last-child { color: var(--ink-2); font-weight: 400; font-variant-numeric: tabular-nums; }
.security .x-attrs { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 0 24px; }
.security .x-attrs .acct-line-value { max-width: 60%; }
@media (max-width: 1100px) { .security .x-terms { grid-template-columns: minmax(0, 1fr); } }

/* ---- Valuation: the model's inputs, the run bar and what the run assumed ---- */
.security .x-fields { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: flex-end; }
.security .x-field { display: inline-flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-2); border-bottom: 0; }
.security .x-field-wide { flex: 1 1 100%; }
.security .x-field-wide .acct-presets { align-self: flex-start; }
.security .x-field input { width: calc(var(--x-w, 64px) + 18px); font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: var(--ink-1, inherit); font-variant-numeric: tabular-nums; }
.security .x-field input:disabled { background: var(--bg-alt); color: var(--ink-3); }
.security .x-runbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
.security .x-save { margin-top: 10px; padding: 8px 12px; border: 1px solid var(--line-strong); border-left: 3px solid var(--accent); border-radius: 6px; background: color-mix(in srgb, var(--accent) 5%, var(--surface)); font-size: 12px; line-height: 1.5; color: var(--ink-2); }
.security .x-save p { margin: 0; max-width: 110ch; }
.security .x-save-actions { display: flex; gap: 8px; margin-top: 8px; }
.security .x-save-ok { border-left-color: #15803d; }
.security .x-save-bad { border-left-color: #b91c1c; color: #991b1b; }
.security .x-assume { margin: 10px 0 0; padding-left: 18px; font-size: 12px; color: var(--ink-2); line-height: 1.5; }
.security .x-strong { font-weight: 700; }

/* ---- ABS: the capital stack, the order of payments, where an assumption comes from ---- */
.security .x-stack { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }
.security .x-stack-row { display: grid; grid-template-columns: minmax(180px, 1.2fr) minmax(120px, 2fr) 72px; align-items: center; gap: 12px; padding: 2px 6px; border-radius: 6px; font-size: 13px; }
.security .x-stack-row.is-this { background: color-mix(in srgb, var(--accent) 8%, var(--surface)); font-weight: 600; }
.security .x-stack-name { overflow-wrap: anywhere; }
.security .x-order { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6; }
.security .x-from { font-size: 12px; color: var(--ink-2); }
.security .x-span { position: relative; display: block; height: 10px; border-radius: 3px; background: var(--bg-alt); }
.security .x-span > span { position: absolute; top: 0; bottom: 0; border-radius: 3px; }
.security .x-ours { color: var(--accent); font-weight: 600; }

/* ---- charts ---- */
.security .x-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 6px; font-size: 12px; color: var(--ink-2); }
.security .x-legend span { display: inline-flex; align-items: center; gap: 6px; }
.security .x-key { display: inline-block; width: 12px; height: 10px; border-radius: 2px; }
.security .x-key.is-line { height: 3px; }
.security .x-c1 { fill: var(--accent); stroke: var(--accent); background: var(--accent); }
.security .x-c2 { fill: #d9822b; stroke: #d9822b; background: #d9822b; }
.security .x-c3 { fill: #3c8c62; stroke: #3c8c62; background: #3c8c62; }
.security .x-c4 { fill: #b4413b; stroke: #b4413b; background: #b4413b; }
.security .x-c5 { fill: #8b9bb0; stroke: #8b9bb0; background: #8b9bb0; }
.security .x-c6 { fill: #7c4dbd; stroke: #7c4dbd; background: #7c4dbd; }
.security .x-c7 { fill: #2b8a9e; stroke: #2b8a9e; background: #2b8a9e; }
.security path.x-line { fill: none; stroke-width: 2.25; }
.security .x-area { stroke: none; opacity: .14; }
.security rect.x-bar { stroke: none; }
.security .x-zero { stroke: var(--ink-2); stroke-width: 1; }
`;
