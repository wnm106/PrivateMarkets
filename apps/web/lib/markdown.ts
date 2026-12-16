import katex from 'katex';
import { domainHref } from './domain-routes';
import { isSourceColumn, nestTable, parseChatAnswer, statusFor, tableLayout, toneFor, isTonedCell, type ChatAction, type ChatAnswer, type ChatStatus, type ChatChart, type ChatQuestion, type ChatTable } from '@tapestrai/mcp-server/src/lib/chat-answer';

/** Returns the structured question embedded in a model message, if any. */
export function parseChatMessageQuestion(text: string): ChatQuestion | null {
  const answer = parseChatAnswer(text);
  return answer?.question ?? null;
}

/** Every question card a model message asks, in order. */
/** The next questions an answer suggests, shown as chips under the latest answer. */
export function parseChatMessageFollowUps(text: string): string[] {
  return parseChatAnswer(text)?.followUps ?? [];
}

export function parseChatMessageQuestions(text: string): ChatQuestion[] {
  return parseChatAnswer(text)?.questions ?? [];
}

export type { ChatQuestion };

/**
 * Simple markdown to HTML converter for chat messages
 * Handles: headers, bold, italic, bullet points, code blocks, links, and tables.
 * An ```answer block becomes KPI cards, bars, and a table or one card per row.
 */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function shown(value: unknown): unknown {
  return isTonedCell(value) ? value.text : value;
}

/** Escapes text, keeping the markdown links in it as links. */
function textWithLinks(value: string): string {
  return esc(value)
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_match, label: string, href: string) => linkHtml(label, href))
    // A model writes **Decided:** in a lead too; show it bold rather than as asterisks.
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
}

/** A cell's text, linked when the model gave it an href or wrote a markdown link. */
function cellBody(value: unknown, raw: unknown): string {
  const text = String(raw);
  if (isTonedCell(value) && value.href) return linkHtml(esc(text), esc(value.href));
  return textWithLinks(text);
}

/** Written out whole so the stylesheet keeps each class. */
const PILL_CLASS: Record<ChatStatus, string> = {
  ok: 'chat-pill is-ok',
  warn: 'chat-pill is-warn',
  stop: 'chat-pill is-stop',
  info: 'chat-pill is-info',
};

function cellHtml(value: unknown, header: string): string {
  const tone = toneFor(header, value);
  const raw = shown(value);
  let body = '';
  if (raw != null && raw !== '') {
    if (typeof raw !== 'number') body = cellBody(value, raw);
    else {
      const name = header.toLowerCase();
      if (/share|weight|percent|pct/.test(name)) body = `${(Math.abs(raw) <= 1 ? raw * 100 : raw).toFixed(1)}%`;
      else if (/exposure|value|amount|nav|market|commitment|contribution|distribution|asset|liabilit/.test(name)) body = money(raw);
      else body = raw.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
  }
  const status = body && typeof raw !== 'number' ? statusFor(header, value) : null;
  if (status) body = `<span class="${PILL_CLASS[status]}">${body}</span>`;
  const cls = [typeof raw === 'number' ? 'num' : '', tone && !status ? `tone-${tone}` : '', status ? 'has-pill' : '', isLong(raw) ? 'is-long' : ''].filter(Boolean).join(' ');
  return `<td${cls ? ` class="${cls}"` : ''}>${body}</td>`;
}

/** A cell longer than this wraps; a shorter one stays on one line. */
const LONG_CELL = 40;

/** The length a cell reads at: a markdown link counts as its label. */
function readLength(raw: unknown): number {
  return typeof raw === 'string' ? raw.replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1').length : 0;
}

function isLong(raw: unknown): boolean {
  return readLength(raw) > LONG_CELL;
}

/** A cell as a card shows it: formatted like the table's cell, without the cell around it. */
function cardValue(value: unknown, header: string): string {
  return cellHtml(value, header).replace(/^<td[^>]*>/, '').replace(/<\/td>$/, '');
}

/**
 * One card per row, for a few items that each carry sentences. The first column
 * is the title, short values sit in a line under it, each long column is a
 * labelled paragraph, and a source column is the link under the paragraph before it.
 */
function cardsHtml(table: ChatTable): string {
  const columns = table.columns.map((name, index) => ({
    name,
    index,
    source: index > 0 && isSourceColumn(name),
    long: table.rows.some((row) => isLong(shown(row[index]))),
  }));
  const cards = table.rows.map((row) => {
    const filled = (index: number) => { const raw = shown(row[index]); return raw != null && raw !== ''; };
    const heading = filled(0) ? `<h4 class="chat-card-title">${cardValue(row[0], table.columns[0])}</h4>` : '';
    const facts: string[] = [];
    const fields: string[] = [];
    let open = false;
    for (const column of columns.slice(1)) {
      if (!filled(column.index)) continue;
      const body = cardValue(row[column.index], column.name);
      if (column.source) {
        const linked = /<a /.test(body);
        const line = `<div class="chat-card-source"><span class="chat-card-source-label">${esc(column.name)}</span>${body}${linked ? '' : '<span class="chat-card-unlinked">no link</span>'}</div>`;
        if (open) fields[fields.length - 1] = fields[fields.length - 1].replace(/<\/div>$/, `${line}</div>`);
        else fields.push(`<div class="chat-card-field">${line}</div>`);
        open = false;
      } else if (column.long) {
        fields.push(`<div class="chat-card-field"><div class="chat-card-label">${esc(column.name)}</div><p>${body}</p></div>`);
        open = true;
      } else {
        facts.push(`<div class="chat-card-fact"><dt>${esc(column.name)}</dt><dd>${body}</dd></div>`);
      }
    }
    const factRow = facts.length ? `<dl class="chat-card-facts">${facts.join('')}</dl>` : '';
    return `<article class="chat-card">${heading}${factRow}${fields.join('')}</article>`;
  }).join('');
  const title = table.title ? `<div class="chat-answer-kicker">${esc(table.title)}</div>` : '';
  return `${title}<div class="chat-cards">${cards}</div>`;
}

function groupedHtml(table: ChatTable): string | null {
  const nested = nestTable(table);
  if (!nested) return null;
  const detail = table.columns
    .map((name, index) => ({ name, index }))
    .filter((column) => column.index !== nested.groupIndex);
  const sections = nested.groups.map((group) => {
    const total = group.total == null ? '' : `<span>${esc(money(group.total))}</span>`;
    const head = detail.map((column) => `<th>${esc(column.name)}</th>`).join('');
    const body = group.rows.map((row) => `<tr>${detail.map((column) => {
      const share = /share|weight|percent|pct/i.test(column.name) && group.total && typeof shown(row[nested.valueIndex]) === 'number'
        ? `${(((shown(row[nested.valueIndex]) as number) / group.total) * 100).toFixed(1)}%`
        : null;
      if (share != null) {
        const tone = toneFor(column.name, row[column.index]);
        return `<td class="num${tone ? ` tone-${tone}` : ''}">${share}</td>`;
      }
      return cellHtml(row[column.index], column.name);
    }).join('')}</tr>`).join('');
    return `<section class="chat-group"><div class="chat-group-head"><span>${textWithLinks(group.label)}</span>${total}</div><table class="chat-answer-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></section>`;
  }).join('');
  const title = table.title ? `<div class="chat-answer-kicker">${esc(table.title)}</div>` : '';
  return `${title}<div class="chat-groups">${sections}</div>`;
}

function tableHtml(table: ChatTable): string {
  const grouped = groupedHtml(table);
  if (grouped) return grouped;
  if (tableLayout(table) === 'cards') return cardsHtml(table);
  const head = table.columns.map((column) => `<th>${esc(column)}</th>`).join('');
  const body = table.rows.map((row) => `<tr>${table.columns.map((column, index) => cellHtml(row[index], column)).join('')}</tr>`).join('');
  const title = table.title ? `<div class="chat-answer-kicker">${esc(table.title)}</div>` : '';
  return `${title}<div class="md-table-scroll"><table class="chat-answer-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function questionHtml(q: { prompt: string; choices?: string[] }): string {
  if (q.choices && q.choices.length >= 2) {
    const chips = q.choices.map((choice) =>
      `<button type="button" class="chat-choice-chip" data-answer-choice="${esc(choice)}">${esc(choice)}</button>`
    ).join('');
    return `<div class="chat-question"><p class="chat-question-prompt">${esc(q.prompt)}</p><div class="chat-choice-chips" role="group" aria-label="${esc(q.prompt)}">${chips}</div></div>`;
  }
  // Free-text question: show prompt as a callout, user types the answer.
  return `<div class="chat-question chat-question-open"><p class="chat-question-prompt">${esc(q.prompt)}</p></div>`;
}

/** The buttons under an answer: a link that opens a page, or a request to show a row on the page. */
function actionsHtml(actions: ChatAction[]): string {
  if (!actions.length) return '';
  const buttons = actions.map((action) => {
    const target = action.href ? linkTarget(action.href) : null;
    if (target?.internal) return `<a class="chat-action" href="${esc(target.href)}" data-internal="1">${esc(action.label)}</a>`;
    if (action.show) return `<button type="button" class="chat-action" data-show-row="${esc(action.show)}">${esc(action.label)}</button>`;
    return '';
  }).join('');
  return buttons ? `<div class="chat-actions">${buttons}</div>` : '';
}

function answerHtml(answer: ChatAnswer): string {
  const lead = answer.lead ? `<p class="chat-answer-lead">${textWithLinks(answer.lead)}</p>` : '';
  const kpis = answer.kpis.length
    ? `<div class="chat-kpis">${answer.kpis.map((kpi) => {
      const inner = `<div class="chat-kpi-label">${esc(kpi.label)}</div><div class="chat-kpi-value">${esc(kpi.value)}</div>${kpi.detail ? `<div class="chat-kpi-detail">${esc(kpi.detail)}</div>` : ''}`;
      const target = kpi.href ? linkTarget(kpi.href) : null;
      return target?.internal
        ? `<a class="chat-kpi chat-kpi-link" href="${esc(target.href)}" data-internal="1">${inner}</a>`
        : `<div class="chat-kpi">${inner}</div>`;
    }).join('')}</div>`
    : '';
  const meters = answer.meters.map((group) => {
    const max = Math.max(...group.items.map((item) => Math.abs(item.value)), 1);
    const rows = group.items.map((item) => {
      const width = Math.min(100, (Math.abs(item.value) / max) * 100);
      const shown = group.format === 'percent'
        ? `${(Math.abs(item.value) <= 1 ? item.value * 100 : item.value).toFixed(1)}%`
        : group.format === 'number'
          ? item.value.toLocaleString(undefined, { maximumFractionDigits: 1 })
          : money(item.value);
      const marker = item.marker == null ? '' : `<div class="chat-meter-marker" style="left:${Math.min(100, (Math.abs(item.marker) / max) * 100)}%"></div>`;
      return `<div class="chat-meter"><div class="chat-meter-top"><span>${esc(item.label)}</span><span>${esc(shown)}${item.detail ? ` · ${esc(item.detail)}` : ''}</span></div><div class="chat-meter-track"><div class="chat-meter-fill" style="width:${width}%"></div>${marker}</div></div>`;
    }).join('');
    const title = group.title ? `<div class="chat-answer-kicker">${esc(group.title)}</div>` : '';
    return `<div class="chat-meters">${title}${rows}</div>`;
  }).join('');
  const tables = answer.tables.map(tableHtml).join('');
  const chart = answer.chart ? chartHtml(answer.chart) : '';
  // Question is intentionally excluded here — ChatPanel renders it outside the bubble.
  return `<div class="chat-answer">${lead}${kpis}${meters}${chart}${tables}${actionsHtml(answer.actions ?? [])}</div>`;
}

const CHART_COLORS = ['#0e7490', '#00334e', '#b45309', '#047857'];

function chartHtml(chart: ChatChart): string {
  const labels = chart.labels;
  const series = chart.series.filter((item) => item.values.length);
  if (!labels.length || !series.length) return '';
  const w = 520;
  const h = 210;
  const pad = { l: 44, r: 12, t: 12, b: 36 };
  const flat = series.flatMap((item) => item.values);
  const min = Math.min(0, ...flat);
  const max = Math.max(...flat);
  const span = max - min || 1;
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const yOf = (value: number) => pad.t + (1 - (value - min) / span) * plotH;
  const xOf = (index: number) => pad.l + (labels.length <= 1 ? plotW / 2 : (index * plotW) / (labels.length - 1));
  const ticks = [max, min + span / 2, min].map((value) => {
    const y = yOf(value);
    const label = Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 0 }) : value.toLocaleString(undefined, { maximumFractionDigits: 1 });
    return `<line x1="${pad.l}" y1="${y}" x2="${w - pad.r}" y2="${y}" stroke="#e2e8f0"/><text x="${pad.l - 6}" y="${y + 3}" text-anchor="end" font-size="10" fill="#64748b">${esc(label)}</text>`;
  }).join('');
  const axisLabels = labels.map((label, index) => {
    const x = chart.chartType === 'bar'
      ? pad.l + (index + 0.5) * (plotW / labels.length)
      : xOf(index);
    return `<text x="${x}" y="${h - 14}" text-anchor="middle" font-size="10" fill="#475569">${esc(label)}</text>`;
  }).join('');
  let marks = '';
  if (chart.chartType === 'bar') {
    const groupW = plotW / labels.length;
    const barW = Math.max(4, (groupW * 0.7) / series.length);
    marks = labels.map((_, index) => series.map((item, seriesIndex) => {
      const value = item.values[index] ?? 0;
      const x = pad.l + index * groupW + (groupW - barW * series.length) / 2 + seriesIndex * barW;
      const y = yOf(Math.max(value, 0));
      const base = yOf(0);
      const height = Math.max(1, Math.abs(base - yOf(value)));
      return `<rect x="${x}" y="${Math.min(y, base)}" width="${barW - 2}" height="${height}" fill="${CHART_COLORS[seriesIndex % CHART_COLORS.length]}" rx="1"/>`;
    }).join('')).join('');
  } else {
    marks = series.map((item, seriesIndex) => {
      const color = CHART_COLORS[seriesIndex % CHART_COLORS.length];
      const points = labels.map((_, index) => `${xOf(index)},${yOf(item.values[index] ?? 0)}`).join(' ');
      const dots = labels.map((_, index) => `<circle cx="${xOf(index)}" cy="${yOf(item.values[index] ?? 0)}" r="2.5" fill="${color}"/>`).join('');
      return `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2"/>${dots}`;
    }).join('');
  }
  const title = chart.title ? `<figcaption>${esc(chart.title)}</figcaption>` : '';
  const legend = series.length > 1
    ? `<div class="chat-chart-legend">${series.map((item, index) => `<span><i style="background:${CHART_COLORS[index % CHART_COLORS.length]}"></i>${esc(item.name)}</span>`).join('')}</div>`
    : '';
  return `<figure class="chat-chart">${title}<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(chart.title || 'Chart')}">${ticks}${marks}${axisLabels}</svg>${legend}</figure>`;
}

export function markdownToHtml(markdown: string): string {
  return renderMarkdown(markdown, true);
}

function renderMarkdown(markdown: string, allowAnswer: boolean): string {
  if (allowAnswer) {
    const answer = parseChatAnswer(markdown);
    if (answer && (answer.lead || answer.kpis.length || answer.meters.length || answer.tables.length || answer.chart || answer.question || answer.actions.length)) {
      const rest = answer.prose ? renderMarkdown(answer.prose, false) : '';
      return answerHtml(answer) + rest;
    }
  }

  // Code and formulas are set aside first, so no later rule (bold, italics,
  // line breaks) reaches inside them. Each is put back at the end.
  const slots: string[] = [];
  const slot = (content: string) => `@@MD${slots.push(content) - 1}@@`;

  let html = markdown;

  // Code blocks (```...```)
  html = html.replace(/```([\s\S]*?)```/g, (_match, code: string) =>
    slot(`<pre style="background: var(--bg); padding: 12px; border-radius: 6px; overflow-x: auto; margin: 8px 0;"><code>${esc(code.trim())}</code></pre>`));

  // Inline code (`...`)
  html = html.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    slot(`<code style="background: var(--bg); padding: 2px 6px; border-radius: 3px; font-family: var(--font-ibm-plex-mono), monospace; font-size: 12px;">${esc(code)}</code>`));

  // Formulas: $$...$$ and \[...\] stand on their own; \(...\) sits in a sentence.
  // A single $ is left alone, because in this app it is almost always money.
  html = html.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_match, a: string | undefined, b: string | undefined) =>
    slot(`<div class="md-math">${formula(a ?? b ?? '', true)}</div>`));
  html = html.replace(/\\\(([\s\S]+?)\\\)/g, (_match, tex: string) => slot(formula(tex, false)));

  // Escape HTML entities (but preserve markdown syntax)
  html = html
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Link targets are set aside too, so an underscore or asterisk in a path is not read as emphasis.
  const targets: string[] = [];
  html = html.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_match, text: string, href: string) => `[${text}](@@URL${targets.push(href) - 1}@@)`);

  // Headers (# to ######)
  html = html.replace(/^(#{1,6}) (.+)$/gm, (_match, marks: string, text: string) => {
    const level = marks.length;
    return `<h${level} style="${HEADING_STYLES[level - 1]}">${text.replace(/\s+#+\s*$/, '')}</h${level}>`;
  });

  // A rule: a line of three or more -, * or _
  html = html.replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '<hr class="md-rule"/>');

  // Block quotes: consecutive lines that start with >
  html = html.replace(/(?:^&gt; ?.*(?:\n|$))+/gm, (block) => {
    const ends = block.endsWith('\n') ? '\n' : '';
    const lines = block.replace(/\n$/, '').split('\n').map((line) => line.replace(/^&gt; ?/, ''));
    return `<blockquote class="md-quote">${lines.join('<br/>')}</blockquote>${ends}`;
  });

  // Bold (**text** or __text__)
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');

  // Italic (*text* or _text_). The underscore form must not fire inside a word,
  // otherwise identifiers like DEAL_STANDARD lose their underscore and render as
  // emphasis (and a stray underscore can then pair with a distant one across lines).
  html = html.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  html = html.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/gm, '$1<em>$2</em>');

  // Links [text](url). Only safe targets become links; see linkHtml.
  html = html.replace(/\[([^\]\n]+)\]\(@@URL(\d+)@@\)/g, (_match, text: string, index: string) => linkHtml(text, targets[Number(index)]));

  // Tables. A separator is `| --- |` or an alignment marker such as `|:---|`.
  html = html.replace(/^\|(.+)\|[ \t]*\r?\n?/gm, (match, content) => {
    const cells = content.split('|').map((cell: string) => cell.trim());
    const isSeparator = cells.length > 0 && cells.every((cell: string) => /^:?-+:?$/.test(cell));

    if (isSeparator) return '';

    const row = cells.map((cell: string) => `<td>${cell}</td>`).join('');
    return `<tr>${row}</tr>\n`;
  });

  // Wrap consecutive rows. The first row is the header. The table sits in a
  // scroller, used only when its columns cannot fit the bubble once long cells wrap.
  html = html.replace(/(<tr>.*<\/tr>\n?)+/g, (match) => {
    const withHeader = match.replace(/<tr>([\s\S]*?)<\/tr>/, (row) =>
      row.replace(/<td>/g, '<th>').replace(/<\/td>/g, '</th>')
    );
    return `<div class="md-table-scroll"><table>${withHeader.replace(/\s*\n\s*/g, '')}</table></div>`;
  });

  html = paintChangeColumns(html);
  // A cell that holds a sentence wraps; short cells and figures stay on one line.
  html = html.replace(/<td>([\s\S]*?)<\/td>/g, (cell, content: string) =>
    content.replace(/<[^>]+>/g, '').length > LONG_CELL ? `<td class="is-long">${content}</td>` : cell);

  // Unordered lists (- or * at start of line)
  html = html.replace(/^[\-\*] (.+)$/gm, '<li style="margin-left: 20px; margin-bottom: 4px;">$1</li>');
  
  // Ordered lists (1. 2. 3. etc)
  html = html.replace(/^\d+\. (.+)$/gm, '<li style="margin-left: 20px; margin-bottom: 4px; list-style-type: decimal;">$1</li>');

  // Wrap consecutive list items in ul/ol
  html = html.replace(/(<li[^>]*>.*<\/li>\n?)+/g, (match) => {
    if (match.includes('list-style-type: decimal')) {
      return `<ol style="margin: 8px 0;">${match}</ol>`;
    }
    return `<ul style="margin: 8px 0; list-style-type: disc;">${match}</ul>`;
  });

  // Paragraphs (double newline)
  html = html.replace(/\n\n/g, '</p><p style="margin: 8px 0;">');
  
  // Single newlines to <br>
  html = html.replace(/\n/g, '<br/>');

  // A block (formula, code) on a line of its own needs no line break around it.
  html = html.replace(/(?:<br\/>)?(@@MD\d+@@)(?:<br\/>)?/g, (match, token: string) =>
    slots[Number(token.slice(4, -2))].startsWith('<div') || slots[Number(token.slice(4, -2))].startsWith('<pre') ? token : match);

  const startsWithText = !html.startsWith('<') && !/^@@MD\d+@@/.test(html);
  html = html.replace(/@@MD(\d+)@@/g, (_match, index: string) => slots[Number(index)]);

  // Wrap in paragraph if not already wrapped
  if (startsWithText) {
    html = `<p style="margin: 8px 0;">${html}</p>`;
  }

  return html;
}

const HEADING_STYLES = [
  'font-size: 18px; font-weight: 600; margin: 16px 0 12px 0; color: var(--ink);',
  'font-size: 16px; font-weight: 600; margin: 14px 0 10px 0; color: var(--ink);',
  'font-size: 15px; font-weight: 600; margin: 12px 0 8px 0; color: var(--ink);',
  'font-size: 14px; font-weight: 600; margin: 12px 0 6px 0; color: var(--ink);',
  'font-size: 13px; font-weight: 600; margin: 10px 0 6px 0; color: var(--ink-2);',
  'font-size: 12px; font-weight: 600; margin: 10px 0 6px 0; color: var(--ink-3); text-transform: uppercase; letter-spacing: 0.04em;',
];

/** A formula typeset by KaTeX. A formula KaTeX cannot read is shown as its source. */
function formula(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore' });
  } catch {
    return `<code>${esc(tex.trim())}</code>`;
  }
}

/**
 * Where a link may go. A path inside the app routes without leaving the page;
 * entity:DOMAIN_CODE/id names a record and resolves to its page; http(s) and
 * mailto open outside. Anything else (javascript:, data:, //host) is not a link.
 */
export function linkTarget(raw: string): { href: string; internal: boolean } | null {
  // raw arrives HTML-escaped; read it as written.
  const href = raw.replace(/&amp;/g, '&').trim();
  const entity = /^entity:([A-Za-z][A-Za-z0-9_]*)[/:](.+)$/.exec(href);
  if (entity) return { href: `${domainHref(entity[1].toUpperCase())}/${encodeURIComponent(entity[2])}`, internal: true };
  if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) return { href, internal: true };
  if (href.startsWith('#')) return { href, internal: true };
  if (/^(https?:\/\/|mailto:)/i.test(href)) return { href, internal: false };
  return null;
}

function linkHtml(text: string, raw: string | undefined): string {
  const target = raw == null ? null : linkTarget(raw);
  if (!target) return text;
  const href = esc(target.href);
  return target.internal
    ? `<a href="${href}" data-internal="1" class="md-link">${text}</a>`
    : `<a href="${href}" target="_blank" rel="noopener noreferrer" class="md-link">${text}</a>`;
}

/**
 * Click handler for rendered markdown: an in-app link routes with the app's
 * router instead of reloading the page. A modified click (new tab) is left alone.
 */
export function followInternalLink(event: { target: EventTarget | null; defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }, push: (href: string) => void): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element | null)?.closest?.('a[data-internal]');
  const href = anchor?.getAttribute('href');
  if (!href || href.startsWith('#')) return;
  event.preventDefault();
  push(href);
}

/** Colors Change columns in a markdown table the model wrote by hand. */
function paintChangeColumns(html: string): string {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (table, inner: string) => {
    const rows = inner.match(/<tr>[\s\S]*?<\/tr>/g);
    if (!rows || rows.length < 2) return table;
    const headers = [...rows[0].matchAll(/<th>([\s\S]*?)<\/th>/g)].map((match) => match[1].replace(/<[^>]+>/g, ''));
    if (!headers.some((header) => /change|variance|\bvar\b|delta|growth|trend|diff/i.test(header))) return table;
    const painted = rows.map((row, rowIndex) => {
      if (rowIndex === 0) return row;
      let column = 0;
      return row.replace(/<td>/g, () => {
        const header = headers[column] || '';
        column += 1;
        return /change|variance|\bvar\b|delta|growth|trend|diff/i.test(header) ? '<td class="tone-pending">' : '<td>';
      }).replace(/<td class="tone-pending">([\s\S]*?)<\/td>/g, (_cell, content: string) => {
        const text = content.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
        const negative = /^[−-]/.test(text) || /^\(.*\)$/.test(text);
        const positive = /^\+/.test(text);
        const amount = Number(text.replace(/[$,%\s,]/g, '').replace(/[()]/g, ''));
        const tone = negative || (Number.isFinite(amount) && text.startsWith('-'))
          ? 'down'
          : positive || (Number.isFinite(amount) && amount > 0)
            ? 'up'
            : Number.isFinite(amount) && amount === 0
              ? 'flat'
              : '';
        return `<td${tone ? ` class="tone-${tone}"` : ''}>${content}</td>`;
      });
    }).join('');
    return table.replace(inner, painted);
  });
}
