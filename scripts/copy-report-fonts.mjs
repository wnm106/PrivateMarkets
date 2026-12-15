// Run before the web build and dev server (apps/web prebuild, predev).
//
// Copies the report fonts' files (packages/graphql/src/lib/report-engine/font-files.json)
// from their installed packages into apps/web/public/report-fonts/<slug>.ttf. They are
// served from there as static files: the browser previews reports with them, and the
// Worker reads them through its ASSETS binding when it lays out a report
// (report-engine/fonts-node.ts). They used to be packed into the code, 3 MB the Worker
// compiled on every cold start. The copies are not committed (.gitignore).
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const engine = new URL('../packages/graphql/src/lib/report-engine/', import.meta.url);
const need = createRequire(new URL('fonts-node.ts', engine));
const files = JSON.parse(readFileSync(new URL('font-files.json', engine), 'utf8'));
const out = new URL('../apps/web/public/report-fonts/', import.meta.url);
mkdirSync(out, { recursive: true });
for (const [slug, source] of Object.entries(files)) copyFileSync(need.resolve(source), new URL(`${slug}.ttf`, out));
console.log(`Copied ${Object.keys(files).length} report fonts to apps/web/public/report-fonts`);
