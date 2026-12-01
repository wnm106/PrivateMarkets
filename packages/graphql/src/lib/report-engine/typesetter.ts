/**
 * Measuring and breaking text with the theme's own font files. The same code runs
 * wherever a report is laid out, so a line breaks in the same place in the
 * preview and in every file.
 *
 * Kerning and ligatures are off: Word and PowerPoint do not apply them by default,
 * and every writer is told not to (see docs/REPORT_BUILDER_SPIKE.md).
 */
import * as fontkit from 'fontkit';
import { LineBreaker } from 'linebreak';
import type { FontKey, LaidLine, TextBox, TextStyle } from './model';

export const FEATURES = { kern: false, liga: false, calt: false, clig: false, dlig: false } as const;

export interface FontFiles {
  /** The family name writers give applications that draw the text themselves. */
  family: string;
  regular: Uint8Array;
  bold: Uint8Array;
  italic?: Uint8Array;
}

interface LoadedFont {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  layout(text: string, features?: unknown): { advanceWidth: number };
}

/** A key for the pdf writer and caches: the family and the weight. */
export const fontId = (family: string, key: FontKey) => `${family}|${key}`;

export class TypeSetter {
  /** The house family: what a style with no family is drawn in. */
  readonly family: string;
  readonly families: FontFiles[];
  private readonly fonts = new Map<string, LoadedFont>();
  private readonly widths = new Map<string, number>();

  /** The first family is the house family; the others are those a theme may choose. */
  constructor(files: FontFiles | FontFiles[]) {
    this.families = Array.isArray(files) ? files : [files];
    this.family = this.families[0].family;
    const load = (bytes: Uint8Array) => (fontkit as any).create(typeof Buffer !== 'undefined' ? Buffer.from(bytes) : bytes) as LoadedFont;
    for (const f of this.families) {
      const regular = load(f.regular);
      this.fonts.set(fontId(f.family, 'regular'), regular);
      this.fonts.set(fontId(f.family, 'bold'), load(f.bold));
      this.fonts.set(fontId(f.family, 'italic'), f.italic ? load(f.italic) : regular);
    }
  }

  /** The house family's files. */
  get files(): FontFiles {
    return this.families[0];
  }

  /** Whether a family's files are loaded; a style naming any other is drawn in the house family. */
  has(family: string | undefined): boolean {
    return !!family && this.fonts.has(fontId(family, 'regular'));
  }

  private font(key: FontKey, family?: string): LoadedFont {
    return this.fonts.get(fontId(this.has(family) ? family! : this.family, key))!;
  }

  /** Advance width of `text` in points. */
  measure(text: string, key: FontKey, size: number, family?: string): number {
    const f = this.font(key, family);
    const cacheKey = `${family ?? ''}|${key}|${text}`;
    let units = this.widths.get(cacheKey);
    if (units === undefined) {
      units = f.layout(text, FEATURES).advanceWidth;
      this.widths.set(cacheKey, units);
    }
    return (units * size) / f.unitsPerEm;
  }

  metrics(key: FontKey, size: number, family?: string): { ascent: number; descent: number } {
    const f = this.font(key, family);
    return { ascent: (f.ascent * size) / f.unitsPerEm, descent: (-f.descent * size) / f.unitsPerEm };
  }

  /** Where the baseline sits in one exact line: the font's ascent-to-descent box centred in the line. */
  baselineOffset(style: TextStyle): number {
    const { ascent, descent } = this.metrics(style.font, style.size, style.family);
    return (style.lineHeight - (ascent + descent)) / 2 + ascent;
  }

  /** Greedy breaking at Unicode break opportunities, measured with the real font. */
  breakLines(text: string, style: TextStyle, maxWidth: number): string[] {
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
        if (this.measure(candidate, style.font, style.size, style.family) <= maxWidth + 0.01) {
          lastFit = pos;
          continue;
        }
        if (lastFit > start) {
          out.push(para.slice(start, lastFit).trimEnd());
          start = lastFit;
          lastFit = -1;
          i--;
          continue;
        }
        // One word longer than the line: break it by characters.
        let cut = start + 1;
        while (cut < pos && this.measure(para.slice(start, cut + 1), style.font, style.size, style.family) <= maxWidth) cut++;
        out.push(para.slice(start, cut));
        start = cut;
        lastFit = -1;
        i--;
      }
      if (start < para.length) out.push(para.slice(start).trimEnd());
    }
    return out;
  }

  /** Break and place text in a box at (x, y), w wide. */
  place(text: string, style: TextStyle, x: number, y: number, w: number): { lines: LaidLine[]; height: number } {
    const raw = this.breakLines(text, style, w);
    const offset = this.baselineOffset(style);
    const lines = raw.map((t, i) => {
      const width = this.measure(t, style.font, style.size, style.family);
      const lx = style.align === 'right' ? x + w - width : style.align === 'center' ? x + (w - width) / 2 : x;
      return { text: t, x: lx, baseline: y + i * style.lineHeight + offset, width };
    });
    return { lines, height: raw.length * style.lineHeight };
  }

  text(source: string, style: TextStyle, x: number, y: number, w: number, bind?: string): TextBox {
    const { lines, height } = this.place(source, style, x, y, w);
    return { kind: 'text', x, y, w, h: height, style, lines, source, bind };
  }
}
