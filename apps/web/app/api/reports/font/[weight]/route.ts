import { NextResponse } from 'next/server';
import { fontFile, FONT_FILES } from '@tapestrai/graphql/src/lib/report-engine/fonts-node';

/**
 * The report fonts' files, by slug (report-engine/fonts.ts: `regular`, `serif-bold`,
 * `mono-italic`...), so the browser draws a report preview with exactly the files the
 * server measured the layout with. They are open-licence font files, the same for
 * everyone, and carry no data.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ weight: string }> }) {
  const { weight: slug } = await params;
  if (!(slug in FONT_FILES)) return NextResponse.json({ error: 'Unknown font' }, { status: 404 });
  return new NextResponse(Buffer.from(fontFile(slug)), {
    headers: { 'Content-Type': 'font/ttf', 'Cache-Control': 'public, max-age=86400, immutable' },
  });
}
