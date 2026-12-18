/**
 * The deal page's pane summary (packages/graphql/src/lib/pane-summary.ts): what the Outlook pane
 * shows for a deal, tab by tab, read from the data each tab's builder in this folder publishes.
 *
 * The tabs are in the order the pane shows them, and it shows the first four the deal's surface
 * rules render: Allocation, Capital structure, IC memo and Compliance for most deals. A tab the
 * rules do not render for the deal is skipped, so the next one moves up. Amounts are dollars.
 * The memo's IRR and base rate are in percent; Performance and Servicing rates are fractions.
 *
 * Server-safe: no React and no '@/' imports, so lib/deal-surface-reader.ts registers it.
 */
import { ENTITY_COMPLIANCE_PANE } from '@tapestrai/graphql/src/lib/compliance-tabs';
import { countWhere, type PaneField, type PaneSummary } from '@tapestrai/graphql/src/lib/pane-summary';

const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value as Array<Record<string, unknown>> : []);
const turnsAt = (label: string) => (data: Record<string, unknown>) => {
  const row = list(data.leverage).find((item) => item.label === label);
  return row?.turns ?? null;
};
const lengthOf = (value: unknown) => (Array.isArray(value) && value.length ? value.length : null);

const ALLOCATION: PaneField[] = [
  { label: 'Stage', path: 'deal.stage', format: 'label' },
  { label: 'Close date', path: 'deal.closeDate', format: 'date' },
  { label: 'Facility size', path: 'deal.facilitySize', format: 'amount' },
  { label: 'Target hold', path: 'deal.targetHold', format: 'amount' },
  { label: 'Allocated', path: 'deal.allocated', format: 'amount' },
  { label: 'Unallocated', path: 'deal.unallocated', format: 'amount' },
  { label: 'Strategy', path: 'deal.strategy', format: 'label' },
  { label: 'Booked into funds', path: 'booking.confirmed', format: 'yesNo' },
];

// A private equity deal's Capital structure is the company's cap table (company, totalDebt, netLeverage, ourFdPct,
// asOf); a credit deal's is the borrower's stack (borrower, leverage rows, period). Each field reads either.
const CAPITAL_STRUCTURE: PaneField[] = [
  { label: 'Borrower', value: (data) => data.borrower ?? data.company ?? null },
  { label: 'Enterprise value', path: 'enterpriseValue', format: 'amount' },
  { label: 'Valuation basis', path: 'valuationBasis' },
  { label: 'LTM EBITDA', path: 'ltmEbitda', format: 'amount' },
  { label: 'Total debt', path: 'totalDebt', format: 'amount' },
  { label: 'Total leverage', value: (data) => turnsAt('Total debt')(data) ?? data.totalLeverage ?? null, format: 'multiple' },
  { label: 'Net leverage', value: (data) => turnsAt('Net of cash')(data) ?? data.netLeverage ?? null, format: 'multiple' },
  { label: 'Our fully diluted', path: 'ourFdPct', format: 'percent' },
  { label: 'Period end', value: (data) => data.period ?? data.asOf ?? null, format: 'date' },
];

const MEMO: PaneField[] = [
  { label: 'Status', path: 'status', format: 'label' },
  { label: 'IC date', path: 'icDate', format: 'date' },
  { label: 'Expected MOIC', path: 'expectedMoic', format: 'multiple' },
  { label: 'Blended IRR', path: 'blendedIrr', format: 'percent' },
  { label: 'Hold period', value: (data) => (data.holdYears == null ? null : `${data.holdYears} years`) },
  {
    label: 'Approvals',
    value: (data) => {
      const rows = list(data.approvals);
      return rows.length ? `${rows.filter((row) => row.decision === 'APPROVED').length} of ${rows.length} approved` : null;
    },
  },
  { label: 'Open items', value: (data) => (Array.isArray(data.openItems) ? countWhere(data.openItems, (row) => row.status !== 'DONE') : null), format: 'number' },
  { label: 'Recommendation', path: 'recommendation' },
];

const PERFORMANCE: PaneField[] = [
  { label: 'Gross IRR', path: 'grossIrr', format: 'fraction' },
  { label: 'Net IRR', path: 'netIrr', format: 'fraction' },
  { label: 'Gross MOIC', path: 'grossMoic', format: 'multiple' },
  { label: 'Net MOIC', path: 'netMoic', format: 'multiple' },
  { label: 'Invested', path: 'invested', format: 'amount' },
  { label: 'Cash yield', path: 'cashYield', format: 'fraction' },
  { label: 'Rating', path: 'rating' },
  { label: 'Non-accrual', path: 'nonAccrual', format: 'yesNo' },
];

const SERVICING: PaneField[] = [
  { label: 'Coupon', path: 'coupon', format: 'fraction' },
  { label: 'Drawn to date', path: 'drawnToDate', format: 'amount' },
  { label: 'Next payment', path: 'nextPayment.date', format: 'date' },
  { label: 'Next payment amount', path: 'nextPayment.total', format: 'amount' },
  { label: 'Covenants in breach', value: (data) => countWhere(data.covenants, (row) => row.status === 'Breach'), format: 'number' },
  { label: 'Covenants on watch', value: (data) => countWhere(data.covenants, (row) => row.status === 'Watch'), format: 'number' },
  { label: 'Checks failing', value: (data) => lengthOf(data.failedChecks), format: 'number' },
];

const FINANCIALS: PaneField[] = [
  { label: 'Borrower', path: 'borrower' },
  { label: 'Actuals through', path: 'actualThrough', format: 'date' },
  // The borrower's headline lines at the latest twelve months, as the tab's header shows them.
  { label: 'Headlines', rows: (data) => list(data.headlines).slice(0, 6).map((row) => ({ label: String(row.name ?? ''), value: row.value })) },
];

const CLOSING: PaneField[] = [
  { label: 'Close date', path: 'closeDate', format: 'date' },
  { label: 'Timing', path: 'timing' },
  { label: 'On track', path: 'onTrack', format: 'yesNo' },
  { label: 'Overdue', path: 'overdue', format: 'number' },
  { label: 'Blocked', path: 'blocked', format: 'number' },
  { label: 'Funded', path: 'funded', format: 'yesNo' },
];

const FUNDING: PaneField[] = [
  { label: 'Close date', path: 'closeDate', format: 'date' },
  { label: 'To fund', path: 'total', format: 'amount' },
  { label: 'From cash', path: 'fromCash', format: 'amount' },
  { label: 'From the line', path: 'fromLine', format: 'amount' },
  { label: 'From a capital call', path: 'fromCall', format: 'amount' },
  { label: 'Steps open', path: 'openSteps', format: 'number' },
  { label: 'Steps overdue', path: 'stepsOverdue', format: 'number' },
];

const SYNDICATE: PaneField[] = [
  { label: 'Status', path: 'status' },
  { label: 'Facility', path: 'facility', format: 'amount' },
  { label: 'Our hold', path: 'ourHold', format: 'amount' },
  { label: 'Outside lenders', path: 'outside', format: 'amount' },
  { label: 'Ordered', path: 'ordered', format: 'amount' },
  { label: 'Gap', path: 'gap', format: 'amount' },
  { label: 'Lenders', value: (data) => lengthOf(data.lenders), format: 'number' },
];

const COLLATERAL: PaneField[] = [
  { label: 'Collateral type', path: 'collateralType' },
  { label: 'Records', path: 'recordCount', format: 'number' },
  { label: 'Totals', rows: (data) => list(data.totals).slice(0, 3).map((row) => ({ label: String(row.field ?? ''), value: row.value })), format: 'amount' },
  { label: 'Averages', rows: (data) => list(data.averages).slice(0, 3).map((row) => ({ label: String(row.field ?? ''), value: row.value })) },
];

const BORROWING_BASE: PaneField[] = [
  { label: 'Status', path: 'advance.status' },
  { label: 'Borrowing base', path: 'advance.borrowingBase', format: 'amount' },
  { label: 'Availability', path: 'advance.availability', format: 'amount' },
  { label: 'Loans outstanding', path: 'advance.loansOutstanding', format: 'amount' },
  { label: 'Effective advance rate', path: 'advance.effectiveRatePct', format: 'percent' },
  { label: 'Tests not passing', value: (data) => countWhere(data.tests, (row) => row.status !== 'Pass'), format: 'number' },
];

/** Every deal tab with a pane summary, by panel key, most important first. */
export const DEAL_PANE: PaneSummary = {
  capital: ALLOCATION,
  capStructure: CAPITAL_STRUCTURE,
  memo: MEMO,
  compliance: ENTITY_COMPLIANCE_PANE,
  performance: PERFORMANCE,
  servicing: SERVICING,
  financials: FINANCIALS,
  closing: CLOSING,
  funding: FUNDING,
  syndicate: SYNDICATE,
  collateral: COLLATERAL,
  borrowingBase: BORROWING_BASE,
};
