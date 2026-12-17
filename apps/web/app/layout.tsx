import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { AppChrome } from '@/components/layout/AppChrome';
import { AuthSync } from '@/components/auth/AuthSync';
import { LongPress } from '@/components/layout/LongPress';
import { loadAppNav } from '@/lib/surface-access-server';
import 'katex/dist/katex.min.css';
import '../styles/globals.css';

// Single UI face: Inter has tabular numerals and stays legible at 11-13px in dense grids.
// The files are committed (app/fonts) and loaded with next/font/local, not downloaded from
// Google at build time. The font class name is a hash of the font's CSS; with the Google
// loader the server render and the browser stylesheet could be built with different hashes,
// so <html> carried a class the stylesheet never defined, --font-inter was empty, and text
// fell back to the browser's default serif.
const inter = localFont({
  src: [
    { path: './fonts/inter-latin-ext-wght-normal.woff2', weight: '100 900', style: 'normal' },
    { path: './fonts/inter-latin-wght-normal.woff2', weight: '100 900', style: 'normal' },
  ],
  variable: '--font-inter',
  display: 'swap',
  fallback: ['Segoe UI', 'system-ui', 'sans-serif'],
});

const ibmPlexMono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-700-normal.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-ibm-plex-mono',
  display: 'swap',
  fallback: ['Menlo', 'Monaco', 'monospace'],
});

export const metadata: Metadata = {
  title: 'tapestr.ai',
  description: 'Bi-temporal financial Master Data Management platform for private markets investments',
};

// viewportFit 'cover' lets the page reach under the iPhone's notch and home bar;
// .app-frame pads itself back in with the safe-area insets.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nav = await loadAppNav();
  return (
    <html lang="en" className={`${inter.variable} ${ibmPlexMono.variable}`}>
      <body>
        <AuthSync />
        <LongPress />
        <AppChrome surfaceLinks={nav.surfaceLinks} enabledToolHrefs={nav.enabledToolHrefs} recordSurfaces={nav.recordSurfaces}>{children}</AppChrome>
      </body>
    </html>
  );
}
