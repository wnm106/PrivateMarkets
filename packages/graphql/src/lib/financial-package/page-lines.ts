/**
 * The lines of a page, read from the positioned text of a PDF.
 *
 * A line is the text that sits side by side on the page. Two runs belong to
 * one line when their boxes overlap by half the height of the smaller one, so a
 * label and its amounts stay together even when one of them is set a point or
 * two higher, as happens beside a footnote mark. A short raised run in smaller
 * type (1, 2, A, *) is a footnote mark: it is kept apart from the words, so
 * "Stock compensation 1" reads as the line "Stock compensation" with mark 1.
 *
 * Pure: it takes what extractPdfFragments read.
 */

import type { PdfPageFragments } from '../import-intake/pdf-text';

/** Where something sits on its page. Points, measured from the top left. */
export interface TextBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LineCell {
  text: string;
  box: TextBox;
}

export interface PageLine {
  page: number;
  /** The words of the line, left to right, without footnote marks. */
  text: string;
  cells: LineCell[];
  /** Footnote marks set beside the words, such as "1" or "A". */
  marks: string[];
  box: TextBox;
  /** Type size: the height of the line's tallest ordinary run. */
  size: number;
}

const MARK_TEXT = /^(\d{1,2}|[A-Z]|[a-z]|\*{1,3}|[†‡§])$/;

const round2 = (value: number) => Math.round(value * 100) / 100;

function span(boxes: TextBox[]): TextBox {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(...boxes.map((box) => box.y + box.h));
  return { page: boxes[0].page, x: round2(x), y: round2(y), w: round2(right - x), h: round2(bottom - y) };
}

function overlap(top: number, bottom: number, otherTop: number, otherBottom: number): number {
  return Math.max(0, Math.min(bottom, otherBottom) - Math.max(top, otherTop));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

interface Run extends LineCell {
  mark: boolean;
}

interface Building {
  top: number;
  bottom: number;
  runs: Run[];
}

/** Runs closer than this share a cell: one phrase split by the PDF writer. */
function joinGap(size: number): number {
  return Math.max(1.5, size * 0.35);
}

function cellsOf(runs: Run[], size: number): LineCell[] {
  const sorted = [...runs].sort((a, b) => a.box.x - b.box.x);
  const cells: LineCell[] = [];
  for (const run of sorted) {
    const last = cells[cells.length - 1];
    if (last && run.box.x - (last.box.x + last.box.w) <= joinGap(size)) {
      const joined = span([last.box, run.box]);
      const spaced = /\s$/.test(last.text) || /^\s/.test(run.text) || run.box.x - (last.box.x + last.box.w) > 0.8;
      cells[cells.length - 1] = { text: `${last.text}${spaced ? ' ' : ''}${run.text}`.replace(/\s+/g, ' ').trim(), box: joined };
    } else {
      cells.push({ text: run.text.replace(/\s+/g, ' ').trim(), box: run.box });
    }
  }
  return cells.filter((cell) => cell.text);
}

/** The lines of one page, top to bottom. */
export function linesOfPage(page: PdfPageFragments): PageLine[] {
  const runs: Run[] = page.fragments
    .filter((frag) => frag.text.trim() && frag.x >= 0 && frag.x < page.width && frag.y >= -2 && frag.y < page.height)
    .map((frag) => ({
      text: frag.text,
      box: { page: page.page, x: round2(frag.x), y: round2(frag.y), w: round2(frag.w), h: round2(frag.h) },
      mark: false,
    }));
  if (!runs.length) return [];
  const body = median(runs.map((run) => run.box.h));
  for (const run of runs) run.mark = MARK_TEXT.test(run.text.trim()) && run.box.h < body * 0.92;

  const ordinary = runs.filter((run) => !run.mark).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const building: Building[] = [];
  for (const run of ordinary) {
    const top = run.box.y;
    const bottom = run.box.y + run.box.h;
    let placed = false;
    // Only the last few lines can still take a run: the page is read top down.
    for (let index = building.length - 1; index >= Math.max(0, building.length - 4); index -= 1) {
      const line = building[index];
      const shared = overlap(top, bottom, line.top, line.bottom);
      const smaller = Math.min(run.box.h, line.bottom - line.top);
      const crowded = line.runs.some((other) => !other.mark && overlap(run.box.x, run.box.x + run.box.w, other.box.x, other.box.x + other.box.w) > 1);
      if (shared >= smaller * 0.5 && !crowded) {
        line.runs.push(run);
        line.top = Math.min(line.top, top);
        line.bottom = Math.max(line.bottom, bottom);
        placed = true;
        break;
      }
    }
    if (!placed) building.push({ top, bottom, runs: [run] });
  }

  // A mark joins the line it overlaps most, or the line just below it when it stands alone.
  for (const mark of runs.filter((run) => run.mark)) {
    const top = mark.box.y;
    const bottom = mark.box.y + mark.box.h;
    let best: Building | null = null;
    let bestShare = 0;
    for (const line of building) {
      const shared = overlap(top, bottom, line.top, line.bottom);
      if (shared > bestShare) {
        best = line;
        bestShare = shared;
      }
    }
    if (!best) best = building.find((line) => line.top >= top && line.top - bottom < mark.box.h) || null;
    if (best) best.runs.push(mark);
    else building.push({ top, bottom, runs: [{ ...mark, mark: false }] });
  }

  return building
    .sort((a, b) => a.top - b.top)
    .map((line) => {
      const words = line.runs.filter((run) => !run.mark);
      const size = Math.max(...line.runs.map((run) => run.box.h));
      if (!words.length) {
        const cells = cellsOf(line.runs, size);
        return { page: page.page, text: cells.map((cell) => cell.text).join(' '), cells, marks: [], box: span(line.runs.map((run) => run.box)), size };
      }
      const cells = cellsOf(words, size);
      return {
        page: page.page,
        text: cells.map((cell) => cell.text).join(' '),
        cells,
        marks: line.runs.filter((run) => run.mark).sort((a, b) => a.box.x - b.box.x).map((run) => run.text.trim()),
        box: span(line.runs.map((run) => run.box)),
        size: Math.max(...words.map((run) => run.box.h)),
      };
    });
}

/** Every page's lines, in page order. */
export function pageLines(pages: PdfPageFragments[]): PageLine[] {
  return pages.flatMap(linesOfPage);
}
