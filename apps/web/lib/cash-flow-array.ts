/**
 * The cash flow array behind an IRR: its order, and the text that pastes into Excel so that
 * XIRR gives the same figure.
 */
export interface ArrayFlow {
  /** YYYY-MM-DD */
  date: string;
  amount: number;
  label: string;
  sub?: string;
}

/**
 * Date order, money in before money back on the same day. XIRR counts time from the first
 * row, so the earliest date must lead.
 */
export function orderFlows<T extends ArrayFlow>(flows: readonly T[]): T[] {
  return [...flows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
}

/**
 * The formula over the array pasted at cell A1: dates in column A, amounts in column B. MOIC is
 * money back over money put in.
 */
export function excelFormula(count: number, solve: 'XIRR' | 'MOIC' = 'XIRR'): string {
  const amounts = `B2:B${count + 1}`;
  if (solve === 'MOIC') return `=SUMIF(${amounts},">0")/-SUMIF(${amounts},"<0")`;
  return `=XIRR(${amounts}, A2:A${count + 1})`;
}

/** A name as a spreadsheet cell: one line, and never read as a formula. */
function cell(text: string): string {
  const line = text.replace(/[\t\r\n]+/g, ' ');
  return /^[=+\-@]/.test(line) ? `'${line}` : line;
}

/** Tab-separated rows under a header. Dates are ISO and amounts unrounded, so Excel reads both as values. */
export function excelText(flows: readonly ArrayFlow[]): string {
  const rows = orderFlows(flows).map((flow) => [flow.date, String(flow.amount), cell(flow.label), cell(flow.sub || '')].join('\t'));
  return ['Date\tAmount\tCash flow\tRecord', ...rows].join('\r\n');
}
