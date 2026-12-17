#!/usr/bin/env node
/**
 * Builds the Outlook add-in into the web app's public folder, so the web app serves
 * it at <origin>/outlook/addin/ beside /api/graphql and the /excel/connect sign-in page
 * (opened with ?app=outlook). See docs/CRM.md.
 *
 *   node scripts/build.mjs            build once
 *   node scripts/build.mjs --watch    rebuild on change
 *
 * Environment:
 *   OUTLOOK_ADDIN_ORIGIN  the web app's origin the manifest points at.
 *                         Falls back to EXCEL_ADDIN_ORIGIN, NEXT_PUBLIC_APP_URL, then https://localhost:3000.
 *   OUTLOOK_ADDIN_ID      the manifest's GUID. Give each environment its own.
 *   OUTLOOK_ADDIN_NAME    the name shown in Outlook (default "Tapestrai CRM").
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outdir = join(root, '..', 'web', 'public', 'outlook', 'addin');
// The icons are the Excel add-in's: one brand, one set of files.
const icons = join(root, '..', 'excel-addin', 'assets');
const watch = process.argv.includes('--watch');

/** The production add-in's id. Change it only to make Outlook treat this as a different add-in. */
const DEFAULT_ADDIN_ID = 'b7c1f2a4-6d3e-4f58-9a21-3c8e5d7f0b14';

function originFromEnv() {
  const raw = (process.env.OUTLOOK_ADDIN_ORIGIN || process.env.EXCEL_ADDIN_ORIGIN || process.env.NEXT_PUBLIC_APP_URL || 'https://localhost:3000').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`OUTLOOK_ADDIN_ORIGIN is not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:') console.warn(`outlook-addin: ${url.origin} is not https. Outlook loads add-ins only over https.`);
  return url.origin;
}

function xml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const origin = originFromEnv();
const addinId = (process.env.OUTLOOK_ADDIN_ID || DEFAULT_ADDIN_ID).trim();
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(addinId)) {
  throw new Error(`OUTLOOK_ADDIN_ID must be a GUID: ${addinId}`);
}
const displayName = (process.env.OUTLOOK_ADDIN_NAME || 'Tapestrai CRM').trim().slice(0, 125);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = `${pkg.version}.0`.split('.').slice(0, 4).join('.');

function writeStatic(buildId) {
  mkdirSync(join(outdir, 'assets'), { recursive: true });
  const fill = (text) => text
    .replaceAll('__BUILD__', buildId)
    .replaceAll('__ORIGIN__', origin)
    .replaceAll('__ADDIN_ID__', addinId)
    .replaceAll('__VERSION__', version)
    .replaceAll('__DISPLAY_NAME__', xml(displayName));
  for (const file of ['taskpane.html', 'taskpane.css']) {
    writeFileSync(join(outdir, file), fill(readFileSync(join(root, 'static', file), 'utf8')));
  }
  writeFileSync(join(outdir, 'manifest.xml'), fill(readFileSync(join(root, 'static', 'manifest.template.xml'), 'utf8')));
  for (const icon of readdirSync(icons)) {
    if (/^icon-\d+\.png$/.test(icon)) copyFileSync(join(icons, icon), join(outdir, 'assets', icon));
  }
}

const options = {
  entryPoints: [join(root, 'src', 'taskpane.ts')],
  outfile: join(outdir, 'taskpane.js'),
  bundle: true,
  format: 'iife',
  // Outlook's web views: Edge WebView2 on Windows, WKWebView on Mac, the browser on the web.
  target: ['es2019'],
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'info',
};

rmSync(outdir, { recursive: true, force: true });
writeStatic(Date.now().toString(36));

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
  console.log(`outlook-addin: watching. Serving from ${origin}/outlook/addin/`);
} else {
  await esbuild.build(options);
  console.log(`outlook-addin: built for ${origin}. Manifest: ${origin}/outlook/addin/manifest.xml`);
}
