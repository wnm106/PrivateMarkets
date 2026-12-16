/**
 * The PowerPoint writer (pptxgenjs, MIT). Every box is placed where the layout put it:
 * text as editable text boxes with the layout's own line breaks and PowerPoint's
 * wrapping off, so lines break where they do in the PDF; rectangles and rules as
 * shapes. A deck's charts are written as native PowerPoint charts with their data
 * embedded, so they stay editable; their drawn boxes are left out. Kerning is turned
 * off (pptxgenjs's defaults kern text of 12pt and up). Node only.
 * See docs/REPORT_BUILDER_SPIKE.md for the fidelity this was measured to.
 */
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { officeNumberFormat } from './office-format';
export { officeNumberFormat } from './office-format';
import type { ChartBlock } from './chart-layout';
import type { LaidReport, NativeChart, TextBox } from './model';
import type { Theme } from './theme';
import { officeFont } from './fonts';
import type { FontFiles } from './typesetter';

const IN = (pt: number) => pt / 72;

function addNativeChart(pptx: PptxGenJS, slide: PptxGenJS.Slide, native: NativeChart, theme: Theme, family: string) {
  const c: ChartBlock = native.chart;
  const colors = c.series.map((s, i) => s.color ?? theme.series[i % theme.series.length]);
  const fmt = officeNumberFormat(c.axisFormat, { axis: true });
  const S = theme.styles;
  const common: Record<string, unknown> = {
    x: IN(native.x),
    y: IN(native.y),
    w: IN(native.w),
    h: IN(native.h),
    fontFace: family,
    catAxisLabelFontFace: family,
    valAxisLabelFontFace: family,
    dataLabelFontFace: family,
    legendFontFace: family,
    catAxisLabelFontSize: S.small.size,
    valAxisLabelFontSize: S.small.size,
    dataLabelFontSize: S.small.size,
    legendFontSize: S.small.size,
    catAxisLabelColor: theme.colors.muted,
    valAxisLabelColor: theme.colors.muted,
    dataLabelColor: theme.colors.ink,
    valAxisLabelFormatCode: fmt,
    dataLabelFormatCode: officeNumberFormat(c.axisFormat, { hideZero: true }),
    valGridLine: { color: theme.colors.rule, size: 0.5 },
    catGridLine: { style: 'none' },
    valAxisLineShow: false,
    showLegend: c.series.length > 1 && c.type !== 'waterfall',
    legendPos: 't',
    showValue: c.labels,
    showTitle: false,
  };
  const labels = c.categories;
  if (c.type === 'waterfall') {
    // PowerPoint's own waterfall is not in the open format pptxgenjs writes: a stacked column
    // with an invisible base series draws the same bridge, with every step's figure as data.
    const base: number[] = [];
    const up: number[] = [];
    const down: number[] = [];
    let run = 0;
    c.series[0].points.forEach((p, i) => {
      const kind = c.stepKinds?.[i] ?? 'change';
      const v = p.value ?? 0;
      if (kind !== 'change') {
        run = p.value ?? run;
        base.push(0);
        up.push(run);
        down.push(0);
        return;
      }
      const from = run;
      run += v;
      base.push(Math.min(from, run));
      up.push(v >= 0 ? v : 0);
      down.push(v < 0 ? -v : 0);
    });
    slide.addChart(
      pptx.ChartType.bar,
      [
        { name: 'Base', labels, values: base },
        { name: 'Rise', labels, values: up },
        { name: 'Fall', labels, values: down },
      ],
      { ...common, barDir: 'col', barGrouping: 'stacked', chartColors: ['FFFFFF', theme.series[0], theme.series[5 % theme.series.length]], showValue: false, barGapWidthPct: 60 } as PptxGenJS.IChartOpts,
    );
    return;
  }
  // PowerPoint draws a bar chart's first category at the bottom; reversing keeps ours at the top, the axis below.
  const flip = c.type === 'bar';
  const order = <T,>(xs: T[]) => (flip ? [...xs].reverse() : xs);
  const data = c.series.map((s) => ({ name: s.label, labels: order(labels), values: order(s.points.map((p) => p.value ?? 0)) }));
  if (c.type === 'line') {
    slide.addChart(pptx.ChartType.line, data, { ...common, chartColors: colors, lineSize: 2, lineDataSymbol: 'square', lineDataSymbolSize: 5 } as PptxGenJS.IChartOpts);
    return;
  }
  slide.addChart(pptx.ChartType.bar, data, {
    ...common,
    barDir: c.type === 'bar' ? 'bar' : 'col',
    barGrouping: c.stack === 'stacked' ? 'stacked' : 'clustered',
    chartColors: colors,
    dataLabelPosition: c.stack === 'stacked' ? 'ctr' : 'outEnd',
    // Labels inside stacked segments are on the series colour: the theme's text-on-accent colour.
    ...(c.stack === 'stacked' ? { dataLabelColor: theme.colors.onAccent } : {}),
    barGapWidthPct: 50,
  } as PptxGenJS.IChartOpts);
}

function textOptions(box: TextBox, family: string): Record<string, unknown> {
  return {
    x: IN(box.x),
    y: IN(box.y),
    w: IN(box.w + 2),
    h: IN(Math.max(box.h, box.style.lineHeight)),
    margin: 0,
    fontFace: officeFont(box.style.family ?? family),
    fontSize: box.style.size,
    bold: box.style.font === 'bold',
    italic: box.style.font === 'italic',
    color: box.style.color,
    align: box.style.align,
    valign: 'top',
    lineSpacing: box.style.lineHeight,
    paraSpaceBefore: 0,
    paraSpaceAfter: 0,
    fit: 'none',
    wrap: false,
  };
}

/**
 * Write a laid-out deck (or any laid-out report) as a .pptx. `theme` colours the native
 * charts; `nativeCharts: false` draws charts as shapes instead, identical to the PDF.
 */
export async function writePptx(
  report: LaidReport,
  fonts: FontFiles | FontFiles[],
  theme: Theme,
  info: { title: string; subject?: string },
  opts: { nativeCharts?: boolean } = {},
): Promise<Uint8Array> {
  const family = (Array.isArray(fonts) ? fonts[0] : fonts).family;
  // Charts draw in the theme's chart text family, under its Office name.
  const chartFamily = officeFont(theme.styles.small.family ?? family);
  const native = opts.nativeCharts ?? true;
  const pptx = new PptxGenJS();
  const first = report.pages[0] ?? { width: 960, height: 540 };
  pptx.defineLayout({ name: 'REPORT', width: IN(first.width), height: IN(first.height) });
  pptx.layout = 'REPORT';
  pptx.title = info.title;
  pptx.subject = info.subject ?? '';
  pptx.company = 'Tapestrai';
  for (const page of report.pages) {
    const slide = pptx.addSlide();
    const natives = native ? page.charts ?? [] : [];
    const skip = new Set(natives.map((n) => n.group));
    for (const box of page.boxes) {
      if (box.group && skip.has(box.group)) continue;
      if (box.kind === 'rect') {
        slide.addShape(pptx.ShapeType.rect, { x: IN(box.x), y: IN(box.y), w: IN(box.w), h: IN(Math.max(box.h, 0.25)), fill: { color: box.fill }, line: { type: 'none' } as any });
        continue;
      }
      if (box.kind === 'path') {
        for (let i = 1; i < box.points.length; i++) {
          const [x1, y1] = box.points[i - 1];
          const [x2, y2] = box.points[i];
          slide.addShape(pptx.ShapeType.line, {
            x: IN(Math.min(x1, x2)),
            y: IN(Math.min(y1, y2)),
            w: IN(Math.max(0.01, Math.abs(x2 - x1))),
            h: IN(Math.max(0.01, Math.abs(y2 - y1))),
            flipV: (x2 - x1) * (y2 - y1) < 0,
            line: { color: box.stroke, width: box.width, ...(box.dash ? { dashType: 'dash' } : {}) },
          } as any);
        }
        continue;
      }
      if (!box.lines.some((l) => l.text)) continue;
      // Our line breaks, one run per line, with PowerPoint's own wrapping off.
      const runs = box.lines.map((l, i) => ({ text: l.text, options: { breakLine: i < box.lines.length - 1 } }));
      slide.addText(runs as any, textOptions(box, family) as any);
    }
    for (const n of natives) addNativeChart(pptx, slide, n, theme, chartFamily);
  }
  const zip = await JSZip.loadAsync((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/(presentation|slideMasters\/.*|slideLayouts\/.*|slides\/.*)\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name)!.async('string')).replace(/kern="\d+"/g, 'kern="0"'));
  }
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
