/**
 * The house theme's fonts on the server: Inter, the app's own typeface (SIL Open
 * Font License). Server only. The files are packed into the code
 * (house-fonts.generated.ts) because a Cloudflare Worker has no installed
 * package to read at run time. The browser draws a preview with these same bytes,
 * served by /api/reports/font/<weight>, so a line can never break differently on
 * screen than in the PDF.
 */
import { gunzipSync } from 'node:zlib';
import { PACKED_HOUSE_FONTS } from './house-fonts.generated';
import type { FontFiles } from './typesetter';

export const HOUSE_FAMILY = 'Inter';

export type HouseWeight = keyof typeof PACKED_HOUSE_FONTS;

/** The package file each weight was packed from. */
export const HOUSE_FONT_FILES: Record<HouseWeight, string> = {
  regular: PACKED_HOUSE_FONTS.regular.source,
  bold: PACKED_HOUSE_FONTS.bold.source,
  italic: PACKED_HOUSE_FONTS.italic.source,
};

const unpacked = new Map<HouseWeight, Uint8Array>();
let house: FontFiles | null = null;

export function houseFontFile(weight: HouseWeight): Uint8Array {
  let bytes = unpacked.get(weight);
  if (!bytes) {
    bytes = new Uint8Array(gunzipSync(Buffer.from(PACKED_HOUSE_FONTS[weight].gzipBase64, 'base64')));
    unpacked.set(weight, bytes);
  }
  return bytes;
}

export function houseFonts(): FontFiles {
  if (house) return house;
  house = { family: HOUSE_FAMILY, regular: houseFontFile('regular'), bold: houseFontFile('bold'), italic: houseFontFile('italic') };
  return house;
}
