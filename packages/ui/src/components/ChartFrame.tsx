'use client';

import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * The frame every chart is drawn in (docs/CHARTS.md).
 *
 * It measures the space the chart is given and hands the chart that width and
 * a height worked out from it, in pixels. The chart draws in those pixels: its
 * SVG viewBox is the size it is shown at, so 12px text is 12px, a 2px line is
 * 2px, and nothing is stretched sideways or scaled up on a wide screen. A wider
 * panel gives the plot more room between points; it never makes the type or the
 * strokes bigger.
 */
export interface ChartSize {
  width: number;
  height: number;
}

export interface ChartHeight {
  /** Height as a share of width before the limits apply. Default 0.3. */
  ratio?: number;
  /** Fewest pixels tall. Default 180. */
  min?: number;
  /** Most pixels tall. Default 280. */
  max?: number;
}

/** The height a chart of this width is drawn at. */
export function chartHeight(width: number, { ratio = 0.3, min = 180, max = 280 }: ChartHeight = {}): number {
  return Math.round(Math.min(max, Math.max(min, width * ratio)));
}

/**
 * Show every nth category label so labels keep at least `gap` pixels apart.
 * `pitch` is the pixels between neighbouring categories.
 */
export function labelStride(pitch: number, gap = 64): number {
  return pitch > 0 ? Math.max(1, Math.ceil(gap / pitch)) : 1;
}

export interface ChartFrameProps extends ChartHeight {
  /** What the chart shows, for screen readers. */
  label: string;
  /** Draws the chart's marks in pixels of the given size. */
  children: (size: ChartSize) => React.ReactNode;
  className?: string;
  /** A fixed height in pixels, for charts whose height comes from their rows (a bar per row). */
  height?: number;
}

export function ChartFrame({ label, children, className, height, ratio, min, max }: ChartFrameProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(Math.floor(node.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const drawnHeight = height ?? chartHeight(width, { ratio, min, max });
  return (
    <div ref={ref} className={className} style={{ width: '100%', minWidth: 0 }}>
      {width > 0 ? (
        <svg
          width={width}
          height={drawnHeight}
          viewBox={`0 0 ${width} ${drawnHeight}`}
          role="img"
          aria-label={label}
          style={{ display: 'block', maxWidth: '100%', overflow: 'visible' }}
        >
          {children({ width, height: drawnHeight })}
        </svg>
      ) : (
        // Before the first measure (and on the server) hold the space so the page does not jump.
        <div style={{ height: height ?? min ?? 180 }} aria-hidden="true" />
      )}
    </div>
  );
}
