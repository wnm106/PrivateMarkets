/**
 * Real estate credit: the properties securing a deal, their operating
 * statements, rent rolls and construction milestones, and the deal's real
 * estate covenants and reserves.
 *
 * Every figure the real estate tabs show is worked out here, once, from the
 * records loaded at the user's As Of and Knowledge dates. The tabs draw these
 * results and publish the same results to the assistant, so the screen and the
 * assistant never disagree.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';

// ---------------------------------------------------------------- records

export interface ReNode {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Array<{ childEntityId: string; childEntityName?: string; relationshipCode: string }>;
}

export interface RePeriod {
  id: string;
  name: string;
  end: string;
  basis: 'ACTUAL' | 'UNDERWRITTEN' | 'PROJECTED' | 'BUDGET' | string;
  /** Months the statement covers, ending on `end`: 12, or fewer for year to date. */
  months: number;
  gpr: number;
  /** Rent lost to vacant space; a statement with no concession or credit loss line includes them. */
  vacancy: number;
  other: number;
  /** Total operating expenses: the expense lines added up, or the reported total when there are none. */
  opex: number;
  /** Reserves and leasing costs: the capital lines added up, or the reported total. */
  reserves: number;
  /** Interest plus principal, or the reported total. */
  debtService: number;
  occupancy: number | null;
  /** Each statement line's stored value by attribute code; null when the statement has no such line. */
  lines: Record<string, number | null>;
  /** The totals as stored, to check against the lines. Null when none was stored. */
  reported: { opex: number | null; reserves: number | null; debtService: number | null };
}

export interface ReLease {
  id: string;
  tenant: string;
  suite: string;
  status: 'OCCUPIED' | 'SIGNED' | 'NOTICE' | 'VACANT' | string;
  leaseType: string;
  sf: number;
  units: number;
  occupiedUnits: number;
  start: string;
  expiry: string;
  rent: number;
  market: number;
  escalation: number | null;
  rating: string;
  industry: string;
  options: string;
}

export interface ReMilestone {
  id: string;
  name: string;
  order: number;
  status: string;
  planned: string;
  forecast: string;
  pctComplete: number;
  budget: number;
  costToDate: number;
  drawn: number;
}

export interface ReProperty {
  id: string;
  name: string;
  propertyType: string;
  businessPlan: string;
  address: string;
  city: string;
  state: string;
  market: string;
  yearBuilt: number | null;
  sf: number;
  units: number | null;
  ownership: string;
  lien: string;
  allocatedLoan: number;
  appraisedValue: number;
  stabilizedValue: number;
  appraisalDate: string;
  capRate: number | null;
  totalCost: number;
  manager: string;
  phase1Date: string;
  phase1Finding: string;
  pcaDate: string;
  immediateRepairs: number | null;
  floodZone: string;
  insuranceExpiry: string;
  generalContractor: string;
  completionGuarantor: string;
  outsideCompletion: string;
  periods: RePeriod[];
  leases: ReLease[];
  milestones: ReMilestone[];
}

export interface ReCovenant {
  id: string;
  name: string;
  metric: 'DSCR' | 'DEBT_YIELD' | 'LTV' | 'LTC' | 'OCCUPANCY' | string;
  direction: 'MIN' | 'MAX' | string;
  level: number | null;
  trigger: number | null;
  triggerAction: string;
  firstTest: string;
  clause: string;
}

export interface ReReserve {
  id: string;
  name: string;
  reserveType: string;
  required: number | null;
  balance: number | null;
  monthlyDeposit: number | null;
  statementDate: string;
}

export interface ReBook {
  properties: ReProperty[];
  covenants: ReCovenant[];
  reserves: ReReserve[];
}

const text = (raw: unknown) => attributeText(raw).trim();
function num(raw: unknown): number | null {
  const value = text(raw).replace(/[$,%]/g, '');
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
const amount = (raw: unknown) => num(raw) ?? 0;
const day = (raw: unknown) => text(raw).slice(0, 10);

function linkedTo(node: ReNode, code: string): string | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code)?.childEntityId;
}

/** Build a deal's real estate book from the records loaded for each domain. */
export function buildReBook(dealId: string, nodes: {
  properties: ReNode[];
  periods: ReNode[];
  leases: ReNode[];
  milestones: ReNode[];
  covenants: ReNode[];
  reserves: ReNode[];
}): ReBook {
  const properties = nodes.properties
    .filter((node) => linkedTo(node, 'RE_PROPERTY_DEAL') === dealId)
    .map((node): ReProperty => {
      const a = node.attributes;
      return {
        id: node.id,
        name: node.entityName,
        propertyType: text(a.RE_PROPERTY_TYPE),
        businessPlan: text(a.RE_BUSINESS_PLAN),
        address: text(a.RE_ADDRESS),
        city: text(a.RE_CITY),
        state: text(a.RE_STATE),
        market: text(a.RE_MSA),
        yearBuilt: num(a.RE_YEAR_BUILT),
        sf: amount(a.RE_RENTABLE_SF),
        units: num(a.RE_UNITS),
        ownership: text(a.RE_OWNERSHIP),
        lien: text(a.RE_LIEN_POSITION),
        allocatedLoan: amount(a.RE_ALLOCATED_LOAN),
        appraisedValue: amount(a.RE_APPRAISED_VALUE),
        stabilizedValue: amount(a.RE_STABILIZED_VALUE),
        appraisalDate: day(a.RE_APPRAISAL_DATE),
        capRate: num(a.RE_APPRAISAL_CAP_RATE),
        totalCost: amount(a.RE_TOTAL_COST),
        manager: text(a.RE_PROPERTY_MANAGER),
        phase1Date: day(a.RE_PHASE1_DATE),
        phase1Finding: text(a.RE_PHASE1_FINDING),
        pcaDate: day(a.RE_PCA_DATE),
        immediateRepairs: num(a.RE_PCA_IMMEDIATE_REPAIRS),
        floodZone: text(a.RE_FLOOD_ZONE),
        insuranceExpiry: day(a.RE_INSURANCE_EXPIRY),
        generalContractor: text(a.RE_GENERAL_CONTRACTOR),
        completionGuarantor: text(a.RE_COMPLETION_GUARANTOR),
        outsideCompletion: day(a.RE_OUTSIDE_COMPLETION_DATE),
        periods: [],
        leases: [],
        milestones: [],
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
  const byId = new Map(properties.map((property) => [property.id, property]));

  for (const node of nodes.periods) {
    const property = byId.get(linkedTo(node, 'RE_PERIOD_PROPERTY') || '');
    if (!property) continue;
    property.periods.push(readPeriod(node));
  }
  for (const node of nodes.leases) {
    const property = byId.get(linkedTo(node, 'RE_LEASE_PROPERTY') || '');
    if (!property) continue;
    const a = node.attributes;
    property.leases.push({
      id: node.id,
      tenant: node.entityName,
      suite: text(a.RE_LEASE_SUITE),
      status: text(a.RE_LEASE_STATUS) || 'OCCUPIED',
      leaseType: text(a.RE_LEASE_TYPE),
      sf: amount(a.RE_LEASE_SF),
      units: num(a.RE_LEASE_UNITS) ?? 1,
      occupiedUnits: num(a.RE_LEASE_OCCUPIED_UNITS) ?? (text(a.RE_LEASE_STATUS) === 'VACANT' ? 0 : 1),
      start: day(a.RE_LEASE_START),
      expiry: day(a.RE_LEASE_EXPIRY),
      rent: amount(a.RE_LEASE_ANNUAL_RENT),
      market: amount(a.RE_LEASE_MARKET_RENT),
      escalation: num(a.RE_LEASE_ESCALATION_PCT),
      rating: text(a.RE_LEASE_TENANT_RATING),
      industry: text(a.RE_LEASE_INDUSTRY),
      options: text(a.RE_LEASE_OPTIONS),
    });
  }
  for (const node of nodes.milestones) {
    const property = byId.get(linkedTo(node, 'RE_MILESTONE_PROPERTY') || '');
    if (!property) continue;
    const a = node.attributes;
    property.milestones.push({
      id: node.id,
      name: node.entityName,
      order: amount(a.RE_MS_ORDER),
      status: text(a.RE_MS_STATUS) || 'NOT_STARTED',
      planned: day(a.RE_MS_PLANNED_DATE),
      forecast: day(a.RE_MS_FORECAST_DATE),
      pctComplete: amount(a.RE_MS_PCT_COMPLETE),
      budget: amount(a.RE_MS_BUDGET),
      costToDate: amount(a.RE_MS_COST_TO_DATE),
      drawn: amount(a.RE_MS_DRAWN),
    });
  }
  for (const property of properties) {
    property.periods.sort((left, right) => left.end.localeCompare(right.end));
    property.leases.sort((left, right) => right.rent - left.rent || left.suite.localeCompare(right.suite));
    property.milestones.sort((left, right) => left.order - right.order);
  }

  const covenants = nodes.covenants
    .filter((node) => linkedTo(node, 'RE_COVENANT_DEAL') === dealId)
    .map((node): ReCovenant => {
      const a = node.attributes;
      return {
        id: node.id,
        name: node.entityName,
        metric: text(a.RE_COV_METRIC),
        direction: text(a.RE_COV_DIRECTION) || 'MIN',
        level: num(a.RE_COV_LEVEL),
        trigger: num(a.RE_COV_TRIGGER_LEVEL),
        triggerAction: text(a.RE_COV_TRIGGER_ACTION),
        firstTest: day(a.RE_COV_FIRST_TEST),
        clause: text(a.RE_COV_CLAUSE),
      };
    })
    .sort((left, right) => METRIC_ORDER.indexOf(left.metric) - METRIC_ORDER.indexOf(right.metric));

  const reserves = nodes.reserves
    .filter((node) => linkedTo(node, 'RE_RESERVE_DEAL') === dealId)
    .map((node): ReReserve => {
      const a = node.attributes;
      return {
        id: node.id,
        name: node.entityName,
        reserveType: text(a.RE_RES_TYPE),
        required: num(a.RE_RES_REQUIRED),
        balance: num(a.RE_RES_BALANCE),
        monthlyDeposit: num(a.RE_RES_MONTHLY_DEPOSIT),
        statementDate: day(a.RE_RES_STATEMENT_DATE),
      };
    })
    .sort((left, right) => (right.required ?? 0) - (left.required ?? 0));

  return { properties, covenants, reserves };
}

const METRIC_ORDER = ['DSCR', 'DEBT_YIELD', 'LTV', 'LTC', 'OCCUPANCY'];

/** The lines each total is made of. */
export const EXPENSE_CODES = [
  'RE_EXP_TAXES', 'RE_EXP_INSURANCE', 'RE_EXP_UTILITIES', 'RE_EXP_REPAIRS', 'RE_EXP_CONTRACT', 'RE_EXP_PAYROLL',
  'RE_EXP_MANAGEMENT', 'RE_EXP_ADMIN', 'RE_EXP_MARKETING', 'RE_EXP_GROUND_RENT', 'RE_EXP_OTHER',
] as const;
export const CAPITAL_CODES = ['RE_REPLACEMENT_RESERVES', 'RE_TENANT_IMPROVEMENTS', 'RE_LEASING_COMMISSIONS'] as const;
export const DEBT_CODES = ['RE_DEBT_INTEREST', 'RE_DEBT_PRINCIPAL'] as const;
const LINE_CODES = [
  'RE_GROSS_POTENTIAL_RENT', 'RE_VACANCY_LOSS', 'RE_CONCESSIONS', 'RE_CREDIT_LOSS',
  'RE_EXPENSE_RECOVERIES', 'RE_PARKING_INCOME', 'RE_OTHER_INCOME',
  ...EXPENSE_CODES, ...CAPITAL_CODES, 'RE_CAPEX_NONRECURRING', ...DEBT_CODES,
];

/** The lines added up when the statement has any of them; otherwise the reported total. */
function totalOf(lines: Record<string, number | null>, codes: readonly string[], reported: number | null): number {
  const present = codes.map((code) => lines[code]).filter((value): value is number => value != null);
  return present.length ? present.reduce((total, value) => total + value, 0) : reported ?? 0;
}

export function readPeriod(node: Pick<ReNode, 'id' | 'entityName' | 'attributes'>): RePeriod {
  const a = node.attributes;
  const lines: Record<string, number | null> = Object.fromEntries(LINE_CODES.map((code) => [code, num(a[code])]));
  const reported = { opex: num(a.RE_OPERATING_EXPENSES), reserves: num(a.RE_CAPITAL_RESERVES), debtService: num(a.RE_DEBT_SERVICE) };
  const months = num(a.RE_PERIOD_MONTHS);
  return {
    id: node.id,
    name: node.entityName,
    end: day(a.RE_PERIOD_END),
    basis: text(a.RE_PERIOD_BASIS) || 'ACTUAL',
    months: months && months > 0 ? Math.round(months) : 12,
    gpr: lines.RE_GROSS_POTENTIAL_RENT ?? 0,
    vacancy: lines.RE_VACANCY_LOSS ?? 0,
    other: lines.RE_OTHER_INCOME ?? 0,
    opex: totalOf(lines, EXPENSE_CODES, reported.opex),
    reserves: totalOf(lines, CAPITAL_CODES, reported.reserves),
    debtService: totalOf(lines, DEBT_CODES, reported.debtService),
    occupancy: num(a.RE_REPORTED_OCCUPANCY),
    lines,
    reported,
  };
}

// ---------------------------------------------------------------- labels

export const LABEL: Record<string, Record<string, string>> = {
  propertyType: { MULTIFAMILY: 'Multifamily', INDUSTRIAL: 'Industrial', OFFICE: 'Office', MEDICAL_OFFICE: 'Medical office', RETAIL: 'Retail', HOSPITALITY: 'Hospitality', MIXED_USE: 'Mixed use' },
  businessPlan: { STABILIZED: 'Stabilized', VALUE_ADD: 'Value-add', LEASE_UP: 'Lease-up', CONSTRUCTION: 'Under construction' },
  ownership: { FEE_SIMPLE: 'Fee simple', LEASEHOLD: 'Leasehold' },
  basis: { ACTUAL: 'Actual T12', UNDERWRITTEN: 'Underwritten', PROJECTED: 'Projected', BUDGET: 'Budget' },
  leaseStatus: { OCCUPIED: 'Occupied', SIGNED: 'Signed, not occupied', NOTICE: 'Notice to vacate', VACANT: 'Vacant' },
  leaseType: { NNN: 'Triple net', MODIFIED_GROSS: 'Modified gross', FULL_SERVICE: 'Full service', RESIDENTIAL: 'Residential' },
  milestoneStatus: { NOT_STARTED: 'Not started', IN_PROGRESS: 'In progress', COMPLETE: 'Complete', DELAYED: 'Delayed' },
  metric: { DSCR: 'DSCR', DEBT_YIELD: 'Debt yield', LTV: 'LTV', LTC: 'Loan to cost', OCCUPANCY: 'Occupancy' },
  reserveType: { TAX: 'Real estate tax', INSURANCE: 'Insurance', REPLACEMENT: 'Replacement', TILC: 'TI / leasing', INTEREST: 'Interest', CAPEX: 'Capital improvements', CASH_TRAP: 'Trapped cash' },
};

export function label(kind: keyof typeof LABEL, code: string): string {
  return LABEL[kind][code] || code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (char) => char.toUpperCase());
}

// ---------------------------------------------------------------- dates

export function dayNumber(value: string): number {
  const [year, month, date] = value.slice(0, 10).split('-').map(Number);
  if (!year || !month || !date) return NaN;
  return Date.UTC(year, month - 1, date);
}

export function daysBetween(later: string, earlier: string): number | null {
  const end = dayNumber(later);
  const start = dayNumber(earlier);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.round((end - start) / 86_400_000);
}

const ratio = (top: number, bottom: number): number | null => (bottom ? top / bottom : null);

// ---------------------------------------------------------------- operating statements

export interface PeriodFigures {
  period: RePeriod;
  /** Gross potential rent less vacancy, concessions and credit loss. */
  netRental: number;
  egi: number;
  noi: number;
  ncf: number;
  /** Net cash flow over debt service: the coverage the covenants test. */
  dscr: number | null;
  /** Net operating income over debt service. */
  dscrNoi: number | null;
  /** NOI over the property's allocated loan, as a percent, a part-year statement annualized. */
  debtYield: number | null;
  /** NCF over the allocated loan, as a percent, annualized the same way. */
  debtYieldNcf: number | null;
  /** Operating expenses over effective gross income, as a percent. */
  expenseRatio: number | null;
  /** Management fee over effective gross income, as a percent. Null when the statement has no fee line. */
  managementFee: number | null;
}

export function periodFigures(period: RePeriod, loan: number): PeriodFigures {
  const line = (code: string) => period.lines[code] ?? 0;
  const netRental = period.gpr - period.vacancy - line('RE_CONCESSIONS') - line('RE_CREDIT_LOSS');
  const egi = netRental + line('RE_EXPENSE_RECOVERIES') + line('RE_PARKING_INCOME') + period.other;
  const noi = egi - period.opex;
  const ncf = noi - period.reserves;
  const annual = 12 / (period.months || 12);
  const asPct = (value: number | null) => (value == null ? null : value * 100);
  const fee = period.lines.RE_EXP_MANAGEMENT;
  return {
    period,
    netRental,
    egi,
    noi,
    ncf,
    dscr: ratio(ncf, period.debtService),
    dscrNoi: ratio(noi, period.debtService),
    debtYield: asPct(ratio(noi * annual, loan)),
    debtYieldNcf: asPct(ratio(ncf * annual, loan)),
    expenseRatio: asPct(ratio(period.opex, egi)),
    managementFee: fee == null ? null : asPct(ratio(fee, egi)),
  };
}

export type LineKind = 'usd' | 'x' | 'pct';

export interface StatementLine {
  key: string;
  name: string;
  group: 'Income' | 'Operating expenses' | 'Below net operating income' | 'Debt service' | 'Coverage' | 'Memo';
  /** The stored attribute; absent for a line worked out from others. */
  code?: string;
  /** -1 for a deduction from income, shown as a negative amount. */
  sign?: -1;
  tone: 'item' | 'sub' | 'total' | 'ratio' | 'memo';
  kind: LineKind;
  /** Which way is better, for the variance: income and coverage higher, costs lower. */
  better: 'higher' | 'lower';
  /** How a worked-out line is worked out. */
  how?: string;
}

/**
 * The operating statement, top to bottom: income to effective gross income, expenses to net
 * operating income, reserves and leasing costs to net cash flow, debt service and coverage.
 * Deductions from income are negative, so every income line is better higher.
 */
export const STATEMENT_LINES: StatementLine[] = [
  { key: 'gpr', name: 'Gross potential rent', group: 'Income', code: 'RE_GROSS_POTENTIAL_RENT', tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'vacancy', name: 'Vacancy', group: 'Income', code: 'RE_VACANCY_LOSS', sign: -1, tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'concessions', name: 'Concessions and free rent', group: 'Income', code: 'RE_CONCESSIONS', sign: -1, tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'creditLoss', name: 'Credit loss', group: 'Income', code: 'RE_CREDIT_LOSS', sign: -1, tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'netRental', name: 'Net rental income', group: 'Income', tone: 'sub', kind: 'usd', better: 'higher', how: 'Gross potential rent less vacancy, concessions and credit loss.' },
  { key: 'recoveries', name: 'Expense recoveries', group: 'Income', code: 'RE_EXPENSE_RECOVERIES', tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'parking', name: 'Parking income', group: 'Income', code: 'RE_PARKING_INCOME', tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'other', name: 'Other income', group: 'Income', code: 'RE_OTHER_INCOME', tone: 'item', kind: 'usd', better: 'higher' },
  { key: 'egi', name: 'Effective gross income', group: 'Income', tone: 'sub', kind: 'usd', better: 'higher', how: 'Net rental income plus expense recoveries, parking and other income.' },
  { key: 'taxes', name: 'Real estate taxes', group: 'Operating expenses', code: 'RE_EXP_TAXES', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'insurance', name: 'Property insurance', group: 'Operating expenses', code: 'RE_EXP_INSURANCE', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'utilities', name: 'Utilities', group: 'Operating expenses', code: 'RE_EXP_UTILITIES', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'repairs', name: 'Repairs and maintenance', group: 'Operating expenses', code: 'RE_EXP_REPAIRS', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'contract', name: 'Janitorial and contract services', group: 'Operating expenses', code: 'RE_EXP_CONTRACT', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'payroll', name: 'Payroll and benefits', group: 'Operating expenses', code: 'RE_EXP_PAYROLL', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'management', name: 'Management fee', group: 'Operating expenses', code: 'RE_EXP_MANAGEMENT', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'admin', name: 'General and administrative', group: 'Operating expenses', code: 'RE_EXP_ADMIN', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'marketing', name: 'Marketing and leasing', group: 'Operating expenses', code: 'RE_EXP_MARKETING', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'groundRent', name: 'Ground rent', group: 'Operating expenses', code: 'RE_EXP_GROUND_RENT', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'otherExpenses', name: 'Other operating expenses', group: 'Operating expenses', code: 'RE_EXP_OTHER', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'opex', name: 'Total operating expenses', group: 'Operating expenses', tone: 'sub', kind: 'usd', better: 'lower', how: 'The expense lines added up. A statement with no expense lines uses its reported total.' },
  { key: 'noi', name: 'Net operating income', group: 'Operating expenses', tone: 'total', kind: 'usd', better: 'higher', how: 'Effective gross income less total operating expenses.' },
  { key: 'replacement', name: 'Replacement reserves', group: 'Below net operating income', code: 'RE_REPLACEMENT_RESERVES', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'tenantImprovements', name: 'Tenant improvements', group: 'Below net operating income', code: 'RE_TENANT_IMPROVEMENTS', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'leasingCommissions', name: 'Leasing commissions', group: 'Below net operating income', code: 'RE_LEASING_COMMISSIONS', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'reserves', name: 'Total reserves and leasing costs', group: 'Below net operating income', tone: 'sub', kind: 'usd', better: 'lower', how: 'Replacement reserves, tenant improvements and leasing commissions added up. A statement with none of these lines uses its reported total.' },
  { key: 'ncf', name: 'Net cash flow', group: 'Below net operating income', tone: 'total', kind: 'usd', better: 'higher', how: 'Net operating income less total reserves and leasing costs.' },
  { key: 'capex', name: 'Non-recurring capital (not in net cash flow)', group: 'Below net operating income', code: 'RE_CAPEX_NONRECURRING', tone: 'memo', kind: 'usd', better: 'lower' },
  { key: 'interest', name: 'Interest', group: 'Debt service', code: 'RE_DEBT_INTEREST', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'principal', name: 'Principal', group: 'Debt service', code: 'RE_DEBT_PRINCIPAL', tone: 'item', kind: 'usd', better: 'lower' },
  { key: 'debtService', name: 'Total debt service', group: 'Debt service', tone: 'sub', kind: 'usd', better: 'lower', how: 'Interest plus principal. A statement with neither line uses its reported total.' },
  { key: 'dscrNoi', name: 'DSCR on NOI', group: 'Coverage', tone: 'ratio', kind: 'x', better: 'higher', how: 'Net operating income divided by total debt service.' },
  { key: 'dscr', name: 'DSCR on NCF', group: 'Coverage', tone: 'ratio', kind: 'x', better: 'higher', how: 'Net cash flow divided by total debt service. This is the DSCR the covenants test.' },
  { key: 'debtYield', name: 'Debt yield on NOI', group: 'Coverage', tone: 'ratio', kind: 'pct', better: 'higher', how: 'Net operating income divided by the property\'s allocated loan; a part-year statement is annualized first.' },
  { key: 'debtYieldNcf', name: 'Debt yield on NCF', group: 'Coverage', tone: 'ratio', kind: 'pct', better: 'higher', how: 'Net cash flow divided by the property\'s allocated loan; a part-year statement is annualized first.' },
  { key: 'occupancy', name: 'Reported occupancy', group: 'Memo', code: 'RE_REPORTED_OCCUPANCY', tone: 'memo', kind: 'pct', better: 'higher' },
  { key: 'expenseRatio', name: 'Expense ratio', group: 'Memo', tone: 'memo', kind: 'pct', better: 'lower', how: 'Total operating expenses divided by effective gross income.' },
  { key: 'managementFee', name: 'Management fee, % of EGI', group: 'Memo', tone: 'memo', kind: 'pct', better: 'lower', how: 'Management fee divided by effective gross income.' },
];

const LINE_BY_KEY = new Map(STATEMENT_LINES.map((line) => [line.key, line]));
export const statementLine = (key: string) => LINE_BY_KEY.get(key);

/** The lines a worked-out line is made from, by key, for its "how this is worked out". */
export const LINE_PARTS: Record<string, string[]> = {
  netRental: ['gpr', 'vacancy', 'concessions', 'creditLoss'],
  egi: ['netRental', 'recoveries', 'parking', 'other'],
  opex: ['taxes', 'insurance', 'utilities', 'repairs', 'contract', 'payroll', 'management', 'admin', 'marketing', 'groundRent', 'otherExpenses'],
  noi: ['egi', 'opex'],
  reserves: ['replacement', 'tenantImprovements', 'leasingCommissions'],
  ncf: ['noi', 'reserves'],
  debtService: ['interest', 'principal'],
  dscrNoi: ['noi', 'debtService'],
  dscr: ['ncf', 'debtService'],
  debtYield: ['noi'],
  debtYieldNcf: ['ncf'],
  expenseRatio: ['opex', 'egi'],
  managementFee: ['management', 'egi'],
};

/** One line's value on one statement, signed as shown. Null when the statement has no such line. */
export function lineAmount(figures: PeriodFigures, key: string): number | null {
  const line = LINE_BY_KEY.get(key);
  const { period } = figures;
  if (!line) return null;
  if (key === 'occupancy') return period.occupancy;
  if (line.code) {
    const raw = key === 'gpr' ? period.gpr : key === 'vacancy' ? period.vacancy : key === 'other' ? period.other : period.lines[line.code];
    return raw == null ? null : (line.sign ?? 1) * raw;
  }
  switch (key) {
    case 'netRental': return figures.netRental;
    case 'egi': return figures.egi;
    case 'opex': return period.opex;
    case 'noi': return figures.noi;
    case 'reserves': return period.reserves;
    case 'ncf': return figures.ncf;
    case 'debtService': return period.debtService;
    case 'dscrNoi': return figures.dscrNoi;
    case 'dscr': return figures.dscr;
    case 'debtYield': return figures.debtYield;
    case 'debtYieldNcf': return figures.debtYieldNcf;
    case 'expenseRatio': return figures.expenseRatio;
    case 'managementFee': return figures.managementFee;
    default: return null;
  }
}

/** A reported total that its lines do not add up to. */
export interface TotalCheck {
  key: 'opex' | 'reserves' | 'debtService';
  name: string;
  lines: number;
  reported: number;
}

export function totalChecks(period: RePeriod): TotalCheck[] {
  const checks: Array<[TotalCheck['key'], string, readonly string[], number | null]> = [
    ['opex', 'Total operating expenses', EXPENSE_CODES, period.reported.opex],
    ['reserves', 'Total reserves and leasing costs', CAPITAL_CODES, period.reported.reserves],
    ['debtService', 'Total debt service', DEBT_CODES, period.reported.debtService],
  ];
  return checks.flatMap(([key, name, codes, reported]) => {
    const present = codes.some((code) => period.lines[code] != null);
    const lines = key === 'opex' ? period.opex : key === 'reserves' ? period.reserves : period.debtService;
    return present && reported != null && Math.abs(lines - reported) >= 1 ? [{ key, name, lines, reported }] : [];
  });
}

const twelveMonths = (period: RePeriod) => period.months >= 12;

/** The latest trailing-twelve-month actual statement ended on or before the As Of date. */
export function latestActual(property: ReProperty, asOf: string): RePeriod | null {
  const actual = property.periods.filter((period) => period.basis === 'ACTUAL' && twelveMonths(period) && period.end && period.end <= asOf);
  return actual.length ? actual[actual.length - 1] : null;
}

/** The underwritten or projected statement, the business plan's target. */
export function forwardPeriod(property: ReProperty): RePeriod | null {
  const forward = property.periods.filter((period) => period.basis === 'UNDERWRITTEN' || period.basis === 'PROJECTED');
  const underwritten = forward.filter((period) => period.basis === 'UNDERWRITTEN');
  const pick = underwritten.length ? underwritten : forward;
  return pick.length ? pick[pick.length - 1] : null;
}

/** The trend: trailing-twelve-month actuals on or before As Of, then the forward ones, in date order. */
export function shownPeriods(property: ReProperty, asOf: string): RePeriod[] {
  return property.periods.filter((period) => (
    period.basis === 'UNDERWRITTEN' || period.basis === 'PROJECTED'
      || (period.basis === 'ACTUAL' && twelveMonths(period) && period.end && period.end <= asOf)
  ));
}

/** The budget for As Of's year; else the latest one ended by As Of; else the first. */
export function budgetPeriod(property: ReProperty, asOf: string): RePeriod | null {
  const budgets = property.periods.filter((period) => period.basis === 'BUDGET');
  return budgets.find((period) => period.end.slice(0, 4) === asOf.slice(0, 4))
    || [...budgets].reverse().find((period) => period.end <= asOf)
    || budgets[0]
    || null;
}

/** The latest year-to-date actual (fewer than twelve months) ended on or before As Of. */
export function ytdPeriod(property: ReProperty, asOf: string): RePeriod | null {
  const ytd = property.periods.filter((period) => period.basis === 'ACTUAL' && !twelveMonths(period) && period.end && period.end <= asOf);
  return ytd.length ? ytd[ytd.length - 1] : null;
}

/** A statement scaled to `months`, so a full-year budget compares with a year to date. */
export function prorated(period: RePeriod, months: number): RePeriod {
  const factor = months / (period.months || 12);
  const scale = (value: number | null) => (value == null ? null : value * factor);
  return {
    ...period,
    months,
    gpr: period.gpr * factor,
    vacancy: period.vacancy * factor,
    other: period.other * factor,
    opex: period.opex * factor,
    reserves: period.reserves * factor,
    debtService: period.debtService * factor,
    lines: Object.fromEntries(Object.entries(period.lines).map(([code, value]) => [code, scale(value)])),
    reported: { opex: scale(period.reported.opex), reserves: scale(period.reported.reserves), debtService: scale(period.reported.debtService) },
  };
}

/** What a per-area figure is divided by: units for apartments and hotels, else square feet. */
export function perBasis(property: ReProperty): { by: 'unit' | 'sf'; count: number } {
  return property.units ? { by: 'unit', count: property.units } : { by: 'sf', count: property.sf };
}

export interface Variance {
  /** Actual less the comparison, as shown (signed income lines included). */
  amount: number | null;
  /** The amount over the comparison's size, as a percent. Null for ratios. */
  pct: number | null;
  favorable: boolean | null;
}

export function variance(line: StatementLine, actual: number | null, against: number | null): Variance {
  if (actual == null || against == null) return { amount: null, pct: null, favorable: null };
  const amount = actual - against;
  const pct = line.kind === 'usd' && against !== 0 ? (amount / Math.abs(against)) * 100 : null;
  const favorable = Math.abs(amount) < 1e-9 ? null : line.better === 'higher' ? amount > 0 : amount < 0;
  return { amount, pct, favorable };
}

/** One property's statement against its underwriting, budget and year to date. */
export interface StatementComparison {
  property: ReProperty;
  latest: PeriodFigures | null;
  underwritten: PeriodFigures | null;
  ytd: PeriodFigures | null;
  /** The budget scaled to the year to date's months, so the two compare. */
  budgetToDate: PeriodFigures | null;
  budget: RePeriod | null;
  per: { by: 'unit' | 'sf'; count: number };
}

export function statementComparison(property: ReProperty, asOf: string): StatementComparison {
  const loan = property.allocatedLoan;
  const latest = latestActual(property, asOf);
  const forward = forwardPeriod(property);
  const ytd = ytdPeriod(property, asOf);
  const budget = budgetPeriod(property, asOf);
  return {
    property,
    latest: latest ? periodFigures(latest, loan) : null,
    underwritten: forward ? periodFigures(forward, loan) : null,
    ytd: ytd ? periodFigures(ytd, loan) : null,
    budgetToDate: budget ? periodFigures(ytd ? prorated(budget, ytd.months) : budget, loan) : null,
    budget,
    per: perBasis(property),
  };
}

/** The lines a set of statements has: a stored line none of them carries is left out. */
export function linesFor(periods: RePeriod[]): StatementLine[] {
  return STATEMENT_LINES.filter((line) => {
    if (!line.code || line.key === 'gpr' || line.key === 'vacancy' || line.key === 'other') return true;
    if (line.key === 'occupancy') return periods.some((period) => period.occupancy != null);
    return periods.some((period) => period.lines[line.code as string] != null);
  }).filter((line) => line.key !== 'managementFee' || periods.some((period) => period.lines.RE_EXP_MANAGEMENT != null));
}

// ---------------------------------------------------------------- the deal roll-up

export interface DealRollup {
  loan: number;
  appraisedValue: number;
  stabilizedValue: number;
  totalCost: number;
  sf: number;
  units: number;
  ltv: number | null;
  stabilizedLtv: number | null;
  ltc: number | null;
  /** Each property's latest actual statement, or its forward one when it has none. */
  tested: Array<{ property: ReProperty; figures: PeriodFigures; basis: string }>;
  noi: number;
  ncf: number;
  debtService: number;
  /** Net cash flow over debt service, the DSCR the covenants test. */
  dscr: number | null;
  /** Net operating income over debt service. */
  dscrNoi: number | null;
  debtYield: number | null;
  /** Reported occupancy weighted by rentable square feet. */
  occupancy: number | null;
  /** ACTUAL when every property has an actual statement; otherwise the basis that fills the gap. */
  basis: string;
}

export function dealRollup(book: ReBook, asOf: string): DealRollup {
  const sum = (pick: (property: ReProperty) => number) => book.properties.reduce((total, property) => total + pick(property), 0);
  const loan = sum((property) => property.allocatedLoan);
  const appraisedValue = sum((property) => property.appraisedValue);
  const stabilizedValue = sum((property) => property.stabilizedValue);
  const totalCost = sum((property) => property.totalCost);
  const tested = book.properties.flatMap((property) => {
    const period = latestActual(property, asOf) || forwardPeriod(property);
    return period ? [{ property, figures: periodFigures(period, property.allocatedLoan), basis: period.basis }] : [];
  });
  const noi = tested.reduce((total, row) => total + row.figures.noi, 0);
  const ncf = tested.reduce((total, row) => total + row.figures.ncf, 0);
  const debtService = tested.reduce((total, row) => total + row.figures.period.debtService, 0);
  const weighted = tested.filter((row) => row.figures.period.occupancy != null && row.property.sf);
  const weight = weighted.reduce((total, row) => total + row.property.sf, 0);
  const pct = (value: number | null) => (value == null ? null : value * 100);
  const bases = new Set(tested.map((row) => row.basis));
  return {
    loan,
    appraisedValue,
    stabilizedValue,
    totalCost,
    sf: sum((property) => property.sf),
    units: sum((property) => property.units || 0),
    ltv: pct(ratio(loan, appraisedValue)),
    stabilizedLtv: pct(ratio(loan, stabilizedValue)),
    ltc: pct(ratio(loan, totalCost)),
    tested,
    noi,
    ncf,
    debtService,
    dscr: tested.length ? ratio(ncf, debtService) : null,
    dscrNoi: tested.length ? ratio(noi, debtService) : null,
    debtYield: tested.length ? pct(ratio(noi, loan)) : null,
    occupancy: weight ? weighted.reduce((total, row) => total + (row.figures.period.occupancy || 0) * row.property.sf, 0) / weight : null,
    basis: bases.size === 0 ? '' : bases.size === 1 ? [...bases][0] : [...bases].find((basis) => basis !== 'ACTUAL') || 'ACTUAL',
  };
}

// ---------------------------------------------------------------- rent roll

export function occupiedShare(lease: ReLease): number {
  return lease.units ? Math.min(1, lease.occupiedUnits / lease.units) : 0;
}

export interface RentRollSummary {
  lines: number;
  sf: number;
  occupiedSf: number;
  /** Signed but not yet occupied: leased, not paying. */
  signedSf: number;
  units: number;
  occupiedUnits: number;
  physicalOccupancy: number | null;
  leasedOccupancy: number | null;
  inPlaceRent: number;
  signedRent: number;
  /** Market rent for the space that is occupied, so it compares with in-place rent. */
  marketOnOccupied: number;
  /** Market rent for all space, occupied or not. */
  marketAll: number;
  /** How far in-place rent is below market on occupied space, as a percent. Negative is above market. */
  lossToLease: number | null;
  residential: boolean;
}

export function rentRollSummary(leases: ReLease[]): RentRollSummary {
  const occupied = leases.filter((lease) => lease.status === 'OCCUPIED' || lease.status === 'NOTICE');
  const signed = leases.filter((lease) => lease.status === 'SIGNED');
  const sf = leases.reduce((total, lease) => total + lease.sf, 0);
  const occupiedSf = occupied.reduce((total, lease) => total + lease.sf * occupiedShare(lease), 0);
  const signedSf = signed.reduce((total, lease) => total + lease.sf, 0);
  const units = leases.reduce((total, lease) => total + lease.units, 0);
  const occupiedUnits = occupied.reduce((total, lease) => total + lease.occupiedUnits, 0);
  const inPlaceRent = occupied.reduce((total, lease) => total + lease.rent, 0);
  const marketOnOccupied = occupied.reduce((total, lease) => total + lease.market * occupiedShare(lease), 0);
  const residential = leases.length > 0 && leases.every((lease) => lease.leaseType === 'RESIDENTIAL');
  const share = residential ? ratio(occupiedUnits, units) : ratio(occupiedSf, sf);
  const leased = residential ? share : ratio(occupiedSf + signedSf, sf);
  const loss = ratio(marketOnOccupied - inPlaceRent, marketOnOccupied);
  return {
    lines: leases.length,
    sf,
    occupiedSf,
    signedSf,
    units,
    occupiedUnits,
    physicalOccupancy: share == null ? null : share * 100,
    leasedOccupancy: leased == null ? null : leased * 100,
    inPlaceRent,
    signedRent: signed.reduce((total, lease) => total + lease.rent, 0),
    marketOnOccupied,
    marketAll: leases.reduce((total, lease) => total + lease.market, 0),
    lossToLease: loss == null ? null : loss * 100,
    residential,
  };
}

// ---------------------------------------------------------------- tenants

const INVESTMENT_GRADE = /^(AAA|AA[+-]?|A[+-]?|BBB[+-]?|Aaa|Aa[1-3]|A[1-3]|Baa[1-3])$/;

export function investmentGrade(rating: string): boolean {
  return INVESTMENT_GRADE.test(rating.trim());
}

export interface TenantRow {
  lease: ReLease;
  property: ReProperty;
  /** Share of the deal's commercial rent (in place plus signed), as a percent. */
  share: number;
  /** Years left on the lease at the As Of date. */
  remainingYears: number | null;
  expiresWithin12Months: boolean;
  expired: boolean;
}

export interface TenantSummary {
  tenants: TenantRow[];
  commercialRent: number;
  /** Weighted average lease term remaining, by rent, in years. */
  walt: number | null;
  topTenantShare: number | null;
  topFiveShare: number | null;
  investmentGradeShare: number | null;
  rollover: Array<{ year: string; sf: number; rent: number; share: number; tenants: TenantRow[] }>;
  residentialLines: number;
}

export function tenantSummary(book: ReBook, asOf: string): TenantSummary {
  const rows = book.properties.flatMap((property) => property.leases
    .filter((lease) => lease.leaseType !== 'RESIDENTIAL' && lease.status !== 'VACANT')
    .map((lease) => ({ lease, property })));
  const commercialRent = rows.reduce((total, row) => total + row.lease.rent, 0);
  const asOfDay = dayNumber(asOf);
  const tenants: TenantRow[] = rows.map(({ lease, property }) => {
    const left = lease.expiry ? daysBetween(lease.expiry, asOf) : null;
    const remainingYears = left == null ? null : Math.max(0, left / 365.25);
    return {
      lease,
      property,
      share: commercialRent ? (lease.rent / commercialRent) * 100 : 0,
      remainingYears,
      expiresWithin12Months: left != null && left >= 0 && left <= 365,
      expired: left != null && left < 0,
    };
  }).sort((left, right) => right.share - left.share || left.lease.tenant.localeCompare(right.lease.tenant));
  const termed = tenants.filter((row) => row.remainingYears != null);
  const termRent = termed.reduce((total, row) => total + row.lease.rent, 0);
  const startYear = Number.isFinite(asOfDay) ? new Date(asOfDay).getUTCFullYear() : new Date().getUTCFullYear();
  const buckets = new Map<string, TenantRow[]>();
  for (let year = startYear; year < startYear + 6; year += 1) buckets.set(String(year), []);
  buckets.set(`${startYear + 6}+`, []);
  for (const row of tenants) {
    if (!row.lease.expiry) continue;
    const year = Number(row.lease.expiry.slice(0, 4));
    const key = year < startYear ? String(startYear) : year >= startYear + 6 ? `${startYear + 6}+` : String(year);
    buckets.get(key)?.push(row);
  }
  return {
    tenants,
    commercialRent,
    walt: termRent ? termed.reduce((total, row) => total + (row.remainingYears || 0) * row.lease.rent, 0) / termRent : null,
    topTenantShare: tenants.length ? tenants[0].share : null,
    topFiveShare: tenants.length ? tenants.slice(0, 5).reduce((total, row) => total + row.share, 0) : null,
    investmentGradeShare: commercialRent ? tenants.filter((row) => investmentGrade(row.lease.rating)).reduce((total, row) => total + row.share, 0) : null,
    rollover: [...buckets.entries()].map(([year, list]) => ({
      year,
      sf: list.reduce((total, row) => total + row.lease.sf, 0),
      rent: list.reduce((total, row) => total + row.lease.rent, 0),
      share: list.reduce((total, row) => total + row.share, 0),
      tenants: list,
    })),
    residentialLines: book.properties.reduce((total, property) => total + property.leases.filter((lease) => lease.leaseType === 'RESIDENTIAL').length, 0),
  };
}

// ---------------------------------------------------------------- construction

export interface MilestoneRow {
  milestone: ReMilestone;
  /** Forecast less planned completion, in days. Positive is late. */
  slipDays: number | null;
  remaining: number;
  spentPct: number | null;
}

export interface ConstructionSummary {
  property: ReProperty;
  rows: MilestoneRow[];
  budget: number;
  costToDate: number;
  costToComplete: number;
  loanCommitment: number;
  drawn: number;
  undrawn: number;
  /** Budget less the loan: what the sponsor funds. */
  equityRequired: number;
  /** Cost to date the loan has not funded. */
  equityIn: number;
  /** Undrawn loan plus equity still to come, less cost to complete. Negative means out of balance. */
  balanceGap: number;
  /** Budget-weighted percent complete. */
  pctComplete: number | null;
  forecastCompletion: string;
  plannedCompletion: string;
  /** Outside completion date less forecast completion, in days. Negative is past the outside date. */
  cushionDays: number | null;
  lateMilestones: number;
}

export function constructionSummary(property: ReProperty): ConstructionSummary | null {
  if (!property.milestones.length) return null;
  const rows = property.milestones.map((milestone) => ({
    milestone,
    slipDays: milestone.planned && milestone.forecast ? daysBetween(milestone.forecast, milestone.planned) : null,
    remaining: milestone.budget - milestone.costToDate,
    spentPct: milestone.budget ? (milestone.costToDate / milestone.budget) * 100 : null,
  }));
  const budget = rows.reduce((total, row) => total + row.milestone.budget, 0);
  const costToDate = rows.reduce((total, row) => total + row.milestone.costToDate, 0);
  const drawn = rows.reduce((total, row) => total + row.milestone.drawn, 0);
  const loanCommitment = property.allocatedLoan;
  const equityRequired = Math.max(0, budget - loanCommitment);
  const equityIn = Math.max(0, costToDate - drawn);
  const undrawn = loanCommitment - drawn;
  const costToComplete = budget - costToDate;
  const latest = (pick: (milestone: ReMilestone) => string) => rows.map((row) => pick(row.milestone)).filter(Boolean).sort().pop() || '';
  const forecastCompletion = latest((milestone) => milestone.forecast);
  return {
    property,
    rows,
    budget,
    costToDate,
    costToComplete,
    loanCommitment,
    drawn,
    undrawn,
    equityRequired,
    equityIn,
    balanceGap: undrawn + Math.max(0, equityRequired - equityIn) - costToComplete,
    pctComplete: budget ? rows.reduce((total, row) => total + row.milestone.budget * row.milestone.pctComplete, 0) / budget : null,
    forecastCompletion,
    plannedCompletion: latest((milestone) => milestone.planned),
    cushionDays: property.outsideCompletion && forecastCompletion ? daysBetween(property.outsideCompletion, forecastCompletion) : null,
    lateMilestones: rows.filter((row) => row.milestone.status !== 'COMPLETE' && (row.slipDays || 0) > 0).length,
  };
}

// ---------------------------------------------------------------- covenants

export type CovenantStatus = 'PASS' | 'TRIGGER' | 'BREACH' | 'NOT_TESTED' | 'NO_DATA';

export interface CovenantTest {
  covenant: ReCovenant;
  value: number | null;
  /** ACTUAL, UNDERWRITTEN or PROJECTED: the statements the value comes from. LTV and LTC use no statement. */
  basis: string;
  status: CovenantStatus;
  /** How far the driver can fall before the covenant breaches, as a percent. Negative is past it. */
  cushion: number | null;
  /** The status the value would have if the covenant were tested now. */
  wouldBe: Exclude<CovenantStatus, 'NOT_TESTED'>;
}

export function covenantValue(metric: string, rollup: DealRollup): { value: number | null; basis: string } {
  switch (metric) {
    case 'DSCR': return { value: rollup.dscr, basis: rollup.basis };
    case 'DEBT_YIELD': return { value: rollup.debtYield, basis: rollup.basis };
    case 'OCCUPANCY': return { value: rollup.occupancy, basis: rollup.basis };
    case 'LTV': return { value: rollup.ltv, basis: 'APPRAISAL' };
    case 'LTC': return { value: rollup.ltc, basis: 'BUDGET' };
    default: return { value: null, basis: '' };
  }
}

/** Past the level breaches; at it passes. The trigger works the same way, short of the level. */
export function covenantTest(covenant: ReCovenant, rollup: DealRollup, asOf: string): CovenantTest {
  const { value, basis } = covenantValue(covenant.metric, rollup);
  const minimum = covenant.direction !== 'MAX';
  const past = (limit: number | null) => (value == null || limit == null ? false : minimum ? value < limit : value > limit);
  let wouldBe: CovenantTest['wouldBe'] = 'PASS';
  if (value == null || covenant.level == null) wouldBe = 'NO_DATA';
  else if (past(covenant.level)) wouldBe = 'BREACH';
  else if (past(covenant.trigger)) wouldBe = 'TRIGGER';
  const notYet = Boolean(covenant.firstTest && covenant.firstTest > asOf);
  const cushion = value == null || covenant.level == null || value === 0
    ? null
    : (minimum ? 1 - covenant.level / value : 1 - value / covenant.level) * 100;
  return { covenant, value, basis, status: notYet && wouldBe !== 'NO_DATA' ? 'NOT_TESTED' : wouldBe, cushion, wouldBe };
}

export function formatMetric(metric: string, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (metric === 'DSCR') return `${value.toFixed(2)}x`;
  return `${value.toFixed(1)}%`;
}

// ---------------------------------------------------------------- reserves and reports

export interface ReserveRow {
  reserve: ReReserve;
  shortfall: number | null;
  funded: number | null;
}

export function reserveRows(book: ReBook): ReserveRow[] {
  return book.reserves.map((reserve) => {
    const known = reserve.balance != null && reserve.required != null;
    return {
      reserve,
      shortfall: known ? Math.max(0, (reserve.required || 0) - (reserve.balance || 0)) : null,
      funded: known && reserve.required ? ((reserve.balance || 0) / reserve.required) * 100 : null,
    };
  });
}

export interface ReportFlags {
  property: ReProperty;
  appraisalAgeMonths: number | null;
  appraisalStale: boolean;
  insuranceDays: number | null;
  insuranceDue: boolean;
  floodHazard: boolean;
  environmental: boolean;
}

export function reportFlags(property: ReProperty, asOf: string): ReportFlags {
  const age = property.appraisalDate ? daysBetween(asOf, property.appraisalDate) : null;
  const insuranceDays = property.insuranceExpiry ? daysBetween(property.insuranceExpiry, asOf) : null;
  return {
    property,
    appraisalAgeMonths: age == null ? null : Math.max(0, Math.floor(age / 30.44)),
    appraisalStale: age != null && age > 365,
    insuranceDays,
    insuranceDue: insuranceDays != null && insuranceDays <= 60,
    floodHazard: /^[AV]/i.test(property.floodZone),
    environmental: Boolean(property.phase1Finding) && !/^none$/i.test(property.phase1Finding),
  };
}
