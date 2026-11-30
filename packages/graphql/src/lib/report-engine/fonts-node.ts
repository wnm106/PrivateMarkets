/**
 * The house theme's fonts on the server: IBM Plex Sans, the app's own typeface
 * (SIL Open Font License), read from the installed package. Node only; the
 * browser receives laid-out pages and never measures text itself.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { FontFiles } from './typesetter';

let house: FontFiles | null = null;

export function houseFonts(): FontFiles {
  if (house) return house;
  // The worker runs packages as CommonJS (no import.meta.url); vitest and Next run them as ES modules.
  const here = typeof __filename === 'string' ? __filename : import.meta.url;
  const require = createRequire(here);
  const file = (weight: string) => new Uint8Array(readFileSync(require.resolve(`@expo-google-fonts/ibm-plex-sans/${weight}/IBMPlexSans_${weight}.ttf`)));
  house = { family: 'IBM Plex Sans', regular: file('400Regular'), bold: file('700Bold'), italic: file('400Regular_Italic') };
  return house;
}
