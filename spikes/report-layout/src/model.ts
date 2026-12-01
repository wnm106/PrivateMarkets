/**
 * The laid-out report: what every writer draws. Units are points (1/72 inch),
 * origin at the top left of the page. Every line of text is already broken and
 * placed; a writer never breaks or moves text.
 */

export type FontKey = 'regular' | 'bold' | 'italic';
export type Align = 'left' | 'right' | 'center';

export interface TextStyle {
  font: FontKey;
  size: number;
  /** Exact distance between baselines, in points. Every writer sets this exactly. */
  lineHeight: number;
  color: string; // hex without #
  align: Align;
}

export interface LaidLine {
  text: string;
  /** Left edge of the line's ink box (after alignment), absolute. */
  x: number;
  /** Baseline, absolute. */
  baseline: number;
  /** Advance width of the line as measured. */
  width: number;
}

export interface TextBox {
  kind: 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  style: TextStyle;
  lines: LaidLine[];
  /** The text before it was broken, for writers that let the application break lines. */
  source: string;
  /** Binding key: what right-click would open. */
  bind?: string;
}

export interface RectBox {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

export type Box = TextBox | RectBox;

export interface Page {
  width: number;
  height: number;
  boxes: Box[];
}

export interface LaidReport {
  code: string;
  canvas: 'document' | 'deck';
  pages: Page[];
}
