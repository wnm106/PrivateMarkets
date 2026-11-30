/**
 * The laid-out report: what every writer and the preview draw. Units are points
 * (1/72 inch), origin at the top left of the page. Every line of text is already
 * broken and placed; a writer never breaks or moves text. See docs/REPORT_BUILDER.md.
 */

export type FontKey = 'regular' | 'bold' | 'italic';
export type Align = 'left' | 'right' | 'center';

export interface TextStyle {
  font: FontKey;
  size: number;
  /** Exact distance between baselines, in points. Every writer sets this exactly. */
  lineHeight: number;
  /** Hex colour without #. */
  color: string;
  align: Align;
}

export interface LaidLine {
  text: string;
  /** Left edge of the line after alignment, absolute. */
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
  /** The text before it was broken. */
  source: string;
  /** Binding key: what right-click opens. */
  bind?: string;
  /** Where in the definition this text's formula is, for the designer's formula bar: "/body/3/items/1/value". */
  origin?: string;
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

/** What the layout did, for the run's checks. */
export interface LayoutEvents {
  tableContinued: number;
  groupsMoved: number;
  widowsAvoided: number;
  headingsMoved: number;
  shrunk: number;
  overflow: number;
}

export const noEvents = (): LayoutEvents => ({ tableContinued: 0, groupsMoved: 0, widowsAvoided: 0, headingsMoved: 0, shrunk: 0, overflow: 0 });
