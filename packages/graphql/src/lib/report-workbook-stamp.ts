/**
 * What a live report workbook records about the run that made it, so the Tapestrai
 * add-in can build the same report again for another record (Run for another record).
 *
 * The report builder writes these as labelled rows on the workbook's Live settings
 * sheet; the add-in finds them by their labels in column A, so moving rows does not
 * break it. Shared by both sides, so the labels cannot drift. Pure.
 */

/** The sheet a live workbook keeps its As Of date and this stamp on. */
export const SETTINGS_SHEET_NAME = 'Live settings';

export const STAMP_LABELS = {
  record: 'Record',
  /** The Known date the figures are read as at; blank is what Tapestrai knows now. */
  known: 'Known',
  templateId: 'Template id',
  recordId: 'Record id',
  recordType: 'Record type',
  sheets: 'Report sheets',
} as const;

/** Separates the report's sheet names in the Report sheets row. Excel forbids it in a sheet name. */
export const SHEET_SEPARATOR = ' / ';

export interface ReportStamp {
  /** The report's name, as the Report row shows it. */
  reportName: string;
  templateId: string;
  recordId: string;
  recordName: string;
  recordType: string;
  /** The sheets the report wrote, in order, the settings sheet last. */
  sheets: string[];
  /** The As of on the settings sheet, YYYY-MM-DD, when it reads as a date. */
  asOf: string | null;
  /** The Known on the settings sheet, YYYY-MM-DD; null when blank (what Tapestrai knows now) or not there. */
  known: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 1899-12-30: day zero of Excel's 1900 date system. */
const EPOCH_1900 = Date.UTC(1899, 11, 30);

function asOfFrom(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 60) {
    return new Date(EPOCH_1900 + Math.floor(value) * 86_400_000).toISOString().slice(0, 10);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  return null;
}

/**
 * The stamp in a settings sheet's values (rows of cells, column A the label, column B
 * the value), or null when the sheet does not carry one.
 */
export function readReportStamp(values: unknown[][], asOfLabel = 'As of'): ReportStamp | null {
  const byLabel = new Map<string, unknown>();
  for (const row of values) {
    const label = typeof row?.[0] === 'string' ? row[0].trim() : '';
    if (label && !byLabel.has(label)) byLabel.set(label, row[1]);
  }
  const text = (label: string) => {
    const v = byLabel.get(label);
    return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  };
  const templateId = text(STAMP_LABELS.templateId);
  const recordId = text(STAMP_LABELS.recordId);
  if (!UUID.test(templateId) || !UUID.test(recordId)) return null;
  const sheets = text(STAMP_LABELS.sheets).split(SHEET_SEPARATOR.trim()).map((s) => s.trim()).filter(Boolean);
  if (!sheets.length) return null;
  return {
    reportName: text('Report'),
    templateId,
    recordId,
    recordName: text(STAMP_LABELS.record),
    recordType: text(STAMP_LABELS.recordType),
    sheets,
    asOf: asOfFrom(byLabel.get(asOfLabel)),
    known: asOfFrom(byLabel.get(STAMP_LABELS.known)),
  };
}
