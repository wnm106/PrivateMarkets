/**
 * The tables on a page, found from how its text lines up.
 *
 * No table is recognised by its title or its wording. A table is a run of
 * lines whose figures line up in the same columns; its headings are the lines
 * just above it whose words sit over those columns; its title and context are
 * the short lines above that; its notes are the numbered lines just below it.
 * So an income statement, a covenant schedule, a budget comparison and a
 * working capital table are all read the same way, whatever they are called
 * and however many columns they have.
 *
 * Every figure keeps the box it was read from.
 *
 * Pure: it takes the page lines (page-lines.ts).
 */

import type { LineCell, PageLine, TextBox } from './page-lines';

export interface PageTableColumn {
  /** The heading over the column, the words of each heading line joined top to bottom. */
  label: string;
  box: TextBox | null;
}

export interface PageTableRow {
  /** The line's words, without its number or footnote marks. */
  label: string;
  /** The line's own number, such as "4" for "4. Consolidated Adjusted EBITDA". */
  lineNo: string | null;
  /** The heading line the row sits under inside the table. Blank at the top. */
  section: string;
  /** True for a heading line inside the table, which has no figures. */
  heading: boolean;
  /** One per column, as printed. Blank where the line has nothing in that column. */
  values: string[];
  boxes: Array<TextBox | null>;
  labelBox: TextBox | null;
  marks: string[];
}

export interface PageTableNote {
  mark: string;
  text: string;
  box: TextBox;
}

export interface PageTable {
  id: string;
  page: number;
  /** The nearest short line above the table, such as "Consolidated balance sheet". */
  title: string;
  /** The other lines above the table, nearest first, and the page's own title lines. */
  context: string[];
  /** The words that say how figures are scaled, such as "USD in thousands", when the page says. */
  scaleText: string | null;
  columns: PageTableColumn[];
  rows: PageTableRow[];
  notes: PageTableNote[];
  box: TextBox;
}

/* ------------------------------------------------------------ figures */

export type FigureUnit = 'amount' | 'percent' | 'multiple' | 'none';

export interface Figure {
  value: number | null;
  unit: FigureUnit;
}

const DASH = /^[—–-]+$/;
const NOT_A_FIGURE = /^(n\/?a|nm|n\.m\.|nil)$/i;

/** A printed figure: 1,234 (1,234) $1,234 12.6% 3.55x 3.55:1.00 – n/a. Null when the text is not one. */
export function readFigure(text: string): Figure | null {
  let value = text.replace(/\s+/g, '').replace(/−/g, '-').trim();
  if (!value) return null;
  if (DASH.test(value)) return { value: 0, unit: 'amount' };
  if (NOT_A_FIGURE.test(value)) return { value: null, unit: 'none' };
  let unit: FigureUnit = 'amount';
  // 3.55:1.00, 3.55:1, 2.81 to 1.00
  const ratio = value.match(/^\(?(\d+(?:\.\d+)?)\)?(?::|to)1(?:\.0+)?$/i);
  if (ratio) return { value: Number(ratio[1]), unit: 'multiple' };
  value = value.replace(/^(US)?[$€£]/i, '').replace(/^\(([$€£])/, '(');
  if (/x$/i.test(value)) {
    unit = 'multiple';
    value = value.slice(0, -1);
  } else if (/%$/.test(value)) {
    unit = 'percent';
    value = value.slice(0, -1);
  }
  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1).replace(/^[$€£]/, '');
  }
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  }
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(value) && !/^\.\d+$/.test(value)) return null;
  const amount = Number(value.replace(/,/g, ''));
  if (!Number.isFinite(amount)) return null;
  return { value: negative ? -amount : amount, unit };
}

const YEAR = /^(19|20)\d{2}[A-Z]?$/;

/** A cell that is a figure, and not a year or a date standing as a heading. */
function isFigureCell(cell: LineCell): boolean {
  const text = cell.text.trim();
  if (YEAR.test(text) || /\d\/\d/.test(text)) return false;
  return readFigure(text) != null;
}

const SCALE_TEXT = /(in thousands|in millions|in billions|\$\s?(000|thousands|millions|mm|m)\b|\(\s*\$?\s*000'?s?\s*\)|\b000'?s\b|(usd|eur|gbp|\$)\s*(in\s+)?(thousands|millions|billions)|,\s*\$\s*millions)/i;

/** The words on a line that say how figures are scaled. */
export function scaleTextOf(text: string): string | null {
  const match = text.match(SCALE_TEXT);
  return match ? match[0] : null;
}

/** What printed figures are multiplied by: 1000 for "in thousands". */
export function scaleOf(text: string | null | undefined): number {
  const lower = String(text || '').toLowerCase();
  if (!lower) return 1;
  if (/billion/.test(lower)) return 1_000_000_000;
  if (/million|\$\s?mm?\b/.test(lower)) return 1_000_000;
  if (/thousand|000/.test(lower)) return 1000;
  return 1;
}

/* ------------------------------------------------------------ lines */

/** A line's own number: "4.", "(4)", "(a)", "a)", "(iv)", or a lettered line, "A.". */
const LINE_NUMBER = /^(\(?[0-9]{1,2}[.)]|\([a-z]\)|[a-z]\)|\([ivx]{1,4}\)|[A-Z]\.(?=\s+[A-Z(]))\s+/i;
const NOTE_START = /^(\d{1,2}|[A-Z])\.\s+\S|^\(\d{1,2}\)\s+\S/;

/** A line's own number and its words: "4. Total" is ("4", "Total"). */
export function splitLineNumber(text: string): { lineNo: string | null; rest: string } {
  const match = text.match(LINE_NUMBER);
  if (!match) return { lineNo: null, rest: text.trim() };
  return { lineNo: match[1].replace(/[().]/g, ''), rest: text.slice(match[0].length).trim() };
}

interface Classified {
  line: PageLine;
  label: string;
  labelCells: LineCell[];
  figures: LineCell[];
}

function classify(line: PageLine): Classified {
  // Figures are the cells from the first figure on; the words before them are the label.
  const cells = line.cells;
  let first = -1;
  for (let index = 0; index < cells.length; index += 1) {
    if (isFigureCell(cells[index]) && cells.slice(index).every((cell) => isFigureCell(cell) || /^[$€£]$/.test(cell.text))) {
      first = index;
      break;
    }
  }
  const labelCells = first < 0 ? cells : cells.slice(0, first);
  const figures = first < 0 ? [] : cells.slice(first).filter((cell) => !/^[$€£]$/.test(cell.text));
  return { line, label: labelCells.map((cell) => cell.text).join(' ').trim(), labelCells, figures };
}

function isFigureLine(item: Classified): boolean {
  if (!item.figures.length) return false;
  if (item.label.length > 110) return false;
  return Boolean(item.label) || item.figures.length >= 2;
}

/* ------------------------------------------------------------ columns */

interface Anchor {
  right: number;
  center: number;
  left: number;
  count: number;
}

const RIGHT_TOLERANCE = 7;
const CENTER_TOLERANCE = 9;

function anchorFor(anchors: Anchor[], box: TextBox): Anchor | null {
  const right = box.x + box.w;
  const center = box.x + box.w / 2;
  let best: Anchor | null = null;
  let distance = Infinity;
  for (const anchor of anchors) {
    const byRight = Math.abs(anchor.right - right);
    const byCenter = Math.abs(anchor.center - center);
    const fits = byRight <= RIGHT_TOLERANCE || byCenter <= CENTER_TOLERANCE;
    const score = Math.min(byRight, byCenter);
    if (fits && score < distance) {
      best = anchor;
      distance = score;
    }
  }
  return best;
}

function addTo(anchors: Anchor[], box: TextBox): void {
  const found = anchorFor(anchors, box);
  if (found) {
    found.count += 1;
    found.left = Math.min(found.left, box.x);
    found.right = (found.right * (found.count - 1) + box.x + box.w) / found.count;
    found.center = (found.center * (found.count - 1) + box.x + box.w / 2) / found.count;
    return;
  }
  anchors.push({ right: box.x + box.w, center: box.x + box.w / 2, left: box.x, count: 1 });
}

/** Whether a line's figures sit in the columns already found. */
function fits(anchors: Anchor[], figures: LineCell[]): boolean {
  if (!anchors.length) return true;
  const placed = figures.filter((cell) => anchorFor(anchors, cell.box)).length;
  return placed >= Math.max(1, Math.ceil(figures.length / 2));
}

/* ------------------------------------------------------------ tables */

interface Block {
  items: Classified[];
  anchors: Anchor[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function boxOf(boxes: TextBox[]): TextBox {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(...boxes.map((box) => box.y + box.h));
  return { page: boxes[0].page, x: round2(x), y: round2(y), w: round2(right - x), h: round2(bottom - y) };
}

function gapBetween(upper: PageLine, lower: PageLine): number {
  return lower.box.y - (upper.box.y + upper.box.h);
}

function overlapsColumn(cell: LineCell, column: { left: number; right: number }): number {
  return Math.max(0, Math.min(cell.box.x + cell.box.w, column.right + 6) - Math.max(cell.box.x, column.left - 6));
}

function tablesOfPage(lines: PageLine[], pageTitle: string[], tableIndex: { next: number }): PageTable[] {
  const items = lines.map(classify);
  const blocks: Block[] = [];
  let current: Block | null = null;
  let pendingHeadings: Classified[] = [];

  const close = () => {
    if (current) blocks.push(current);
    current = null;
    pendingHeadings = [];
  };

  for (const raw of items) {
    let item = raw;
    const last: Classified | null = current ? current.items[current.items.length - 1] : null;
    const lastLine = pendingHeadings.length ? pendingHeadings[pendingHeadings.length - 1].line : last?.line;
    const gap = lastLine ? gapBetween(lastLine, item.line) : 0;
    const far = lastLine ? gap > Math.max(item.line.size, lastLine.size) * 3.2 : false;
    // Figures well clear of the table's columns (a chart's value labels beside it) are not the table's.
    if (current && item.figures.length && current.anchors.length) {
      const block: Block = current;
      const right = Math.max(...block.anchors.map((anchor) => anchor.right)) + 30;
      const inside = item.figures.filter((cell) => cell.box.x <= right || anchorFor(block.anchors, cell.box));
      if (inside.length < item.figures.length) {
        if (!inside.length && !item.label) continue;
        item = { ...item, figures: inside };
      }
    }
    if (isFigureLine(item)) {
      if (current && !far && fits(current.anchors, item.figures)) {
        current.items.push(...pendingHeadings, item);
        pendingHeadings = [];
        for (const cell of item.figures) addTo(current.anchors, cell.box);
        continue;
      }
      close();
      current = { items: [item], anchors: [] };
      for (const cell of item.figures) addTo(current.anchors, cell.box);
      continue;
    }
    if (!current) continue;
    // A short line between figure lines is a heading inside the table; a note or prose ends it,
    // and so does a line of column headings, which starts a table of its own.
    const block: Block = current;
    const headingColumns = new Set(item.line.cells.map((cell) => block.anchors.find((anchor) => overlapsColumn(cell, anchor) > 0)).filter(Boolean));
    // A numbered note is prose; a short numbered or lettered line ("F. Add: Restructuring charges") may be a
    // label that wrapped before its figures, so it waits to see whether figures follow.
    if (far || (NOTE_START.test(item.line.text) && item.label.length > 70) || item.label.length > 70 || pendingHeadings.length >= 2 || headingColumns.size >= 2) {
      close();
      continue;
    }
    pendingHeadings.push(item);
  }
  close();

  const tables: PageTable[] = [];
  for (const block of blocks) {
    const figureLines = block.items.filter(isFigureLine);
    if (figureLines.filter((item) => item.label).length < 2) continue;
    // A column needs figures on more than one line, unless the table has only a couple of lines.
    const anchors = block.anchors
      .filter((anchor) => anchor.count >= 2 || figureLines.length <= 3)
      .sort((a, b) => a.right - b.right);
    if (!anchors.length) continue;
    const spans = anchors.map((anchor) => ({ left: anchor.left, right: anchor.right }));

    const firstLine = block.items[0].line;
    const lastLine = block.items[block.items.length - 1].line;
    const firstIndex = lines.indexOf(firstLine);
    const lastIndex = lines.indexOf(lastLine);

    // Headings: the lines just above whose words sit over the columns.
    const headerLines: PageLine[] = [];
    const contextLines: string[] = [];
    let titleText = '';
    let cursor = firstIndex - 1;
    let below = firstLine;
    const overColumns = (line: PageLine) => line.cells.some((cell) => spans.some((column) => overlapsColumn(cell, column) > 0) && cell.box.x > spans[0].left - 40);
    const leading: PageLine[] = [];
    while (cursor >= 0 && headerLines.length < 3) {
      const line = lines[cursor];
      const gap = gapBetween(line, below);
      if (gap > Math.max(line.size, below.size) * 3.5) break;
      const hasFigures = classify(line).figures.length > 0;
      if (hasFigures) break;
      if (!overColumns(line)) {
        // A section heading between the column headings and the first figures, such as "Assets".
        const above = lines[cursor - 1];
        if (!headerLines.length && !leading.length && line.text.length <= 60 && above && overColumns(above) && classify(above).figures.length === 0) {
          leading.unshift(line);
          below = line;
          cursor -= 1;
          continue;
        }
        break;
      }
      headerLines.unshift(line);
      below = line;
      cursor -= 1;
    }
    if (leading.length) block.items.unshift(...leading.map(classify));
    // Title and context: up to three short lines above the headings.
    while (cursor >= 0 && contextLines.length < 3) {
      const line = lines[cursor];
      if (classify(line).figures.length > 0 && isFigureLine(classify(line))) break;
      if (line.text.length <= 120) contextLines.push(line.text);
      if (NOTE_START.test(line.text)) break;
      cursor -= 1;
    }
    titleText = contextLines.find((text) => !scaleTextOf(text) && text.length <= 80) || '';

    const columns: PageTableColumn[] = spans.map(() => ({ label: '', box: null }));
    for (const line of headerLines) {
      for (const cell of line.cells) {
        const covered = spans.map((column, index) => ({ index, share: overlapsColumn(cell, column) })).filter((hit) => hit.share > 0);
        if (!covered.length) {
          // Words left of the columns on a heading line, such as "Three months ended", describe them all.
          if (cell.box.x + cell.box.w < spans[0].left) contextLines.unshift(cell.text);
          continue;
        }
        const targets = covered.length === 1 ? covered : covered.filter((hit) => hit.share >= 4);
        for (const hit of targets) {
          const column = columns[hit.index];
          column.label = column.label ? `${column.label} ${cell.text}` : cell.text;
          column.box = column.box ? boxOf([column.box, cell.box]) : cell.box;
        }
      }
    }

    let section = '';
    let sectionBefore = '';
    const rows: PageTableRow[] = [];
    for (const item of block.items) {
      let { lineNo, rest } = splitLineNumber(item.label);
      let labelBox = item.labelCells.length ? boxOf(item.labelCells.map((cell) => cell.box)) : null;
      const last = rows[rows.length - 1];
      if (!isFigureLine(item)) {
        // The rest of a label that wrapped onto the next line: "Prepaid expenses and other current / assets".
        if (last && !last.heading && /^[a-z(]/.test(item.label) && labelBox && last.labelBox && labelBox.x >= last.labelBox.x - 2) {
          last.label = `${last.label} ${item.label}`.replace(/\s+/g, ' ').trim();
          last.labelBox = boxOf([last.labelBox, labelBox]);
          continue;
        }
        sectionBefore = section;
        section = rest || item.label;
        rows.push({ label: section, lineNo, section: '', heading: true, values: spans.map(() => ''), boxes: spans.map(() => null), labelBox, marks: item.line.marks });
        continue;
      }
      // Figures with no words of their own belong to the line just above: a label that wrapped before its figures.
      if (!item.label && last?.heading) {
        rows.pop();
        ({ lineNo, rest } = { lineNo: last.lineNo, rest: last.label });
        labelBox = last.labelBox;
        section = sectionBefore;
      }
      const values = spans.map(() => '');
      const boxes: Array<TextBox | null> = spans.map(() => null);
      for (const cell of item.figures) {
        const anchor = anchorFor(anchors, cell.box);
        if (!anchor) continue;
        const index = anchors.indexOf(anchor);
        values[index] = values[index] ? `${values[index]} ${cell.text}` : cell.text;
        boxes[index] = cell.box;
      }
      rows.push({ label: rest, lineNo, section, heading: false, values, boxes, labelBox, marks: item.line.marks });
    }
    // A heading row with nothing after it is not part of the table.
    while (rows.length && rows[rows.length - 1].heading) rows.pop();

    // Notes: the numbered lines just below the table, with the lines that continue them.
    const notes: PageTableNote[] = [];
    for (let index = lastIndex + 1; index < lines.length; index += 1) {
      const line = lines[index];
      const previous = lines[index - 1];
      if (gapBetween(previous, line) > line.size * 3) break;
      const start = line.text.match(/^(\d{1,2}|[A-Z])\.\s+(.*)$/) || line.text.match(/^\((\d{1,2})\)\s+(.*)$/);
      if (start) {
        notes.push({ mark: start[1], text: start[2], box: line.box });
        continue;
      }
      const lastNote = notes[notes.length - 1];
      if (lastNote && line.box.x >= lastNote.box.x) {
        lastNote.text = `${lastNote.text} ${line.text}`;
        lastNote.box = boxOf([lastNote.box, line.box]);
        continue;
      }
      break;
    }

    // How figures are scaled: the nearest words above the table that say so, then the page's title lines.
    let scaleText: string | null = null;
    for (const text of contextLines) {
      scaleText = scaleTextOf(text);
      if (scaleText) break;
    }
    if (!scaleText) {
      for (let index = firstIndex - 1; index >= 0 && !scaleText; index -= 1) scaleText = scaleTextOf(lines[index].text);
    }
    for (const text of pageTitle) if (!scaleText) scaleText = scaleTextOf(text);

    tableIndex.next += 1;
    tables.push({
      id: `page-${firstLine.page}-table-${tableIndex.next}`,
      page: firstLine.page,
      title: titleText,
      context: [...contextLines, ...pageTitle.filter((text) => !contextLines.includes(text))],
      scaleText,
      columns,
      rows,
      notes,
      box: boxOf(block.items.map((item) => item.line.box)),
    });
  }
  return tables;
}

/** A cell's text as a running head is compared: no digits, no spacing, lower case. */
const runningKey = (text: string) =>
  text
    .toLowerCase()
    // Only page numbers vary: "Page 4 of 12", "4 / 12", "- 4 -". "Schedule 3" stays itself.
    .replace(/\bpage\s+\d+(\s+of\s+\d+)?\b/g, 'page#')
    .replace(/^\s*[-–]?\s*\d+\s*(\/\s*\d+)?\s*[-–]?\s*$/, '#')
    .replace(/[^a-z0-9#]+/g, '');

/**
 * Cells that repeat at the same place on most pages: a running head, a footer, a
 * page number, a letter-spaced brand mark. They are not part of any table.
 */
function runningCells(byPage: Map<number, PageLine[]>): Set<string> {
  const pages = byPage.size;
  if (pages < 3) return new Set();
  const seen = new Map<string, Set<number>>();
  for (const [page, lines] of byPage) {
    for (const line of lines) {
      for (const cell of line.cells) {
        const key = `${runningKey(cell.text)}@${Math.round(cell.box.y / 6)}`;
        if (runningKey(cell.text).length < 3) continue;
        seen.set(key, new Set([...(seen.get(key) || []), page]));
      }
    }
  }
  return new Set([...seen.entries()].filter(([, on]) => on.size >= Math.max(3, Math.ceil(pages / 2))).map(([key]) => key));
}

function withoutRunning(line: PageLine, running: Set<string>): PageLine | null {
  const cells = line.cells.filter((cell) => !running.has(`${runningKey(cell.text)}@${Math.round(cell.box.y / 6)}`));
  if (cells.length === line.cells.length) return line;
  if (!cells.length) return null;
  return { ...line, cells, text: cells.map((cell) => cell.text).join(' '), box: boxOf(cells.map((cell) => cell.box)) };
}

/**
 * Two tables printed side by side, such as assets beside liabilities: lines whose
 * words, figures, words and figures fall in that order at the same place. The
 * page is cut there, from just above the first such line to just below the last,
 * and each side read as a page of its own.
 */
function sidePanes(lines: PageLine[]): PageLine[][] {
  const cuts: number[] = [];
  for (const line of lines) {
    // The second table's label is the last run of words before its figures: text columns of the
    // first table (pricing, maturity) can sit between the two.
    const cells = line.cells;
    const firstFigure = cells.findIndex(isFigureCell);
    if (firstFigure < 0) continue;
    for (let index = firstFigure + 1; index < cells.length; index += 1) {
      const cell = cells[index];
      if (isFigureCell(cell) || /^[$€£]$/.test(cell.text)) continue;
      const next = cells[index + 1];
      if (next && isFigureCell(next)) {
        cuts.push(cell.box.x);
        break;
      }
    }
  }
  if (cuts.length < 3) return [lines];
  cuts.sort((a, b) => a - b);
  const cut = cuts[Math.floor(cuts.length / 2)];
  const agreeing = cuts.filter((x) => Math.abs(x - cut) <= 12).length;
  if (agreeing < 3) return [lines];
  const cutLines = lines.filter((line) => line.cells.some((cell) => Math.abs(cell.box.x - cut) <= 12) && line.cells.some((cell) => cell.box.x < cut - 12));
  const top = Math.min(...cutLines.map((line) => line.box.y)) - 45;
  const bottom = Math.max(...cutLines.map((line) => line.box.y + line.box.h)) + 45;
  const left: PageLine[] = [];
  const right: PageLine[] = [];
  for (const line of lines) {
    if (line.box.y < top || line.box.y > bottom) {
      left.push(line);
      continue;
    }
    const before = line.cells.filter((cell) => cell.box.x < cut - 12);
    const after = line.cells.filter((cell) => cell.box.x >= cut - 12);
    const part = (cells: LineCell[]): PageLine => ({ ...line, cells, text: cells.map((cell) => cell.text).join(' '), box: boxOf(cells.map((cell) => cell.box)) });
    if (before.length) left.push(part(before));
    if (after.length) right.push(part(after));
  }
  return [left, right].filter((pane) => pane.length);
}

/** Every table in a document, page by page. */
export function readPageTables(lines: PageLine[]): PageTable[] {
  const byPage = new Map<number, PageLine[]>();
  for (const line of lines) byPage.set(line.page, [...(byPage.get(line.page) || []), line]);
  const running = runningCells(byPage);
  const counter = { next: 0 };
  const tables: PageTable[] = [];
  for (const [, pageLines] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const kept = pageLines.map((line) => withoutRunning(line, running)).filter((line): line is PageLine => Boolean(line));
    const sorted = [...kept].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    const title = sorted.slice(0, 3).filter((line) => !/^\d+$/.test(line.text) && line.text.length <= 120).map((line) => line.text);
    for (const pane of sidePanes(sorted)) tables.push(...tablesOfPage(pane, title, counter));
  }
  return tables;
}
