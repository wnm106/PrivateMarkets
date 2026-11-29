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
import { attributeText } from './experience';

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
  basis: 'ACTUAL' | 'UNDERWRITTEN' | 'PROJECTED' | string;
  gpr: number;
  vacancy: number;
  other: number;
  opex: number;
  reserves: number;
  debtService: number;
  occupancy: number | null;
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
    const a = node.attributes;
    property.periods.push({
      id: node.id,
      name: node.entityName,
      end: day(a.RE_PERIOD_END),
      basis: text(a.RE_PERIOD_BASIS) || 'ACTUAL',
      gpr: amount(a.RE_GROSS_POTENTIAL_RENT),
      vacancy: amount(a.RE_VACANCY_LOSS),
      other: amount(a.RE_OTHER_INCOME),
      opex: amount(a.RE_OPERATING_EXPENSES),
      reserves: amount(a.RE_CAPITAL_RESERVES),
      debtService: amount(a.RE_DEBT_SERVICE),
      occupancy: num(a.RE_REPORTED_OCCUPANCY),
    });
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

// ---------------------------------------------------------------- labels

export const LABEL: Record<string, Record<string, string>> = {
  propertyType: { MULTIFAMILY: 'Multifamily', INDUSTRIAL: 'Industrial', OFFICE: 'Office', MEDICAL_OFFICE: 'Medical office', RETAIL: 'Retail', HOSPITALITY: 'Hospitality', MIXED_USE: 'Mixed use' },
  businessPlan: { STABILIZED: 'Stabilized', VALUE_ADD: 'Value-add', LEASE_UP: 'Lease-up', CONSTRUCTION: 'Under construction' },
  ownership: { FEE_SIMPLE: 'Fee simple', LEASEHOLD: 'Leasehold' },
  basis: { ACTUAL: 'Actual T12', UNDERWRITTEN: 'Underwritten', PROJECTED: 'Projected' },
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
  egi: number;
  noi: number;
  ncf: number;
  dscr: number | null;
  /** NOI over the property's allocated loan, as a percent. */
  debtYield: number | null;
  expenseRatio: number | null;
}

export function periodFigures(period: RePeriod, loan: number): PeriodFigures {
  const egi = period.gpr - period.vacancy + period.other;
  const noi = egi - period.opex;
  const ncf = noi - period.reserves;
  const yieldRatio = ratio(noi, loan);
  return {
    period,
    egi,
    noi,
    ncf,
    dscr: ratio(ncf, period.debtService),
    debtYield: yieldRatio == null ? null : yieldRatio * 100,
    expenseRatio: ratio(period.opex, egi),
  };
}

/** The latest actual statement ended on or before the As Of date. */
export function latestActual(property: ReProperty, asOf: string): RePeriod | null {
  const actual = property.periods.filter((period) => period.basis === 'ACTUAL' && period.end && period.end <= asOf);
  return actual.length ? actual[actual.length - 1] : null;
}

/** The underwritten or projected statement, the business plan's target. */
export function forwardPeriod(property: ReProperty): RePeriod | null {
  const forward = property.periods.filter((period) => period.basis !== 'ACTUAL');
  return forward.length ? forward[forward.length - 1] : null;
}

/** Actual statements on or before As Of, then the forward ones, in date order. */
export function shownPeriods(property: ReProperty, asOf: string): RePeriod[] {
  return property.periods.filter((period) => period.basis !== 'ACTUAL' || (period.end && period.end <= asOf));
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
  dscr: number | null;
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
