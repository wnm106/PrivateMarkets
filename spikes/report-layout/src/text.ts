/**
 * Font measurement and line breaking. The same code would run in the browser
 * (preview) and the worker (files), so a line breaks in the same place in both.
 */
import * as fontkit from 'fontkit';
import { LineBreaker } from 'linebreak';
import type { FontKey, LaidLine, TextStyle } from './model.ts';

export const FONT_FAMILY = 'Calibri';
export const FONT_FILES: Record<FontKey, string> = {
  regular: 'C:/Windows/Fonts/calibri.ttf',
  bold: 'C:/Windows/Fonts/calibrib.ttf',
  italic: 'C:/Windows/Fonts/calibrii.ttf',
};

/**
 * Word and PowerPoint do not kern or use ligatures by default; Chromium does.
 * The engine measures without them, and every writer is told to draw without them.
 */
export const FEATURES = { kern: false, liga: false, calt: false, clig: false, dlig: false };

const fonts = new Map<FontKey, any>();
export function font(key: FontKey): any {
  let f = fonts.get(key);
  if (!f) {
    f = (fontkit as any).openSync(FONT_FILES[key]);
    fonts.set(key, f);
  }
  return f;
}

const widthCache = new Map<string, number>();
export function measure(text: string, key: FontKey, size: number): number {
  const cacheKey = `${key}|${text}`;
  let units = widthCache.get(cacheKey);
  if (units === undefined) {
    units = font(key).layout(text, FEATURES).advanceWidth as number;
    widthCache.set(cacheKey, units);
  }
  return (units * size) / font(key).unitsPerEm;
}

/** Ascent and descent in points (hhea), used to place the baseline inside an exact line. */
export function metrics(key: FontKey, size: number) {
  const f = font(key);
  return { ascent: (f.ascent * size) / f.unitsPerEm, descent: (-f.descent * size) / f.unitsPerEm };
}

/**
 * Where the baseline sits inside one exact line. The engine's convention: the
 * font's ascent-to-descent box centred in the line. Each application has its own
 * rule; the spike measures how far each is from this one.
 */
export function baselineOffset(style: TextStyle): number {
  const { ascent, descent } = metrics(style.font, style.size);
  return (style.lineHeight - (ascent + descent)) / 2 + ascent;
}

/** Greedy line breaking at Unicode break opportunities, measured with the real font. */
export function breakLines(text: string, style: TextStyle, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (para === '') {
      out.push('');
      continue;
    }
    const breaker = new LineBreaker(para);
    const opportunities: number[] = [];
    let b;
    while ((b = breaker.nextBreak())) opportunities.push(b.position);
    let start = 0;
    let lastFit = -1;
    for (let i = 0; i < opportunities.length; i++) {
      const pos = opportunities[i];
      const candidate = para.slice(start, pos).trimEnd();
      if (measure(candidate, style.font, style.size) <= maxWidth + 0.01) {
        lastFit = pos;
        continue;
      }
      if (lastFit > start) {
        out.push(para.slice(start, lastFit).trimEnd());
        start = lastFit;
        lastFit = -1;
        i--; // re-test this opportunity on the new line
        continue;
      }
      // One word longer than the line: break it by characters.
      let cut = start + 1;
      while (cut < pos && measure(para.slice(start, cut + 1), style.font, style.size) <= maxWidth) cut++;
      out.push(para.slice(start, cut));
      start = cut;
      lastFit = -1;
      i--;
    }
    if (start < para.length) out.push(para.slice(start).trimEnd());
  }
  return out;
}

/** Break and place text in a box. Returns the lines and the height used. */
export function placeText(text: string, style: TextStyle, x: number, y: number, w: number): { lines: LaidLine[]; height: number } {
  const raw = breakLines(text, style, w);
  const offset = baselineOffset(style);
  const lines = raw.map((t, i) => {
    const width = measure(t, style.font, style.size);
    const lx = style.align === 'right' ? x + w - width : style.align === 'center' ? x + (w - width) / 2 : x;
    return { text: t, x: lx, baseline: y + i * style.lineHeight + offset, width };
  });
  return { lines, height: raw.length * style.lineHeight };
}
