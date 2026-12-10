/**
 * What the fund home adds to the house kit, scoped to the surface root (.fhome). One stylesheet for
 * every tab: each class is defined once and means one thing. The house classes (da-*, btn, page-*)
 * come from the host.
 *
 * Sizing rules this file holds to: no text below 12px; names wrap, never cut off; a tall table
 * scrolls inside its frame with its header in view; the page itself never scrolls sideways.
 */
export const HOME_CSS = `
.fhome .da-fact > span, .fhome .da-fact > small { font-size: 12px; }

/* ---- values: right-click for sources, or for how a figure is worked out ---- */
.fhome .x-bound, .fhome .x-derived { cursor: context-menu; border-bottom: 1px dotted transparent; }
.fhome .x-bound:hover, .fhome .x-derived:hover { border-bottom-color: var(--ink-3); }
.fhome .x-nil { color: var(--ink-4); }
.fhome .x-quiet { margin: 0; font-size: 13px; color: var(--ink-3); }
.fhome .x-sub { font-size: 12px; color: var(--ink-3); margin-top: 2px; overflow-wrap: anywhere; }

/* ---- header ---- */
.fhome .x-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.fhome .x-note { margin: 6px 0 0; font-size: 12px; color: var(--ink-3); line-height: 1.4; }
.fhome .x-empty { padding: 28px 16px; text-align: center; color: var(--ink-3); font-size: 13px; }
.fhome .x-error { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0c2bd; border-radius: 8px; background: #fdf2f1; color: #8a1f17; font-size: 13px; }

/* ---- the tree beside the panel ---- */
.fhome .x-layout { display: grid; grid-template-columns: minmax(240px, 300px) minmax(0, 1fr); gap: 16px; align-items: start; margin-top: 12px; }
.fhome .x-tree { position: sticky; top: 12px; max-height: calc(100vh - 160px); overflow-y: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 6px 0; }
.fhome .x-tree ul { list-style: none; margin: 0; padding: 0; }
.fhome .x-node { display: flex; width: 100%; justify-content: space-between; align-items: baseline; gap: 8px; border: 0; background: none; text-align: left; padding: 6px 10px 6px 8px; font: inherit; font-size: 13px; color: var(--ink); cursor: pointer; border-left: 3px solid transparent; }
.fhome .x-node:hover { background: var(--bg-alt); }
.fhome .x-node.on { background: var(--bg-alt); border-left-color: var(--accent-2, #0b5d73); font-weight: 600; }
.fhome .x-node.x-fund, .fhome .x-node.x-strategy { font-weight: 600; }
.fhome .x-nodename { min-width: 0; overflow-wrap: anywhere; }
.fhome .x-nodefig { flex: none; font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; font-weight: 400; white-space: nowrap; }
.fhome .x-nodefig small { font-size: 12px; }

/* ---- crumbs inside the panel: where the selection sits ---- */
.fhome .x-path { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 6px; font-size: 13px; color: var(--ink-3); }
.fhome .x-path button { border: 0; background: none; padding: 0; font: inherit; color: var(--accent-2, #0b5d73); cursor: pointer; }
.fhome .x-path .cur { color: var(--ink); font-weight: 600; }
.fhome .x-paneltitle { margin: 4px 0 0; font-size: 18px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }

/* ---- ribbon, tabs ---- */
.fhome .x-ribbon { margin-top: 10px; border-radius: 8px; }
.fhome .x-ribbon .da-fact { flex: 1 1 112px; min-width: 112px; padding: 9px 12px; }
.fhome .x-ribbon .da-fact strong { font-size: 17px; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.fhome .x-own { margin-top: 0; }
.fhome .da-tabs.x-tabs { margin: 12px 0 0; }
.fhome .da-tabs.x-tabs button { flex: none; white-space: nowrap; }

/* ---- sections: a tinted heading band with an accent edge ---- */
.fhome .x-section { margin-top: 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.fhome .x-sechead { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 9px 14px 9px 11px; background: var(--bg-alt); border-bottom: 1px solid var(--line-strong, var(--line)); border-left: 3px solid var(--accent-2, #0b5d73); }
.fhome .x-sechead h3 { margin: 0; font-size: 14px; font-weight: 700; color: var(--ink); }
.fhome .x-secnote { margin: 10px 14px 0; font-size: 13px; color: var(--ink-3); line-height: 1.45; }
.fhome .x-section > .x-body { padding: 10px 14px 14px; }

/* ---- strategy cards ---- */
.fhome .x-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.fhome .x-card { border: 1px solid var(--line); border-left: 3px solid var(--accent-2, #0b5d73); border-radius: 8px; padding: 10px 12px; cursor: pointer; background: var(--surface); }
.fhome .x-card:hover, .fhome .x-card:focus { background: var(--bg-alt); outline: none; }
.fhome .x-cardhead { font-weight: 600; font-size: 14px; overflow-wrap: anywhere; }
.fhome .x-cardbig { margin-top: 4px; font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
.fhome .x-cardbig small { font-size: 12px; font-weight: 400; color: var(--ink-3); }
.fhome .x-cardfigs { margin: 8px 0 0; display: grid; gap: 3px; font-size: 13px; }
.fhome .x-cardfigs > div { display: flex; justify-content: space-between; gap: 8px; }
.fhome .x-cardfigs dt { color: var(--ink-2); }
.fhome .x-cardfigs dd { margin: 0; font-variant-numeric: tabular-nums; }

/* ---- tables ---- */
.fhome .x-scroll { max-height: 760px; overflow: auto; }
.fhome .x-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.fhome .x-table th { position: sticky; top: 0; background: var(--surface); text-align: left; font-weight: 600; font-size: 12px; color: var(--ink-2); padding: 6px 8px; border-bottom: 1px solid var(--line-strong, var(--line)); }
.fhome .x-table td { padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.fhome .x-table .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.fhome .x-click { cursor: pointer; }
.fhome .x-click:hover td { background: var(--bg-alt); }
.fhome .x-link { border: 0; background: none; padding: 0; font: inherit; color: var(--accent-2, #0b5d73); cursor: pointer; text-align: left; overflow-wrap: anywhere; }

/* ---- facts in a card ---- */
.fhome .x-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px 16px; margin: 0; font-size: 13px; }
.fhome .x-facts > div { display: flex; justify-content: space-between; gap: 10px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.fhome .x-facts dt { color: var(--ink-2); }
.fhome .x-facts dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

@media (max-width: 1100px) { .fhome .x-layout { grid-template-columns: minmax(0, 1fr); } .fhome .x-tree { position: static; max-height: 320px; } }
`;
