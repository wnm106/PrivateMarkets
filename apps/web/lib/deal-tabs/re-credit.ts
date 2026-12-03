/**
 * The real estate credit tabs on the deal page: their query, load, view and story, shared by the
 * tabs (components/allocation/RealEstateCredit.tsx) and the assistant's surface reader
 * (lib/deal-surface-reader.ts). Server-safe: no React and no '@/' imports. The figures are worked
 * out in lib/re-credit.ts. See docs/SURFACE_TABS.md.
 */
import {
  buildReBook, constructionSummary, covenantTest, dealRollup, label, lineAmount, linesFor, periodFigures,
  rentRollSummary, reportFlags, reserveRows, shownPeriods, statementComparison, tenantSummary, totalChecks, variance,
  type LineKind, type PeriodFigures, type ReBook, type ReNode,
} from '../re-credit';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/**
 * Which of these tabs a deal shows is decided by the DEAL_PIPELINE surface (the RE_CREDIT and
 * RE_CONSTRUCTION experiences), not here: the page passes the keys that qualified.
 */
export const RE_TAB_INFO = {
  re_properties: { label: 'Properties', purpose: 'Which properties secure the loan, what each is worth, how much of the loan each carries, and the loan-to-value by property and for the deal.' },
  re_financials: { label: 'Property financials', purpose: 'How each property is performing: its operating statement line by line (income, expenses, NOI, reserves, net cash flow, debt service and coverage) against underwriting, budget and year to date, and its trend.' },
  re_tenants: { label: 'Tenants', purpose: 'Who pays the rent: tenant concentration, tenant credit, lease term remaining and when the rent rolls.' },
  re_rentroll: { label: 'Rent roll', purpose: 'Every lease and unit type on each property: occupancy, in-place rent against market and the mark to market.' },
  re_construction: { label: 'Construction', purpose: 'Whether the project will finish on budget and on time: budget spent, loan funded, equity in, the in-balance test, and each milestone against the outside completion date.' },
  re_covenants: { label: 'RE covenants', purpose: 'Whether the deal meets its real estate covenants (DSCR, debt yield, LTV, LTC, occupancy), how close it is to a cash management trigger, and the cushion left.' },
  re_reserves: { label: 'Reserves & reports', purpose: 'Whether the lender reserves are funded to their requirement, and whether each property\'s appraisal, environmental, condition, flood and insurance reports are current.' },
} as const;

export type ReTabKey = keyof typeof RE_TAB_INFO;
export const RE_PANEL_KEYS = Object.keys(RE_TAB_INFO) as ReTabKey[];

export const RE_BOOK_QUERY = `
  query RealEstateBook($asOfDate: Date, $knowledgeDate: DateTime) {
    properties: entities(filter: { domainCode: "RE_PROPERTY", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    periods: entities(filter: { domainCode: "RE_PROPERTY_PERIOD", isActive: true }, pagination: { first: 2000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    leases: entities(filter: { domainCode: "RE_LEASE", isActive: true }, pagination: { first: 2000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    milestones: entities(filter: { domainCode: "RE_MILESTONE", isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    covenants: entities(filter: { domainCode: "RE_COVENANT", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    reserves: entities(filter: { domainCode: "RE_RESERVE", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
  }
`;

type Edges = { edges: Array<{ node: ReNode }> };
type BookData = Record<'properties' | 'periods' | 'leases' | 'milestones' | 'covenants' | 'reserves', Edges>;

/** The deal's real estate records at the user's dates, as one book. */
export async function loadReBook(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<ReBook>> {
  const result = await run<BookData>(RE_BOOK_QUERY, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate });
  return outcome(result, () => {
    const nodes = (key: keyof BookData) => (result.data?.[key]?.edges || []).map((edge) => edge.node);
    return buildReBook(input.dealId, {
      properties: nodes('properties'),
      periods: nodes('periods'),
      leases: nodes('leases'),
      milestones: nodes('milestones'),
      covenants: nodes('covenants'),
      reserves: nodes('reserves'),
    });
  });
}

/** Everything the tabs draw, worked out once from the book at As Of. */
export function reView(book: ReBook, asOf: string) {
  const rollup = dealRollup(book, asOf);
  return {
    book,
    rollup,
    tenants: tenantSummary(book, asOf),
    rentRolls: book.properties.map((property) => ({ property, summary: rentRollSummary(property.leases) })),
    construction: book.properties.flatMap((property) => {
      const summary = constructionSummary(property);
      return summary ? [summary] : [];
    }),
    covenants: book.covenants.map((covenant) => covenantTest(covenant, rollup, asOf)),
    reserves: reserveRows(book),
    reports: book.properties.map((property) => reportFlags(property, asOf)),
  };
}
export type ReView = ReturnType<typeof reView>;

const round = (value: number | null, digits = 2) => (value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits)));
/** Dollars to the dollar; multiples and percents to two places. */
const roundLine = (kind: LineKind, value: number | null) => round(value, kind === 'usd' ? 0 : 2);

function tabStories(view: ReView, asOf: string): Record<ReTabKey, Pick<SurfaceTab, 'howToRead' | 'data'>> {
  const { book, rollup } = view;
  return {
    re_properties: {
      howToRead: 'Amounts are dollars. ltv is the allocated loan over the as-is appraised value, as a percent; stabilizedLtv uses the as-stabilized value. loanShare is the property\'s share of the deal loan.',
      data: {
        properties: book.properties.length,
        loan: rollup.loan,
        asIsValue: rollup.appraisedValue,
        stabilizedValue: rollup.stabilizedValue,
        ltv: round(rollup.ltv, 1),
        stabilizedLtv: round(rollup.stabilizedLtv, 1),
        rentableSf: rollup.sf,
        units: rollup.units || null,
        byProperty: book.properties.slice(0, 40).map((property) => ({
          name: property.name,
          type: label('propertyType', property.propertyType),
          businessPlan: label('businessPlan', property.businessPlan),
          location: [property.city, property.state].filter(Boolean).join(', '),
          market: property.market,
          rentableSf: property.sf,
          units: property.units,
          allocatedLoan: property.allocatedLoan,
          asIsValue: property.appraisedValue,
          appraisalDate: property.appraisalDate || null,
          capRate: property.capRate,
          ltv: round(property.appraisedValue ? (property.allocatedLoan / property.appraisedValue) * 100 : null, 1),
          loanShare: round(rollup.loan ? (property.allocatedLoan / rollup.loan) * 100 : null, 1),
        })),
      },
    },
    re_financials: {
      howToRead: 'Amounts are dollars for the months a statement covers: twelve, except a year to date (ytd, with its months). Lines run in statement order, named as on screen, and deductions from income (vacancy, concessions, credit loss) are negative. latest is each property\'s latest trailing-twelve-month actual on or before As Of. underwritten is the underwriting, or the projection where there is none. budgetToDate is the budget scaled to the year to date\'s months, to compare with ytd. vsUnderwritten is latest less underwritten for each line; favorable says whether the difference is better for the lender (more income, lower costs, higher coverage). Where a statement has lines, they add up to its totals; totalsDiffer lists a reported total its lines do not match, and the lines win. A statement with no lines shows its reported totals only. DSCR on NCF (net cash flow over debt service) is the one the covenants test; DSCR on NOI uses net operating income. Debt yield is over the property\'s allocated loan, annualized for a part year. trend gives each trailing-twelve-month statement\'s headline figures. The deal figures add each property\'s latest actual statement.',
      data: {
        asOf,
        deal: {
          basis: rollup.basis,
          noi: rollup.noi,
          ncf: rollup.ncf,
          debtService: rollup.debtService,
          dscr: round(rollup.dscr),
          dscrNoi: round(rollup.dscrNoi),
          debtYield: round(rollup.debtYield),
          occupancy: round(rollup.occupancy, 1),
        },
        byProperty: book.properties.slice(0, 20).map((property) => {
          const compared = statementComparison(property, asOf);
          const statements = [compared.latest, compared.underwritten, compared.ytd, compared.budgetToDate].filter((figures): figures is PeriodFigures => figures != null);
          const lines = linesFor(statements.map((figures) => figures.period));
          const statement = (figures: PeriodFigures | null) => (figures
            ? {
              end: figures.period.end,
              basis: figures.period.basis,
              months: figures.period.months,
              lines: Object.fromEntries(lines.map((line) => [line.name, roundLine(line.kind, lineAmount(figures, line.key))])),
            }
            : null);
          const vsUnderwritten = compared.latest && compared.underwritten
            ? lines.flatMap((line) => {
              const result = variance(line, lineAmount(compared.latest as PeriodFigures, line.key), lineAmount(compared.underwritten as PeriodFigures, line.key));
              return result.amount == null ? [] : [{ line: line.name, amount: roundLine(line.kind, result.amount), pct: round(result.pct, 1), favorable: result.favorable }];
            })
            : null;
          return {
            name: property.name,
            perArea: compared.per.by === 'unit' ? `per unit, ${compared.per.count} units` : `per square foot, ${compared.per.count} sq ft`,
            latest: statement(compared.latest),
            underwritten: statement(compared.underwritten),
            vsUnderwritten,
            ytd: statement(compared.ytd),
            budgetToDate: statement(compared.budgetToDate),
            totalsDiffer: compared.latest ? totalChecks(compared.latest.period).map((check) => ({ total: check.name, lines: check.lines, reported: check.reported })) : [],
            trend: shownPeriods(property, asOf).slice(-6).map((period) => {
              const figures = periodFigures(period, property.allocatedLoan);
              return {
                end: period.end,
                basis: period.basis,
                egi: figures.egi,
                opex: period.opex,
                noi: figures.noi,
                ncf: figures.ncf,
                debtService: period.debtService,
                dscr: round(figures.dscr),
                dscrNoi: round(figures.dscrNoi),
                debtYield: round(figures.debtYield),
                occupancy: period.occupancy,
              };
            }),
          };
        }),
      },
    },
    re_tenants: {
      howToRead: 'Commercial leases only; residential unit types are on the Rent roll. share is the tenant\'s share of commercial rent (in place plus signed), as a percent. walt is the rent-weighted average years left on the leases at As Of. investmentGradeShare counts tenants rated BBB- or better. rollover gives the rent and square feet expiring in each year.',
      data: {
        asOf,
        commercialRent: view.tenants.commercialRent,
        walt: round(view.tenants.walt),
        topTenantShare: round(view.tenants.topTenantShare, 1),
        topFiveShare: round(view.tenants.topFiveShare, 1),
        investmentGradeShare: round(view.tenants.investmentGradeShare, 1),
        residentialLines: view.tenants.residentialLines,
        expiringWithin12Months: view.tenants.tenants.filter((row) => row.expiresWithin12Months).map((row) => row.lease.tenant),
        onNotice: view.tenants.tenants.filter((row) => row.lease.status === 'NOTICE').map((row) => row.lease.tenant),
        rollover: view.tenants.rollover.map((bucket) => ({ year: bucket.year, sf: bucket.sf, rent: bucket.rent, share: round(bucket.share, 1) })),
        tenants: view.tenants.tenants.slice(0, 60).map((row) => ({
          tenant: row.lease.tenant,
          property: row.property.name,
          suite: row.lease.suite,
          status: label('leaseStatus', row.lease.status),
          sf: row.lease.sf,
          rent: row.lease.rent,
          share: round(row.share, 1),
          rating: row.lease.rating || null,
          expiry: row.lease.expiry || null,
          yearsLeft: round(row.remainingYears, 1),
          options: row.lease.options || null,
        })),
      },
    },
    re_rentroll: {
      howToRead: 'Rents are annual dollars. physicalOccupancy is occupied space (by units for residential, by square feet otherwise) over all space; leasedOccupancy adds signed leases not yet occupied. lossToLease is how far in-place rent on occupied space is below market, as a percent; negative is above market.',
      data: { properties: view.rentRolls.slice(0, 20).map(({ property, summary }) => ({
        property: property.name,
        lines: summary.lines,
        sf: summary.sf,
        units: summary.residential ? summary.units : null,
        occupiedUnits: summary.residential ? summary.occupiedUnits : null,
        physicalOccupancy: round(summary.physicalOccupancy, 1),
        leasedOccupancy: round(summary.leasedOccupancy, 1),
        inPlaceRent: summary.inPlaceRent,
        signedRent: summary.signedRent,
        marketRentOnOccupied: summary.marketOnOccupied,
        lossToLease: round(summary.lossToLease, 1),
        leases: property.leases.slice(0, 60).map((lease) => ({
          suite: lease.suite,
          tenant: lease.tenant,
          status: label('leaseStatus', lease.status),
          sf: lease.sf,
          units: lease.units,
          occupiedUnits: lease.occupiedUnits,
          expiry: lease.expiry || null,
          rent: lease.rent,
          market: lease.market,
        })),
      })) },
    },
    re_construction: {
      howToRead: 'Amounts are dollars. equityRequired is the budget less the loan; equityIn is cost to date the loan has not funded. balanceGap is undrawn loan plus equity still to come, less cost to complete: negative means the loan is out of balance. pctComplete is weighted by budget. cushionDays is the outside completion date less forecast completion; slipDays is forecast less planned, positive is late.',
      data: view.construction.length === 0 ? { note: 'No construction budget is recorded for this deal\'s properties.' } : { projects: view.construction.map((summary) => ({
        property: summary.property.name,
        budget: summary.budget,
        costToDate: summary.costToDate,
        costToComplete: summary.costToComplete,
        loanCommitment: summary.loanCommitment,
        loanFunded: summary.drawn,
        undrawn: summary.undrawn,
        equityRequired: summary.equityRequired,
        equityIn: summary.equityIn,
        balanceGap: summary.balanceGap,
        pctComplete: round(summary.pctComplete, 1),
        forecastCompletion: summary.forecastCompletion || null,
        outsideCompletion: summary.property.outsideCompletion || null,
        cushionDays: summary.cushionDays,
        lateMilestones: summary.lateMilestones,
        milestones: summary.rows.map((row) => ({
          milestone: row.milestone.name,
          status: label('milestoneStatus', row.milestone.status),
          planned: row.milestone.planned || null,
          forecast: row.milestone.forecast || null,
          slipDays: row.slipDays,
          pctComplete: row.milestone.pctComplete,
          budget: row.milestone.budget,
          costToDate: row.milestone.costToDate,
          loanFunded: row.milestone.drawn,
        })),
      })) },
    },
    re_covenants: {
      howToRead: 'DSCR is a multiple; debt yield, LTV, LTC and occupancy are percents. A minimum breaches below its level and a maximum above it; at the level passes. trigger is the cash management level short of a breach. status NOT_TESTED means the first test date is after As Of; wouldBe is the result if tested now. cushion is how far the driver (cash flow, value or cost) can fall before a breach, as a percent. Values come from each property\'s latest actual statement on or before As Of, or its projection when it has none (basis).',
      data: {
        asOf,
        breaches: view.covenants.filter((test) => test.status === 'BREACH').length,
        inCashManagement: view.covenants.filter((test) => test.status === 'TRIGGER').length,
        covenants: view.covenants.map((test) => ({
          covenant: test.covenant.name,
          metric: test.covenant.metric,
          direction: test.covenant.direction,
          level: test.covenant.level,
          trigger: test.covenant.trigger,
          value: round(test.value),
          basis: test.basis,
          status: test.status,
          wouldBe: test.wouldBe,
          cushion: round(test.cushion, 1),
          firstTest: test.covenant.firstTest || null,
          consequence: test.covenant.triggerAction || null,
          clause: test.covenant.clause || null,
        })),
      },
    },
    re_reserves: {
      howToRead: 'Amounts are dollars. A reserve with no balance is funded at closing. shortfall is required less balance. appraisalStale is an appraisal more than 12 months old at As Of; insuranceDue is a policy expiring within 60 days; floodHazard is a FEMA zone starting A or V.',
      data: {
        asOf,
        required: view.reserves.reduce((total, row) => total + (row.reserve.required || 0), 0),
        held: view.reserves.reduce((total, row) => total + (row.reserve.balance || 0), 0),
        shortfall: view.reserves.reduce((total, row) => total + (row.shortfall || 0), 0),
        reserves: view.reserves.map((row) => ({
          reserve: row.reserve.name,
          type: label('reserveType', row.reserve.reserveType),
          required: row.reserve.required,
          balance: row.reserve.balance,
          shortfall: row.shortfall,
          monthlyDeposit: row.reserve.monthlyDeposit,
          statementDate: row.reserve.statementDate || null,
        })),
        reports: view.reports.map((flags) => ({
          property: flags.property.name,
          appraisalDate: flags.property.appraisalDate || null,
          appraisalAgeMonths: flags.appraisalAgeMonths,
          appraisalStale: flags.appraisalStale,
          phase1Finding: flags.property.phase1Finding || null,
          immediateRepairs: flags.property.immediateRepairs,
          floodZone: flags.property.floodZone || null,
          floodHazard: flags.floodHazard,
          insuranceExpiry: flags.property.insuranceExpiry || null,
          insuranceDue: flags.insuranceDue,
        })),
      },
    },
  };
}

/** Every real estate tab in `shown`, with its label, purpose and story; data: null until the book loads. */
export function reTabs(view: ReView | null, asOf: string, shown: readonly ReTabKey[] = RE_PANEL_KEYS): Record<string, SurfaceTab> {
  const stories = view ? tabStories(view, asOf) : null;
  return Object.fromEntries(shown.map((key) => [key, { ...RE_TAB_INFO[key], ...(stories ? stories[key] : { data: null }) }]));
}
