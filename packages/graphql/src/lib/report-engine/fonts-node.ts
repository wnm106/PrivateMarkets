/**
 * The house theme's fonts on the server: Inter, the app's own typeface (SIL Open
 * Font License), read from the installed package. Node only. The browser draws a
 * preview with these same files, served by /api/reports/font/<weight>, so a line
 * can never break differently on screen than in the PDF.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { FontFiles } from './typesetter';

export const HOUSE_FAMILY = 'Inter';
export const HOUSE_FONT_FILES = {
  regular: '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf',
  bold: '@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf',
  italic: '@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf',
} as const;

let house: FontFiles | null = null;

/**
 * Where to resolve the font package from. CommonJS (the worker, the MCP server) has a real
 * __filename. Next's server bundle gives a virtual one (/ROOT/...), and an ES module (vitest)
 * has none; import.meta cannot be written in a package that also compiles as CommonJS. So try
 * the module's own file, then the working directory, which is always inside the repository,
 * whose node_modules hold the fonts.
 */
function resolveFont(id: string): string {
  const bases = [typeof __filename === 'string' ? __filename : null, path.join(process.cwd(), 'resolve-from-here.js')].filter((b): b is string => !!b);
  let last: unknown;
  for (const base of bases) {
    try {
      return createRequire(base).resolve(id);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

export function houseFontFile(weight: keyof typeof HOUSE_FONT_FILES): Uint8Array {
  return new Uint8Array(readFileSync(resolveFont(HOUSE_FONT_FILES[weight])));
}

export function houseFonts(): FontFiles {
  if (house) return house;
  house = { family: HOUSE_FAMILY, regular: houseFontFile('regular'), bold: houseFontFile('bold'), italic: houseFontFile('italic') };
  return house;
}
