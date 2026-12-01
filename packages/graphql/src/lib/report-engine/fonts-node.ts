/**
 * The report fonts on the server: open-licence families (fonts.ts), read from their
 * installed packages. Node only. The browser draws a preview with these same files,
 * served by /api/reports/font/<slug>, so a line can never break differently on
 * screen than in the PDF.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FONT_FAMILIES, HOUSE_FAMILY } from './fonts';
import type { FontFiles } from './typesetter';

export { HOUSE_FAMILY };

/** Each font file by its slug: the package file it is read from. */
export const FONT_FILES: Record<string, string> = {
  regular: '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf',
  bold: '@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf',
  italic: '@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf',
  'serif-regular': '@expo-google-fonts/source-serif-4/400Regular/SourceSerif4_400Regular.ttf',
  'serif-bold': '@expo-google-fonts/source-serif-4/700Bold/SourceSerif4_700Bold.ttf',
  'serif-italic': '@expo-google-fonts/source-serif-4/400Regular_Italic/SourceSerif4_400Regular_Italic.ttf',
  'mono-regular': '@expo-google-fonts/ibm-plex-mono/400Regular/IBMPlexMono_400Regular.ttf',
  'mono-bold': '@expo-google-fonts/ibm-plex-mono/700Bold/IBMPlexMono_700Bold.ttf',
  'mono-italic': '@expo-google-fonts/ibm-plex-mono/400Regular_Italic/IBMPlexMono_400Regular_Italic.ttf',
  'carlito-regular': '@expo-google-fonts/carlito/400Regular/Carlito_400Regular.ttf',
  'carlito-bold': '@expo-google-fonts/carlito/700Bold/Carlito_700Bold.ttf',
  'carlito-italic': '@expo-google-fonts/carlito/400Regular_Italic/Carlito_400Regular_Italic.ttf',
  'arimo-regular': '@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf',
  'arimo-bold': '@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf',
  'arimo-italic': '@expo-google-fonts/arimo/400Regular_Italic/Arimo_400Regular_Italic.ttf',
};

/**
 * Where to resolve the font packages from. CommonJS (the worker, the MCP server) has a real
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

const bytes = new Map<string, Uint8Array>();

/** One font file by its slug (fonts.ts). */
export function fontFile(slug: string): Uint8Array {
  const id = FONT_FILES[slug];
  if (!id) throw new Error(`No report font is called ${slug}`);
  let b = bytes.get(slug);
  if (!b) {
    b = new Uint8Array(readFileSync(resolveFont(id)));
    bytes.set(slug, b);
  }
  return b;
}

/** Every shipped family's files, the house family first. */
export function reportFonts(): FontFiles[] {
  return FONT_FAMILIES.map((f) => ({ family: f.family, regular: fontFile(f.files.regular), bold: fontFile(f.files.bold), italic: fontFile(f.files.italic) }));
}

export function houseFonts(): FontFiles {
  return reportFonts().find((f) => f.family === HOUSE_FAMILY)!;
}
