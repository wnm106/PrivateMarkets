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

export const STYLE_ROLES = ['title', 'h2', 'body', 'muted', 'note', 'small', 'cell', 'cellBold', 'head', 'kpiLabel', 'kpiValue'] as const;
export type StyleRole = (typeof STYLE_ROLES)[number];

/** What each text style is used for, as the theme designer names it. */
export const STYLE_ROLE_LABELS: Record<StyleRole, string> = {
  title: 'Title (heading level 1)',
  h2: 'Heading and caption',
  body: 'Body text',
  muted: 'Muted text and empty lines',
  note: 'Notes and checks',
  small: 'Header and footer',
  cell: 'Table cell',
  cellBold: 'Table total and group',
  head: 'Table header',
  kpiLabel: 'Card label',
  kpiValue: 'Card figure',
};

export const COLOR_LABELS: Record<keyof ThemeColors, string> = {
  ink: 'Text',
  muted: 'Muted text',
  accent: 'Accent',
  rule: 'Rules',
  band: 'Bands and cards',
  onAccent: 'Text on accent',
};

export interface Theme {
  code: string;
  colors: ThemeColors;
  /** Chart series colours, in order. */
  series: string[];
  styles: Record<StyleRole, TextStyle>;
}

/** One text style as a template sets it. Anything left out comes from the house theme. */
export interface StyleDef {
  family?: string;
  weight?: 'regular' | 'bold';
  italic?: boolean;
  size?: number;
  lineHeight?: number;
  /** Hex without #, or a theme colour's name (accent, ink, muted...). */
  color?: string;
}

/** A template's theme: the house theme with these changes. Stored in the definition as data. */
export interface ThemeDef {
  /** The family every style uses unless it names its own (fonts.ts). */
  family?: string;
  colors?: Partial<ThemeColors>;
  series?: string[];
  styles?: Partial<Record<StyleRole, StyleDef>>;
}

export const HOUSE_SERIES = ['1B3A4B', '2A7F8F', 'C08A2E', '8A97A8', '4E8A5B', 'A0525E'];
const HEX = /^[0-9A-Fa-f]{6}$/;

export const MIN_TEXT_PT = 9;

export const style = (font: FontKey, size: number, lineHeight: number, color: string, align: Align = 'left'): TextStyle => ({
  font,
  size: Math.max(MIN_TEXT_PT, size),
  lineHeight,
  color,
  align,
});

export function makeTheme(code: string, colors: ThemeColors, series: string[] = HOUSE_SERIES): Theme {
  const c = colors;
  return {
    code,
    colors,
    series,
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

/** The theme a definition prints in: the house theme with the definition's changes, never below the minimum size. */
export function themeFor(def: ThemeDef | undefined, base: Theme = HOUSE_THEME): Theme {
  if (!def) return base;
  const colors = { ...base.colors };
  for (const [k, v] of Object.entries(def.colors ?? {})) if (v && HEX.test(v)) (colors as any)[k] = v.toUpperCase();
  // The house styles are coloured from the house palette; recolour them from this palette first.
  const series = def.series?.filter((x) => HEX.test(x)).length ? def.series.filter((x) => HEX.test(x)) : base.series;
  // Keep the base's own sizes (a deck's are larger than a document's); recolour what drew in a base colour.
  const recolor = (hex: string) => {
    const k = (Object.keys(base.colors) as Array<keyof ThemeColors>).find((key) => base.colors[key] === hex);
    return k ? colors[k] : hex;
  };
  const rebased = { ...base, colors, series };
  const styles = Object.fromEntries(STYLE_ROLES.map((r) => [r, { ...base.styles[r], color: recolor(base.styles[r].color) }])) as Theme['styles'];
  for (const role of STYLE_ROLES) {
    const s = def.styles?.[role];
    const current = { ...styles[role], family: def.family ?? styles[role].family };
    if (!s) {
      styles[role] = current;
      continue;
    }
    const size = Math.max(MIN_TEXT_PT, s.size ?? current.size);
    const font: FontKey = s.italic ? 'italic' : (s.weight ?? (current.font === 'bold' ? 'bold' : 'regular'));
    const color = s.color ? (HEX.test(s.color) ? s.color.toUpperCase() : (colors as any)[s.color] ?? current.color) : current.color;
    styles[role] = {
      ...current,
      family: s.family ?? current.family,
      font,
      size,
      lineHeight: Math.max(size, s.lineHeight ?? (s.size ? Math.round(size * (current.lineHeight / current.size) * 2) / 2 : current.lineHeight)),
      color,
    };
  }
  return { ...rebased, code: `${base.code}+`, styles };
}

/** What is wrong with a theme, before it is saved. */
export function themeProblems(def: ThemeDef | undefined, families: string[]): string[] {
  const out: string[] = [];
  if (!def) return out;
  if (def.family && !families.includes(def.family)) out.push(`theme.family: "${def.family}" is not a report font. Use one of: ${families.join(', ')}.`);
  for (const [k, v] of Object.entries(def.colors ?? {})) if (v && !HEX.test(v)) out.push(`theme.colors.${k}: use a hex colour such as 1B3A4B.`);
  for (const v of def.series ?? []) if (!HEX.test(v)) out.push(`theme.series: "${v}" is not a hex colour.`);
  for (const [role, s] of Object.entries(def.styles ?? {})) {
    if (!(STYLE_ROLES as readonly string[]).includes(role)) out.push(`theme.styles.${role}: no text style is called that.`);
    if (!s) continue;
    if (s.family && !families.includes(s.family)) out.push(`theme.styles.${role}: "${s.family}" is not a report font.`);
    if (s.size !== undefined && (s.size < MIN_TEXT_PT || s.size > 72)) out.push(`theme.styles.${role}: size must be between ${MIN_TEXT_PT} and 72pt.`);
    if (s.lineHeight !== undefined && s.size !== undefined && s.lineHeight < s.size) out.push(`theme.styles.${role}: line height must be at least the size.`);
  }
  return out;
}

