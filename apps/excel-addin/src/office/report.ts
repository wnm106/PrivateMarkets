import { planSheetSwap, readReportStamp, SETTINGS_SHEET_NAME, type ReportStamp } from '../lib/report-run';

/** Reading a report workbook's stamp, and swapping its sheets for another record's. */

/** The template and record this workbook's report was built from, or null when it is not a report workbook. */
export async function readStamp(): Promise<ReportStamp | null> {
  try {
    return await Excel.run(async (context) => {
      const sheet = context.workbook.worksheets.getItemOrNullObject(SETTINGS_SHEET_NAME);
      await context.sync();
      if (sheet.isNullObject) return null;
      const range = sheet.getRange('A1:B40');
      range.load('values');
      await context.sync();
      return readReportStamp(range.values);
    });
  } catch {
    return null;
  }
}

/** Excel 2021 and later, and Microsoft 365, can insert sheets from a file. */
export function canInsertSheets(): boolean {
  try {
    return Office.context.requirements.isSetSupported('ExcelApi', '1.13');
  } catch {
    return false;
  }
}

const PLACEHOLDER = 'Tapestry (rebuilding)';

/**
 * Delete the report's sheets and insert the new report's in their place. The person's
 * own sheets stay; a formula of theirs that pointed into a deleted sheet shows #REF!.
 */
export async function swapReportSheets(stamp: ReportStamp, file: { xlsx: string; sheets: string[] }): Promise<void> {
  await Excel.run(async (context) => {
    const sheets = context.workbook.worksheets;
    sheets.load('items/name');
    await context.sync();
    const plan = planSheetSwap(sheets.items.map((s) => s.name), stamp.sheets, file.sheets);
    if (plan.clashes.length) {
      throw new Error(`Rename your sheet${plan.clashes.length > 1 ? 's' : ''} ${plan.clashes.map((n) => `"${n}"`).join(', ')} first: the report writes a sheet of that name.`);
    }
    const placeholder = plan.needsPlaceholder ? sheets.add(PLACEHOLDER) : null;
    if (placeholder) placeholder.activate();
    else sheets.getItem(sheets.items.find((s) => !plan.remove.includes(s.name))!.name).activate();
    for (const name of plan.remove) sheets.getItem(name).delete();
    await context.sync();
    context.workbook.insertWorksheetsFromBase64(file.xlsx, plan.position.type === 'After'
      ? { positionType: 'After', relativeTo: plan.position.relativeTo }
      : { positionType: 'Beginning' });
    await context.sync();
    sheets.getItem(file.sheets[0]).activate();
    placeholder?.delete();
    await context.sync();
  });
}
