/**
 * Native Excel charts for a workbook's sheets. exceljs does not write charts, so the
 * file it writes is opened again and each sheet's charts are added as DrawingML parts:
 * a drawing anchored over the chart's cells, and a chart part. When the chart reads a
 * table's rows, its categories and series point at that table's cells (with the report's
 * figures cached), so it follows them when they change; otherwise it holds the figures.
 * Either way it opens exactly as it prints and stays an editable Excel chart. Column, bar
 * and line charts only.
 */
import JSZip from 'jszip';
import type { ChartBlock } from './chart-layout';
import { excelNumberFormat } from './office-format';
import type { Theme } from './theme';
import type { WbChart, Workbook } from './workbook-model';

const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
const REL_CHART = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function textProps(family: string, size: number, color: string): string {
  return `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round(size * 100)}" b="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${esc(family)}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
}

/** The chart part: categories and values as literals, the theme's colours and the axis format. */
export function chartXml(chart: ChartBlock, theme: Theme, family: string, refs: { category?: string; series?: Array<string | null> } = {}): string {
  const fmt = esc(excelNumberFormat(chart.axisFormat) ?? 'General');
  const colorOf = (i: number) => chart.series[i]?.color ?? theme.series[i % theme.series.length];
  const catPts = `<c:ptCount val="${chart.categories.length}"/>${chart.categories.map((c, i) => `<c:pt idx="${i}"><c:v>${esc(c)}</c:v></c:pt>`).join('')}`;
  const cats = refs.category ? `<c:cat><c:strRef><c:f>${esc(refs.category)}</c:f><c:strCache>${catPts}</c:strCache></c:strRef></c:cat>` : `<c:cat><c:strLit>${catPts}</c:strLit></c:cat>`;
  const line = chart.type === 'line';
  const valOf = (i: number, pts: string) => {
    const ref = refs.series?.[i];
    return ref ? `<c:val><c:numRef><c:f>${esc(ref)}</c:f><c:numCache>${pts}</c:numCache></c:numRef></c:val>` : `<c:val><c:numLit>${pts}</c:numLit></c:val>`;
  };
  const series = chart.series
    .map((s, i) => {
      const fill = `<a:solidFill><a:srgbClr val="${colorOf(i)}"/></a:solidFill>`;
      const sp = line ? `<c:spPr><a:ln w="22225">${fill}</a:ln></c:spPr><c:marker><c:symbol val="square"/><c:size val="5"/><c:spPr>${fill}</c:spPr></c:marker>` : `<c:spPr>${fill}</c:spPr><c:invertIfNegative val="0"/>`;
      const pts = s.points.map((p, j) => (p.value === null ? '' : `<c:pt idx="${j}"><c:v>${p.value}</c:v></c:pt>`)).join('');
      const labels = chart.labels
        ? `<c:dLbls><c:numFmt formatCode="${fmt}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${textProps(family, 8, theme.colors.ink)}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`
        : '';
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${esc(s.label)}</c:v></c:tx>${sp}${labels}${cats}${valOf(i, `<c:formatCode>${fmt}</c:formatCode><c:ptCount val="${s.points.length}"/>${pts}`)}${line ? '<c:smooth val="0"/>' : ''}</c:ser>`;
    })
    .join('');
  const axes = '<c:axId val="500000001"/><c:axId val="500000002"/>';
  const stacked = chart.stack === 'stacked' && chart.series.length > 1;
  const plot = line
    ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${axes}</c:lineChart>`
    : `<c:barChart><c:barDir val="${chart.type === 'bar' ? 'bar' : 'col'}"/><c:grouping val="${stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${series}<c:gapWidth val="60"/>${stacked ? '<c:overlap val="100"/>' : ''}${axes}</c:barChart>`;
  const ruleLine = `<c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="${theme.colors.rule}"/></a:solidFill></a:ln></c:spPr>`;
  // A bar chart lists its first category at the top, as the PDF does.
  const catAx = `<c:catAx><c:axId val="500000001"/><c:scaling><c:orientation val="${chart.type === 'bar' ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${chart.type === 'bar' ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${ruleLine}${textProps(family, 8, theme.colors.muted)}<c:crossAx val="500000002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
  const valAx = `<c:valAx><c:axId val="500000002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${chart.type === 'bar' ? 'b' : 'l'}"/><c:majorGridlines>${ruleLine}</c:majorGridlines><c:numFmt formatCode="${fmt}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${textProps(family, 8, theme.colors.muted)}<c:crossAx val="500000001"/><c:crosses val="${chart.type === 'bar' ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  const legend = chart.series.length > 1 ? `<c:legend><c:legendPos val="t"/><c:overlay val="0"/>${textProps(family, 8, theme.colors.ink)}</c:legend>` : '';
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/>` +
    `<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}${catAx}${valAx}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${textProps(family, 8, theme.colors.ink)}</c:chartSpace>`
  );
}

/** The drawing part: one two-cell anchor per chart, over its cells. */
function drawingXml(charts: Array<{ chart: WbChart; rel: string; id: number }>): string {
  const anchors = charts
    .map(
      ({ chart: ch, rel, id }) =>
        `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${ch.c1 - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${ch.r1 - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:to><xdr:col>${ch.c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${ch.r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id + 1}" name="${esc(ch.chart.caption || `Chart ${id}`)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
        `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" r:id="${rel}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" xmlns:r="${NS_R}">${anchors}</xdr:wsDr>`;
}

const rels = (items: Array<{ id: string; type: string; target: string }>) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((i) => `<Relationship Id="${i.id}" Type="${i.type}" Target="${i.target}"/>`).join('')}</Relationships>`;

/** Add each sheet's charts to an .xlsx exceljs wrote. Sheets are sheet1.xml… in the workbook's order. */
export async function addCharts(bytes: Uint8Array, book: Workbook, theme: Theme, family: string): Promise<Uint8Array> {
  if (!book.sheets.some((s) => s.charts?.length)) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  let types = await zip.file('[Content_Types].xml')!.async('string');
  let chartNo = 0;
  let drawingNo = 0;
  for (const [i, sheet] of book.sheets.entries()) {
    if (!sheet.charts?.length) continue;
    const sheetPath = `xl/worksheets/sheet${i + 1}.xml`;
    const relsPath = `xl/worksheets/_rels/sheet${i + 1}.xml.rels`;
    let sheetXml = await zip.file(sheetPath)?.async('string');
    if (!sheetXml) throw new Error(`The workbook has no ${sheetPath} for sheet "${sheet.name}".`);
    drawingNo++;
    const drawingRels: Array<{ id: string; type: string; target: string }> = [];
    const placed = sheet.charts.map((chart, j) => {
      chartNo++;
      zip.file(`xl/charts/chart${chartNo}.xml`, chartXml(chart.chart, theme, family, { category: chart.categoryRef, series: chart.seriesRefs }));
      types = types.replace('</Types>', `<Override PartName="/xl/charts/chart${chartNo}.xml" ContentType="${CT_CHART}"/></Types>`);
      drawingRels.push({ id: `rId${j + 1}`, type: REL_CHART, target: `../charts/chart${chartNo}.xml` });
      return { chart, rel: `rId${j + 1}`, id: j + 1 };
    });
    zip.file(`xl/drawings/drawing${drawingNo}.xml`, drawingXml(placed));
    zip.file(`xl/drawings/_rels/drawing${drawingNo}.xml.rels`, rels(drawingRels));
    types = types.replace('</Types>', `<Override PartName="/xl/drawings/drawing${drawingNo}.xml" ContentType="${CT_DRAWING}"/></Types>`);

    // The sheet points at its drawing, in the place the schema orders it.
    const existing = await zip.file(relsPath)?.async('string');
    const relId = 'rIdTapChart1';
    const relLine = `<Relationship Id="${relId}" Type="${REL_DRAWING}" Target="../drawings/drawing${drawingNo}.xml"/>`;
    zip.file(relsPath, existing ? existing.replace('</Relationships>', `${relLine}</Relationships>`) : rels([{ id: relId, type: REL_DRAWING, target: `../drawings/drawing${drawingNo}.xml` }]));
    if (!/xmlns:r=/.test(sheetXml.slice(0, sheetXml.indexOf('>', sheetXml.indexOf('<worksheet'))))) sheetXml = sheetXml.replace('<worksheet', `<worksheet xmlns:r="${NS_R}"`);
    const tag = `<drawing r:id="${relId}"/>`;
    const before = ['<legacyDrawing', '<legacyDrawingHF', '<picture', '<oleObjects', '<controls', '<webPublishItems', '<tableParts', '<extLst', '</worksheet>'].map((t) => sheetXml!.indexOf(t)).filter((x) => x >= 0);
    const at = Math.min(...before);
    sheetXml = sheetXml.slice(0, at) + tag + sheetXml.slice(at);
    zip.file(sheetPath, sheetXml);
  }
  zip.file('[Content_Types].xml', types);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
