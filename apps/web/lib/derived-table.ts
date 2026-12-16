/**
 * A worked-out figure's parts as a table that pastes into Excel: one line per row, members
 * indented under their group, amounts unrounded so a spreadsheet can redo the figure.
 */
export interface TableRow {
  label: string;
  sub?: string;
  level?: 0 | 1;
  /** A line of a running sum: plain, neither a group nor a member. */
  plain?: boolean;
  total?: boolean;
  cells: Array<{ value: string; amount?: number | null }>;
}

/** A name as a spreadsheet cell: one line, and never read as a formula. */
function cell(text: string): string {
  const line = text.replace(/[\t\r\n]+/g, ' ');
  return /^[=+\-@]/.test(line) ? `'${line}` : line;
}

/** Tab-separated, headed. A cell with an amount copies the amount; one without copies what is shown. */
export function tableText(table: { label: string; columns: string[]; rows: TableRow[] }): string {
  const head = [cell(table.label), 'Detail', ...table.columns.map(cell)].join('\t');
  const rows = table.rows.map((row) => [
    cell(`${row.level === 1 ? '    ' : ''}${row.label}`),
    cell(row.sub || ''),
    ...row.cells.map((c) => (c.amount != null && Number.isFinite(c.amount) ? String(c.amount) : cell(c.value))),
  ].join('\t'));
  return [head, ...rows].join('\r\n');
}
