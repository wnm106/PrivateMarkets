import { NextResponse } from 'next/server';
import { houseFontFile, HOUSE_FONT_FILES } from '@tapestrai/graphql/src/lib/report-engine/fonts-node';

/**
 * The house report theme's font files, so the browser draws a report preview with
 * exactly the files the server measured the layout with. They are open-licence font
 * files, the same for everyone, and carry no data.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ weight: string }> }) {
  const { weight } = await params;
  if (!(weight in HOUSE_FONT_FILES)) return NextResponse.json({ error: 'Unknown font' }, { status: 404 });
  const bytes = houseFontFile(weight as keyof typeof HOUSE_FONT_FILES);
  return new NextResponse(Buffer.from(bytes), {
    headers: { 'Content-Type': 'font/ttf', 'Cache-Control': 'public, max-age=86400, immutable' },
  });
}
