import { parseTapFormula, SHORT_NAME, SHORT_NAMES, shortNameStateFor, tapCellsToReenter } from '../lib/formula';
import { cellAddressAt, referenceKey, referencesIn, type SelectedCell } from '../lib/overrides';

/** Workbook actions the pane takes. Each is one Excel.run. */

/**
 * Make the short names work in this workbook: TAP (a LAMBDA over TAPESTRAI.TAP that takes
 * the as-of and the Known) and TAPROW, TAPROWS, TAPCOUNT over the table functions. A name
 * an earlier add-in wrote (TAP with three arguments, or over the old TAPESTRY namespace) is
 * rewritten; its cells keep working, since the added arguments are optional. A name the
 * workbook already has for something else is left alone. Returns the short names that work.
 */
export async function ensureShortNames(): Promise<Set<string>> {
  const working = new Set<string>();
  try {
    await Excel.run(async (context) => {
      const existing = SHORT_NAMES.map((item) => {
        const name = context.workbook.names.getItemOrNullObject(item.name);
        name.load('formula');
        return name;
      });
      await context.sync();
      SHORT_NAMES.forEach((item, index) => {
        const name = existing[index];
        if (name.isNullObject) {
          context.workbook.names.add(item.name, item.formula, item.comment);
          working.add(item.name);
          return;
        }
        const state = shortNameStateFor(item.name, name.formula);
        if (state === 'other') return;
        if (state === 'older') {
          name.formula = item.formula;
          name.comment = item.comment;
        }
        working.add(item.name);
      });
      await context.sync();
    });
  } catch {
    // LAMBDA names need a recent Excel. =TAPESTRAI.TAP and the table functions work everywhere the add-in does.
    working.clear();
  }
  return working;
}

/** Make =TAP(...) and the other short names work in this workbook. True when =TAP can be used. */
export async function ensureShortName(): Promise<boolean> {
  return (await ensureShortNames()).has(SHORT_NAME);
}

/** The short names this workbook has as the add-in writes them now. */
export async function currentShortNames(): Promise<Set<string>> {
  try {
    return await Excel.run(async (context) => {
      const existing = SHORT_NAMES.map((item) => {
        const name = context.workbook.names.getItemOrNullObject(item.name);
        name.load('formula');
        return name;
      });
      await context.sync();
      return new Set(SHORT_NAMES.filter((item, index) => !existing[index].isNullObject && shortNameStateFor(item.name, existing[index].formula) === 'current').map((item) => item.name));
    });
  } catch {
    return new Set();
  }
}

/** True when the workbook's TAP name is the add-in's current one, so =TAP can carry a Known. */
export async function hasShortName(): Promise<boolean> {
  return (await currentShortNames()).has(SHORT_NAME);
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
 * Write again every cell that calls the add-in's functions under a name it should not:
 * as =TAP, =TAPROW, =TAPROWS, =TAPCOUNT once the workbook has those names (a report's
 * cells, and older =TAPESTRAI.X cells that work), any cell Excel read before the add-in
 * loaded (it shows #NAME?, or =@TAPESTRAI.X / _xldudf_ in the formula bar), and every
 * cell still calling the old TAPESTRY namespace. Returns how many.
 */
export async function reenterTapCells(): Promise<number> {
  const shortNames = await currentShortNames();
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
      for (const cell of tapCellsToReenter(range.formulas, range.values, shortNames)) {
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
