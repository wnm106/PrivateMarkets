/**
 * The same document written as ordinary HTML and CSS, so Chromium does the line
 * breaking and pagination itself. This is the "lay out in headless Chromium"
 * alternative the design plan names.
 */
import type { DocSpec, DocBlock } from './layout.ts';
import { S, ACCENT, BAND, RULE, MUTED, INK } from './layout.ts';
import type { TextStyle } from './model.ts';
import { FONT_FAMILY } from './text.ts';
import { escapeHtml as esc } from './writers.ts';

const css = (st: TextStyle) =>
  `font-weight:${st.font === 'bold' ? 700 : 400};font-size:${st.size}pt;line-height:${st.lineHeight}pt;color:#${st.color};text-align:${st.align}`;

function block(b: DocBlock): string {
  if (b.kind === 'heading') return `<h2 style="${css(b.style ?? S.h2)};margin:0 0 6pt;break-after:avoid">${esc(b.text)}</h2>`;
  if (b.kind === 'paragraph') return `<p style="${css(b.style ?? S.body)};margin:0 0 ${b.after ?? 8}pt;orphans:2;widows:2">${esc(b.text)}</p>`;
  if (b.kind === 'kpis')
    return `<div style="display:flex;gap:8pt;margin:0 0 12pt;break-inside:avoid">${b.items
      .map((i) => `<div style="flex:1;height:44pt;background:#${BAND};padding:6pt 8pt 0;box-sizing:border-box"><div style="${css(S.kpiLabel)}">${esc(i.label)}</div><div style="${css(S.kpiValue)};margin-top:3pt">${esc(i.value)}</div></div>`)
      .join('')}</div>`;
  const cols = b.columns.map((c) => `<col style="width:${c.width}pt">`).join('');
  const head = b.columns.map((c) => `<th style="${css({ ...S.head, align: c.align })};background:#${ACCENT};padding:3pt 4pt">${esc(c.header)}</th>`).join('');
  const rows = b.rows
    .map((r) => {
      const st = r.kind === 'data' ? S.cell : S.cellBold;
      const tr =
        r.kind === 'group'
          ? `background:#${BAND};break-after:avoid`
          : r.kind === 'data'
            ? `border-bottom:0.5pt solid #${RULE}`
            : `border-top:0.75pt solid #${r.kind === 'total' ? INK : RULE}`;
      return `<tr style="${tr}">${r.cells.map((c, i) => `<td style="${css({ ...st, align: b.columns[i].align })};padding:3pt 4pt;vertical-align:top">${esc(c)}</td>`).join('')}</tr>`;
    })
    .join('');
  return `<h2 style="${css(S.h2)};margin:0 0 4pt;break-after:avoid">${esc(b.caption)}</h2><table style="table-layout:fixed;border-collapse:collapse;margin:0 0 14pt"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

export function flowHtml(spec: DocSpec): string {
  const small = `font-family:'${FONT_FAMILY}';font-size:8pt;color:#${MUTED}`;
  const m = spec.margin;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page {
  size: ${spec.width}pt ${spec.height}pt;
  margin: ${m.top}pt ${m.right}pt ${m.bottom}pt ${m.left}pt;
  @top-left { content: "${spec.title}"; ${small}; font-weight:700; color:#${ACCENT}; vertical-align: bottom; padding-bottom: 20pt }
  @top-right { content: "${spec.subject}"; ${small}; vertical-align: bottom; padding-bottom: 20pt }
  @bottom-left { content: "${spec.footer}"; ${small}; vertical-align: top; padding-top: 14pt }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); ${small}; vertical-align: top; padding-top: 14pt }
}
html,body { margin:0; padding:0; font-family:'${FONT_FAMILY}'; font-kerning:none; font-variant-ligatures:none; font-feature-settings:"kern" 0,"liga" 0,"calt" 0; -webkit-print-color-adjust:exact; print-color-adjust:exact }
</style></head><body>${spec.blocks.map(block).join('')}</body></html>`;
}
