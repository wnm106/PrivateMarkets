'use client';

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { Bound as BoundValue, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTabs, type TabPayload } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  buildReBook, constructionSummary, covenantTest, dealRollup, formatMetric, label, periodFigures,
  rentRollSummary, reportFlags, reserveRows, shownPeriods, tenantSummary,
  type CovenantStatus, type ReBook, type ReLease, type ReNode, type RePeriod, type ReProperty,
} from '@/lib/re-credit';

/** A bound value; numbers and blanks go to the sources panel as text. */
function Bound({ bind, value, children }: { bind: AttrBind | null; value?: string | number | null; children: ReactNode }) {
  return <BoundValue bind={bind} value={value == null ? undefined : String(value)}>{children}</BoundValue>;
}

/**
 * The real estate tabs on the deal record. Which of them a deal shows is decided
 * by the DEAL_PIPELINE surface (the RE_CREDIT and RE_CONSTRUCTION experiences),
 * not here: the page passes the keys that qualified.
 */
export const RE_TAB_INFO = {
  re_properties: { label: 'Properties', purpose: 'Which properties secure the loan, what each is worth, how much of the loan each carries, and the loan-to-value by property and for the deal.' },
  re_financials: { label: 'Property financials', purpose: 'How each property is performing: trailing-twelve-month income, NOI, cash flow, DSCR and debt yield by property, against the underwritten or projected year.' },
  re_tenants: { label: 'Tenants', purpose: 'Who pays the rent: tenant concentration, tenant credit, lease term remaining and when the rent rolls.' },
  re_rentroll: { label: 'Rent roll', purpose: 'Every lease and unit type on each property: occupancy, in-place rent against market and the mark to market.' },
  re_construction: { label: 'Construction', purpose: 'Whether the project will finish on budget and on time: budget spent, loan funded, equity in, the in-balance test, and each milestone against the outside completion date.' },
  re_covenants: { label: 'RE covenants', purpose: 'Whether the deal meets its real estate covenants (DSCR, debt yield, LTV, LTC, occupancy), how close it is to a cash management trigger, and the cushion left.' },
  re_reserves: { label: 'Reserves & reports', purpose: 'Whether the lender reserves are funded to their requirement, and whether each property\'s appraisal, environmental, condition, flood and insurance reports are current.' },
} as const;

export type ReTabKey = keyof typeof RE_TAB_INFO;
export const RE_PANEL_KEYS = Object.keys(RE_TAB_INFO) as ReTabKey[];

const LISTED = 12;

const BOOK = `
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

// ---------------------------------------------------------------- formatting

function usd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(abs >= 100_000_000 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000).toLocaleString('en-US')}K`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}
const count = (value: number | null | undefined) => (value == null ? '—' : Math.round(value).toLocaleString('en-US'));
const pct = (value: number | null | undefined, digits = 1) => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`);
const times = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}x`);
function shortDay(value: string): string {
  if (!value) return '—';
  const [year, month, date] = value.split('-').map(Number);
  if (!year || !month || !date) return value;
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
const signedDays = (days: number | null) => (days == null ? '—' : days === 0 ? 'On plan' : days > 0 ? `${days} days late` : `${-days} days early`);

const STATUS_LABEL: Record<CovenantStatus, string> = {
  PASS: 'Pass',
  TRIGGER: 'Cash management',
  BREACH: 'Breach',
  NOT_TESTED: 'Not yet tested',
  NO_DATA: 'No data',
};
const STATUS_TONE: Record<CovenantStatus, Tone> = { PASS: 'ok', TRIGGER: 'warn', BREACH: 'bad', NOT_TESTED: 'mute', NO_DATA: 'mute' };

type Tone = 'ok' | 'warn' | 'bad' | 'mute';

function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`re-pill ${tone}`}>{children}</span>;
}

// ---------------------------------------------------------------- binds

const propertyBind = (property: ReProperty, code: string, name: string) => attrBind(property.id, 'RE_PROPERTY', code, name, property.name);
const periodBind = (property: ReProperty, period: RePeriod, code: string, name: string) => attrBind(period.id, 'RE_PROPERTY_PERIOD', code, name, `${property.name}: ${shortDay(period.end)}`);
const leaseBind = (lease: ReLease, code: string, name: string) => attrBind(lease.id, 'RE_LEASE', code, name, lease.tenant);

function Fact({ title, children, sub }: { title: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="da-fact">
      <span>{title}</span>
      <strong>{children}</strong>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="re-empty">{children}</div>;
}

// ---------------------------------------------------------------- the component

export function RealEstateCredit({
  dealId,
  dealName,
  tab,
  shown,
}: {
  dealId: string;
  dealName?: string;
  /** The open tab on the deal page. */
  tab: string;
  /** The real estate tabs the surface qualified for this deal, in page order. */
  shown: ReTabKey[];
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const asOf = asOfDate.slice(0, 10);
  const [book, setBook] = useState<ReBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useLatestRequest();

  const load = useCallback(async () => {
    const request = latest.begin();
    setError(null);
    const result = await graphqlQuery<Record<'properties' | 'periods' | 'leases' | 'milestones' | 'covenants' | 'reserves', Edges>>(
      BOOK, { asOfDate, knowledgeDate }, 'network-only', request.signal,
    );
    if (!request.current(result)) return;
    if (result.error?.message) {
      setError(result.error.message);
      return;
    }
    const nodes = (key: keyof NonNullable<typeof result.data>) => (result.data?.[key]?.edges || []).map((edge) => edge.node);
    setBook(buildReBook(dealId, {
      properties: nodes('properties'),
      periods: nodes('periods'),
      leases: nodes('leases'),
      milestones: nodes('milestones'),
      covenants: nodes('covenants'),
      reserves: nodes('reserves'),
    }));
  }, [latest, asOfDate, knowledgeDate, dealId]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(() => (book ? buildView(book, asOf) : null), [book, asOf]);

  usePublishTabs(useMemo(() => {
    const payloads = view ? publishedTabs(view, asOf) : null;
    return Object.fromEntries(shown.map((key) => [key, { ...RE_TAB_INFO[key], ...(payloads ? payloads[key] : { data: null }) } satisfies TabPayload]));
  }, [shown, view, asOf]));

  if (!shown.includes(tab as ReTabKey)) return null;
  return (
    <div className="da re-tabs">
        {error && <div className="xp-error">{error}</div>}
        {!view && !error && <div className="xp-empty">Loading real estate data…</div>}
        {view && view.book.properties.length === 0 && (
          <Empty>No properties are linked to {dealName || 'this deal'} yet. Add an RE Property record linked to the deal to fill these tabs.</Empty>
        )}
        {view && view.book.properties.length > 0 && (
          <>
            {tab === 're_properties' && <PropertiesTab view={view} />}
            {tab === 're_financials' && <FinancialsTab view={view} asOf={asOf} />}
            {tab === 're_tenants' && <TenantsTab view={view} asOf={asOf} />}
            {tab === 're_rentroll' && <RentRollTab view={view} />}
            {tab === 're_construction' && <ConstructionTab view={view} asOf={asOf} />}
            {tab === 're_covenants' && <CovenantsTab view={view} asOf={asOf} />}
            {tab === 're_reserves' && <ReservesTab view={view} asOf={asOf} />}
          </>
        )}
    </div>
  );
}

// ---------------------------------------------------------------- one view for screen and assistant

function buildView(book: ReBook, asOf: string) {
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
type View = ReturnType<typeof buildView>;

function publishedTabs(view: View, asOf: string): Record<ReTabKey, Pick<TabPayload, 'howToRead' | 'data'>> {
  const { book, rollup } = view;
  const round = (value: number | null, digits = 2) => (value == null ? null : Number(value.toFixed(digits)));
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
      howToRead: 'Each statement covers twelve months ending on its period end. basis is actual (trailing twelve months), underwritten or projected; only actual statements ended on or before As Of are shown. EGI = gross potential rent less vacancy plus other income. NOI = EGI less operating expenses. NCF = NOI less reserves and leasing costs. DSCR = NCF / debt service. debtYield = NOI / allocated loan, as a percent. The deal figures add each property\'s latest actual statement.',
      data: {
        asOf,
        deal: {
          basis: rollup.basis,
          noi: rollup.noi,
          ncf: rollup.ncf,
          debtService: rollup.debtService,
          dscr: round(rollup.dscr),
          debtYield: round(rollup.debtYield),
          occupancy: round(rollup.occupancy, 1),
        },
        byProperty: book.properties.slice(0, 20).map((property) => ({
          name: property.name,
          statements: shownPeriods(property, asOf).slice(-6).map((period) => {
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
              debtYield: round(figures.debtYield),
              occupancy: period.occupancy,
            };
          }),
        })),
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

// ---------------------------------------------------------------- derivations shared by tabs

function sumHow(title: string, value: string, formula: string, rows: Array<{ label: string; sub?: string; value: string; bind?: AttrBind | null }>): Derivation {
  return { title, value, formula, rows: rows.slice(0, LISTED), more: rows.length > LISTED ? rows.length - LISTED : undefined };
}

const loanRows = (view: View) => view.book.properties.map((property) => ({ label: property.name, value: usd(property.allocatedLoan), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') }));
const valueRows = (view: View) => view.book.properties.map((property) => ({ label: property.name, value: usd(property.appraisedValue), bind: propertyBind(property, 'RE_APPRAISED_VALUE', 'As-Is Appraised Value') }));

function testedRows(view: View, pick: 'noi' | 'ncf' | 'debtService') {
  return view.rollup.tested.map((row) => ({
    label: row.property.name,
    sub: `${label('basis', row.basis)}, ${shortDay(row.figures.period.end)}`,
    value: usd(pick === 'debtService' ? row.figures.period.debtService : row.figures[pick]),
    bind: pick === 'debtService' ? periodBind(row.property, row.figures.period, 'RE_DEBT_SERVICE', 'Debt Service') : null,
  }));
}

// ---------------------------------------------------------------- Properties

function PropertiesTab({ view }: { view: View }) {
  const { book, rollup } = view;
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Properties</h2>
        <p>{book.properties.length} propert{book.properties.length === 1 ? 'y' : 'ies'} securing the loan. LTV is the allocated loan over the as-is appraised value.</p>
      </div>
      <div className="da-ribbon re-ribbon">
        <div className="da-facts six">
          <Fact title="Properties"><Derived name="Properties" how={() => sumHow('Properties', String(book.properties.length), 'The properties linked to this deal.', book.properties.map((property) => ({ label: property.name, value: label('propertyType', property.propertyType), bind: propertyBind(property, 'RE_PROPERTY_TYPE', 'Property Type') })))}>{book.properties.length}</Derived></Fact>
          <Fact title="Loan"><Derived name="Loan" how={() => sumHow('Loan', usd(rollup.loan), 'The allocated loan amounts of the properties, added up.', loanRows(view))}>{usd(rollup.loan)}</Derived></Fact>
          <Fact title="As-is value"><Derived name="As-is value" how={() => sumHow('As-is value', usd(rollup.appraisedValue), 'The as-is appraised values of the properties, added up.', valueRows(view))}>{usd(rollup.appraisedValue)}</Derived></Fact>
          <Fact title="LTV"><Derived name="LTV" how={() => ({ title: 'LTV', value: pct(rollup.ltv), formula: 'Loan divided by the as-is appraised value, both added up across the properties.', rows: [{ label: 'Loan', value: usd(rollup.loan) }, { label: 'As-is value', value: usd(rollup.appraisedValue) }] })}>{pct(rollup.ltv)}</Derived></Fact>
          <Fact title="Stabilized LTV"><Derived name="Stabilized LTV" how={() => sumHow('Stabilized LTV', pct(rollup.stabilizedLtv), 'Loan divided by the as-stabilized values, added up across the properties.', book.properties.map((property) => ({ label: property.name, value: usd(property.stabilizedValue), bind: propertyBind(property, 'RE_STABILIZED_VALUE', 'As-Stabilized Value') })))}>{pct(rollup.stabilizedLtv)}</Derived></Fact>
          <Fact title={rollup.units ? 'Square feet / units' : 'Square feet'}>
            <Derived name="Rentable square feet" how={() => sumHow('Rentable square feet', count(rollup.sf), 'Net rentable area of the properties, added up.', book.properties.map((property) => ({ label: property.name, value: count(property.sf), bind: propertyBind(property, 'RE_RENTABLE_SF', 'Rentable Square Feet') })))}>{count(rollup.sf)}</Derived>
            {rollup.units ? <> / <Derived name="Units" how={() => sumHow('Units / keys', count(rollup.units), 'Apartment units or hotel keys, added up.', book.properties.filter((property) => property.units).map((property) => ({ label: property.name, value: count(property.units), bind: propertyBind(property, 'RE_UNITS', 'Units / Keys') })))}>{count(rollup.units)}</Derived></> : null}
          </Fact>
        </div>
      </div>
      <div className="da-gridwrap re-frame">
        <table className="da-grid">
          <thead>
            <tr>
              <th>Property</th><th>Type</th><th>Business plan</th><th>Location</th><th className="num">Built</th><th className="num">Sq ft</th><th className="num">Units</th>
              <th className="num">Allocated loan</th><th className="num">As-is value</th><th>Appraised</th><th className="num">Cap rate</th><th className="num">LTV</th><th className="num">Share of loan</th>
            </tr>
          </thead>
          <tbody>
            {book.properties.map((property) => {
              const ltv = property.appraisedValue ? (property.allocatedLoan / property.appraisedValue) * 100 : null;
              const share = rollup.loan ? (property.allocatedLoan / rollup.loan) * 100 : null;
              return (
                <tr key={property.id}>
                  <td><b>{property.name}</b><small><Bound bind={propertyBind(property, 'RE_ADDRESS', 'Address')} value={property.address}>{property.address || '—'}</Bound></small></td>
                  <td><Bound bind={propertyBind(property, 'RE_PROPERTY_TYPE', 'Property Type')} value={property.propertyType}>{label('propertyType', property.propertyType)}</Bound></td>
                  <td><Bound bind={propertyBind(property, 'RE_BUSINESS_PLAN', 'Business Plan')} value={property.businessPlan}>{label('businessPlan', property.businessPlan)}</Bound></td>
                  <td>
                    <Bound bind={propertyBind(property, 'RE_CITY', 'City')} value={property.city}>{property.city}</Bound>, <Bound bind={propertyBind(property, 'RE_STATE', 'State')} value={property.state}>{property.state}</Bound>
                    <small><Bound bind={propertyBind(property, 'RE_MSA', 'Market')} value={property.market}>{property.market}</Bound></small>
                  </td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_YEAR_BUILT', 'Year Built')} value={property.yearBuilt}>{property.yearBuilt ?? '—'}</Bound></td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_RENTABLE_SF', 'Rentable Square Feet')} value={property.sf}>{count(property.sf)}</Bound></td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_UNITS', 'Units / Keys')} value={property.units}>{property.units ? count(property.units) : '—'}</Bound></td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount')} value={property.allocatedLoan}>{usd(property.allocatedLoan)}</Bound></td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_APPRAISED_VALUE', 'As-Is Appraised Value')} value={property.appraisedValue}>{usd(property.appraisedValue)}</Bound></td>
                  <td><Bound bind={propertyBind(property, 'RE_APPRAISAL_DATE', 'Appraisal Date')} value={property.appraisalDate}>{shortDay(property.appraisalDate)}</Bound></td>
                  <td className="num"><Bound bind={propertyBind(property, 'RE_APPRAISAL_CAP_RATE', 'Appraisal Cap Rate')} value={property.capRate}>{pct(property.capRate, 2)}</Bound></td>
                  <td className="num"><Derived name="Property LTV" how={() => ({ title: `${property.name} LTV`, value: pct(ltv), formula: 'Allocated loan divided by the as-is appraised value.', rows: [{ label: 'Allocated loan', value: usd(property.allocatedLoan), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') }, { label: 'As-is value', value: usd(property.appraisedValue), bind: propertyBind(property, 'RE_APPRAISED_VALUE', 'As-Is Appraised Value') }] })}>{pct(ltv)}</Derived></td>
                  <td className="num"><Derived name="Share of loan" how={() => ({ title: `${property.name} share of loan`, value: pct(share), formula: 'Allocated loan divided by the deal\'s total allocated loan.', rows: [{ label: 'Allocated loan', value: usd(property.allocatedLoan), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') }, { label: 'Deal loan', value: usd(rollup.loan) }] })}>{pct(share)}</Derived></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- Property financials

const LINES: Array<{ key: string; name: string; code?: string; derived?: (figures: ReturnType<typeof periodFigures>) => number | null; kind: 'usd' | 'x' | 'pct'; tone?: string; how?: string }> = [
  { key: 'gpr', name: 'Gross potential rent', code: 'RE_GROSS_POTENTIAL_RENT', kind: 'usd' },
  { key: 'vacancy', name: 'Vacancy and credit loss', code: 'RE_VACANCY_LOSS', kind: 'usd' },
  { key: 'other', name: 'Other income', code: 'RE_OTHER_INCOME', kind: 'usd' },
  { key: 'egi', name: 'Effective gross income', derived: (f) => f.egi, kind: 'usd', tone: 'sub', how: 'Gross potential rent less vacancy and credit loss, plus other income.' },
  { key: 'opex', name: 'Operating expenses', code: 'RE_OPERATING_EXPENSES', kind: 'usd' },
  { key: 'noi', name: 'Net operating income', derived: (f) => f.noi, kind: 'usd', tone: 'total', how: 'Effective gross income less operating expenses.' },
  { key: 'reserves', name: 'Reserves and leasing costs', code: 'RE_CAPITAL_RESERVES', kind: 'usd' },
  { key: 'ncf', name: 'Net cash flow', derived: (f) => f.ncf, kind: 'usd', tone: 'total', how: 'Net operating income less reserves and leasing costs.' },
  { key: 'debtService', name: 'Debt service', code: 'RE_DEBT_SERVICE', kind: 'usd' },
  { key: 'dscr', name: 'DSCR', derived: (f) => f.dscr, kind: 'x', tone: 'net', how: 'Net cash flow divided by debt service.' },
  { key: 'debtYield', name: 'Debt yield', derived: (f) => f.debtYield, kind: 'pct', tone: 'net', how: 'Net operating income divided by the property\'s allocated loan.' },
  { key: 'occupancy', name: 'Reported occupancy', code: 'RE_REPORTED_OCCUPANCY', kind: 'pct' },
];
const ATTR_NAME: Record<string, string> = {
  RE_GROSS_POTENTIAL_RENT: 'Gross Potential Rent', RE_VACANCY_LOSS: 'Vacancy and Credit Loss', RE_OTHER_INCOME: 'Other Income',
  RE_OPERATING_EXPENSES: 'Operating Expenses', RE_CAPITAL_RESERVES: 'Reserves and Leasing Costs', RE_DEBT_SERVICE: 'Debt Service', RE_REPORTED_OCCUPANCY: 'Reported Occupancy',
};
function lineValue(period: RePeriod, key: string): number | null {
  const map: Record<string, number | null> = { gpr: period.gpr, vacancy: period.vacancy, other: period.other, opex: period.opex, reserves: period.reserves, debtService: period.debtService, occupancy: period.occupancy };
  return map[key] ?? null;
}
const fmtLine = (kind: 'usd' | 'x' | 'pct', value: number | null) => (kind === 'usd' ? usd(value) : kind === 'x' ? times(value) : pct(value));

function FinancialsTab({ view, asOf }: { view: View; asOf: string }) {
  const { rollup } = view;
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Property financials</h2>
          <p>Trailing twelve months per statement. The deal figures add each property&apos;s latest actual statement on or before {shortDay(asOf)}{rollup.basis && rollup.basis !== 'ACTUAL' ? `; a property with no actuals uses its ${label('basis', rollup.basis).toLowerCase()} year` : ''}.</p>
        </div>
        <div className="da-ribbon re-ribbon">
          <div className="da-facts six">
            <Fact title="NOI"><Derived name="Deal NOI" how={() => sumHow('Deal NOI', usd(rollup.noi), 'Net operating income from each property\'s latest actual statement, added up.', testedRows(view, 'noi'))}>{usd(rollup.noi)}</Derived></Fact>
            <Fact title="Net cash flow"><Derived name="Deal net cash flow" how={() => sumHow('Deal net cash flow', usd(rollup.ncf), 'Net cash flow from each property\'s latest actual statement, added up.', testedRows(view, 'ncf'))}>{usd(rollup.ncf)}</Derived></Fact>
            <Fact title="Debt service"><Derived name="Deal debt service" how={() => sumHow('Deal debt service', usd(rollup.debtService), 'Twelve months of debt service on each property\'s statement, added up.', testedRows(view, 'debtService'))}>{usd(rollup.debtService)}</Derived></Fact>
            <Fact title="DSCR"><Derived name="Deal DSCR" how={() => ({ title: 'Deal DSCR', value: times(rollup.dscr), formula: 'Net cash flow divided by debt service, both added up across the properties.', rows: [{ label: 'Net cash flow', value: usd(rollup.ncf) }, { label: 'Debt service', value: usd(rollup.debtService) }] })}>{times(rollup.dscr)}</Derived></Fact>
            <Fact title="Debt yield"><Derived name="Deal debt yield" how={() => ({ title: 'Deal debt yield', value: pct(rollup.debtYield), formula: 'Net operating income divided by the loan, both added up across the properties.', rows: [{ label: 'NOI', value: usd(rollup.noi) }, { label: 'Loan', value: usd(rollup.loan) }] })}>{pct(rollup.debtYield)}</Derived></Fact>
            <Fact title="Occupancy"><Derived name="Deal occupancy" how={() => sumHow('Deal occupancy', pct(rollup.occupancy), 'Reported occupancy on each property\'s latest statement, weighted by its rentable square feet.', rollup.tested.map((row) => ({ label: row.property.name, sub: `${count(row.property.sf)} sq ft`, value: pct(row.figures.period.occupancy), bind: periodBind(row.property, row.figures.period, 'RE_REPORTED_OCCUPANCY', 'Reported Occupancy') })))}>{pct(rollup.occupancy)}</Derived></Fact>
          </div>
        </div>
      </section>
      {view.book.properties.map((property) => {
        const periods = shownPeriods(property, asOf);
        if (!periods.length) {
          return (
            <section className="da-sec" key={property.id}>
              <div className="da-sechead"><h2>{property.name}</h2></div>
              <Empty>No operating statements on or before {shortDay(asOf)}.</Empty>
            </section>
          );
        }
        const columns = periods.map((period) => ({ period, figures: periodFigures(period, property.allocatedLoan) }));
        return (
          <section className="da-sec da-stmt" key={property.id}>
            <div className="da-sechead">
              <h2>{property.name}</h2>
              <p>{label('propertyType', property.propertyType)}, {label('businessPlan', property.businessPlan).toLowerCase()}. Allocated loan <Bound bind={propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount')} value={property.allocatedLoan}>{usd(property.allocatedLoan)}</Bound>.</p>
            </div>
            <div className="da-gridwrap re-frame">
              <table className="da-grid da-roll">
                <thead>
                  <tr>
                    <th>Twelve months to</th>
                    {columns.map(({ period }) => (
                      <th key={period.id} className={`num${period.basis === 'ACTUAL' ? ' actual' : ''}`}>
                        <Bound bind={periodBind(property, period, 'RE_PERIOD_END', 'Period End')} value={period.end}>{shortDay(period.end)}</Bound>
                        <small><Bound bind={periodBind(property, period, 'RE_PERIOD_BASIS', 'Basis')} value={period.basis}>{label('basis', period.basis)}</Bound></small>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {LINES.map((line) => (
                    <tr key={line.key} className={line.tone || ''}>
                      <td>{line.name}</td>
                      {columns.map(({ period, figures }) => {
                        if (line.code) {
                          const value = lineValue(period, line.key);
                          return <td key={period.id} className="num"><Bound bind={periodBind(property, period, line.code, ATTR_NAME[line.code])} value={value}>{fmtLine(line.kind, value)}</Bound></td>;
                        }
                        const value = line.derived ? line.derived(figures) : null;
                        return (
                          <td key={period.id} className="num">
                            <Derived name={line.name} how={() => ({
                              title: `${line.name}, ${shortDay(period.end)}`,
                              value: fmtLine(line.kind, value),
                              formula: line.how || '',
                              rows: line.key === 'egi'
                                ? [{ label: 'Gross potential rent', value: usd(period.gpr), bind: periodBind(property, period, 'RE_GROSS_POTENTIAL_RENT', 'Gross Potential Rent') }, { label: 'Vacancy and credit loss', value: usd(-period.vacancy), bind: periodBind(property, period, 'RE_VACANCY_LOSS', 'Vacancy and Credit Loss') }, { label: 'Other income', value: usd(period.other), bind: periodBind(property, period, 'RE_OTHER_INCOME', 'Other Income') }]
                                : line.key === 'noi'
                                  ? [{ label: 'Effective gross income', value: usd(figures.egi) }, { label: 'Operating expenses', value: usd(-period.opex), bind: periodBind(property, period, 'RE_OPERATING_EXPENSES', 'Operating Expenses') }]
                                  : line.key === 'ncf'
                                    ? [{ label: 'Net operating income', value: usd(figures.noi) }, { label: 'Reserves and leasing costs', value: usd(-period.reserves), bind: periodBind(property, period, 'RE_CAPITAL_RESERVES', 'Reserves and Leasing Costs') }]
                                    : line.key === 'dscr'
                                      ? [{ label: 'Net cash flow', value: usd(figures.ncf) }, { label: 'Debt service', value: usd(period.debtService), bind: periodBind(property, period, 'RE_DEBT_SERVICE', 'Debt Service') }]
                                      : [{ label: 'Net operating income', value: usd(figures.noi) }, { label: 'Allocated loan', value: usd(property.allocatedLoan), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') }],
                            })}>{fmtLine(line.kind, value)}</Derived>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- Tenants

function TenantsTab({ view, asOf }: { view: View; asOf: string }) {
  const summary = view.tenants;
  const shareHow = (title: string, value: string, formula: string, rows: typeof summary.tenants) => sumHow(title, value, formula, rows.map((row) => ({ label: row.lease.tenant, sub: `${pct(row.share)} of rent`, value: usd(row.lease.rent), bind: leaseBind(row.lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') })));
  if (!summary.tenants.length) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>Tenants</h2></div>
        <Empty>
          {summary.residentialLines
            ? `No commercial leases. The ${summary.residentialLines} residential unit types are on the Rent roll tab, where occupancy and rent by unit type are shown.`
            : 'No leases are recorded. A hotel or owner-operated property earns operating revenue, shown on the Property financials tab.'}
        </Empty>
      </section>
    );
  }
  const expiring = summary.tenants.filter((row) => row.expiresWithin12Months);
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Tenants</h2>
          <p>Commercial leases at {shortDay(asOf)}{summary.residentialLines ? `; ${summary.residentialLines} residential unit types are on the Rent roll` : ''}.</p>
        </div>
        <div className="da-ribbon re-ribbon">
          <div className="da-facts six">
            <Fact title="Commercial rent"><Derived name="Commercial rent" how={() => shareHow('Commercial rent', usd(summary.commercialRent), 'Annual base rent on commercial leases, in place or signed, added up.', summary.tenants)}>{usd(summary.commercialRent)}</Derived></Fact>
            <Fact title="WALT"><Derived name="WALT" how={() => sumHow('Weighted average lease term', summary.walt == null ? '—' : `${summary.walt.toFixed(1)} yrs`, `Years left on each lease at ${shortDay(asOf)}, weighted by its annual rent.`, summary.tenants.map((row) => ({ label: row.lease.tenant, sub: usd(row.lease.rent), value: row.remainingYears == null ? '—' : `${row.remainingYears.toFixed(1)} yrs`, bind: leaseBind(row.lease, 'RE_LEASE_EXPIRY', 'Lease Expiry') })))}>{summary.walt == null ? '—' : `${summary.walt.toFixed(1)} yrs`}</Derived></Fact>
            <Fact title="Largest tenant" sub={summary.tenants[0].lease.tenant}><Derived name="Largest tenant share" how={() => shareHow('Largest tenant share', pct(summary.topTenantShare), 'The largest tenant\'s annual rent over commercial rent.', summary.tenants.slice(0, 1))}>{pct(summary.topTenantShare)}</Derived></Fact>
            <Fact title="Top five tenants"><Derived name="Top five share" how={() => shareHow('Top five tenants share', pct(summary.topFiveShare), 'The five largest tenants\' annual rent over commercial rent.', summary.tenants.slice(0, 5))}>{pct(summary.topFiveShare)}</Derived></Fact>
            <Fact title="Investment grade"><Derived name="Investment grade share" how={() => shareHow('Investment grade share', pct(summary.investmentGradeShare), 'Rent from tenants rated BBB- or better, over commercial rent.', summary.tenants.filter((row) => /^(AAA|AA|A|BBB)/.test(row.lease.rating)))}>{pct(summary.investmentGradeShare)}</Derived></Fact>
            <Fact title="Expiring in 12 months"><Derived name="Expiring in 12 months" how={() => shareHow('Rent expiring in 12 months', usd(expiring.reduce((total, row) => total + row.lease.rent, 0)), `Leases expiring within a year of ${shortDay(asOf)}.`, expiring)}>{expiring.length ? `${expiring.length} · ${usd(expiring.reduce((total, row) => total + row.lease.rent, 0))}` : 'None'}</Derived></Fact>
          </div>
        </div>
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>Tenant schedule</h2><p>Largest rent first.</p></div>
        <div className="da-gridwrap re-frame">
          <table className="da-grid">
            <thead>
              <tr><th>Tenant</th><th>Property</th><th>Suite</th><th className="num">Sq ft</th><th className="num">Annual rent</th><th className="num">Share</th><th>Rating</th><th>Expiry</th><th className="num">Years left</th><th className="num">Escalation</th><th>Options</th><th>Flags</th></tr>
            </thead>
            <tbody>
              {summary.tenants.map((row) => (
                <tr key={row.lease.id}>
                  <td><b>{row.lease.tenant}</b><small><Bound bind={leaseBind(row.lease, 'RE_LEASE_INDUSTRY', 'Tenant Industry')} value={row.lease.industry}>{row.lease.industry || '—'}</Bound></small></td>
                  <td>{row.property.name}</td>
                  <td><Bound bind={leaseBind(row.lease, 'RE_LEASE_SUITE', 'Suite / Unit Type')} value={row.lease.suite}>{row.lease.suite}</Bound></td>
                  <td className="num"><Bound bind={leaseBind(row.lease, 'RE_LEASE_SF', 'Square Feet')} value={row.lease.sf}>{count(row.lease.sf)}</Bound></td>
                  <td className="num"><Bound bind={leaseBind(row.lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent')} value={row.lease.rent}>{usd(row.lease.rent)}</Bound></td>
                  <td className="num"><Derived name="Share of rent" how={() => ({ title: `${row.lease.tenant} share of rent`, value: pct(row.share), formula: 'The tenant\'s annual rent over commercial rent.', rows: [{ label: 'Annual rent', value: usd(row.lease.rent), bind: leaseBind(row.lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') }, { label: 'Commercial rent', value: usd(summary.commercialRent) }] })}>{pct(row.share)}</Derived></td>
                  <td><Bound bind={leaseBind(row.lease, 'RE_LEASE_TENANT_RATING', 'Tenant Credit Rating')} value={row.lease.rating}>{row.lease.rating || '—'}</Bound></td>
                  <td><Bound bind={leaseBind(row.lease, 'RE_LEASE_EXPIRY', 'Lease Expiry')} value={row.lease.expiry}>{shortDay(row.lease.expiry)}</Bound></td>
                  <td className="num"><Derived name="Years left" how={() => ({ title: `${row.lease.tenant} years left`, value: row.remainingYears == null ? '—' : row.remainingYears.toFixed(1), formula: `Days from ${shortDay(asOf)} to the lease expiry, in years.`, rows: [{ label: 'Lease expiry', value: shortDay(row.lease.expiry), bind: leaseBind(row.lease, 'RE_LEASE_EXPIRY', 'Lease Expiry') }] })}>{row.remainingYears == null ? '—' : row.remainingYears.toFixed(1)}</Derived></td>
                  <td className="num"><Bound bind={leaseBind(row.lease, 'RE_LEASE_ESCALATION_PCT', 'Annual Escalation')} value={row.lease.escalation}>{pct(row.lease.escalation, 2)}</Bound></td>
                  <td className="re-wide"><Bound bind={leaseBind(row.lease, 'RE_LEASE_OPTIONS', 'Options')} value={row.lease.options}>{row.lease.options || '—'}</Bound></td>
                  <td>
                    {row.lease.status === 'NOTICE' && <Pill tone="bad">On notice</Pill>}
                    {row.lease.status === 'SIGNED' && <Pill tone="mute">Signed, not occupied</Pill>}
                    {row.expired && <Pill tone="bad">Past expiry</Pill>}
                    {row.expiresWithin12Months && row.lease.status !== 'NOTICE' && <Pill tone="warn">Expires within 12 months</Pill>}
                    {row.share >= 20 && <Pill tone="warn">Concentration</Pill>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>Lease rollover</h2><p>Rent and space expiring each year.</p></div>
        <div className="da-gridwrap re-frame">
          <table className="da-grid fit">
            <thead><tr><th>Year</th><th className="num">Leases</th><th className="num">Sq ft expiring</th><th className="num">Rent expiring</th><th className="num">Share of rent</th><th>Cumulative</th></tr></thead>
            <tbody>
              {summary.rollover.map((bucket, index) => {
                const cumulative = summary.rollover.slice(0, index + 1).reduce((total, item) => total + item.share, 0);
                const how = (title: string, value: string, formula: string) => sumHow(title, value, formula, bucket.tenants.map((row) => ({ label: row.lease.tenant, sub: shortDay(row.lease.expiry), value: usd(row.lease.rent), bind: leaseBind(row.lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') })));
                if (!bucket.tenants.length) {
                  return <tr key={bucket.year} className="re-quiet"><td>{bucket.year}</td><td colSpan={5}>No leases expire</td></tr>;
                }
                return (
                  <tr key={bucket.year}>
                    <td>{bucket.year}</td>
                    <td className="num"><Derived name="Leases expiring" how={() => how(`Leases expiring ${bucket.year}`, String(bucket.tenants.length), `Leases with an expiry in ${bucket.year}.`)}>{bucket.tenants.length}</Derived></td>
                    <td className="num"><Derived name="Square feet expiring" how={() => sumHow(`Square feet expiring ${bucket.year}`, count(bucket.sf), `Square feet on leases expiring in ${bucket.year}, added up.`, bucket.tenants.map((row) => ({ label: row.lease.tenant, value: count(row.lease.sf), bind: leaseBind(row.lease, 'RE_LEASE_SF', 'Square Feet') })))}>{count(bucket.sf)}</Derived></td>
                    <td className="num"><Derived name="Rent expiring" how={() => how(`Rent expiring ${bucket.year}`, usd(bucket.rent), `Annual rent on leases expiring in ${bucket.year}, added up.`)}>{usd(bucket.rent)}</Derived></td>
                    <td className="num"><Derived name="Share of rent expiring" how={() => how(`Share of rent expiring ${bucket.year}`, pct(bucket.share), 'Rent expiring this year over commercial rent.')}>{pct(bucket.share)}</Derived></td>
                    <td><span className="re-bar"><i style={{ width: `${Math.min(100, cumulative)}%` }} /></span><Derived name="Cumulative rollover" how={() => ({ title: `Rollover through ${bucket.year}`, value: pct(cumulative), formula: 'Share of rent expiring this year and every year before it, added up.', rows: summary.rollover.slice(0, index + 1).map((item) => ({ label: item.year, value: pct(item.share) })) })}>{pct(cumulative)}</Derived></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- Rent roll

function RentRollTab({ view }: { view: View }) {
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Rent roll</h2>
          <p>Annual rents. Residential lines are unit types; occupancy counts units. Commercial lines are suites; occupancy counts square feet.</p>
        </div>
      </section>
      {view.rentRolls.map(({ property, summary }) => {
        if (!property.leases.length) {
          return (
            <section className="da-sec" key={property.id}>
              <div className="da-sechead"><h2>{property.name}</h2></div>
              <Empty>No rent roll for this property. {property.propertyType === 'HOSPITALITY' ? 'A hotel has no leases; room and other revenue are on the Property financials tab.' : 'Add RE Lease records linked to the property.'}</Empty>
            </section>
          );
        }
        const lineRows = (pick: (lease: ReLease) => number, code: string, name: string, fmt = usd) => property.leases.map((lease) => ({ label: lease.tenant, sub: lease.suite, value: fmt(pick(lease)), bind: leaseBind(lease, code, name) }));
        return (
          <section className="da-sec" key={property.id}>
            <div className="da-sechead">
              <h2>{property.name}</h2>
              <p>
                {summary.residential ? <>Occupied units <Derived name="Occupied units" how={() => sumHow('Occupied units', count(summary.occupiedUnits), 'Occupied units on each unit type, added up.', lineRows((lease) => lease.occupiedUnits, 'RE_LEASE_OCCUPIED_UNITS', 'Occupied Units', count))}>{count(summary.occupiedUnits)}</Derived> of <Derived name="Units" how={() => sumHow('Units', count(summary.units), 'Units on each unit type, added up.', lineRows((lease) => lease.units, 'RE_LEASE_UNITS', 'Units', count))}>{count(summary.units)}</Derived>. </> : null}
                Physical occupancy <Derived name="Physical occupancy" how={() => ({ title: 'Physical occupancy', value: pct(summary.physicalOccupancy), formula: summary.residential ? 'Occupied units over all units.' : 'Occupied square feet over all square feet. Signed leases not yet occupied are not counted.', rows: summary.residential ? [{ label: 'Occupied units', value: count(summary.occupiedUnits) }, { label: 'Units', value: count(summary.units) }] : [{ label: 'Occupied sq ft', value: count(summary.occupiedSf) }, { label: 'Rentable sq ft on the roll', value: count(summary.sf) }] })}>{pct(summary.physicalOccupancy)}</Derived>
                {!summary.residential && summary.signedSf > 0 ? <>, leased <Derived name="Leased occupancy" how={() => ({ title: 'Leased occupancy', value: pct(summary.leasedOccupancy), formula: 'Occupied square feet plus signed leases not yet occupied, over all square feet.', rows: [{ label: 'Occupied sq ft', value: count(summary.occupiedSf) }, { label: 'Signed sq ft', value: count(summary.signedSf) }, { label: 'Rentable sq ft on the roll', value: count(summary.sf) }] })}>{pct(summary.leasedOccupancy)}</Derived></> : null}
                . In place <Derived name="In-place rent" how={() => sumHow('In-place rent', usd(summary.inPlaceRent), 'Annual rent on occupied lines, including space on notice, added up.', property.leases.filter((lease) => lease.status === 'OCCUPIED' || lease.status === 'NOTICE').map((lease) => ({ label: lease.tenant, sub: lease.suite, value: usd(lease.rent), bind: leaseBind(lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') })))}>{usd(summary.inPlaceRent)}</Derived>
                {' '}against market <Derived name="Market rent on occupied space" how={() => sumHow('Market rent on occupied space', usd(summary.marketOnOccupied), 'Market rent on each occupied line, scaled to its occupied share, added up.', property.leases.filter((lease) => lease.status === 'OCCUPIED' || lease.status === 'NOTICE').map((lease) => ({ label: lease.tenant, sub: lease.suite, value: usd(lease.market), bind: leaseBind(lease, 'RE_LEASE_MARKET_RENT', 'Market Annual Rent') })))}>{usd(summary.marketOnOccupied)}</Derived>
                : loss to lease <Derived name="Loss to lease" how={() => ({ title: 'Loss to lease', value: pct(summary.lossToLease), formula: 'Market rent on occupied space less in-place rent, over market rent on occupied space. Negative means rents are above market.', rows: [{ label: 'Market rent on occupied space', value: usd(summary.marketOnOccupied) }, { label: 'In-place rent', value: usd(summary.inPlaceRent) }] })}>{pct(summary.lossToLease)}</Derived>.
              </p>
            </div>
            <div className="da-gridwrap re-frame">
              <table className="da-grid">
                <thead>
                  <tr>
                    <th>{summary.residential ? 'Unit type' : 'Suite'}</th><th>{summary.residential ? 'Description' : 'Tenant'}</th><th>Status</th><th>Lease type</th><th className="num">Sq ft</th>
                    {summary.residential && <><th className="num">Units</th><th className="num">Occupied</th></>}
                    <th>Start</th><th>Expiry</th><th className="num">In-place rent</th><th className="num">Market rent</th><th className="num">{summary.residential ? 'Rent / unit / mo' : 'Rent / sq ft'}</th><th className="num">Mark to market</th>
                  </tr>
                </thead>
                <tbody>
                  {property.leases.map((lease) => {
                    const share = lease.units ? lease.occupiedUnits / lease.units : 0;
                    const unitRate = summary.residential
                      ? (lease.occupiedUnits ? lease.rent / lease.occupiedUnits / 12 : null)
                      : (lease.sf && lease.rent ? lease.rent / lease.sf : null);
                    const marketOccupied = lease.market * share;
                    const mtm = marketOccupied && lease.rent ? ((marketOccupied - lease.rent) / marketOccupied) * 100 : null;
                    return (
                      <tr key={lease.id} className={lease.status === 'VACANT' ? 're-vacant' : ''}>
                        <td><Bound bind={leaseBind(lease, 'RE_LEASE_SUITE', 'Suite / Unit Type')} value={lease.suite}>{lease.suite}</Bound></td>
                        <td><b>{lease.tenant}</b></td>
                        <td><Bound bind={leaseBind(lease, 'RE_LEASE_STATUS', 'Status')} value={lease.status}><Pill tone={lease.status === 'VACANT' || lease.status === 'NOTICE' ? 'bad' : lease.status === 'SIGNED' ? 'mute' : 'ok'}>{label('leaseStatus', lease.status)}</Pill></Bound></td>
                        <td><Bound bind={leaseBind(lease, 'RE_LEASE_TYPE', 'Lease Type')} value={lease.leaseType}>{label('leaseType', lease.leaseType)}</Bound></td>
                        <td className="num"><Bound bind={leaseBind(lease, 'RE_LEASE_SF', 'Square Feet')} value={lease.sf}>{count(lease.sf)}</Bound></td>
                        {summary.residential && <>
                          <td className="num"><Bound bind={leaseBind(lease, 'RE_LEASE_UNITS', 'Units')} value={lease.units}>{count(lease.units)}</Bound></td>
                          <td className="num"><Bound bind={leaseBind(lease, 'RE_LEASE_OCCUPIED_UNITS', 'Occupied Units')} value={lease.occupiedUnits}>{count(lease.occupiedUnits)}</Bound></td>
                        </>}
                        <td><Bound bind={leaseBind(lease, 'RE_LEASE_START', 'Lease Start')} value={lease.start}>{shortDay(lease.start)}</Bound></td>
                        <td><Bound bind={leaseBind(lease, 'RE_LEASE_EXPIRY', 'Lease Expiry')} value={lease.expiry}>{shortDay(lease.expiry)}</Bound></td>
                        <td className="num"><Bound bind={leaseBind(lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent')} value={lease.rent}>{lease.rent ? usd(lease.rent) : '—'}</Bound></td>
                        <td className="num"><Bound bind={leaseBind(lease, 'RE_LEASE_MARKET_RENT', 'Market Annual Rent')} value={lease.market}>{usd(lease.market)}</Bound></td>
                        <td className="num"><Derived name={summary.residential ? 'Rent per unit per month' : 'Rent per square foot'} how={() => ({ title: summary.residential ? `${lease.tenant} rent per occupied unit per month` : `${lease.tenant} rent per square foot`, value: unitRate == null ? '—' : summary.residential ? `$${Math.round(unitRate).toLocaleString('en-US')}` : `$${unitRate.toFixed(2)}`, formula: summary.residential ? 'In-place annual rent over occupied units, over twelve months.' : 'In-place annual rent over the square feet of the suite.', rows: [{ label: 'In-place rent', value: usd(lease.rent), bind: leaseBind(lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') }, summary.residential ? { label: 'Occupied units', value: count(lease.occupiedUnits), bind: leaseBind(lease, 'RE_LEASE_OCCUPIED_UNITS', 'Occupied Units') } : { label: 'Square feet', value: count(lease.sf), bind: leaseBind(lease, 'RE_LEASE_SF', 'Square Feet') }] })}>{unitRate == null ? '—' : summary.residential ? `$${Math.round(unitRate).toLocaleString('en-US')}` : `$${unitRate.toFixed(2)}`}</Derived></td>
                        <td className="num"><Derived name="Mark to market" how={() => ({ title: `${lease.tenant} mark to market`, value: pct(mtm), formula: 'Market rent on the occupied share of the line less in-place rent, over that market rent. Positive means in-place rent is below market.', rows: [{ label: 'Market rent', value: usd(lease.market), bind: leaseBind(lease, 'RE_LEASE_MARKET_RENT', 'Market Annual Rent') }, { label: 'Occupied share', value: pct(share * 100) }, { label: 'In-place rent', value: usd(lease.rent), bind: leaseBind(lease, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent') }] })}>{pct(mtm)}</Derived></td>
                      </tr>
                    );
                  })}
                  <tr className="re-total">
                    <td colSpan={4}>Total</td>
                    <td className="num"><Derived name="Square feet on the roll" how={() => sumHow('Square feet on the roll', count(summary.sf), 'Square feet on each line, added up.', lineRows((lease) => lease.sf, 'RE_LEASE_SF', 'Square Feet', count))}>{count(summary.sf)}</Derived></td>
                    {summary.residential && <>
                      <td className="num"><Derived name="Units" how={() => sumHow('Units', count(summary.units), 'Units on each unit type, added up.', lineRows((lease) => lease.units, 'RE_LEASE_UNITS', 'Units', count))}>{count(summary.units)}</Derived></td>
                      <td className="num"><Derived name="Occupied units" how={() => sumHow('Occupied units', count(summary.occupiedUnits), 'Occupied units on each unit type, added up.', lineRows((lease) => lease.occupiedUnits, 'RE_LEASE_OCCUPIED_UNITS', 'Occupied Units', count))}>{count(summary.occupiedUnits)}</Derived></td>
                    </>}
                    <td colSpan={2} />
                    <td className="num"><Derived name="Rent on the roll" how={() => sumHow('Rent on the roll', usd(summary.inPlaceRent + summary.signedRent), 'Annual rent on every line, in place or signed, added up.', lineRows((lease) => lease.rent, 'RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent'))}>{usd(summary.inPlaceRent + summary.signedRent)}</Derived></td>
                    <td className="num"><Derived name="Market rent on the roll" how={() => sumHow('Market rent on the roll', usd(summary.marketAll), 'Market rent on every line, occupied or not, added up.', lineRows((lease) => lease.market, 'RE_LEASE_MARKET_RENT', 'Market Annual Rent'))}>{usd(summary.marketAll)}</Derived></td>
                    <td colSpan={2} />
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- Construction

function ConstructionTab({ view, asOf }: { view: View; asOf: string }) {
  if (!view.construction.length) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>Construction</h2></div>
        <Empty>No construction budget is recorded for this deal&apos;s properties. Add RE Milestone records linked to a property.</Empty>
      </section>
    );
  }
  return (
    <>
      {view.construction.map((summary) => {
        const { property } = summary;
        const msRows = (pick: (index: number) => number, code: string, name: string) => summary.rows.map((row, index) => ({ label: row.milestone.name, value: usd(pick(index)), bind: attrBind(row.milestone.id, 'RE_MILESTONE', code, name, row.milestone.name) }));
        const msBind = (id: string, name: string, code: string, attr: string) => attrBind(id, 'RE_MILESTONE', code, attr, name);
        const cushionTone: Tone = summary.cushionDays == null ? 'mute' : summary.cushionDays < 0 ? 'bad' : summary.cushionDays < 60 ? 'warn' : 'ok';
        return (
          <Fragment key={property.id}>
            <section className="da-sec">
              <div className="da-sechead">
                <h2>{property.name} construction</h2>
                <p>
                  General contractor <Bound bind={propertyBind(property, 'RE_GENERAL_CONTRACTOR', 'General Contractor')} value={property.generalContractor}>{property.generalContractor || '—'}</Bound>.
                  {' '}Completion guaranteed by <Bound bind={propertyBind(property, 'RE_COMPLETION_GUARANTOR', 'Completion Guarantor')} value={property.completionGuarantor}>{property.completionGuarantor || '—'}</Bound>.
                </p>
              </div>
              <div className="da-ribbon re-ribbon">
                <div className="da-facts six">
                  <Fact title="Budget" sub={<>Cost to date <Derived name="Cost to date" how={() => sumHow('Cost to date', usd(summary.costToDate), 'Cost incurred on each milestone, added up.', msRows((i) => summary.rows[i].milestone.costToDate, 'RE_MS_COST_TO_DATE', 'Cost to Date'))}>{usd(summary.costToDate)}</Derived></>}>
                    <Derived name="Budget" how={() => sumHow('Budget', usd(summary.budget), 'The approved budget of each milestone, added up.', msRows((i) => summary.rows[i].milestone.budget, 'RE_MS_BUDGET', 'Budget'))}>{usd(summary.budget)}</Derived>
                  </Fact>
                  <Fact title="Complete" sub="Weighted by budget">
                    <Derived name="Percent complete" how={() => sumHow('Percent complete', pct(summary.pctComplete), 'Each milestone\'s percent complete, weighted by its budget.', summary.rows.map((row) => ({ label: row.milestone.name, sub: usd(row.milestone.budget), value: pct(row.milestone.pctComplete, 0), bind: msBind(row.milestone.id, row.milestone.name, 'RE_MS_PCT_COMPLETE', 'Percent Complete') })))}>{pct(summary.pctComplete)}</Derived>
                  </Fact>
                  <Fact title="Loan funded" sub={<>of <Bound bind={propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount')} value={summary.loanCommitment}>{usd(summary.loanCommitment)}</Bound> commitment</>}>
                    <Derived name="Loan funded" how={() => sumHow('Loan funded', usd(summary.drawn), 'Loan advanced against each milestone, added up.', msRows((i) => summary.rows[i].milestone.drawn, 'RE_MS_DRAWN', 'Loan Funded'))}>{usd(summary.drawn)}</Derived>
                  </Fact>
                  <Fact title="Equity in" sub={<>of <Derived name="Equity required" how={() => ({ title: 'Equity required', value: usd(summary.equityRequired), formula: 'The budget less the loan commitment: what the sponsor funds.', rows: [{ label: 'Budget', value: usd(summary.budget) }, { label: 'Loan commitment', value: usd(summary.loanCommitment), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') }] })}>{usd(summary.equityRequired)}</Derived> required</>}>
                    <Derived name="Equity in" how={() => ({ title: 'Equity in', value: usd(summary.equityIn), formula: 'Cost to date less loan funded: the cost the sponsor has paid.', rows: [{ label: 'Cost to date', value: usd(summary.costToDate) }, { label: 'Loan funded', value: usd(summary.drawn) }] })}>{usd(summary.equityIn)}</Derived>
                  </Fact>
                  <Fact title="In balance" sub={summary.balanceGap >= 0 ? 'Sources cover cost to complete' : 'Sponsor must rebalance'}>
                    <Derived name="In-balance test" how={() => ({ title: 'In-balance test', value: usd(summary.balanceGap), formula: 'Undrawn loan plus equity still to come, less the cost to complete. Below zero the loan is out of balance and the sponsor must fund the gap before the next draw.', rows: [{ label: 'Undrawn loan', value: usd(summary.undrawn) }, { label: 'Equity still to come', value: usd(Math.max(0, summary.equityRequired - summary.equityIn)) }, { label: 'Cost to complete', value: usd(summary.costToComplete) }] })}>
                      <Pill tone={summary.balanceGap >= 0 ? 'ok' : 'bad'}>{summary.balanceGap >= 0 ? 'In balance' : `Short ${usd(-summary.balanceGap)}`}</Pill>
                    </Derived>
                  </Fact>
                  <Fact title="Completion cushion" sub={<>Forecast <Derived name="Forecast completion" how={() => sumHow('Forecast completion', shortDay(summary.forecastCompletion), 'The latest forecast completion of any milestone.', summary.rows.map((row) => ({ label: row.milestone.name, value: shortDay(row.milestone.forecast), bind: msBind(row.milestone.id, row.milestone.name, 'RE_MS_FORECAST_DATE', 'Forecast Completion') })))}>{shortDay(summary.forecastCompletion)}</Derived>, outside <Bound bind={propertyBind(property, 'RE_OUTSIDE_COMPLETION_DATE', 'Outside Completion Date')} value={property.outsideCompletion}>{shortDay(property.outsideCompletion)}</Bound></>}>
                    <Derived name="Completion cushion" how={() => ({ title: 'Completion cushion', value: summary.cushionDays == null ? '—' : `${summary.cushionDays} days`, formula: 'Outside completion date less the latest forecast completion. Below zero the project is forecast to miss the date the loan allows.', rows: [{ label: 'Outside completion', value: shortDay(property.outsideCompletion), bind: propertyBind(property, 'RE_OUTSIDE_COMPLETION_DATE', 'Outside Completion Date') }, { label: 'Forecast completion', value: shortDay(summary.forecastCompletion) }] })}>
                      <Pill tone={cushionTone}>{summary.cushionDays == null ? '—' : `${summary.cushionDays} days`}</Pill>
                    </Derived>
                  </Fact>
                </div>
              </div>
            </section>
            <section className="da-sec">
              <div className="da-sechead"><h2>Milestones</h2><p>{summary.lateMilestones ? `${summary.lateMilestones} open milestone${summary.lateMilestones === 1 ? ' is' : 's are'} forecast late against plan.` : 'Every open milestone is on plan.'} Dates as forecast at {shortDay(asOf)}.</p></div>
              <div className="da-gridwrap re-frame">
                <table className="da-grid">
                  <thead>
                    <tr><th className="num">#</th><th>Milestone</th><th>Status</th><th>Planned</th><th>Forecast</th><th className="num">Slip</th><th>Complete</th><th className="num">Budget</th><th className="num">Cost to date</th><th className="num">Remaining</th><th className="num">Loan funded</th></tr>
                  </thead>
                  <tbody>
                    {summary.rows.map((row) => {
                      const m = row.milestone;
                      return (
                        <tr key={m.id}>
                          <td className="num"><Bound bind={msBind(m.id, m.name, 'RE_MS_ORDER', 'Order')} value={m.order}>{m.order}</Bound></td>
                          <td><b>{m.name}</b></td>
                          <td><Bound bind={msBind(m.id, m.name, 'RE_MS_STATUS', 'Status')} value={m.status}><Pill tone={m.status === 'COMPLETE' ? 'ok' : m.status === 'DELAYED' ? 'bad' : m.status === 'IN_PROGRESS' ? 'warn' : 'mute'}>{label('milestoneStatus', m.status)}</Pill></Bound></td>
                          <td><Bound bind={msBind(m.id, m.name, 'RE_MS_PLANNED_DATE', 'Planned Completion')} value={m.planned}>{shortDay(m.planned)}</Bound></td>
                          <td><Bound bind={msBind(m.id, m.name, 'RE_MS_FORECAST_DATE', 'Forecast Completion')} value={m.forecast}>{shortDay(m.forecast)}</Bound></td>
                          <td className={`num${(row.slipDays || 0) > 0 ? ' re-late' : ''}`}><Derived name="Schedule slip" how={() => ({ title: `${m.name} slip`, value: signedDays(row.slipDays), formula: 'Forecast completion less planned completion.', rows: [{ label: 'Forecast', value: shortDay(m.forecast), bind: msBind(m.id, m.name, 'RE_MS_FORECAST_DATE', 'Forecast Completion') }, { label: 'Planned', value: shortDay(m.planned), bind: msBind(m.id, m.name, 'RE_MS_PLANNED_DATE', 'Planned Completion') }] })}>{signedDays(row.slipDays)}</Derived></td>
                          <td><span className="re-bar"><i style={{ width: `${Math.min(100, m.pctComplete)}%` }} /></span><Bound bind={msBind(m.id, m.name, 'RE_MS_PCT_COMPLETE', 'Percent Complete')} value={m.pctComplete}>{pct(m.pctComplete, 0)}</Bound></td>
                          <td className="num"><Bound bind={msBind(m.id, m.name, 'RE_MS_BUDGET', 'Budget')} value={m.budget}>{usd(m.budget)}</Bound></td>
                          <td className="num"><Bound bind={msBind(m.id, m.name, 'RE_MS_COST_TO_DATE', 'Cost to Date')} value={m.costToDate}>{usd(m.costToDate)}</Bound></td>
                          <td className="num"><Derived name="Budget remaining" how={() => ({ title: `${m.name} remaining`, value: usd(row.remaining), formula: 'Budget less cost to date.', rows: [{ label: 'Budget', value: usd(m.budget), bind: msBind(m.id, m.name, 'RE_MS_BUDGET', 'Budget') }, { label: 'Cost to date', value: usd(m.costToDate), bind: msBind(m.id, m.name, 'RE_MS_COST_TO_DATE', 'Cost to Date') }] })}>{usd(row.remaining)}</Derived></td>
                          <td className="num"><Bound bind={msBind(m.id, m.name, 'RE_MS_DRAWN', 'Loan Funded')} value={m.drawn}>{usd(m.drawn)}</Bound></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </Fragment>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- RE covenants

function CovenantsTab({ view, asOf }: { view: View; asOf: string }) {
  const { rollup } = view;
  const tests = view.covenants;
  const covBind = (id: string, name: string, code: string, attr: string) => attrBind(id, 'RE_COVENANT', code, attr, name);
  if (!tests.length) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>RE covenants</h2></div>
        <Empty>No real estate covenants are recorded for this deal. Add RE Covenant records linked to the deal.</Empty>
      </section>
    );
  }
  const inputs = (metric: string): NonNullable<Derivation['rows']> => {
    if (metric === 'DSCR') return [{ label: 'Net cash flow', value: usd(rollup.ncf) }, { label: 'Debt service', value: usd(rollup.debtService) }];
    if (metric === 'DEBT_YIELD') return [{ label: 'NOI', value: usd(rollup.noi) }, { label: 'Loan', value: usd(rollup.loan) }];
    if (metric === 'LTV') return [...valueRows(view), { label: 'Loan', value: usd(rollup.loan) }];
    if (metric === 'LTC') return view.book.properties.map((property) => ({ label: property.name, value: usd(property.totalCost), bind: propertyBind(property, 'RE_TOTAL_COST', 'Total Project Cost') as AttrBind | null })).concat([{ label: 'Loan', value: usd(rollup.loan), bind: null }]);
    return rollup.tested.map((row) => ({ label: row.property.name, sub: `${count(row.property.sf)} sq ft`, value: pct(row.figures.period.occupancy), bind: periodBind(row.property, row.figures.period, 'RE_REPORTED_OCCUPANCY', 'Reported Occupancy') }));
  };
  const formulaOf: Record<string, string> = {
    DSCR: 'Net cash flow over debt service, from each property\'s latest actual statement, added up across the properties.',
    DEBT_YIELD: 'NOI over the loan, from each property\'s latest actual statement.',
    LTV: 'The loan over the as-is appraised values, added up across the properties.',
    LTC: 'The loan commitment over total project cost, added up across the properties.',
    OCCUPANCY: 'Reported occupancy on each property\'s latest statement, weighted by rentable square feet.',
  };
  const counted = (status: CovenantStatus) => tests.filter((test) => test.status === status);
  const listHow = (title: string, rows: typeof tests) => sumHow(title, String(rows.length), `Covenants whose status at ${shortDay(asOf)} is ${title.toLowerCase()}.`, rows.map((test) => ({ label: test.covenant.name, value: formatMetric(test.covenant.metric, test.value) })));
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>RE covenants</h2>
          <p>Tested at {shortDay(asOf)}. A covenant passes at its level and breaches past it. Before its first test date it is shown, not scored.</p>
        </div>
        <div className="da-ribbon re-ribbon">
          <div className="da-facts">
            <Fact title="Passing"><Derived name="Passing" how={() => listHow('Pass', counted('PASS'))}>{counted('PASS').length}</Derived></Fact>
            <Fact title="In cash management"><Derived name="In cash management" how={() => listHow('Cash management', counted('TRIGGER'))}>{counted('TRIGGER').length}</Derived></Fact>
            <Fact title="In breach"><Derived name="In breach" how={() => listHow('Breach', counted('BREACH'))}>{counted('BREACH').length}</Derived></Fact>
            <Fact title="Not yet tested"><Derived name="Not yet tested" how={() => listHow('Not yet tested', counted('NOT_TESTED'))}>{counted('NOT_TESTED').length}</Derived></Fact>
          </div>
        </div>
      </section>
      <section className="da-sec">
        <div className="da-gridwrap re-frame">
          <table className="da-grid">
            <thead>
              <tr><th>Covenant</th><th>Metric</th><th className="num">Level</th><th className="num">Trigger</th><th className="num">Current</th><th>Basis</th><th className="num">Cushion</th><th>Status</th><th>First test</th><th>At the trigger</th><th>Clause</th></tr>
            </thead>
            <tbody>
              {tests.map((test) => {
                const c = test.covenant;
                const dir = c.direction === 'MAX' ? 'Max' : 'Min';
                return (
                  <tr key={c.id}>
                    <td><b>{c.name}</b></td>
                    <td><Bound bind={covBind(c.id, c.name, 'RE_COV_METRIC', 'Metric')} value={c.metric}>{label('metric', c.metric)}</Bound> <small className="re-inline"><Bound bind={covBind(c.id, c.name, 'RE_COV_DIRECTION', 'Direction')} value={c.direction}>{dir}</Bound></small></td>
                    <td className="num"><Bound bind={covBind(c.id, c.name, 'RE_COV_LEVEL', 'Covenant Level')} value={c.level}>{formatMetric(c.metric, c.level)}</Bound></td>
                    <td className="num"><Bound bind={covBind(c.id, c.name, 'RE_COV_TRIGGER_LEVEL', 'Cash Management Trigger')} value={c.trigger}>{formatMetric(c.metric, c.trigger)}</Bound></td>
                    <td className="num"><Derived name={`Current ${label('metric', c.metric)}`} how={() => ({ title: `${c.name}: current`, value: formatMetric(c.metric, test.value), formula: formulaOf[c.metric] || 'Not a metric this page calculates.', rows: inputs(c.metric) })}><b>{formatMetric(c.metric, test.value)}</b></Derived></td>
                    <td>{test.basis === 'APPRAISAL' ? 'Appraisal' : test.basis === 'BUDGET' ? 'Budget' : label('basis', test.basis)}</td>
                    <td className="num"><Derived name="Cushion" how={() => ({ title: `${c.name}: cushion`, value: pct(test.cushion), formula: c.direction === 'MAX' ? 'One less the current value over the level: how far value or cost can fall before a breach.' : 'One less the level over the current value: how far cash flow can fall before a breach.', rows: [{ label: 'Current', value: formatMetric(c.metric, test.value) }, { label: 'Level', value: formatMetric(c.metric, c.level), bind: covBind(c.id, c.name, 'RE_COV_LEVEL', 'Covenant Level') }] })}>{pct(test.cushion)}</Derived></td>
                    <td>
                      <Derived name="Covenant status" how={() => ({ title: `${c.name}: status`, value: STATUS_LABEL[test.status], formula: `${dir === 'Min' ? 'Below' : 'Above'} the level is a breach; ${dir === 'Min' ? 'below' : 'above'} the trigger starts cash management. At the level passes. A covenant whose first test is after ${shortDay(asOf)} is not yet scored; tested now it would be: ${STATUS_LABEL[test.wouldBe]}.`, rows: [{ label: 'Current', value: formatMetric(c.metric, test.value) }, { label: 'Level', value: formatMetric(c.metric, c.level), bind: covBind(c.id, c.name, 'RE_COV_LEVEL', 'Covenant Level') }, { label: 'Trigger', value: formatMetric(c.metric, c.trigger), bind: covBind(c.id, c.name, 'RE_COV_TRIGGER_LEVEL', 'Cash Management Trigger') }, { label: 'First test', value: shortDay(c.firstTest), bind: covBind(c.id, c.name, 'RE_COV_FIRST_TEST', 'First Test') }] })}>
                        <Pill tone={STATUS_TONE[test.status]}>{STATUS_LABEL[test.status]}</Pill>
                        {test.status === 'NOT_TESTED' && test.wouldBe !== 'PASS' && <Pill tone={STATUS_TONE[test.wouldBe]}>Would be: {STATUS_LABEL[test.wouldBe]}</Pill>}
                      </Derived>
                    </td>
                    <td><Bound bind={covBind(c.id, c.name, 'RE_COV_FIRST_TEST', 'First Test')} value={c.firstTest}>{shortDay(c.firstTest)}</Bound></td>
                    <td className="re-wide"><Bound bind={covBind(c.id, c.name, 'RE_COV_TRIGGER_ACTION', 'Trigger Consequence')} value={c.triggerAction}>{c.triggerAction || '—'}</Bound></td>
                    <td><Bound bind={covBind(c.id, c.name, 'RE_COV_CLAUSE', 'Clause')} value={c.clause}>{c.clause || '—'}</Bound></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- Reserves & reports

function ReservesTab({ view, asOf }: { view: View; asOf: string }) {
  const rows = view.reserves;
  const resBind = (id: string, name: string, code: string, attr: string) => attrBind(id, 'RE_RESERVE', code, attr, name);
  const required = rows.reduce((total, row) => total + (row.reserve.required || 0), 0);
  const held = rows.reduce((total, row) => total + (row.reserve.balance || 0), 0);
  const shortfall = rows.reduce((total, row) => total + (row.shortfall || 0), 0);
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Reserves</h2>
          <p>Lender-controlled accounts. A reserve with no balance yet is funded at closing.</p>
        </div>
        {rows.length === 0 ? <Empty>No reserves are recorded for this deal. Add RE Reserve records linked to the deal.</Empty> : (
          <div className="da-gridwrap re-frame">
            <table className="da-grid">
              <thead><tr><th>Reserve</th><th>Type</th><th className="num">Required</th><th className="num">Balance</th><th className="num">Shortfall</th><th>Funded</th><th className="num">Monthly deposit</th><th>Statement</th></tr></thead>
              <tbody>
                {rows.map((row) => {
                  const r = row.reserve;
                  return (
                    <tr key={r.id}>
                      <td><b>{r.name}</b></td>
                      <td><Bound bind={resBind(r.id, r.name, 'RE_RES_TYPE', 'Reserve Type')} value={r.reserveType}>{label('reserveType', r.reserveType)}</Bound></td>
                      <td className="num"><Bound bind={resBind(r.id, r.name, 'RE_RES_REQUIRED', 'Required Balance')} value={r.required}>{usd(r.required)}</Bound></td>
                      <td className="num"><Bound bind={resBind(r.id, r.name, 'RE_RES_BALANCE', 'Balance')} value={r.balance}>{r.balance == null ? 'At closing' : usd(r.balance)}</Bound></td>
                      <td className="num"><Derived name="Reserve shortfall" how={() => ({ title: `${r.name} shortfall`, value: usd(row.shortfall), formula: 'Required balance less balance held, never below zero. Blank until the reserve is funded.', rows: [{ label: 'Required', value: usd(r.required), bind: resBind(r.id, r.name, 'RE_RES_REQUIRED', 'Required Balance') }, { label: 'Balance', value: usd(r.balance), bind: resBind(r.id, r.name, 'RE_RES_BALANCE', 'Balance') }] })}>{row.shortfall == null ? '—' : row.shortfall > 0 ? <Pill tone="bad">{usd(row.shortfall)}</Pill> : 'None'}</Derived></td>
                      <td><Derived name="Percent funded" how={() => ({ title: `${r.name} funded`, value: pct(row.funded, 0), formula: 'Balance held over required balance.', rows: [{ label: 'Balance', value: usd(r.balance), bind: resBind(r.id, r.name, 'RE_RES_BALANCE', 'Balance') }, { label: 'Required', value: usd(r.required), bind: resBind(r.id, r.name, 'RE_RES_REQUIRED', 'Required Balance') }] })}>{row.funded == null ? '—' : <><span className="re-bar"><i style={{ width: `${Math.min(100, row.funded)}%` }} /></span>{pct(row.funded, 0)}</>}</Derived></td>
                      <td className="num"><Bound bind={resBind(r.id, r.name, 'RE_RES_MONTHLY_DEPOSIT', 'Monthly Deposit')} value={r.monthlyDeposit}>{usd(r.monthlyDeposit)}</Bound></td>
                      <td><Bound bind={resBind(r.id, r.name, 'RE_RES_STATEMENT_DATE', 'Statement Date')} value={r.statementDate}>{shortDay(r.statementDate)}</Bound></td>
                    </tr>
                  );
                })}
                <tr className="re-total">
                  <td colSpan={2}>Total</td>
                  <td className="num"><Derived name="Required reserves" how={() => sumHow('Required reserves', usd(required), 'Required balances, added up.', rows.map((row) => ({ label: row.reserve.name, value: usd(row.reserve.required), bind: resBind(row.reserve.id, row.reserve.name, 'RE_RES_REQUIRED', 'Required Balance') })))}>{usd(required)}</Derived></td>
                  <td className="num"><Derived name="Reserves held" how={() => sumHow('Reserves held', usd(held), 'Balances held, added up. Reserves funded at closing count as zero.', rows.map((row) => ({ label: row.reserve.name, value: usd(row.reserve.balance), bind: resBind(row.reserve.id, row.reserve.name, 'RE_RES_BALANCE', 'Balance') })))}>{usd(held)}</Derived></td>
                  <td className="num"><Derived name="Total shortfall" how={() => sumHow('Total shortfall', usd(shortfall), 'Shortfalls on funded reserves, added up.', rows.filter((row) => row.shortfall).map((row) => ({ label: row.reserve.name, value: usd(row.shortfall) })))}>{usd(shortfall)}</Derived></td>
                  <td colSpan={3} />
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="da-sec">
        <div className="da-sechead"><h2>Third-party reports</h2><p>By property, at {shortDay(asOf)}.</p></div>
        <div className="da-gridwrap re-frame">
          <table className="da-grid">
            <thead><tr><th>Property</th><th>Appraisal</th><th className="num">Age</th><th>Phase I</th><th>Finding</th><th>Condition report</th><th className="num">Immediate repairs</th><th>Flood zone</th><th>Insurance expires</th><th>Manager</th><th>Flags</th></tr></thead>
            <tbody>
              {view.reports.map((flags) => {
                const p = flags.property;
                return (
                  <tr key={p.id}>
                    <td><b>{p.name}</b></td>
                    <td><Bound bind={propertyBind(p, 'RE_APPRAISAL_DATE', 'Appraisal Date')} value={p.appraisalDate}>{shortDay(p.appraisalDate)}</Bound></td>
                    <td className="num"><Derived name="Appraisal age" how={() => ({ title: `${p.name} appraisal age`, value: flags.appraisalAgeMonths == null ? '—' : `${flags.appraisalAgeMonths} mo`, formula: `Months from the appraisal date to ${shortDay(asOf)}. Older than 12 months is stale.`, rows: [{ label: 'Appraisal date', value: shortDay(p.appraisalDate), bind: propertyBind(p, 'RE_APPRAISAL_DATE', 'Appraisal Date') }] })}>{flags.appraisalAgeMonths == null ? '—' : `${flags.appraisalAgeMonths} mo`}</Derived></td>
                    <td><Bound bind={propertyBind(p, 'RE_PHASE1_DATE', 'Phase I Date')} value={p.phase1Date}>{shortDay(p.phase1Date)}</Bound></td>
                    <td className="re-wide"><Bound bind={propertyBind(p, 'RE_PHASE1_FINDING', 'Phase I Finding')} value={p.phase1Finding}>{p.phase1Finding || '—'}</Bound></td>
                    <td><Bound bind={propertyBind(p, 'RE_PCA_DATE', 'Property Condition Report Date')} value={p.pcaDate}>{shortDay(p.pcaDate)}</Bound></td>
                    <td className="num"><Bound bind={propertyBind(p, 'RE_PCA_IMMEDIATE_REPAIRS', 'Immediate Repairs')} value={p.immediateRepairs}>{usd(p.immediateRepairs)}</Bound></td>
                    <td><Bound bind={propertyBind(p, 'RE_FLOOD_ZONE', 'Flood Zone')} value={p.floodZone}>{p.floodZone || '—'}</Bound></td>
                    <td><Bound bind={propertyBind(p, 'RE_INSURANCE_EXPIRY', 'Insurance Expiry')} value={p.insuranceExpiry}>{shortDay(p.insuranceExpiry)}</Bound></td>
                    <td><Bound bind={propertyBind(p, 'RE_PROPERTY_MANAGER', 'Property Manager')} value={p.manager}>{p.manager || '—'}</Bound></td>
                    <td>
                      <Derived name="Report flags" how={() => ({ title: `${p.name} report flags`, formula: 'An appraisal older than 12 months is stale; insurance expiring within 60 days is due; a FEMA zone starting A or V is a special flood hazard; a Phase I finding other than None is flagged.', rows: [
                        { label: 'Appraisal', value: flags.appraisalStale ? 'Stale' : 'Current', bind: propertyBind(p, 'RE_APPRAISAL_DATE', 'Appraisal Date') },
                        { label: 'Insurance', value: flags.insuranceDays == null ? '—' : flags.insuranceDays < 0 ? 'Expired' : `${flags.insuranceDays} days left`, bind: propertyBind(p, 'RE_INSURANCE_EXPIRY', 'Insurance Expiry') },
                        { label: 'Flood zone', value: p.floodZone || '—', bind: propertyBind(p, 'RE_FLOOD_ZONE', 'Flood Zone') },
                        { label: 'Phase I', value: p.phase1Finding || '—', bind: propertyBind(p, 'RE_PHASE1_FINDING', 'Phase I Finding') },
                      ] })}>
                        {flags.appraisalStale && <Pill tone="warn">Appraisal stale</Pill>}
                        {flags.insuranceDue && <Pill tone="bad">{flags.insuranceDays != null && flags.insuranceDays < 0 ? 'Insurance expired' : `Insurance due in ${flags.insuranceDays} days`}</Pill>}
                        {flags.floodHazard && <Pill tone="warn">Flood zone {p.floodZone}</Pill>}
                        {flags.environmental && <Pill tone="mute">Environmental note</Pill>}
                        {!flags.appraisalStale && !flags.insuranceDue && !flags.floodHazard && !flags.environmental && <Pill tone="ok">Clear</Pill>}
                      </Derived>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

