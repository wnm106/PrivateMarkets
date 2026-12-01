/**
 * The report fonts on the server: open-licence families (fonts.ts), packed into the
 * code (report-fonts.generated.ts, written by scripts/embed-house-fonts.mjs) because a
 * Cloudflare Worker has no installed package to read at run time. Server only.
 *
 * A file is unpacked only when it is first asked for, and a typesetter loads only the
 * families a template's theme uses (`familiesFor`), so laying out a report in the house
 * font unpacks and parses three files, not fifteen. The browser draws a preview with
 * these same bytes, served by /api/reports/font/<slug>, so a line can never break
 * differently on screen than in the PDF.
 */
import { gunzipSync } from 'node:zlib';
import { FONT_FAMILIES, fontFamily, HOUSE_FAMILY } from './fonts';
import { PACKED_REPORT_FONTS } from './report-fonts.generated';
import type { ThemeDef } from './theme';
import type { FontFiles } from './typesetter';

export { HOUSE_FAMILY };

/** Each font file by its slug: the package file it was packed from. */
export const FONT_FILES: Record<string, string> = Object.fromEntries(Object.entries(PACKED_REPORT_FONTS).map(([slug, f]) => [slug, f.source]));

const unpacked = new Map<string, Uint8Array>();

/** One font file by its slug (fonts.ts), unpacked on first use. */
export function fontFile(slug: string): Uint8Array {
  const packed = PACKED_REPORT_FONTS[slug];
  if (!packed) throw new Error(`No report font is called ${slug}`);
  let bytes = unpacked.get(slug);
  if (!bytes) {
    bytes = new Uint8Array(gunzipSync(Buffer.from(packed.gzipBase64, 'base64')));
    unpacked.set(slug, bytes);
  }
  return bytes;
}

const families = new Map<string, FontFiles>();

/** One family's three files. */
export function familyFonts(family: string): FontFiles {
  const info = fontFamily(family);
  let f = families.get(info.family);
  if (!f) {
    f = { family: info.family, regular: fontFile(info.files.regular), bold: fontFile(info.files.bold), italic: fontFile(info.files.italic) };
    families.set(info.family, f);
  }
  return f;
}

/** The families a theme draws in: the house family first, then the theme's own and its styles'. */
export function familiesFor(theme: ThemeDef | undefined): string[] {
  const names = new Set<string>([HOUSE_FAMILY]);
  if (theme?.family) names.add(fontFamily(theme.family).family);
  for (const s of Object.values(theme?.styles ?? {})) if (s?.family) names.add(fontFamily(s.family).family);
  return [...names];
}

/** The files of the families given (by default every shipped family), the house family first. */
export function reportFonts(names: string[] = FONT_FAMILIES.map((f) => f.family)): FontFiles[] {
  const ordered = [HOUSE_FAMILY, ...names.filter((n) => n !== HOUSE_FAMILY)];
  return ordered.map(familyFonts);
}

export function houseFonts(): FontFiles {
  return familyFonts(HOUSE_FAMILY);
}
