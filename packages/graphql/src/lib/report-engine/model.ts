/**
 * The laid-out report: what every writer and the preview draw. Units are points
 * (1/72 inch), origin at the top left of the page. Every line of text is already
 * broken and placed; a writer never breaks or moves text. See docs/REPORT_BUILDER.md.
 */

export type FontKey = 'regular' | 'bold' | 'italic';
export type Align = 'left' | 'right' | 'center';

export interface TextStyle {
  font: FontKey;
  /** The font family (fonts.ts); the house family when not given. */
  family?: string;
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
  /** The band in the definition this box belongs to ("/body/3"), so the designer can select it on the page. */
  block?: string;
  /** A chart's axis label: a step of the scale, not a figure of the record. Right-click says how the scale is chosen. */
  axis?: boolean;
  /** A number the layout itself prints (a slide number): what right-click says it is. */
  explain?: { title: string; text: string };
  /** The native chart this box draws (Page.charts), so a writer making the chart native leaves the box out. */
  group?: string;
}

export interface RectBox {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  /** A chart's bar or marker: the figure it draws, so right-click opens it. */
  bind?: string;
  block?: string;
  group?: string;
}

/** A stroked line through points: a line chart's series, an axis. */
export interface PathBox {
  kind: 'path';
  points: Array<[number, number]>;
  stroke: string;
  width: number;
  /** Dashed, for a reference line. */
  dash?: number;
  block?: string;
  group?: string;
}

export type Box = TextBox | RectBox | PathBox;

export interface Page {
  width: number;
  height: number;
  boxes: Box[];
  /** A deck's slide: where it is in the definition, its frames' boxes, and its charts for writers that make them native. */
  slide?: string;
  frames?: Array<{ at: string; x: number; y: number; w: number; h: number }>;
  charts?: NativeChart[];
}

/** A chart a writer can make native (an editable PowerPoint chart) instead of drawing its boxes, which carry `group`. */
export interface NativeChart {
  group: string;
  x: number;
  y: number;
  w: number;
  h: number;
  chart: import('./chart-layout').ChartBlock;
}

export interface LaidReport {
  code: string;
  canvas: 'document' | 'deck' | 'workbook';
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
