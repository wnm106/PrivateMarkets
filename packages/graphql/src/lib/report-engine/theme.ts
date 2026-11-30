/**
 * A theme: colours and the text styles every block uses. Fonts come with the
 * theme as files (typesetter.ts), so a line breaks the same everywhere.
 * Nothing is smaller than 9pt (12px), the house minimum.
 */
import type { Align, FontKey, TextStyle } from './model';

export interface ThemeColors {
  ink: string;
  muted: string;
  accent: string;
  rule: string;
  band: string;
  onAccent: string;
}

export interface Theme {
  code: string;
  colors: ThemeColors;
  styles: {
    title: TextStyle;
    h2: TextStyle;
    body: TextStyle;
    muted: TextStyle;
    small: TextStyle;
    note: TextStyle;
    cell: TextStyle;
    cellBold: TextStyle;
    head: TextStyle;
    kpiLabel: TextStyle;
    kpiValue: TextStyle;
  };
}

export const MIN_TEXT_PT = 9;

export const style = (font: FontKey, size: number, lineHeight: number, color: string, align: Align = 'left'): TextStyle => ({
  font,
  size: Math.max(MIN_TEXT_PT, size),
  lineHeight,
  color,
  align,
});

export function makeTheme(code: string, colors: ThemeColors): Theme {
  const c = colors;
  return {
    code,
    colors,
    styles: {
      title: style('bold', 20, 24, c.accent),
      h2: style('bold', 13, 16, c.accent),
      body: style('regular', 10.5, 14, c.ink),
      muted: style('regular', 10.5, 14, c.muted),
      small: style('regular', 9, 11, c.muted),
      note: style('regular', 9, 12, c.muted),
      cell: style('regular', 9, 11.5, c.ink),
      cellBold: style('bold', 9, 11.5, c.ink),
      head: style('bold', 9, 11.5, c.onAccent),
      kpiLabel: style('regular', 9, 11, c.muted),
      kpiValue: style('bold', 16, 19, c.accent),
    },
  };
}

export const HOUSE_THEME = makeTheme('HOUSE', {
  ink: '1B2430',
  muted: '5B6573',
  accent: '1B3A4B',
  rule: 'C9D1DA',
  band: 'EEF2F5',
  onAccent: 'FFFFFF',
});

/** Page sizes in points. */
export const PAGE_SIZES = {
  LETTER: { width: 612, height: 792 },
  LETTER_LANDSCAPE: { width: 792, height: 612 },
  A4: { width: 595.28, height: 841.89 },
  A4_LANDSCAPE: { width: 841.89, height: 595.28 },
} as const;
