import { SHORT_NAME, SHORT_NAME_COMMENT, SHORT_NAME_FORMULA, QUALIFIED_FUNCTION, LEGACY_FUNCTION_NAMESPACE, FUNCTION_ID, parseTapFormula, tapCellsToReenter } from '../lib/formula';

/** The TAP name as the add-in wrote it before the namespace became TAPESTRAI. */
const LEGACY_QUALIFIED_FUNCTION = `${LEGACY_FUNCTION_NAMESPACE}.${FUNCTION_ID}`;
import { cellAddressAt, referenceKey, referencesIn, type SelectedCell } from '../lib/overrides';

/** Workbook actions the pane takes. Each is one Excel.run. */

/**
 * Make =TAP(...) work in this workbook by adding the TAP name (a LAMBDA over
 * TAPESTRAI.TAP). A TAP name the add-in wrote over the old TAPESTRAI.TAP is pointed at
 * TAPESTRAI.TAP. A TAP name the workbook already has for something else is left alone.
 * True when =TAP can be used.
 */
export async function ensureShortName(): Promise<boolean> {
  try {
    return await Excel.run(async (context) => {
      const existing = context.workbook.names.getItemOrNullObject(SHORT_NAME);
      existing.load('formula');
      await context.sync();
      if (!existing.isNullObject) {
        const formula = String(existing.formula || '').toUpperCase();
        if (formula.includes(QUALIFIED_FUNCTION)) return true;
        if (!formula.includes(LEGACY_QUALIFIED_FUNCTION)) return false;
        existing.formula = SHORT_NAME_FORMULA;
        await context.sync();
        return true;
      }
      context.workbook.names.add(SHORT_NAME, SHORT_NAME_FORMULA, SHORT_NAME_COMMENT);
      await context.sync();
      return true;
    });
  } catch {
    // LAMBDA names need a recent Excel. =TAPESTRAI.TAP works everywhere the add-in does.
    return false;
  }
}

export async function hasShortName(): Promise<boolean> {
  try {
    return await Excel.run(async (context) => {
      const existing = context.workbook.names.getItemOrNullObject(SHORT_NAME);
      existing.load('formula');
      await context.sync();
      return !existing.isNullObject && String(existing.formula || '').toUpperCase().includes(QUALIFIED_FUNCTION);
    });
  } catch {
    return false;
  }
}

export async function insertFormula(formula: string): Promise<string> {
  return Excel.run(async (context) => {
    const cell = context.workbook.getActiveCell();
    cell.formulas = [[formula]];
    cell.load('address');
    await context.sync();
    return cell.address;
  });
}

export async function activeCellFormula(): Promise<{ address: string; formula: string } | null> {
  try {
    return await Excel.run(async (context) => {
      const cell = context.workbook.getActiveCell();
      cell.load(['address', 'formulas']);
      await context.sync();
      const formula = cell.formulas?.[0]?.[0];
      return { address: cell.address, formula: typeof formula === 'string' ? formula : '' };
    });
  } catch {
    return null;
  }
}

/** Most cells one sheet is scanned over for TAP cells to write again. */
const MAX_SCAN = 200_000;

/**
 * Write again every TAP cell Excel read before the add-in loaded (it shows #NAME?,
 * or =@TAPESTRAI.TAP / _xldudf_ in the formula bar), as =TAP(...) when the workbook
 * has the TAP name, and every cell still calling the old TAPESTRY namespace under
 * TAPESTRAI. That is what typing into each cell did by hand. Returns how many.
 */
export async function reenterTapCells(): Promise<number> {
  const useShortName = await hasShortName();
  return Excel.run(async (context) => {
    const sheets = context.workbook.worksheets;
    sheets.load('items/name');
    await context.sync();
    const used = sheets.items.map((sheet) => {
      const range = sheet.getUsedRangeOrNullObject();
      range.load(['rowCount', 'columnCount']);
      return range;
    });
    await context.sync();
    const scanned = used.filter((range) => !range.isNullObject && range.rowCount * range.columnCount <= MAX_SCAN);
    for (const range of scanned) range.load(['formulas', 'values']);
    await context.sync();
    let count = 0;
    for (const range of scanned) {
      for (const cell of tapCellsToReenter(range.formulas, range.values, useShortName)) {
        range.getCell(cell.row, cell.column).formulas = [[cell.formula]];
        count += 1;
      }
    }
    if (count) await context.sync();
    return count;
  });
}

/** Write again any TAP cell Excel could not read, then recalculate every formula, so each TAP cell asks again. */
export async function recalculateAll(): Promise<void> {
  await reenterTapCells().catch((error) => console.error('TAP cells could not be written again:', error));
  await Excel.run(async (context) => {
    context.workbook.application.calculate(Excel.CalculationType.full);
    await context.sync();
  });
}

export async function onSelectionChanged(handler: () => void): Promise<void> {
  try {
    await Excel.run(async (context) => {
      context.workbook.onSelectionChanged.add(async () => { handler(); });
      await context.sync();
    });
  } catch {
    /* Older Excel: the pane still has its Edit button. */
  }
}

/** Most cells the pane reads from one selection. A whole column is refused rather than read. */
const MAX_SELECTION = 5000;

/**
 * The TAP cells in the selection, what each shows, and the value of every cell their
 * formulas point at, so the pane knows which value each one is.
 */
export async function readSelectedTapCells(max: number): Promise<{ cells: SelectedCell[]; references: Map<string, unknown>; more: boolean }> {
  return Excel.run(async (context) => {
    const range = context.workbook.getSelectedRange();
    range.load(['address', 'rowCount', 'columnCount']);
    await context.sync();
    if (range.rowCount * range.columnCount > MAX_SELECTION) {
      throw new Error(`Select at most ${MAX_SELECTION} cells.`);
    }
    range.load(['formulas', 'values']);
    await context.sync();

    const cells: SelectedCell[] = [];
    let more = false;
    range.formulas.forEach((row, r) => row.forEach((formula, c) => {
      if (!parseTapFormula(formula)) return;
      if (cells.length >= max) { more = true; return; }
      cells.push({ address: cellAddressAt(range.address, r, c), formula, value: range.values[r][c] });
    }));

    const references = new Map<string, unknown>();
    const reads = referencesIn(cells).map((reference) => {
      const sheet = reference.sheet
        ? context.workbook.worksheets.getItem(reference.sheet)
        : context.workbook.worksheets.getActiveWorksheet();
      const cell = sheet.getRange(reference.address);
      cell.load('values');
      return { key: referenceKey(reference), cell };
    });
    if (reads.length) await context.sync();
    for (const read of reads) references.set(read.key, read.cell.values?.[0]?.[0] ?? null);
    return { cells, references, more };
  });
}
