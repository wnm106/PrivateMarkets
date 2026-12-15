/**
 * The report fonts on the server: open-licence families (fonts.ts), each file named in
 * font-files.json by its slug. Server only.
 *
 * They are not packed into the code: the Worker compiles its whole script on every cold
 * start, and 3 MB of packed fonts that only report layout uses made every start slower.
 * The web build copies the files to the site's static files (scripts/copy-report-fonts.mjs,
 * served at /report-fonts/<slug>.ttf), and the Worker fetches one the first time a report
 * needs it. Under Node (tests, `next dev`, scripts) they are read from the installed
 * packages. The browser draws a preview with the same files, so a line can never break
 * differently on screen than in the PDF.
 *
 * A typesetter loads only the families a template's theme uses (`familiesFor`), so laying
 * out a report in the house font loads three files, not fifteen.
 */
import { FONT_FAMILIES, fontFamily, HOUSE_FAMILY } from './fonts';
import FONT_SOURCES from './font-files.json';
import type { ThemeDef } from './theme';
import type { FontFiles } from './typesetter';

export { HOUSE_FAMILY };

/** Each font file by its slug: the package file it comes from. */
export const FONT_FILES: Record<string, string> = FONT_SOURCES;

/** Where the site serves a font file (apps/web/public/report-fonts, copied at build). */
export const fontFilePath = (slug: string) => `/report-fonts/${slug}.ttf`;

const inWorker = () => typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

/** Reads a font from its installed package, under Node. */
async function fromPackage(source: string): Promise<Uint8Array> {
  // Hidden from the bundler: the Worker never takes this path, and must not carry the files.
  const { createRequire } = await import(/* webpackIgnore: true */ 'node:module');
  const { readFileSync } = await import(/* webpackIgnore: true */ 'node:fs');
  const { pathToFileURL } = await import(/* webpackIgnore: true */ 'node:url');
  const need = createRequire(pathToFileURL(`${process.cwd()}/`).href);
  return new Uint8Array(readFileSync(need.resolve(source)));
}

/** The Worker's static files (wrangler.jsonc names the binding ASSETS), as OpenNext keeps them. */
function assets(): { fetch: (url: string) => Promise<Response> } | undefined {
  const context = (globalThis as Record<symbol, { env?: { ASSETS?: { fetch: (url: string) => Promise<Response> } } } | undefined>)[Symbol.for('__cloudflare-context__')];
  return context?.env?.ASSETS;
}

/** Reads a font from the site's static files, in the Worker. */
async function fromSite(slug: string): Promise<Uint8Array> {
  const binding = assets();
  const origin = process.env.NEXT_PUBLIC_APP_URL;
  if (!binding && !origin) throw new Error('Neither the static files nor NEXT_PUBLIC_APP_URL are at hand, so the report fonts cannot be read');
  const response = binding ? await binding.fetch(new URL(fontFilePath(slug), 'https://assets.local').href) : await fetch(new URL(fontFilePath(slug), origin));
  if (!response.ok) throw new Error(`Report font ${slug} could not be read (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

const loaded = new Map<string, Promise<Uint8Array>>();

/** One font file by its slug (fonts.ts), loaded on first use and kept. */
export function fontFile(slug: string): Promise<Uint8Array> {
  const source = FONT_FILES[slug];
  if (!source) return Promise.reject(new Error(`No report font is called ${slug}`));
  let bytes = loaded.get(slug);
  if (!bytes) {
    bytes = inWorker() ? fromSite(slug) : fromPackage(source);
    bytes.catch(() => loaded.delete(slug));
    loaded.set(slug, bytes);
  }
  return bytes;
}

/** One family's three files. */
export async function familyFonts(family: string): Promise<FontFiles> {
  const info = fontFamily(family);
  const [regular, bold, italic] = await Promise.all([fontFile(info.files.regular), fontFile(info.files.bold), fontFile(info.files.italic)]);
  return { family: info.family, regular, bold, italic };
}

/** The families a theme draws in: the house family first, then the theme's own and its styles'. */
export function familiesFor(theme: ThemeDef | undefined): string[] {
  const names = new Set<string>([HOUSE_FAMILY]);
  if (theme?.family) names.add(fontFamily(theme.family).family);
  for (const s of Object.values(theme?.styles ?? {})) if (s?.family) names.add(fontFamily(s.family).family);
  return [...names];
}

/** The files of the families given (by default every shipped family), the house family first. */
export function reportFonts(names: string[] = FONT_FAMILIES.map((f) => f.family)): Promise<FontFiles[]> {
  const ordered = [HOUSE_FAMILY, ...names.filter((n) => n !== HOUSE_FAMILY)];
  return Promise.all(ordered.map(familyFonts));
}

export function houseFonts(): Promise<FontFiles> {
  return familyFonts(HOUSE_FAMILY);
}
