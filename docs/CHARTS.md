# Charts

How a chart is sized and drawn so it looks right in a narrow card and across a 1920px panel. Read this before you add or change a chart on any page or surface.

## The problem this prevents

A chart drawn in a fixed SVG box (say `viewBox="0 0 960 200"`) and then fitted to its panel goes wrong two ways:

- **Stretched.** With `preserveAspectRatio="none"` and a fixed CSS height, a 1900px panel pulls the drawing 2x sideways and not at all upwards. Axis labels come out wide and spaced (`Q 4 ' 2 4`), lines come out thin and flat, and bars come out as wide slabs.
- **Scaled.** With `width: 100%; height: auto`, the whole drawing grows with the panel. At 1920px a chart designed for 760px is drawn at 2.5x: 12px labels become 30px and a 2px line becomes 5px. In a narrow card it shrinks the other way, below 12px.

Both happen because the chart was drawn for one width and shown at another.

## The rule

**Draw the chart in pixels at the size it is shown.** One SVG unit is one screen pixel. Type and strokes keep their size on every screen; a wider panel gives the plot more room between points and nothing else.

Use `ChartFrame` from `@tapestrai/ui`. It measures the space it is given and hands your chart the width and height to draw in:

```tsx
import { ChartFrame, labelStride } from '@tapestrai/ui';

<ChartFrame label="Capital called as a share of commitments">
  {({ width, height }) => {
    const slot = (width - left - right) / labels.length;
    const stride = labelStride(slot);           // show every nth label, at least 64px apart
    const y = (v: number) => top + (height - top - bottom) * (1 - v / peak);
    return <>{/* gridlines, marks and labels in pixels */}</>;
  }}
</ChartFrame>
```

- Lay out from `width` and `height`. Never from a constant width you then scale.
- Never use `preserveAspectRatio="none"` on a chart. `npm run guard` refuses it.
- Never size a chart's SVG with `width: 100%; height: auto` or a fixed CSS height. The frame sets both.
- Set font sizes in the SVG or its classes at 12px or more. Because one unit is one pixel, that is what is shown.
- A sparkline or a small trend with a fixed `width` and `height` equal to its `viewBox` already draws 1:1 and needs no frame.

## Height

The height follows the width within limits, so a chart is never a thin ribbon on a wide screen nor a tall block in a card.

| Chart | Height |
| --- | --- |
| Default (`ChartFrame` with no options) | 30% of the width, at least 180px, at most 280px |
| A chart beside another chart or a rail | `min={200} max={280}` |
| A chart whose height comes from its data, such as a bar per row, or a diverging chart with a fixed scale | `height={rows * rowHeight + padding}`, or a fixed `height` |

Do not go below 160px for a time series or above about 360px for any chart. A chart that needs more height than that is too dense: split it, or show it as a table.

## Width

Width comes from the layout, and a chart takes the full width of its panel. What changes with width is spacing:

- **Category labels** thin out by `labelStride(pitch, gap)`, so labels stay at least `gap` pixels apart (64 by default). Count the stride back from the newest category so the latest quarter is always labelled.
- **Bars** keep a maximum width (about 28 to 44px) and a share of their slot (about 55 to 70%). A wide panel gives bars more space between them, not fatter bars.
- **Figures printed on bars** show only when the slot is wide enough to carry them (about 56px). Put them in a `<title>` either way, so they show on hover.
- **Lines** keep a 2 to 2.5px stroke.

When a chart has few points and the panel is wide (fewer than about six categories across more than 1100px), put it beside something rather than across the full row: in the `fs-main` two-column layout with its table or roll-forward, or in an `x-charts` grid with a second chart. Do not add a section to make room; follow `docs/NAVIGATION.md` for what can share the panel.

## Checking it

- The acceptance script (`apps/web/lib/surface-builder/acceptance.ts`) has a line **Charts drawn at their shown size**. It fails any SVG wider than 120px whose drawing is stretched or scaled more than 10% from its `viewBox`. Run it at 1440x900 and 1920x1080 as for every surface.
- `npm run guard` fails any added `preserveAspectRatio="none"` in a `.tsx` or `.jsx` file under `apps/`, `packages/` or `surfaces/`. A drawing that is meant to stretch (a background, not a chart) says so on the same line: `// guard: stretch-ok <reason>`.

## Where the charts are

| Chart | File |
| --- | --- |
| Fund page: NAV by quarter, Capital called as a share of commitments, Calls and distributions by quarter | `apps/web/components/funds/FundSurface.tsx` (`Chart`) |
| Deal performance: cumulative gross and net profit | `apps/web/components/allocation/DealPerformance.tsx` (`ProfitChart`) |
| OCIO pacing: annual deployment vs target, cumulative deployment | `surfaces/ocio/src/components/PacingTab.tsx` |
| Investor capital by quarter | `surfaces/investors/src/components/Detail.tsx` (`FlowChart`) |
| Report narrative charts | `apps/web/components/reporting/NarrativeChart.tsx`: fixed width that only shrinks, so text can fall below 12px in a narrow column. Move it to `ChartFrame` when it is next changed. |
