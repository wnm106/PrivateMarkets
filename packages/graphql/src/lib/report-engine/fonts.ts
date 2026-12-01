/**
 * The font families a report theme can use. Each is an open-licence family shipped
 * with the app as files (fonts-node.ts on the server, /api/reports/font/<file> in the
 * browser), so a line breaks in the same place in the preview and in every output.
 * A client's own fonts come later, stored with a theme (docs/REPORT_BUILDER.md).
 * Pure: the browser reads this list for the theme designer.
 */
import type { FontKey } from './model';

export interface FontFamilyInfo {
  /** The name writers give applications that draw the text themselves. */
  family: string;
  label: string;
  kind: 'sans' | 'serif' | 'mono';
  /** The CSS family the preview draws with (defined in globals.css). */
  css: string;
  /** The file slug for each weight, served by /api/reports/font/<slug>. */
  files: Record<FontKey, string>;
  /**
   * The Office font with the same widths, which PowerPoint, Word and Excel files name instead,
   * so they draw the text with a font every copy of Office has and break lines where we did.
   */
  officeName?: string;
}

export const HOUSE_FAMILY = 'Inter';

export const FONT_FAMILIES: FontFamilyInfo[] = [
  { family: 'Inter', label: 'Inter (sans serif)', kind: 'sans', css: 'Report Inter', files: { regular: 'regular', bold: 'bold', italic: 'italic' } },
  { family: 'Source Serif 4', label: 'Source Serif 4 (serif)', kind: 'serif', css: 'Report Serif', files: { regular: 'serif-regular', bold: 'serif-bold', italic: 'serif-italic' } },
  { family: 'IBM Plex Mono', label: 'IBM Plex Mono (monospace)', kind: 'mono', css: 'Report Mono', files: { regular: 'mono-regular', bold: 'mono-bold', italic: 'mono-italic' } },
  // Open-licence families with exactly Calibri's and Arial's widths: a deck in them opens in any
  // PowerPoint with the same line breaks, drawn in the Office font the file names.
  { family: 'Carlito', label: 'Carlito (Calibri widths, best for PowerPoint)', kind: 'sans', css: 'Report Carlito', files: { regular: 'carlito-regular', bold: 'carlito-bold', italic: 'carlito-italic' }, officeName: 'Calibri' },
  { family: 'Arimo', label: 'Arimo (Arial widths)', kind: 'sans', css: 'Report Arimo', files: { regular: 'arimo-regular', bold: 'arimo-bold', italic: 'arimo-italic' }, officeName: 'Arial' },
];

/** The name an Office file should give a family: its Office equivalent, or itself. */
export const officeFont = (family: string | undefined) => fontFamily(family).officeName ?? fontFamily(family).family;

export const fontFamily = (family: string | undefined): FontFamilyInfo => FONT_FAMILIES.find((f) => f.family === family) ?? FONT_FAMILIES[0];
